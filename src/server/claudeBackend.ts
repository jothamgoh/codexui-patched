import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type {
  AccountInfo,
  EffortLevel,
  HookCallback,
  ModelInfo,
  ModelUsage,
  Options,
  Query,
  SDKMessage,
  SDKSessionInfo,
  SDKUserMessage,
  SlashCommand,
  SpawnedProcess,
  SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk'
import type { TurnContinuation } from '../utils/turnContinuation'
import { LIMIT_CONTINUE_TEXT, SWITCH_CONTINUE_TEXT } from '../utils/continueNotes'
import { isTaskNotesOnly } from '../utils/chatMail'
import { isSilentTurn } from '../utils/silentReplies'
import { withoutTaskNoteReminders } from '../utils/taskNotes'
import { CONDENSE_TURN_FLAG } from '../utils/turnAlerts'
import { getCodexUiChildEnv } from './envFile'
import { claudeComputerUseNeedsApproval, loadClaudeComputerUseMcpConfig } from './claudeComputerUse'
import { CLAUDE_HOST_DOWN_MESSAGE, isClaudeHostReachable, spawnThroughHost } from './claudeProcessHost'
import {
  ClaudeAccountSwitcher, resolveCSwapExecutable,
  type ClaudeLimitRecoveryResult, type ClaudeLimitStop, type CSwapResult,
} from './claudeAccountSwitcher'
import { CLAUDE_SIGN_IN_EXPIRED_METHOD, type ClaudeSignInExpired } from './claudeSignInAlert'
import {
  claudeConfigDir,
  isClaudeSessionActive,
  scanClaudeSessionRegistry,
  type ClaudeSessionRegistryScan,
  type ClaudeSessionState,
} from './claudeSessionRegistry'
import {
  addUsage,
  asRecord,
  buildTurnsFromChain,
  capToolOutput,
  CONDENSE_COMMAND,
  emptyUsage,
  GOAL_CONTINUATION_TAG,
  MY_REQUEST_MARKER,
  parseTranscriptLine,
  readApiUsage,
  readString,
  readUserContent,
  isInterruptMarker,
  normalizeCommandText,
  reasoningItemId,
  resolveMainChain,
  rewindPointForRollback,
  stringifyToolResult,
  textItemId,
  toolUseItem,
  truncateChain,
  userMessageItem,
  type ClaudeTokenUsage,
  type ClaudeToolUse,
  type ClaudeTurn,
  type ThreadItem,
  type TranscriptEntry,
} from './claudeTranscript'

/**
 * Serves Claude Code chats through the Codex app-server protocol, so the
 * CodexUI frontend renders them with the same components as Codex chats.
 *
 * Chat ids are the Claude session id with a `claude-` prefix. History comes
 * from Claude Code's own transcripts, so chats started in the terminal,
 * Remote Control or here are the same sessions. Each active chat keeps one
 * Claude Code process with an open input stream: a message sent mid-reply
 * steers the running turn, and the process stays warm between turns.
 */

type Notification = { method: string; params: unknown }
type NotificationListener = (notification: Notification) => void
type SdkModule = typeof import('@anthropic-ai/claude-agent-sdk')

const THREAD_ID_PREFIX = 'claude-'
const MODEL_PROVIDER = 'anthropic'
const EFFORT_LEVELS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_MODEL_ID = 'claude-default'
const ENCODED_MODEL_PREFIX = 'claude-model:'
const SKILL_PATH_PREFIX = 'claude-command:'
/** The in-process MCP server that offers CodexUI's own tools (ClaudeHostTool) to Claude chats. */
const HOST_TOOL_SERVER = 'codexui'
const HOST_TOOL_PREFIX = `mcp__${HOST_TOOL_SERVER}__`
/** Beside a transcript, its bytes from before CodexUI first rewrote it. Claude Code reads only `*.jsonl`. */
const TRANSCRIPT_BACKUP_SUFFIX = '.before-tool-refresh'
const RUNTIME_CACHE_MS = 10 * 60_000
const CLAUDE_SDK_USAGE_POLL_MS = 15 * 60_000
const LIST_CACHE_MS = 2_500
const COMMANDS_CACHE_MS = 10 * 60_000
// Each idle Claude Code process holds about 300 MB with its computer-use helpers.
// A chat resumed in a new process starts in under a second and still reads
// Claude's prompt cache, so close idle ones soon.
const RUNNER_IDLE_MS = 5 * 60_000
const CONDENSE_BUSY_MESSAGE = 'This chat is still working. It condenses once its reply and background work end.'
/** How long past a scheduled wakeup an idle process stays, in case it fires late. */
const WAKEUP_GRACE_MS = 60_000
const INTERRUPT_SETTLE_MS = 8_000
/** How long a Claude question waits for an answer before Claude carries on (the user's choice). */
const QUESTION_ANSWER_WAIT_MS = 15 * 60_000
/**
 * Claude Code cancels a hook after 10 minutes by default, which fails the
 * question with an error, so the answering hook's own limit outlasts the wait.
 */
const QUESTION_HOOK_TIMEOUT_SECONDS = 30 * 60
const QUESTION_AWAY_REASON = 'No answer after 15 minutes; the user is probably away. Carry on with your best judgment and say in your reply what you assumed. Do not ask this again with AskUserQuestion this turn; mention it in your final reply instead.'
const SEARCH_FILE_LIMIT = 300
const SEARCH_MAX_BYTES = 40 * 1024 * 1024
const DEFAULT_CONTEXT_WINDOW = 200_000
const LARGE_CONTEXT_WINDOW = 1_000_000
/** How long deleting a chat waits for its closed Claude Code process to exit. */
const DELETE_EXIT_WAIT_MS = 10_000
const TRANSCRIPT_CACHE_BYTES = 96 * 1024 * 1024
/** A transcript written this recently by another Claude Code process is busy. */
const EXTERNAL_ACTIVITY_MS = 30_000
const CLAUDE_SESSION_POLL_MS = 5_000
/** How long a limit continuation waits for the Claude process CodexUI retired to exit. */
const LIMIT_CONTINUATION_WAIT_MS = 30_000
const LIMIT_CONTINUATION_POLL_MS = 1_000
/** How often chats stopped with every account at its limit check whether usage is back. */
const LIMIT_WAIT_POLL_MS = 60_000
/** After a continuation that could not start, a waiting chat is left alone this long before the next try. */
const LIMIT_WAIT_RETRY_MS = 10 * 60_000
/** Writes this soon after CodexUI's own activity (titles, hooks) are its own. */
const OWN_WRITE_SLACK_MS = 10_000
const HUMAN_PROMPT_SCAN_BYTES = 256 * 1024
const SERVER_REQUEST_ID_BASE = 1_700_000_000
const GOAL_COMPLETE_MARKER = /^\s*GOAL COMPLETE\s*$/mu
const GOAL_BLOCKED_MARKER = /^\s*GOAL BLOCKED:?\s*(.*)$/mu
const LEGACY_MODEL_VALUES: Record<string, string> = {
  'claude-default': 'default',
  'claude-fable': 'fable',
  'claude-opus': 'opus',
  'claude-sonnet': 'sonnet',
  'claude-sonnet[1m]': 'sonnet[1m]',
  'claude-haiku': 'haiku',
}

export type ClaudeProviderStatus = {
  id: 'claude'
  label: 'Claude'
  connected: boolean
  email: string | null
  organization: string | null
  plan: string | null
  authMethod: string | null
  apiProvider: string | null
  notice?: string
}

export type ClaudeUsageLimit = {
  key: string
  label: string
  usedPercent: number
  resetsAt: string | null
}

export type ClaudeUsage = {
  plan: string | null
  limits: ClaudeUsageLimit[]
  notice?: string
}

export type ClaudePendingServerRequest = {
  id: number
  method: string
  params: unknown
  receivedAtIso: string
}

type ClaudeRuntimeState = {
  account: AccountInfo
  connected: boolean
  models: ModelInfo[]
}

type ClaudeLogin = {
  id: string
  child: SpawnedChild
  completion: Promise<void>
  timer: ReturnType<typeof setTimeout>
}

type SpawnedChild = {
  stdin: NodeJS.WritableStream
  stdout: NodeJS.ReadableStream
  stderr: NodeJS.ReadableStream
  exitCode: number | null
  killed: boolean
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'close', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'close', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

export function isClaudeThreadId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(THREAD_ID_PREFIX)
}

export function isClaudeModelId(value: unknown): value is string {
  return typeof value === 'string' && (
    Object.prototype.hasOwnProperty.call(LEGACY_MODEL_VALUES, value) ||
    value.startsWith(ENCODED_MODEL_PREFIX)
  )
}

export function isClaudeServerRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= SERVER_REQUEST_ID_BASE
}

function toSessionId(threadId: string): string {
  return threadId.slice(THREAD_ID_PREFIX.length)
}

function toThreadId(sessionId: string): string {
  return `${THREAD_ID_PREFIX}${sessionId}`
}

function toSeconds(ms: number | undefined | null): number {
  return Math.floor((ms ?? Date.now()) / 1000)
}

function toEffort(value: unknown): EffortLevel | null {
  return typeof value === 'string' && (EFFORT_LEVELS as string[]).includes(value) ? value as EffortLevel : null
}

function toModelValue(modelId: string): string {
  const legacy = LEGACY_MODEL_VALUES[modelId]
  if (legacy) return legacy
  if (!modelId.startsWith(ENCODED_MODEL_PREFIX)) return 'default'
  try {
    return decodeURIComponent(modelId.slice(ENCODED_MODEL_PREFIX.length)) || 'default'
  } catch {
    return 'default'
  }
}

function toModelId(value: string): string {
  const legacy = Object.entries(LEGACY_MODEL_VALUES).find(([, candidate]) => candidate === value)
  return legacy?.[0] ?? `${ENCODED_MODEL_PREFIX}${encodeURIComponent(value)}`
}

function defaultEffort(model: ModelInfo): EffortLevel | null {
  const levels = model.supportedEffortLevels ?? []
  if (!model.supportsEffort || levels.length === 0) return null
  const identity = `${model.displayName} ${model.description}`
  if (/Opus 5\.5/iu.test(identity) && levels.includes('medium')) return 'medium'
  if (/Opus 4\.7/iu.test(identity) && levels.includes('xhigh')) return 'xhigh'
  if (levels.includes('high')) return 'high'
  return levels[0] ?? null
}

/** The model a catalog row's description names: "Opus 5.6" from "Opus 5.6 · For complex work and everyday tasks". */
function describedModel(model: ModelInfo): string | null {
  return model.description.match(/(?:currently\s+)?((?:Fable|Opus|Sonnet|Haiku)\s+\d+(?:\.\d+)?(?:\s+\(1M context\))?)/iu)?.[1] ?? null
}

function modelDisplayName(model: ModelInfo): string {
  const described = describedModel(model)
  if (model.value === 'default' && described) return `Claude · Default (${described})`
  if (described) return `Claude ${described}`
  return `Claude ${model.displayName}`
}

/**
 * The model value a chat's Claude Code process starts with. Default runs the model its label
 * names: Claude Code describes Default as "Opus 5.6" while `default` itself can still run Opus 5.5
 * on some accounts, so Default starts the catalog row that names the same model.
 */
export function claudeModelValue(modelId: string, models: ModelInfo[]): string {
  const value = toModelValue(modelId)
  const defaultRow = value === 'default' ? models.find((model) => model.value === 'default') : undefined
  const named = defaultRow ? describedModel(defaultRow) : null
  if (!named) return value
  return models.find((model) => model.value !== 'default' && modelDisplayName(model) === `Claude ${named}`)?.value ?? value
}

export function runtimeModel(model: ModelInfo): Record<string, unknown> {
  const efforts = model.supportedEffortLevels ?? []
  return {
    id: toModelId(model.value),
    model: toModelId(model.value),
    upgrade: null,
    displayName: modelDisplayName(model),
    description: model.description,
    modelProvider: MODEL_PROVIDER,
    hidden: false,
    supportedReasoningEfforts: efforts.map((effort) => ({ reasoningEffort: effort, description: effort })),
    defaultReasoningEffort: defaultEffort(model),
    inputModalities: ['text', 'image'],
    supportsPersonality: false,
    isDefault: model.value === 'default',
  }
}

function isClaudeConnected(account: AccountInfo): boolean {
  if (account.apiProvider && account.apiProvider !== 'firstParty') return true
  return Boolean(
    (account.tokenSource && account.tokenSource !== 'none') ||
    account.email ||
    account.organization ||
    account.subscriptionType,
  )
}

function emptyInput(): AsyncGenerator<SDKUserMessage> {
  return (async function* () {})()
}

function rejectAfter(ms: number, message: string): Promise<never> {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    timer.unref?.()
  })
}

function normalizePercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, value))
}

export function normalizeClaudeUsage(raw: unknown, plan: string | null): ClaudeUsage {
  const record = asRecord(raw)
  const rateLimits = asRecord(record?.rate_limits) ?? record
  const resolvedPlan = readString(record?.subscription_type) || plan
  const limits: ClaudeUsageLimit[] = []
  const rows = Array.isArray(rateLimits?.limits) ? rateLimits.limits : []
  for (const rawLimit of rows) {
    const limit = asRecord(rawLimit)
    const key = readString(limit?.kind)
    const usedPercent = normalizePercent(limit?.percent)
    if (!key || usedPercent === null) continue
    const scope = asRecord(limit?.scope)
    const model = readString(asRecord(scope?.model)?.display_name)
    const baseLabel = key === 'session' ? '5h limit'
      : key === 'weekly_all' ? 'Weekly · all models'
        : key === 'weekly_scoped' ? 'Weekly' : key.replace(/_/g, ' ')
    limits.push({
      key,
      label: model ? `${baseLabel} · ${model}` : baseLabel,
      usedPercent,
      resetsAt: readString(limit?.resets_at) || null,
    })
  }

  // Current SDK responses include the server-native rows and compatibility
  // fields for older clients. Prefer the native rows so each meter appears
  // once; fall back to the compatibility fields only when rows are absent.
  if (rows.length === 0) {
    const legacyRows: Array<[string, string]> = [
      ['five_hour', '5h limit'],
      ['seven_day', 'Weekly · all models'],
      ['seven_day_opus', 'Weekly · Opus'],
      ['seven_day_sonnet', 'Weekly · Sonnet'],
    ]
    for (const [key, label] of legacyRows) {
      const limit = asRecord(rateLimits?.[key])
      const usedPercent = normalizePercent(limit?.utilization)
      if (!limit || usedPercent === null) continue
      limits.push({ key, label, usedPercent, resetsAt: readString(limit.resets_at) || null })
    }
    const scoped = Array.isArray(rateLimits?.model_scoped) ? rateLimits.model_scoped : []
    for (const [index, rawLimit] of scoped.entries()) {
      const limit = asRecord(rawLimit)
      const label = readString(limit?.display_name)
      const usedPercent = normalizePercent(limit?.utilization)
      if (!label || usedPercent === null) continue
      limits.push({
        key: `model_scoped_${String(index)}`,
        label: `Weekly · ${label}`,
        usedPercent,
        resetsAt: readString(limit?.resets_at) || null,
      })
    }
  }
  return { plan: resolvedPlan, limits }
}

/** The installed Claude CLI, for sign-in and sign-out. */
function resolveClaudeExecutable(): string {
  const configured = process.env.CODEXUI_CLAUDE_PATH?.trim()
  if (configured) return configured
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue
    const candidate = join(directory, 'claude')
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // keep looking
    }
  }
  try {
    const require = createRequire(import.meta.url)
    const sdkDir = dirname(require.resolve('@anthropic-ai/claude-agent-sdk/package.json'))
    const bundled = join(sdkDir, '..', `claude-agent-sdk-${process.platform}-${process.arch}`, 'claude')
    if (existsSync(bundled)) return bundled
  } catch {
    // fall through
  }
  return 'claude'
}

/** Claude Code's project folder name for a working directory. */
function projectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/gu, '-')
}

// ── Persisted per-chat settings ─────────────────────────────────────────

type StoredGoal = {
  objective: string
  status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  createdAt: number
  updatedAt: number
}

type StoredThread = {
  cwd: string
  model: string
  effort: EffortLevel | null
  archived?: boolean
  createdAtMs: number
  /** Resume the next turn at this transcript entry (a rolled-back chat). */
  rewindAt?: string | null
  contextWindow?: number
  goal?: StoredGoal | null
  /**
   * A chat stopped at a usage limit with no account to continue on: when it stopped (`sinceMs`),
   * on which account when known, and after a continuation that could not start, when to try again.
   */
  limitWait?: { sinceMs: number; transcriptMtimeMs: number; accountNumber?: number | null; retryAtMs?: number } | null
  /** A name given before Claude wrote the transcript; the chat's first process starts with it. */
  title?: string
  /** The model that wrote the latest reply, as the API names it, and the model choice it ran under. */
  replyModel?: { model: string; chosen: string }
}

type StoreFile = { threads: Record<string, StoredThread> }

class ClaudeThreadStore {
  private cache: StoreFile | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async read(): Promise<StoreFile> {
    if (this.cache) return this.cache
    try {
      const parsed = asRecord(JSON.parse(await readFile(this.filePath, 'utf8')))
      this.cache = { threads: (asRecord(parsed?.threads) ?? {}) as Record<string, StoredThread> }
    } catch {
      this.cache = { threads: {} }
    }
    return this.cache
  }

  async get(sessionId: string): Promise<StoredThread | undefined> {
    return (await this.read()).threads[sessionId]
  }

  async update(sessionId: string, patch: Partial<StoredThread>): Promise<StoredThread> {
    const state = await this.read()
    const base: StoredThread = state.threads[sessionId]
      ?? { cwd: '', model: DEFAULT_MODEL_ID, effort: null, createdAtMs: Date.now() }
    const next: StoredThread = { ...base, ...patch }
    state.threads[sessionId] = next
    this.save(state)
    return next
  }

  async remove(sessionId: string): Promise<void> {
    const state = await this.read()
    if (!(sessionId in state.threads)) return
    delete state.threads[sessionId]
    this.save(state)
  }

  private save(state: StoreFile): void {
    const snapshot = JSON.stringify(state, null, 2)
    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true })
        await writeFile(this.filePath, snapshot, { encoding: 'utf8', mode: 0o600 })
      })
      .catch((error) => {
        console.warn('[claude-backend] Failed to save chat settings:', error instanceof Error ? error.message : error)
      })
  }
}

// ── Transcripts ─────────────────────────────────────────────────────────

type ParsedTranscript = {
  mtimeMs: number
  /** File size when last read. */
  size: number
  /** Bytes parsed so far: everything up to the last complete line. */
  consumed: number
  entries: TranscriptEntry[]
  chain: TranscriptEntry[]
  title: string
  firstPrompt: string
  createdAtMs: number | null
  /** The newest entry's time: when the chat last had activity (see `latestEntryMs`). */
  lastEntryMs: number | null
}

function readTitle(entries: TranscriptEntry[]): { title: string; firstPrompt: string; createdAtMs: number | null } {
  let customTitle = ''
  let aiTitle = ''
  let firstPrompt = ''
  let createdAtMs: number | null = null
  for (const entry of entries) {
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') customTitle = entry.customTitle
    else if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') aiTitle = entry.aiTitle
    else if (entry.type === 'summary' && typeof entry.summary === 'string' && !aiTitle) aiTitle = entry.summary
    if (createdAtMs === null && typeof entry.timestamp === 'string') {
      const parsed = Date.parse(entry.timestamp)
      if (Number.isFinite(parsed)) createdAtMs = parsed
    }
    if (!firstPrompt && entry.type === 'user' && entry.isMeta !== true) {
      const content = asRecord(entry.message)?.content
      const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((block) => readString(asRecord(block)?.text)).filter(Boolean).join('\n')
          : ''
      const request = withoutTaskNoteReminders(text.split(MY_REQUEST_MARKER).at(-1) ?? text)
      if (request.trim() && !request.includes('<local-command')) firstPrompt = request.trim().slice(0, 300)
    }
  }
  return { title: customTitle || aiTitle, firstPrompt, createdAtMs }
}

/** Complete lines between two byte offsets; a partly written last line waits. */
const TRANSCRIPT_CHUNK_BYTES = 4 * 1024 * 1024
/** A chat list reads this much of each changed transcript's end for its last activity. */
const TAIL_ACTIVITY_BYTES = 256 * 1024

/**
 * Calls `visit` with each complete line between two byte offsets until it
 * returns true, reading a chunk at a time: a long chat as one string can
 * briefly take several hundred megabytes. Resolves to the bytes the visited
 * lines span, or null when the file cannot be opened.
 */
async function forEachLine(
  path: string,
  from: number,
  to: number,
  visit: (line: string) => boolean | void,
  chunkBytes = TRANSCRIPT_CHUNK_BYTES,
): Promise<number | null> {
  if (to <= from) return 0
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return null
  try {
    const buffer = Buffer.alloc(Math.min(chunkBytes, to - from))
    let partial: Buffer[] = []
    let position = from
    let bytes = 0
    while (position < to) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, to - position), position)
      if (bytesRead === 0) break
      const chunk = buffer.subarray(0, bytesRead)
      let start = 0
      for (let newline = chunk.indexOf(0x0a); newline !== -1; newline = chunk.indexOf(0x0a, start)) {
        const line = partial.length > 0 ? Buffer.concat([...partial, chunk.subarray(start, newline)]) : chunk.subarray(start, newline)
        partial = []
        start = newline + 1
        bytes = position + start - from
        if (visit(line.toString('utf8')) === true) return bytes
      }
      // The buffer is reused, so keep a copy of a line that continues in the next chunk.
      if (start < bytesRead) partial.push(Buffer.from(chunk.subarray(start)))
      position += bytesRead
    }
    return bytes
  } finally {
    await handle.close()
  }
}

/** The words of a person's message that starts a reply, as buildTurnsFromChain reads one; null for any other entry. */
function promptText(entry: TranscriptEntry): string | null {
  if (entry.type !== 'user' || entry.isMeta === true || entry.isCompactSummary === true || entry.isSidechain === true) return null
  const content = readUserContent(asRecord(entry.message)?.content)
  return content && !isInterruptMarker(content.text) ? normalizeCommandText(content.text) : null
}

/**
 * When a chat last had activity: the newest entry time among `entries`, outside replies that said
 * nothing. About five minutes after a reply the idle session closes and Claude Code appends
 * closing lines (last-prompt, ai-title, cost-state) without timestamps. They move the file's own
 * time, which would turn a chat already read unread again, so a chat's activity is its newest
 * timestamped entry instead. A silent reply (isSilentTurn: only NO_REPLY, or no words in answer
 * to [Task] notes alone) is no activity either: it and the notes it answered leave the chat's time,
 * its unread mark and its place in lists as they were. Claude Code notes each message it is handed
 * (queue-operation) a moment before the message itself; that belongs to the message, so it never
 * moves the reply before it. Entries before the first message read, as at the start of a file's
 * tail, count; so does a reply that failed or was stopped, or one the user wrote into.
 */
export function latestEntryMs(entries: Iterable<TranscriptEntry>): number | null {
  let latest: number | null = null
  let reply = { atMs: null as number | null, notesOnly: false, words: '', counts: true }
  const close = () => {
    const { atMs } = reply
    if (atMs !== null && (reply.counts || !isSilentTurn(reply.words, reply.notesOnly)) && (latest === null || atMs > latest)) latest = atMs
  }
  for (const entry of entries) {
    if (entry.type === 'queue-operation') continue
    const prompt = promptText(entry)
    if (prompt !== null) {
      close()
      reply = { atMs: null, notesOnly: isTaskNotesOnly(prompt), words: '', counts: false }
    } else if (entry.isSidechain !== true) {
      const content = asRecord(entry.message)?.content
      if (entry.type === 'assistant' && Array.isArray(content)) {
        for (const block of content.map(asRecord)) if (block?.type === 'text' && readString(block.text).trim()) reply.words = readString(block.text)
        if (entry.isApiErrorMessage === true) reply.counts = true
      } else if (entry.type === 'user' && isInterruptMarker(readUserContent(content)?.text ?? '')) {
        reply.counts = true
      } else if (entry.type === 'attachment' && asRecord(entry.attachment)?.type === 'queued_command') {
        reply.notesOnly = false
      }
    }
    const at = Date.parse(readString(entry.timestamp))
    if (Number.isFinite(at) && (reply.atMs === null || at > reply.atMs)) reply.atMs = at
  }
  close()
  return latest
}

/** `latestEntryMs` of the complete lines in a transcript's last `tailBytes`, or null when they have no time. */
export async function readLatestEntryMs(path: string, tailBytes = TAIL_ACTIVITY_BYTES): Promise<number | null> {
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return null
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - tailBytes)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n')
    if (start > 0) lines.shift()
    const timed = lines.filter((line) => line.includes('"timestamp"')).map(parseTranscriptLine)
    return latestEntryMs(timed.filter((entry): entry is TranscriptEntry => entry !== null))
  } finally {
    await handle.close()
  }
}

/** Entries on the complete lines between two byte offsets, and the bytes they span. */
export async function readTranscriptRange(
  path: string,
  from: number,
  to: number,
  chunkBytes = TRANSCRIPT_CHUNK_BYTES,
): Promise<{ entries: TranscriptEntry[]; bytes: number } | null> {
  const entries: TranscriptEntry[] = []
  const bytes = await forEachLine(path, from, to, (line) => {
    const entry = parseTranscriptLine(line)
    if (entry) entries.push(entry)
  }, chunkBytes)
  return bytes === null ? null : { entries, bytes }
}

/** A `deferred_tools_record` row without its entries for tools named `toolPrefix…`; null when it has none. */
function withoutKeptTools(line: string, toolPrefix: string): string | null {
  if (!line.includes('"deferred_tools_record"') || !line.includes(toolPrefix)) return null
  let row: Record<string, unknown> | null
  try {
    row = asRecord(JSON.parse(line))
  } catch {
    return null
  }
  const attachment = asRecord(row?.attachment)
  if (row?.type !== 'attachment' || attachment?.type !== 'deferred_tools_record' || !Array.isArray(attachment.entries)) return null
  const entries = attachment.entries.filter((entry) => !readString(asRecord(entry)?.name).startsWith(toolPrefix))
  if (entries.length === attachment.entries.length) return null
  return JSON.stringify({ ...row, attachment: { ...attachment, entries } })
}

/**
 * Takes the tools named `toolPrefix…` out of the definitions Claude Code keeps for a chat, and
 * answers whether the file changed. Claude Code saves the definition it first sends for a tool
 * found with tool search in a `deferred_tools_record` row, and a resumed chat sends that saved one
 * however the tool has changed since. Each row keeps its place in the conversation; only those
 * entries go. The first rewrite keeps the file as it was beside it, never overwritten. A transcript
 * that changes meanwhile is left as it is.
 */
export async function forgetKeptToolDefinitions(path: string, toolPrefix: string): Promise<boolean> {
  const before = await stat(path).catch(() => null)
  if (!before) return false
  let found = false
  await forEachLine(path, 0, before.size, (line) => {
    found = withoutKeptTools(line, toolPrefix) !== null
    return found
  })
  if (!found) return false
  const original = await readFile(path)
  const lines = original.toString('utf8').split('\n').map((line) => withoutKeptTools(line, toolPrefix) ?? line)
  const mode = before.mode & 0o777
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, lines.join('\n'), { mode })
  try {
    const now = await stat(path)
    if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) return false
    await writeFile(`${path}${TRANSCRIPT_BACKUP_SUFFIX}`, original, { flag: 'wx', mode }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
    await rename(temporary, path)
    return true
  } finally {
    await rm(temporary, { force: true })
  }
}

/**
 * Text around `term` (lowercase) in a message a person or Claude wrote, or '' if it has none. A
 * task's note is searched without the reminder it carries for its chat alone.
 */
function searchSnippet(entry: TranscriptEntry | null, term: string): string {
  if (!entry || (entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta === true) return ''
  const content = asRecord(entry.message)?.content
  const text = withoutTaskNoteReminders(typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((block) => {
        const record = asRecord(block)
        return record?.type === 'text' ? readString(record.text) : ''
      }).join('\n')
      : '')
  const index = text.toLowerCase().indexOf(term)
  if (index < 0) return ''
  const start = Math.max(0, index - 100)
  return `${start > 0 ? '…' : ''}${text.slice(start, index + term.length + 160).replace(/\s+/gu, ' ').trim()}`
}

/**
 * The first message in a transcript that mentions `term` (lowercase). Only
 * lines containing the term are parsed, and the file is read a chunk at a time.
 */
export async function findTranscriptSnippet(path: string, term: string, chunkBytes = TRANSCRIPT_CHUNK_BYTES): Promise<string> {
  let snippet = ''
  await forEachLine(path, 0, Number.POSITIVE_INFINITY, (line) => {
    if (!line.toLowerCase().includes(term)) return false
    snippet = searchSnippet(parseTranscriptLine(line), term)
    return snippet !== ''
  }, chunkBytes)
  return snippet
}

// ── Live turns ──────────────────────────────────────────────────────────

type LiveTurn = {
  turnId: string
  threadId: string
  sessionId: string
  cwd: string
  startedAtMs: number
  interrupted: boolean
  userMessage: SDKUserMessage | null
  tools: Map<string, ClaudeToolUse>
  textCounts: Map<string, number>
  reasoningCounts: Map<string, number>
  streamItems: Map<number, { type: 'text' | 'thinking'; itemId: string }>
  finalCounts: Map<string, number>
  usageMessageIds: Set<string>
  currentMessageId: string
  lastAgentText: string
  lastAgentItemId: string
  usage: ClaudeTokenUsage
  goalContinuation: boolean
  limitRecoveryAccountNumbers: number[]
  settled: boolean
  /** The quiet reply that condenses the chat (thread/compact/start), which nobody asked for. */
  condense: boolean
}

type StartTurnExtra = {
  goalContinuation?: boolean
  /** Set only by limit recovery, whose continuation must not join a reply someone else resumed. */
  limitRecoveryAccountNumbers?: readonly number[]
  /** Condense the chat: a reply of its own, never steered into one running. */
  condense?: boolean
  /** The message as built when it came, for one held while the chat condensed. */
  userMessage?: SDKUserMessage
}

/** A message that came while the chat condensed, sent once that ends as a reply of its own. */
type HeldMessage = { request: Record<string, unknown>; userMessage: SDKUserMessage }

class ClaudeSessionActiveElsewhereError extends Error {
  constructor() {
    super('This Claude session is active in another app, such as a terminal or Remote Control. Continue it there, or send again once it is idle.')
  }
}

/** Limit recovery found the chat resumed by someone else, so its continuation is not needed. */
class ClaudeSessionAlreadyResumedError extends Error {}

function runnerIsBusy(runner: SessionRunner): boolean {
  return Boolean(runner.activeTurn) || runner.pushedCommands.size > 0 || runner.backgroundTasks.length > 0
}

/** Why the chat will start another reply by itself once this one ends, if it will. */
function continuationAfter(
  runner: SessionRunner,
  turn: LiveTurn,
  status: 'completed' | 'interrupted' | 'failed',
  { limitRetry, unreadMessage }: { limitRetry: boolean; unreadMessage: boolean },
): TurnContinuation | null {
  if (status === 'interrupted') return null
  if (limitRetry) return { reason: 'limitRetry' }
  if (runner.closed) return null
  // Claude Code starts a reply when each background task ends.
  if (runner.backgroundTasks.length > 0) return { reason: 'backgroundWork' }
  if (unreadMessage || runner.pushedCommands.size > 0) return { reason: 'queuedMessage' }
  if (runner.wakeAtMs !== null && runner.wakeAtMs > Date.now()) {
    return { reason: 'scheduledWakeup', resumesAt: new Date(runner.wakeAtMs).toISOString() }
  }
  const goalEnded = GOAL_COMPLETE_MARKER.test(turn.lastAgentText) || GOAL_BLOCKED_MARKER.test(turn.lastAgentText)
  if (turn.goalContinuation && status === 'completed' && !goalEnded) return { reason: 'goal' }
  return null
}

/** Claude Code names the window it hit, and that name changes: "session", "5-hour", "weekly". */
const HARD_LIMIT_WINDOW = String.raw`(?:session|usage|weekly|\d+[-\s](?:hour|day))`
const HARD_LIMIT_PATTERN = new RegExp(
  String.raw`hit\s+your\s+(?:[\w-]+\s+){0,2}limit|${HARD_LIMIT_WINDOW}\s+limit\s+(?:has\s+been\s+)?reached`,
  'iu',
)

export function isClaudeHardLimitError(message: string): boolean {
  return HARD_LIMIT_PATTERN.test(message)
}

/** Why limit recovery could not put a stopped chat on another account, for the log. */
function limitBlockWords(blocked: Extract<ClaudeLimitRecoveryResult, { kind: 'blocked' }>): string {
  if (blocked.detail) return blocked.detail
  if (blocked.reason === 'disabled') return 'automatic switching is off'
  if (blocked.reason === 'no-account') return 'no other account has room'
  if (blocked.reason === 'switch-failed') return 'the switch to another account failed'
  return 'the account manager is stopping'
}

type InputStream = {
  stream: AsyncGenerator<SDKUserMessage>
  push: (message: SDKUserMessage) => boolean
  release: () => void
}

function createInputStream(): InputStream {
  const pending: SDKUserMessage[] = []
  let released = false
  let wake: (() => void) | null = null
  const notify = () => {
    const resume = wake
    wake = null
    resume?.()
  }

  async function* stream(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (pending.length > 0) {
        const next = pending.shift()
        if (next) yield next
      }
      if (released) return
      await new Promise<void>((resolve) => { wake = resolve })
    }
  }

  return {
    stream: stream(),
    push(message) {
      if (released) return false
      pending.push(message)
      notify()
      return true
    },
    release() {
      released = true
      notify()
    },
  }
}

type SessionRunner = {
  sessionId: string
  /** File holding the current turn id for the cua relay, when Chrome goes through it. */
  cuaTurnFile: string | null
  /** Saved account active when this Claude process started; null if unknown. */
  accountNumber: number | null
  threadId: string
  cwd: string
  settingsKey: string
  query: Query
  input: InputStream
  activeTurn: LiveTurn | null
  pushedCommands: Map<string, SDKUserMessage>
  idleTimer: ReturnType<typeof setTimeout> | null
  interruptTimer: ReturnType<typeof setTimeout> | null
  totalUsage: ClaudeTokenUsage
  /** The context the latest reply filled. */
  lastUsage: ClaudeTokenUsage | null
  /** The window Claude Code reported for the chat's model; null until it does. */
  contextWindow: number | null
  /** The model writing the chat's replies, as the API names it. */
  model: string
  /** The chat's model choice this process runs, as CodexUI names it ("claude-default"). */
  chosenModel: string
  /** The reply model this process last saved for the chat; '' until its first reply. */
  savedReplyModel: string
  /** Live background work (shell commands, subagents) that outlives a turn. */
  backgroundTasks: ClaudeBackgroundTask[]
  /** When a ScheduleWakeup call resumes the chat; the process must outlive it. */
  wakeAtMs: number | null
  /** Messages that came while the chat condensed. */
  heldForCondense?: HeldMessage[]
  closed: boolean
}

export type ClaudeBackgroundTask = { id: string; type: string; description: string }

/** When a successful ScheduleWakeup call fires, or null when it ends the loop. */
function wakeupAtMs(input: Record<string, unknown>, now: number): number | null {
  if (input.stop === true || typeof input.delaySeconds !== 'number') return null
  // Claude Code clamps the delay to this range.
  return now + Math.min(3600, Math.max(60, input.delaySeconds)) * 1000
}

/** The non-ambient tasks of a `background_tasks_changed` message. */
function readBackgroundTasks(value: unknown): ClaudeBackgroundTask[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const task = asRecord(entry)
    const id = readString(task?.task_id)
    if (!task || !id || task.ambient === true) return []
    return [{ id, type: readString(task.task_type), description: readString(task.description) }]
  })
}

type UserContentBlock = Exclude<SDKUserMessage['message']['content'], string>[number]
type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

const IMAGE_TYPES: Record<string, ImageMediaType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

async function readImageBlock(url: string): Promise<UserContentBlock | null> {
  const dataUrl = url.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/u)
  if (dataUrl) {
    return { type: 'image', source: { type: 'base64', media_type: dataUrl[1] as ImageMediaType, data: dataUrl[2] ?? '' } }
  }
  const path = url.startsWith('file://') ? decodeURIComponent(url.slice('file://'.length)) : url
  if (!path.startsWith('/')) return null
  const mediaType = IMAGE_TYPES[path.split('.').at(-1)?.toLowerCase() ?? '']
  if (!mediaType) return null
  try {
    const data = await readFile(path)
    return { type: 'image', source: { type: 'base64', media_type: mediaType, data: data.toString('base64') } }
  } catch {
    return null
  }
}

/** Composer input in Codex shape, as one Claude user message. */
async function buildUserMessage(input: unknown, sessionId: string): Promise<SDKUserMessage | null> {
  const blocks = Array.isArray(input) ? input : []
  const texts: string[] = []
  const images: UserContentBlock[] = []
  const commands: string[] = []
  for (const block of blocks) {
    const record = asRecord(block)
    if (!record) continue
    if (record.type === 'text' && readString(record.text)) texts.push(readString(record.text))
    else if (record.type === 'image' || record.type === 'localImage') {
      const image = await readImageBlock(readString(record.url) || readString(record.path))
      if (image) images.push(image)
    } else if (record.type === 'skill') {
      const path = readString(record.path)
      const name = path.startsWith(SKILL_PATH_PREFIX) ? path.slice(SKILL_PATH_PREFIX.length) : readString(record.name)
      if (name && !commands.includes(name)) commands.push(name.replace(/^\//u, ''))
    }
  }
  let text = texts.join('\n')
    .replace(/my request for codex/giu, 'My request for Claude')
    .replace(/from an earlier Codex response/giu, 'from an earlier response')
  if (commands.length > 0 && !text.trimStart().startsWith('/')) {
    // A selected skill runs the way the CLI runs it: as the leading slash command.
    const [first, ...rest] = commands
    const extra = rest.length > 0 ? `\n\nAlso use these skills: ${rest.map((name) => `/${name}`).join(', ')}` : ''
    text = `/${first ?? ''} ${text}${extra}`.trim()
  }
  const content: UserContentBlock[] = []
  if (text.trim()) content.push({ type: 'text', text })
  content.push(...images)
  if (content.length === 0) return null
  return {
    type: 'user',
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { role: 'user', content },
  }
}

function turnError(message: string) {
  return { message, codexErrorInfo: null, additionalDetails: null }
}

function toCodexUsage(usage: ClaudeTokenUsage): Record<string, number> {
  return { ...usage }
}

/**
 * The window to measure a chat's context against: the one Claude Code
 * reported for its model, else 200K, or 1M once the chat outgrows 200K.
 */
function contextWindowFor(reported: number | null | undefined, usage: ClaudeTokenUsage): number {
  if (reported) return reported
  return usage.inputTokens > DEFAULT_CONTEXT_WINDOW ? LARGE_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW
}

/**
 * The context window of the model writing the chat's replies. A result also
 * lists helper models, such as the Haiku model that names chats, often first.
 */
function chatModelContextWindow(modelUsage: Record<string, ModelUsage>, model: string): number | null {
  const entries = Object.entries(modelUsage)
  const chat = entries.find(([name, usage]) => name === model || usage.canonicalModel === model)
  const windows = (chat ? [chat[1]] : entries.map(([, usage]) => usage))
    .map((usage) => usage.contextWindow)
    .filter((window) => typeof window === 'number' && window > 0)
  return windows.length > 0 ? Math.max(...windows) : null
}

/** The user's answers, or why the question ended without them. */
type QuestionOutcome =
  | { kind: 'answered'; answers: Record<string, string> }
  /** Stop, an error reply, or the end of the turn. */
  | { kind: 'dismissed' }
  /** Nobody answered within QUESTION_ANSWER_WAIT_MS. */
  | { kind: 'away' }

type QuestionRequest = {
  pending: ClaudePendingServerRequest
  questions: Array<{ id: string; text: string }>
  resolve: (outcome: QuestionOutcome) => void
}

type PermissionRequest = {
  pending: ClaudePendingServerRequest
  resolve: (accepted: boolean) => void
}

// ── Backend ─────────────────────────────────────────────────────────────

/** A CodexUI capability offered to Claude chats as an in-process MCP tool. */
export type ClaudeHostTool = {
  name: string
  description: string
  /**
   * For a description that follows a setting: read at the start of each reply, in place of
   * `description`, which stands in when it fails. A change restarts the chat's Claude Code process,
   * so the next reply gets it.
   */
  describe?: () => Promise<string>
  /**
   * For a tool only some chats get, such as Everything's channels tool: whether this chat gets it,
   * read at the start of each reply with the descriptions, so a change restarts the chat's Claude
   * Code process. Left out, every chat gets it.
   */
  availableIn?: (threadId: string) => Promise<boolean>
  /** A zod raw shape describing the tool input. */
  shape: Record<string, unknown>
  handler: (
    context: { threadId: string; turnId: string; model: string },
    args: Record<string, unknown>,
  ) => Promise<string>
}

export type ClaudeBackendOptions = {
  /** Spawn Claude Code through a login-session host listening here. */
  hostSocketPath?: string
  tools?: ClaudeHostTool[]
  /**
   * Instructions one chat gets beyond what every chat gets, such as a channel's, as its system
   * prompt; null for none. Read at the start of each reply: a change restarts the chat's Claude
   * Code process, so the next reply follows it.
   */
  chatInstructions?: (threadId: string) => Promise<string | null>
  accountSwitcherPath?: string | null
  claudeConfigDir?: string
}

export class ClaudeBackend {
  private sdkPromise: Promise<SdkModule> | null = null
  private readonly listeners = new Set<NotificationListener>()
  private readonly runners = new Map<string, SessionRunner>()
  /** Chats whose limit continuation gave up; the user is offered a Continue button. */
  private readonly limitContinuationNeeded = new Set<string>()
  private disposed = false
  private limitContinuationWaitMs = LIMIT_CONTINUATION_WAIT_MS
  private readonly store: ClaudeThreadStore
  private readonly hostSocketPath: string
  private readonly tools: ClaudeHostTool[]
  private readonly chatInstructions: ((threadId: string) => Promise<string | null>) | null
  private readonly claudeConfigDirectory: string
  readonly accounts: ClaudeAccountSwitcher
  private readonly metadataQueries = new Set<Query>()
  private accountGeneration = 0
  private changingAccount = false
  private runtimeCache: { at: number; value: ClaudeRuntimeState } | null = null
  private runtimePending: Promise<ClaudeRuntimeState> | null = null
  private usageCache: { at: number; value: ClaudeUsage } | null = null
  private usagePending: Promise<ClaudeUsage | null> | null = null
  private usageNextReadAt = 0
  private usageFailures = 0
  private listCache: { at: number; key: string; value: Promise<SDKSessionInfo[]> } | null = null
  private readonly commandsCache = new Map<string, { at: number; value: Promise<SlashCommand[]> }>()
  private readonly transcriptPaths = new Map<string, string>()
  private readonly transcriptCache = new Map<string, ParsedTranscript>()
  private readonly questions = new Map<number, QuestionRequest>()
  private readonly permissions = new Map<number, PermissionRequest>()
  private readonly computerUseAllowedThreads = new Set<string>()
  /** Each Chrome-capable runner's current turn id, read by the cua relay. */
  private readonly cuaTurnDirectory: string
  /** Writes per turn file, in order, so a quick next turn never lands before the previous end. */
  private readonly cuaTurnWrites = new Map<string, Promise<void>>()
  /** Best-known chat names, for notification titles. */
  private readonly sessionTitles = new Map<string, string>()
  private readonly humanSessions = new Map<string, { human: boolean; lastModified: number }>()
  /** Each transcript's last activity, by path, for the file version it was read from. */
  private readonly lastActivity = new Map<string, { lastModified: number; size: number | undefined; at: number | null }>()
  /** When CodexUI last saw its own Claude process write each session. */
  private readonly ownActivityMs = new Map<string, number>()
  private claudeSessionStates = new Map<string, ClaudeSessionState>()
  private claudeSessionScan: Promise<ClaudeSessionRegistryScan> | null = null
  private claudeSessionStatesInitialized = false
  private claudeSessionTimer: ReturnType<typeof setInterval> | null = null
  private limitWaitTimer: ReturnType<typeof setInterval> | null = null
  private limitWaitCheck: Promise<void> | null = null
  private nextRequestId = SERVER_REQUEST_ID_BASE
  private login: ClaudeLogin | null = null

  constructor(storeFilePath: string, options: ClaudeBackendOptions = {}) {
    this.store = new ClaudeThreadStore(storeFilePath)
    this.cuaTurnDirectory = join(dirname(storeFilePath), 'codexui-cua-turns')
    this.hostSocketPath = options.hostSocketPath?.trim() ?? ''
    this.tools = options.tools ?? []
    this.chatInstructions = options.chatInstructions ?? null
    this.claudeConfigDirectory = options.claudeConfigDir?.trim() || claudeConfigDir()
    this.accounts = new ClaudeAccountSwitcher({
      stateFilePath: join(dirname(storeFilePath), 'codexui-claude-accounts.json'),
      executable: options.accountSwitcherPath === undefined ? resolveCSwapExecutable() : options.accountSwitcherPath,
      run: (command, args) => this.runAccountCommand(command, args),
      isBusy: () => this.isClaudeBusy(),
      isAuthenticating: () => Boolean(this.login) || this.changingAccount,
      prepareSwitch: (options) => this.prepareAccountChange(options),
      accountChanged: () => this.accountChanged(),
      signInExpiry: {
        filePath: join(dirname(storeFilePath), 'codexui-claude-sign-in-alerts.json'),
        notify: (accounts) => {
          const params: ClaudeSignInExpired = { accounts: accounts.map(({ email, active }) => ({ email, active })) }
          this.emit(CLAUDE_SIGN_IN_EXPIRED_METHOD, params)
        },
      },
    })
    this.accounts.start()
    void this.refreshClaudeSessionStates()
    this.claudeSessionTimer = setInterval(() => { void this.refreshClaudeSessionStates() }, CLAUDE_SESSION_POLL_MS)
    this.claudeSessionTimer.unref?.()
    this.limitWaitTimer = setInterval(() => { void this.continueChatsWaitingForUsage() }, LIMIT_WAIT_POLL_MS)
    this.limitWaitTimer.unref?.()
  }

  private sdk(): Promise<SdkModule> {
    this.sdkPromise ??= import('@anthropic-ai/claude-agent-sdk')
    return this.sdkPromise
  }

  // ── Processes ──

  private spawnChild(command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; signal?: AbortSignal }): SpawnedChild {
    if (this.hostSocketPath) {
      return spawnThroughHost(this.hostSocketPath, {
        command,
        args,
        cwd: options.cwd,
        env: options.env as Record<string, string | undefined>,
      }, options.signal)
    }
    return spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }

  private async hostIsDown(): Promise<boolean> {
    return Boolean(this.hostSocketPath) && !(await isClaudeHostReachable(this.hostSocketPath))
  }

  private baseOptions(cwd?: string): Options {
    const options: Options = {
      cwd: cwd || homedir(),
      env: getCodexUiChildEnv(),
      settingSources: ['user', 'project', 'local'],
      ...(process.env.CODEXUI_CLAUDE_PATH ? { pathToClaudeCodeExecutable: process.env.CODEXUI_CLAUDE_PATH } : {}),
    }
    if (this.hostSocketPath) {
      options.spawnClaudeCodeProcess = (spawnOptions: SpawnOptions): SpawnedProcess =>
        spawnThroughHost(this.hostSocketPath, {
          command: spawnOptions.command,
          args: spawnOptions.args,
          cwd: spawnOptions.cwd,
          env: spawnOptions.env,
        }, spawnOptions.signal) as unknown as SpawnedProcess
    }
    return options
  }

  private async runClaudeCommand(args: string[]): Promise<void> {
    const child = this.spawnChild(resolveClaudeExecutable(), args, { env: getCodexUiChildEnv() })
    child.stdin.end()
    await new Promise<void>((resolve, reject) => {
      let errorText = ''
      child.stderr.on('data', (chunk: Buffer) => { errorText += chunk.toString() })
      child.once('error', reject)
      child.once('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(errorText.trim() || `Claude command exited with code ${String(code)}`))
      })
    })
  }

  private async runAccountCommand(command: string, args: string[]): Promise<CSwapResult> {
    const child = this.spawnChild(command, args, { env: getCodexUiChildEnv() })
    return new Promise((resolve, reject) => {
      let stdout = ''
      let settled = false
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        finish(new Error('Claude account management timed out. Try refreshing accounts.'))
      }, 90_000)
      timer.unref?.()
      const finish = (error?: Error, code: number | null = null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve({ code, stdout })
      }
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
        if (stdout.length > 1024 * 1024) {
          child.kill('SIGTERM')
          finish(new Error('Claude account response was too large.'))
        }
      })
      // Never return or log raw CLI errors: account tools handle credentials.
      child.stderr.on('data', () => undefined)
      child.once('error', (error) => finish(new Error(error.message === CLAUDE_HOST_DOWN_MESSAGE ? error.message : 'Could not start claude-swap in the Claude host.')))
      child.once('close', (code) => finish(undefined, code))
      child.stdin.on('error', () => undefined)
      child.stdin.end(args[0] === 'remove' ? 'y\n' : '')
    })
  }

  private async prepareAccountChange(options: { keepBusy?: boolean } = {}): Promise<void> {
    if (!options.keepBusy && await this.isClaudeBusy()) {
      throw new Error('Wait for Claude replies to finish before changing accounts.')
    }
    this.changingAccount = true
    this.accountGeneration += 1
    for (const query of this.metadataQueries) query.close()
    this.metadataQueries.clear()
    for (const runner of [...this.runners.values()]) {
      // A kept runner finishes on the login it started with; its next limit
      // error is attributed to that account, then recovered in a fresh process.
      if (options.keepBusy && runnerIsBusy(runner)) continue
      this.closeRunner(runner.sessionId, { expected: runner })
      runner.query.close()
    }
    if (this.runtimePending) await this.runtimePending.catch(() => undefined)
    this.runtimeCache = null
    this.usageCache = null
    this.commandsCache.clear()
  }

  private accountChanged(): void {
    this.accountGeneration += 1
    this.runtimeCache = null
    this.usageCache = null
    this.commandsCache.clear()
    this.changingAccount = false
    this.emit('account/updated', { provider: 'claude' })
  }

  // ── Runtime metadata ──

  private async readRuntime(force = false): Promise<ClaudeRuntimeState> {
    if (this.changingAccount || this.login) throw new Error('Claude account sign-in or switching is in progress.')
    const generation = this.accountGeneration
    const cached = this.runtimeCache
    if (!force && cached && Date.now() - cached.at < RUNTIME_CACHE_MS) return cached.value
    if (!force && cached?.value.connected) {
      // Serve the known catalog now and refresh it in the background, so a
      // turn after a quiet spell does not wait for a metadata process.
      if (!this.runtimePending) void this.readRuntime(true).catch(() => undefined)
      return cached.value
    }
    if (this.runtimePending) return this.runtimePending
    const pending = (async () => {
      const { query } = await this.sdk()
      if (generation !== this.accountGeneration || this.changingAccount || this.login) throw new Error('Claude account changed. Refresh accounts.')
      const runtimeQuery = query({ prompt: emptyInput(), options: this.baseOptions() })
      this.metadataQueries.add(runtimeQuery)
      try {
        const [models, account] = await Promise.race([
          Promise.all([runtimeQuery.supportedModels(), runtimeQuery.accountInfo()]),
          rejectAfter(45_000, 'Claude Code did not respond.'),
        ])
        const value = { account, connected: isClaudeConnected(account), models }
        if (generation !== this.accountGeneration) throw new Error('Claude account changed. Refresh to read the new account.')
        this.runtimeCache = { at: Date.now(), value }
        return value
      } finally {
        runtimeQuery.close()
        this.metadataQueries.delete(runtimeQuery)
      }
    })()
    this.runtimePending = pending
    try {
      return await pending
    } catch (error) {
      if (cached && generation === this.accountGeneration) return cached.value
      throw error
    } finally {
      if (this.runtimePending === pending) this.runtimePending = null
    }
  }

  async readProviderStatus(force = false): Promise<ClaudeProviderStatus> {
    if (await this.hostIsDown()) throw new Error(CLAUDE_HOST_DOWN_MESSAGE)
    const runtime = await this.readRuntime(force)
    return {
      id: 'claude',
      label: 'Claude',
      connected: runtime.connected,
      email: runtime.account.email ?? null,
      organization: runtime.account.organization ?? null,
      plan: runtime.account.subscriptionType ?? null,
      authMethod: runtime.account.tokenSource ?? runtime.account.apiKeySource ?? (
        runtime.connected && runtime.account.apiProvider === 'firstParty' ? 'claude.ai' : null
      ),
      apiProvider: runtime.account.apiProvider ?? null,
    }
  }

  async readUsage(_force = false): Promise<ClaudeUsage | null> {
    const generation = this.accountGeneration
    const runtime = await this.readRuntime()
    if (!runtime.connected || runtime.account.apiProvider !== 'firstParty') return null
    const pool = await this.accounts.snapshot()
    if (pool.installed) {
      // One collector for both the active plan card and all saved accounts.
      // Never stack the SDK's usage requests on top of cswap's requests.
      const active = pool.accounts.find((account) => account.active)
      return {
        plan: runtime.account.subscriptionType ?? null,
        limits: (active?.limits ?? []).map((limit) => ({ ...limit, key: limit.label === '5 hours' ? 'five_hour' : 'seven_day' })),
        ...(active?.usageIsStale || active?.usageRateLimited ? { notice: 'Showing cached Claude usage while usage checks recover.' }
          : !active ? { notice: 'Save current login to see Claude usage.' } : {}),
      }
    }
    if (this.usagePending) return this.usagePending
    if (Date.now() < this.usageNextReadAt) return this.usageCache?.value ?? { plan: runtime.account.subscriptionType ?? null, limits: [], notice: 'Claude usage checks are cooling down. Try again later.' }
    this.usageNextReadAt = Date.now() + CLAUDE_SDK_USAGE_POLL_MS
    const pending = this.readSdkUsage(runtime, generation)
    this.usagePending = pending
    try { return await pending } finally { if (this.usagePending === pending) this.usagePending = null }
  }

  private async readSdkUsage(runtime: ClaudeRuntimeState, generation: number): Promise<ClaudeUsage | null> {
    const { query } = await this.sdk()
    if (generation !== this.accountGeneration || this.changingAccount || this.login) return null
    const usageQuery = query({ prompt: emptyInput(), options: this.baseOptions() })
    this.metadataQueries.add(usageQuery)
    try {
      const response = await Promise.race([
        usageQuery.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        rejectAfter(45_000, 'Claude usage did not respond.'),
      ])
      const value = normalizeClaudeUsage(response, runtime.account.subscriptionType ?? null)
      if (generation !== this.accountGeneration) return null
      this.usageCache = { at: Date.now(), value }
      this.usageFailures = 0
      return value
    } catch (error) {
      if (generation !== this.accountGeneration) return null
      this.usageFailures += 1
      const detail = asRecord(error)
      const limited = detail?.status === 429 || /429|rate.?limit/iu.test(error instanceof Error ? error.message : '')
      const headers = detail?.headers
      const retryAfter = headers instanceof Headers ? headers.get('retry-after') : readString(asRecord(headers)?.['retry-after'])
      const serverDelay = retryAfter && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter || '') - Date.now()) || 0
      const delay = Math.max(serverDelay, limited ? 60 * 60_000 : Math.min(60 * 60_000, CLAUDE_SDK_USAGE_POLL_MS * 2 ** Math.min(this.usageFailures - 1, 3)))
      this.usageNextReadAt = Date.now() + delay
      const notice = limited ? 'Claude usage checks hit a 429. Showing cached usage; checks will resume after the cooldown.' : 'Claude usage refresh failed. Showing cached usage until the next check.'
      if (this.usageCache) {
        this.usageCache = { ...this.usageCache, value: { ...this.usageCache.value, notice } }
        return this.usageCache.value
      }
      return {
        plan: runtime.account.subscriptionType ?? null,
        limits: [],
        notice: limited ? 'Claude usage checks hit a 429. Checks are paused; Claude chats still work.' : 'Claude usage is temporarily unavailable. Checks will retry after the cooldown.',
      }
    } finally {
      usageQuery.close()
      this.metadataQueries.delete(usageQuery)
    }
  }

  async listModels(): Promise<Record<string, unknown>[]> {
    const runtime = await this.readRuntime()
    return runtime.connected ? runtime.models.map(runtimeModel) : []
  }

  /** Claude Code's skills and slash commands for a folder, as composer skills. */
  async listSkills(cwd: string): Promise<Record<string, unknown>> {
    if (this.changingAccount || this.login) throw new Error('Finish Claude sign-in or switching before loading skills.')
    const generation = this.accountGeneration
    const key = cwd || homedir()
    const cached = this.commandsCache.get(key)
    let pending = cached && Date.now() - cached.at < COMMANDS_CACHE_MS ? cached.value : null
    if (!pending) {
      pending = (async () => {
        const { query } = await this.sdk()
        if (generation !== this.accountGeneration || this.changingAccount || this.login) throw new Error('Claude account changed. Refresh skills.')
        const commandsQuery = query({ prompt: emptyInput(), options: this.baseOptions(existsSync(key) ? key : undefined) })
        this.metadataQueries.add(commandsQuery)
        try {
          const commands = await Promise.race([commandsQuery.supportedCommands(), rejectAfter(45_000, 'Claude Code did not list its commands.')])
          if (generation !== this.accountGeneration) throw new Error('Claude account changed. Refresh skills.')
          return commands
        } finally {
          commandsQuery.close()
          this.metadataQueries.delete(commandsQuery)
        }
      })()
      this.commandsCache.set(key, { at: Date.now(), value: pending })
      pending.catch(() => this.commandsCache.delete(key))
    }
    const commands = await pending
    return {
      data: [{
        cwd: key,
        skills: commands.map((command) => ({
          name: command.name,
          description: command.description || command.argumentHint || '',
          shortDescription: command.description || '',
          path: `${SKILL_PATH_PREFIX}${command.name}`,
          scope: 'user',
          enabled: true,
        })),
        errors: [],
      }],
    }
  }

  // ── Sign-in ──

  async startLogin(): Promise<{ loginId: string; authUrl: string }> {
    return this.accounts.exclusive(() => this.startLoginUnlocked())
  }

  private async startLoginUnlocked(): Promise<{ loginId: string; authUrl: string }> {
    this.cancelLogin()
    if ([...this.runners.values()].some((runner) => runner.activeTurn || runner.pushedCommands.size > 0)) {
      throw new Error('Wait for Claude replies to finish before adding an account.')
    }
    const pool = await this.accounts.snapshot()
    if (pool.installed && (await this.readProviderStatus().catch(() => null))?.connected) await this.accounts.saveCurrent()
    try { await this.prepareAccountChange() } finally { this.changingAccount = false }
    const child = this.spawnChild(resolveClaudeExecutable(), ['auth', 'login', '--claudeai'], {
      env: {
        ...getCodexUiChildEnv(),
        ...(process.platform === 'win32' ? {} : { BROWSER: '/usr/bin/false' }),
      },
    })
    let output = ''
    let resolveUrl: ((url: string) => void) | null = null
    let rejectUrl: ((error: Error) => void) | null = null
    const authUrlPromise = new Promise<string>((resolve, reject) => {
      resolveUrl = resolve
      rejectUrl = reject
    })
    const appendOutput = (chunk: Buffer): void => {
      output = `${output}${chunk.toString()}`.slice(-32_768)
      const match = output.match(/https:\/\/(?:claude\.com|claude\.ai)\/[^\s\u001b\u0007]+/u)
      if (match && resolveUrl) {
        resolveUrl(match[0])
        resolveUrl = null
        rejectUrl = null
      }
    }
    child.stdout.on('data', appendOutput)
    child.stderr.on('data', appendOutput)
    const completion = new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code) => {
        if (rejectUrl) {
          rejectUrl(new Error('Claude CLI ended before returning a login URL.'))
          resolveUrl = null
          rejectUrl = null
        }
        if (code === 0) resolve()
        else reject(new Error('Claude CLI rejected the sign-in.'))
      })
    })
    void completion.catch(() => undefined)
    try {
      const authUrl = await Promise.race([
        authUrlPromise,
        rejectAfter(15_000, 'Claude did not return a login URL.'),
      ])
      const id = randomUUID()
      const timer = setTimeout(() => {
        if (this.login?.id === id) this.cancelLogin()
      }, 10 * 60_000)
      timer.unref?.()
      this.login = { id, child, completion, timer }
      return { loginId: id, authUrl }
    } catch (error) {
      child.kill('SIGTERM')
      throw error
    }
  }

  async completeLogin(loginId: string, pastedCode: string): Promise<ClaudeProviderStatus> {
    return this.accounts.exclusive(() => this.completeLoginUnlocked(loginId, pastedCode))
  }

  private async completeLoginUnlocked(loginId: string, pastedCode: string): Promise<ClaudeProviderStatus> {
    const login = this.login
    if (!login || login.id !== loginId) throw new Error('This Claude login has expired. Start again.')
    const authorizationCode = pastedCode.trim()
    if (!authorizationCode) throw new Error('Paste the authorization code from Claude.')
    await this.accounts.drainReads()
    try {
      login.child.stdin.end(`${authorizationCode}\n`)
      await Promise.race([
        login.completion,
        rejectAfter(60_000, 'Claude sign-in timed out.'),
      ])
    } catch {
      throw new Error('Claude could not complete sign-in. Start again and paste the new authorization code.')
    } finally {
      this.cancelLogin()
    }
    this.accountChanged()
    const status = await this.readProviderStatus(true)
    if (!status.connected) throw new Error('Claude sign-in completed, but the saved account could not be read.')
    try { await this.accounts.saveCurrent() } catch {
      status.notice = 'Signed in, but this account was not saved for switching. Choose Save current login and try again.'
    }
    return status
  }

  cancelLogin(): void {
    if (!this.login) return
    clearTimeout(this.login.timer)
    if (!this.login.child.killed && this.login.child.exitCode === null) this.login.child.kill('SIGTERM')
    this.login = null
  }

  async logout(): Promise<void> {
    // Disable rotation before logging out so it cannot silently sign back in.
    const pool = await this.accounts.snapshot()
    await this.accounts.configure(false, pool.threshold)
    await this.accounts.exclusive(async () => {
      this.cancelLogin()
      try {
        await this.prepareAccountChange()
        await this.runClaudeCommand(['auth', 'logout'])
      } finally { this.accountChanged() }
    })
  }

  // ── Notifications ──

  onNotification(listener: NotificationListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(method: string, params: unknown): void {
    for (const listener of this.listeners) {
      try {
        listener({ method, params })
      } catch (error) {
        console.warn('[claude-backend] Notification listener failed:', error instanceof Error ? error.message : error)
      }
    }
  }

  // ── Sessions and transcripts ──

  private async listAllSessions(): Promise<SDKSessionInfo[]> {
    const store = await this.store.read()
    const key = String(Object.keys(store.threads).length)
    if (this.listCache && this.listCache.key === key && Date.now() - this.listCache.at < LIST_CACHE_MS) {
      return this.listCache.value
    }
    const value = (async () => {
      const { listSessions } = await this.sdk()
      // Match the CLI's own /resume list: interactive sessions, plus the
      // programmatic sessions this app started. Other tools' headless runs stay out.
      const [interactive, everything] = await Promise.all([
        listSessions({ includeProgrammatic: false }),
        listSessions({ includeProgrammatic: true }),
      ])
      const byId = new Map(interactive.map((info) => [info.sessionId, info]))
      for (const info of everything) {
        if (byId.has(info.sessionId)) continue
        // Remote Control and phone chats are recorded like headless runs;
        // what sets them apart is that a person typed the prompts.
        if (store.threads[info.sessionId] || await this.hasHumanPrompt(info)) byId.set(info.sessionId, info)
      }
      // A Remote Control terminal writes a session before anyone chats in it;
      // sessions without a prompt have nothing to show. The SDK reads only the start of a
      // file, so it also finds no prompt when pictures make the first message too long for
      // that; a chat started here stays listed without one.
      return [...byId.values()]
        .filter((info) => Boolean(info.firstPrompt?.trim() || store.threads[info.sessionId]))
        .sort((a, b) => b.lastModified - a.lastModified)
    })()
    this.listCache = { at: Date.now(), key, value }
    value.catch(() => { if (this.listCache?.value === value) this.listCache = null })
    return value
  }

  /** Whether a person typed in this session, as opposed to a script or tool. */
  private async hasHumanPrompt(info: SDKSessionInfo): Promise<boolean> {
    const known = this.humanSessions.get(info.sessionId)
    if (known && (known.human || known.lastModified === info.lastModified)) return known.human
    const path = await this.findTranscriptPath(info.sessionId, info.cwd ?? '')
    if (!path) return false
    const handle = await open(path, 'r').catch(() => null)
    if (!handle) return false
    try {
      const buffer = Buffer.alloc(HUMAN_PROMPT_SCAN_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const head = buffer.subarray(0, bytesRead).toString('utf8')
      const human = head.includes('"turnOrigin":"human"') || head.includes('"origin":{"kind":"human"}')
      this.humanSessions.set(info.sessionId, { human, lastModified: info.lastModified })
      return human
    } finally {
      await handle.close()
    }
  }

  private invalidateList(): void {
    this.listCache = null
  }

  private async refreshClaudeSessionStates(): Promise<ClaudeSessionRegistryScan> {
    if (this.claudeSessionScan) return this.claudeSessionScan
    const previous = this.claudeSessionStates
    const hadPrevious = this.claudeSessionStatesInitialized
    const pending = scanClaudeSessionRegistry(this.claudeConfigDirectory).then((scan) => {
      this.claudeSessionStates = scan.states
      this.claudeSessionStatesInitialized = true
      if (hadPrevious) {
        const sessionIds = new Set([...previous.keys(), ...scan.states.keys()])
        for (const sessionId of sessionIds) {
          const wasActive = isClaudeSessionActive(previous.get(sessionId))
          const active = isClaudeSessionActive(scan.states.get(sessionId))
          if (wasActive === active) continue
          this.invalidateList()
          this.emit('thread/status/changed', {
            threadId: toThreadId(sessionId),
            status: { type: active ? 'active' : 'idle' },
          })
          if (!active) void this.accounts.tick()
        }
      }
      return scan
    })
    this.claudeSessionScan = pending
    try {
      return await pending
    } finally {
      if (this.claudeSessionScan === pending) this.claudeSessionScan = null
    }
  }

  private async isClaudeBusy(): Promise<boolean> {
    if (this.login || [...this.runners.values()].some(runnerIsBusy)) return true
    const scan = await this.refreshClaudeSessionStates()
    return scan.uncertain || [...scan.states.values()].some(isClaudeSessionActive)
  }

  private sessionIsActive(sessionId: string): boolean {
    return Boolean(this.liveTurnFor(sessionId)) || isClaudeSessionActive(this.claudeSessionStates.get(sessionId))
  }

  /** Claude Code stores each chat as `<config>/projects/<encoded cwd>/<session id>.jsonl`. */
  private async findTranscriptPath(sessionId: string, cwdHint = ''): Promise<string | null> {
    const cached = this.transcriptPaths.get(sessionId)
    if (cached && existsSync(cached)) return cached
    const projectsDir = join(this.claudeConfigDirectory, 'projects')
    if (cwdHint) {
      const direct = join(projectsDir, projectDirName(cwdHint), `${sessionId}.jsonl`)
      if (existsSync(direct)) {
        this.transcriptPaths.set(sessionId, direct)
        return direct
      }
    }
    const dirs = await readdir(projectsDir).catch(() => [] as string[])
    for (const dir of dirs) {
      const candidate = join(projectsDir, dir, `${sessionId}.jsonl`)
      if (existsSync(candidate)) {
        this.transcriptPaths.set(sessionId, candidate)
        return candidate
      }
    }
    return null
  }

  private async readTranscript(sessionId: string, cwdHint = ''): Promise<ParsedTranscript | null> {
    const path = await this.findTranscriptPath(sessionId, cwdHint)
    if (!path) return null
    const info = await stat(path).catch(() => null)
    if (!info) return null
    const cached = this.transcriptCache.get(path)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      this.transcriptCache.delete(path)
      this.transcriptCache.set(path, cached)
      return cached
    }
    // Transcripts only grow: while Claude replies, parse just the new lines.
    const appended = cached && info.size >= cached.consumed
      ? await readTranscriptRange(path, cached.consumed, info.size)
      : null
    const delta = appended ?? await readTranscriptRange(path, 0, info.size)
    if (!delta) return cached ?? null
    const entries = appended && cached ? [...cached.entries, ...delta.entries] : delta.entries
    const consumed = (appended && cached ? cached.consumed : 0) + delta.bytes
    const { title, firstPrompt, createdAtMs } = readTitle(entries)
    const parsed: ParsedTranscript = {
      mtimeMs: info.mtimeMs,
      size: info.size,
      consumed,
      entries,
      chain: resolveMainChain(entries),
      title,
      firstPrompt,
      createdAtMs,
      // From the whole chat: whether a reply said nothing is known only once it ends, maybe in a later read.
      lastEntryMs: latestEntryMs(entries),
    }
    this.transcriptCache.delete(path)
    this.transcriptCache.set(path, parsed)
    // Keep recently read chats by source size, not count: one long session
    // can be tens of megabytes.
    let cachedBytes = 0
    for (const [cachedPath, cachedTranscript] of [...this.transcriptCache].reverse()) {
      cachedBytes += cachedTranscript.size
      if (cachedBytes > TRANSCRIPT_CACHE_BYTES && cachedPath !== path) this.transcriptCache.delete(cachedPath)
    }
    return parsed
  }

  /** A chat's transcript, and the entry its conversation ends at once rolled back; null without one. */
  async locateTranscript(threadId: string): Promise<{ path: string; endUuid: string | null } | null> {
    const sessionId = toSessionId(threadId)
    const stored = await this.store.get(sessionId)
    const path = await this.findTranscriptPath(sessionId, stored?.cwd ?? '')
    return path ? { path, endUuid: stored?.rewindAt ?? null } : null
  }

  private liveTurnFor(sessionId: string): LiveTurn | null {
    return this.runners.get(sessionId)?.activeTurn ?? null
  }

  private threadPayload(
    sessionId: string,
    meta: { name: string; preview: string; cwd: string; createdAtMs: number | null; updatedAtMs: number | null },
    turns: unknown[] = [],
  ): Record<string, unknown> {
    return {
      id: toThreadId(sessionId),
      preview: meta.preview || meta.name,
      name: meta.name || null,
      modelProvider: MODEL_PROVIDER,
      createdAt: toSeconds(meta.createdAtMs ?? meta.updatedAtMs),
      updatedAt: toSeconds(meta.updatedAtMs ?? meta.createdAtMs),
      path: null,
      cwd: meta.cwd,
      cliVersion: 'claude-code',
      source: 'cli',
      gitInfo: null,
      status: { type: this.sessionIsActive(sessionId) ? 'active' : 'idle' },
      backgroundTasks: this.runners.get(sessionId)?.backgroundTasks ?? [],
      needsLimitContinuation: this.limitContinuationNeeded.has(sessionId),
      turns,
    }
  }

  private async threadFromInfo(info: SDKSessionInfo): Promise<Record<string, unknown>> {
    const stored = await this.store.get(info.sessionId)
    const name = info.customTitle || info.summary || ''
    if (name) this.sessionTitles.set(info.sessionId, name)
    return this.threadPayload(info.sessionId, {
      name,
      preview: info.firstPrompt || name,
      cwd: info.cwd || stored?.cwd || '',
      createdAtMs: info.createdAt ?? stored?.createdAtMs ?? null,
      updatedAtMs: await this.lastActivityMs(info),
    })
  }

  /** The chat's last activity (see `latestEntryMs`), read again only when its file changes. */
  private async lastActivityMs(info: SDKSessionInfo): Promise<number> {
    const path = await this.findTranscriptPath(info.sessionId, info.cwd ?? '')
    if (!path) return info.lastModified
    const known = this.lastActivity.get(path)
    if (known && known.lastModified === info.lastModified && known.size === info.fileSize) return known.at ?? info.lastModified
    const at = await readLatestEntryMs(path)
    this.lastActivity.set(path, { lastModified: info.lastModified, size: info.fileSize, at })
    return at ?? info.lastModified
  }

  async listThreads(params: unknown): Promise<Record<string, unknown>[]> {
    const request = asRecord(params)
    const limit = typeof request?.limit === 'number' ? request.limit : 100
    const wantArchived = request?.archived === true
    const [sessions, store] = await Promise.all([this.listAllSessions(), this.store.read(), this.refreshClaudeSessionStates()])
    const threads: Record<string, unknown>[] = []
    const seen = new Set<string>()
    for (const info of sessions) {
      if ((store.threads[info.sessionId]?.archived === true) !== wantArchived) continue
      seen.add(info.sessionId)
      threads.push(await this.threadFromInfo(info))
      if (threads.length >= limit) break
    }
    // A chat started here has no transcript until Claude writes its first entry.
    for (const [sessionId, stored] of Object.entries(store.threads)) {
      if (seen.has(sessionId) || stored.archived === true || wantArchived || !this.liveTurnFor(sessionId)) continue
      threads.push(this.threadPayload(sessionId, {
        name: '', preview: '', cwd: stored.cwd, createdAtMs: stored.createdAtMs, updatedAtMs: Date.now(),
      }))
    }
    return threads
  }

  async searchThreads(params: unknown): Promise<Array<{ thread: Record<string, unknown>; snippet: string }>> {
    const request = asRecord(params)
    const term = readString(request?.searchTerm).trim().toLowerCase()
    const limit = typeof request?.limit === 'number' ? request.limit : 50
    if (!term) return []
    const [sessions, store] = await Promise.all([this.listAllSessions(), this.store.read(), this.refreshClaudeSessionStates()])
    const results: Array<{ thread: Record<string, unknown>; snippet: string }> = []
    for (const info of sessions.slice(0, SEARCH_FILE_LIMIT)) {
      if (store.threads[info.sessionId]?.archived === true) continue
      const title = `${info.customTitle ?? ''} ${info.summary} ${info.firstPrompt ?? ''}`
      let snippet = title.toLowerCase().includes(term) ? (info.firstPrompt || info.summary) : ''
      if (!snippet) snippet = await this.searchTranscriptText(info, term)
      if (!snippet) continue
      results.push({ thread: await this.threadFromInfo(info), snippet })
      if (results.length >= limit) break
    }
    return results
  }

  private async searchTranscriptText(info: SDKSessionInfo, term: string): Promise<string> {
    if ((info.fileSize ?? 0) > SEARCH_MAX_BYTES) return ''
    const path = await this.findTranscriptPath(info.sessionId, info.cwd ?? '')
    return path ? findTranscriptSnippet(path, term) : ''
  }

  // ── RPC ──

  async rpc(method: string, params: unknown): Promise<unknown> {
    const request = asRecord(params) ?? {}
    const threadId = readString(request.threadId)
    switch (method) {
      case 'thread/start':
        return this.startThread(request)
      case 'thread/read':
        return { thread: await this.readThread(threadId, request.includeTurns === true) }
      case 'thread/turns/list':
        return { data: asRecord(await this.readThread(threadId, true))?.turns ?? [], nextCursor: null }
      case 'thread/resume':
        return this.resumeThread(threadId)
      case 'turn/start':
      case 'turn/steer':
        return this.startTurn(request)
      case 'turn/interrupt':
        return this.interrupt(threadId)
      case 'thread/compact/start':
        return this.condense(threadId)
      case 'thread/backgroundTask/stop':
        return this.stopBackgroundTask(threadId, readString(request.taskId))
      case 'thread/name/set':
        return this.setName(threadId, readString(request.name))
      case 'thread/archive':
        await this.store.update(toSessionId(threadId), { archived: true })
        this.invalidateList()
        this.emit('thread/archived', { threadId })
        return {}
      case 'thread/unarchive':
        await this.store.update(toSessionId(threadId), { archived: false })
        this.invalidateList()
        this.emit('thread/unarchived', { threadId })
        return {}
      case 'thread/delete':
        return this.deleteThread(threadId)
      case 'thread/fork':
        return this.forkThread(request)
      case 'thread/rollback':
        return this.rollbackThread(threadId, typeof request.numTurns === 'number' ? request.numTurns : 0)
      case 'thread/unsubscribe':
        return {}
      case 'thread/goal/get':
        return { goal: await this.readGoal(threadId) }
      case 'thread/goal/set':
        return { goal: await this.setGoal(threadId, request) }
      case 'thread/goal/clear':
        return { cleared: await this.clearGoal(threadId) }
      default:
        throw new Error(`${method} is not available for Claude chats.`)
    }
  }

  private async executionSettings(requestedModel: unknown, requestedEffort: unknown): Promise<{
    model: string
    effort: EffortLevel | null
  }> {
    if (await this.hostIsDown()) throw new Error(CLAUDE_HOST_DOWN_MESSAGE)
    const runtime = await this.readRuntime()
    if (!runtime.connected) throw new Error('Claude is signed out. Sign in to Claude before starting a Claude turn.')
    const requestedModelId = isClaudeModelId(requestedModel) ? requestedModel : ''
    const requestedValue = requestedModelId ? toModelValue(requestedModelId) : 'default'
    const modelInfo = runtime.models.find((model) => model.value === requestedValue)
      ?? runtime.models.find((model) => model.value === 'default')
      ?? runtime.models[0]
    const model = modelInfo ? toModelId(modelInfo.value) : (requestedModelId || DEFAULT_MODEL_ID)
    const supportedEfforts = modelInfo?.supportedEffortLevels ?? EFFORT_LEVELS
    const effort = toEffort(requestedEffort)
    return {
      model,
      effort: effort && supportedEfforts.includes(effort) ? effort : (modelInfo ? defaultEffort(modelInfo) : effort),
    }
  }

  private async startThread(request: Record<string, unknown>): Promise<unknown> {
    const sessionId = randomUUID()
    const { model, effort } = await this.executionSettings(request.model, request.effort)
    const cwd = readString(request.cwd) || homedir()
    const stored = await this.store.update(sessionId, { cwd, model, effort, createdAtMs: Date.now() })
    this.invalidateList()
    const thread = this.threadPayload(sessionId, { name: '', preview: '', cwd, createdAtMs: stored.createdAtMs, updatedAtMs: stored.createdAtMs })
    this.emit('thread/started', { thread })
    return this.threadConfigResponse(thread, stored)
  }

  private threadConfigResponse(thread: Record<string, unknown>, stored: StoredThread | undefined) {
    return {
      thread,
      model: stored?.model ?? DEFAULT_MODEL_ID,
      modelProvider: MODEL_PROVIDER,
      cwd: thread.cwd,
      approvalPolicy: 'never',
      sandbox: { type: 'dangerFullAccess' },
      reasoningEffort: stored?.effort ?? null,
    }
  }

  private async readThread(threadId: string, includeTurns: boolean): Promise<Record<string, unknown>> {
    const sessionId = toSessionId(threadId)
    const [stored] = await Promise.all([this.store.get(sessionId), this.refreshClaudeSessionStates()])
    const transcript = await this.readTranscript(sessionId, stored?.cwd ?? '')
    if (!transcript && !stored) throw new Error(`Claude chat ${threadId} was not found.`)
    const live = this.liveTurnFor(sessionId)
    const chain = transcript
      ? (stored?.rewindAt ? truncateChain(transcript.chain, stored.rewindAt) : transcript.chain)
      : []
    let summary = buildTurnsFromChain(chain, stored?.cwd ?? '', { liveTurnId: live?.turnId ?? null })
    const externalTurnId = !live && isClaudeSessionActive(this.claudeSessionStates.get(sessionId))
      ? summary.turns.at(-1)?.id
      : null
    if (externalTurnId) summary = buildTurnsFromChain(chain, stored?.cwd ?? '', { liveTurnId: externalTurnId })
    if (transcript?.title) this.sessionTitles.set(sessionId, transcript.title)
    const meta = {
      name: transcript?.title || stored?.title || '',
      preview: transcript?.firstPrompt ?? '',
      cwd: summary.cwd || stored?.cwd || '',
      createdAtMs: transcript?.createdAtMs ?? stored?.createdAtMs ?? null,
      updatedAtMs: transcript?.lastEntryMs ?? transcript?.mtimeMs ?? stored?.createdAtMs ?? null,
    }
    if (!includeTurns) return this.threadPayload(sessionId, meta)
    const turns: ClaudeTurn[] = [...summary.turns]
    if (live && !turns.some((turn) => turn.id === live.turnId)) {
      // Claude has not written the new prompt yet; keep the turn visible as running, with the
      // message as sent, photos included, so the chat can match it to the copy it shows.
      const content = live.userMessage && !live.condense ? readUserContent(live.userMessage.message.content) : null
      turns.push({
        id: live.turnId,
        items: content?.text || content?.images.length ? [userMessageItem(live.turnId, content)] : [],
        status: 'inProgress',
        error: null,
        startedAtMs: live.startedAtMs,
        completedAtMs: null,
      })
    }
    // Codex turns carry their times in Unix seconds; Claude turns do the same.
    const seconds = (ms: number | null) => (ms === null ? null : Math.floor(ms / 1000))
    return this.threadPayload(sessionId, meta, turns.map(({ startedAtMs, completedAtMs, ...turn }) => ({
      ...turn,
      startedAt: seconds(startedAtMs),
      completedAt: turn.status === 'inProgress' ? null : seconds(completedAtMs),
    })))
  }

  private async resumeThread(threadId: string) {
    const sessionId = toSessionId(threadId)
    const stored = await this.store.get(sessionId)
    const thread = await this.readThread(threadId, false)
    void this.publishTranscriptUsage(sessionId, stored)
    return this.threadConfigResponse(thread, stored)
  }

  /** Context-window usage from history, so the composer meter shows before a reply. */
  private async publishTranscriptUsage(sessionId: string, stored: StoredThread | undefined): Promise<void> {
    try {
      const transcript = await this.readTranscript(sessionId, stored?.cwd ?? '')
      if (!transcript) return
      const summary = buildTurnsFromChain(transcript.chain, stored?.cwd ?? '')
      const last = summary.lastUsage
      const lastTurn = summary.turns.at(-1)
      if (!last || !lastTurn) return
      this.emit('thread/tokenUsage/updated', {
        threadId: toThreadId(sessionId),
        turnId: lastTurn.id,
        tokenUsage: {
          total: toCodexUsage(summary.totalUsage),
          last: toCodexUsage(last),
          modelContextWindow: contextWindowFor(stored?.contextWindow, last),
        },
        ...(stored?.replyModel ? { replyModel: stored.replyModel } : {}),
      })
    } catch {
      // Usage is informational.
    }
  }

  /**
   * The previous CodexUI process ran this chat, and the Claude host stopped its
   * Claude process when that server went away. Its last transcript writes are
   * ours, so the external-activity guard must not refuse the continue message.
   */
  /** Whether a chat stopped at a usage limit, and goes on by itself once usage is back: a task's Paused. */
  needsLimitContinuation(threadId: string): boolean {
    return this.limitContinuationNeeded.has(toSessionId(threadId))
  }

  /** How many chats wait at a usage limit now, a sign that Claude has no usage left when no account usage can be read. */
  chatsWaitingForUsage(): number {
    return this.limitContinuationNeeded.size
  }

  /**
   * A chat paused at a usage limit no longer goes on by itself once usage is back, here or after a
   * restart: another chat answers in its place now, as a backup covering a channel (channelCover.ts)
   * does. Nothing changes for a chat that isn't paused.
   */
  async cancelLimitContinuation(threadId: string): Promise<void> {
    const sessionId = toSessionId(threadId)
    if ((await this.store.get(sessionId))?.limitWait) await this.store.update(sessionId, { limitWait: null })
    this.setLimitContinuationNeeded(sessionId, false)
  }

  /** A chat CodexUI started or continued, and the user has not archived. */
  async isListedChat(threadId: string): Promise<boolean> {
    const stored = await this.store.get(toSessionId(threadId))
    return Boolean(stored && !stored.archived)
  }

  adoptInterruptedSession(threadId: string): void {
    this.ownActivityMs.set(toSessionId(threadId), Date.now())
  }

  private async setName(threadId: string, name: string) {
    const trimmed = name.trim()
    if (!trimmed) return {}
    const sessionId = toSessionId(threadId)
    const stored = await this.store.get(sessionId)
    if (await this.findTranscriptPath(sessionId, stored?.cwd ?? '')) {
      const { renameSession } = await this.sdk()
      await renameSession(sessionId, trimmed)
      this.ownActivityMs.set(sessionId, Date.now())
    } else if (stored) {
      await this.store.update(sessionId, { title: trimmed })
    }
    this.invalidateList()
    this.sessionTitles.set(sessionId, trimmed)
    this.emit('thread/name/updated', { threadId, threadName: trimmed })
    return {}
  }

  /**
   * Erase a chat: its Claude Code transcript, the folder beside it with its
   * subagent transcripts and saved tool output, and CodexUI's record of it.
   */
  private async deleteThread(threadId: string) {
    const sessionId = toSessionId(threadId)
    const runner = this.runners.get(sessionId)
    if (runner && runnerIsBusy(runner)) throw new Error('This chat is still working. Stop it before deleting it.')
    if (runner) this.closeRunner(sessionId, { expected: runner, immediately: true })
    // A live Claude Code process could write the transcript again. The one
    // just closed can stay registered for a moment while it exits.
    const deadline = Date.now() + (runner ? DELETE_EXIT_WAIT_MS : 0)
    while ((await this.refreshClaudeSessionStates()).states.has(sessionId)) {
      if (Date.now() >= deadline) {
        throw new Error('This chat is open in another Claude app, such as a terminal. Close it there before deleting it.')
      }
      await delay(250)
    }
    const stored = await this.store.get(sessionId)
    const path = await this.findTranscriptPath(sessionId, stored?.cwd ?? '')
    if (path) {
      await rm(join(dirname(path), sessionId), { recursive: true, force: true })
      await rm(`${path}${TRANSCRIPT_BACKUP_SUFFIX}`, { force: true })
      await rm(path, { force: true })
      this.transcriptCache.delete(path)
    }
    this.transcriptPaths.delete(sessionId)
    this.sessionTitles.delete(sessionId)
    await this.store.remove(sessionId)
    this.invalidateList()
    this.emit('thread/deleted', { threadId })
    return {}
  }

  private async forkThread(request: Record<string, unknown>) {
    const sourceThreadId = readString(request.threadId)
    const sourceSessionId = toSessionId(sourceThreadId)
    const stored = await this.store.get(sourceSessionId)
    const sourcePath = await this.findTranscriptPath(sourceSessionId, stored?.cwd ?? '')
    if (!sourcePath) throw new Error('This Claude chat has no saved messages to continue from.')
    const { forkSession } = await this.sdk()
    const transcript = await this.readTranscript(sourceSessionId, stored?.cwd ?? '')
    const upTo = stored?.rewindAt ?? undefined
    const { sessionId } = await forkSession(sourceSessionId, {
      ...(upTo ? { upToMessageId: upTo } : {}),
      ...(transcript?.title ? { title: transcript.title } : {}),
    })
    const sourceCwd = stored?.cwd || buildTurnsFromChain(transcript?.chain ?? [], '').cwd
    const cwd = readString(request.cwd) || sourceCwd
    const forkedPath = await this.findTranscriptPath(sessionId, sourceCwd)
    if (forkedPath && cwd && cwd !== sourceCwd) {
      // Claude finds a session by its working folder, so a fork into a new
      // worktree moves to that folder's project directory.
      const targetDir = join(this.claudeConfigDirectory, 'projects', projectDirName(cwd))
      await mkdir(targetDir, { recursive: true })
      const target = join(targetDir, `${sessionId}.jsonl`)
      await rename(forkedPath, target)
      this.transcriptPaths.set(sessionId, target)
    }
    const next = await this.store.update(sessionId, {
      cwd,
      model: stored?.model ?? DEFAULT_MODEL_ID,
      effort: stored?.effort ?? null,
      createdAtMs: Date.now(),
      rewindAt: null,
      ...(stored?.contextWindow ? { contextWindow: stored.contextWindow } : {}),
    })
    this.invalidateList()
    const thread = await this.readThread(toThreadId(sessionId), true)
    this.emit('thread/started', { thread: { ...thread, turns: [] } })
    return this.threadConfigResponse(thread, next)
  }

  private async rollbackThread(threadId: string, numTurns: number) {
    const sessionId = toSessionId(threadId)
    if (this.liveTurnFor(sessionId)) throw new Error('Stop the current Claude reply before rolling back.')
    const stored = await this.store.get(sessionId)
    const transcript = await this.readTranscript(sessionId, stored?.cwd ?? '')
    if (!transcript) throw new Error('This Claude chat has no saved messages.')
    const chain = stored?.rewindAt ? truncateChain(transcript.chain, stored.rewindAt) : transcript.chain
    const summary = buildTurnsFromChain(chain, stored?.cwd ?? '')
    const point = rewindPointForRollback(chain, summary.turns, Math.floor(numTurns))
    if (!point) throw new Error('Claude chats keep their first message. Start a new chat to begin again.')
    await this.store.update(sessionId, { rewindAt: point.resumeAt })
    // The next reply must resume from the cut point, not the warm process.
    this.closeRunner(sessionId)
    return { thread: await this.readThread(threadId, true) }
  }

  // ── Goals ──

  private goalPayload(threadId: string, goal: StoredGoal | null | undefined) {
    return goal ? { threadId, ...goal } : null
  }

  private async readGoal(threadId: string) {
    const stored = await this.store.get(toSessionId(threadId))
    return this.goalPayload(threadId, stored?.goal)
  }

  private async setGoal(threadId: string, request: Record<string, unknown>) {
    const sessionId = toSessionId(threadId)
    const stored = await this.store.get(sessionId)
    const now = toSeconds(Date.now())
    const objective = readString(request.objective).trim() || stored?.goal?.objective || ''
    if (!objective) throw new Error('Set a goal before changing its status.')
    const status = typeof request.status === 'string' ? request.status as StoredGoal['status'] : (stored?.goal?.status ?? 'active')
    const goal: StoredGoal = {
      objective,
      status,
      tokenBudget: typeof request.tokenBudget === 'number' ? request.tokenBudget : stored?.goal?.tokenBudget ?? null,
      tokensUsed: stored?.goal?.objective === objective ? stored.goal.tokensUsed : 0,
      timeUsedSeconds: stored?.goal?.objective === objective ? stored.goal.timeUsedSeconds : 0,
      createdAt: stored?.goal?.objective === objective ? stored.goal.createdAt : now,
      updatedAt: now,
    }
    await this.store.update(sessionId, { goal })
    const payload = this.goalPayload(threadId, goal)
    this.emit('thread/goal/updated', { threadId, goal: payload })
    if (goal.status === 'active' && !this.liveTurnFor(sessionId)) {
      void this.continueGoal(threadId, goal).catch((error) => {
        console.warn('[claude-backend] Could not continue the goal:', error instanceof Error ? error.message : error)
      })
    }
    return payload
  }

  private async clearGoal(threadId: string): Promise<boolean> {
    const sessionId = toSessionId(threadId)
    const stored = await this.store.get(sessionId)
    if (!stored?.goal) return false
    await this.store.update(sessionId, { goal: null })
    this.emit('thread/goal/cleared', { threadId })
    return true
  }

  private async continueGoal(threadId: string, goal: StoredGoal): Promise<void> {
    const text = [
      GOAL_CONTINUATION_TAG,
      `Keep working toward this goal: ${goal.objective}`,
      '',
      'Pick up where you left off. When the goal is fully achieved, end your final message with a line that says exactly "GOAL COMPLETE".',
      'If you cannot continue without the user, end with a line "GOAL BLOCKED: <reason>".',
    ].join('\n')
    await this.startTurn({ threadId, input: [{ type: 'text', text }] }, { goalContinuation: true })
  }

  private async recordGoalProgress(turn: LiveTurn, status: string): Promise<void> {
    const stored = await this.store.get(turn.sessionId)
    const goal = stored?.goal
    if (!goal || goal.status !== 'active') return
    const next: StoredGoal = {
      ...goal,
      tokensUsed: goal.tokensUsed + turn.usage.totalTokens,
      timeUsedSeconds: goal.timeUsedSeconds + Math.round((Date.now() - turn.startedAtMs) / 1000),
      updatedAt: toSeconds(Date.now()),
    }
    const blocked = turn.lastAgentText.match(GOAL_BLOCKED_MARKER)
    if (GOAL_COMPLETE_MARKER.test(turn.lastAgentText)) next.status = 'complete'
    else if (blocked) next.status = 'blocked'
    else if (status === 'interrupted') next.status = 'paused'
    else if (status === 'failed') next.status = 'blocked'
    else if (next.tokenBudget && next.tokensUsed >= next.tokenBudget) next.status = 'budgetLimited'
    await this.store.update(turn.sessionId, { goal: next })
    this.emit('thread/goal/updated', { threadId: turn.threadId, goal: this.goalPayload(turn.threadId, next) })
  }

  // ── Turns ──

  private async startTurn(request: Record<string, unknown>, extra: StartTurnExtra = {}): Promise<unknown> {
    return this.accounts.exclusive(() => this.startTurnUnlocked(request, extra))
  }

  private async startTurnUnlocked(request: Record<string, unknown>, extra: StartTurnExtra = {}): Promise<unknown> {
    const threadId = readString(request.threadId)
    const sessionId = toSessionId(threadId)
    const userMessage = extra.userMessage ?? await buildUserMessage(request.input, sessionId)
    if (!userMessage) throw new Error('The message is empty.')

    // A reply is running: steer it. Claude reads the message at its next step.
    const running = this.runners.get(sessionId)
    // Limit recovery closed this chat's process. A runner now means the user resumed it already.
    if (extra.limitRecoveryAccountNumbers && running) throw new ClaudeSessionAlreadyResumedError()
    if (extra.condense && running && !running.closed && runnerIsBusy(running)) throw new Error(CONDENSE_BUSY_MESSAGE)
    if (running?.activeTurn?.condense && !running.closed) {
      // The chat is condensing: the message waits for that to end, then starts a reply of its own,
      // so it never joins the quiet condense reply.
      (running.heldForCondense ??= []).push({ request, userMessage })
      return { turn: { id: readString(userMessage.uuid), items: [], status: 'inProgress', error: null } }
    }
    if (running?.activeTurn && !running.closed) {
      if (!running.input.push(userMessage)) throw new Error('The Claude reply just finished. Send the message again.')
      running.pushedCommands.set(readString(userMessage.uuid), userMessage)
      return { turn: { id: running.activeTurn.turnId, items: [], status: 'inProgress', error: null } }
    }

    if (this.login) throw new Error('Finish or cancel the Claude account login before sending a new message.')
    await this.accounts.beforeTurn()

    const existing = await this.store.get(sessionId)
    const requested = await this.executionSettings(
      isClaudeModelId(request.model) ? request.model : existing?.model,
      toEffort(request.effort) ?? existing?.effort,
    )
    const cwd = readString(request.cwd) || existing?.cwd || homedir()
    let runner = this.runners.get(sessionId)
    // Check before saving anything: a refused send must not add another app's
    // session to the chats CodexUI lists as its own.
    await this.refreshClaudeSessionStates()
    const external = await this.externalActivity(sessionId, cwd)
    if ((isClaudeSessionActive(this.claudeSessionStates.get(sessionId)) || external.recent) && !runner) {
      throw new ClaudeSessionActiveElsewhereError()
    }
    const stored = await this.store.update(sessionId, {
      model: requested.model,
      effort: requested.effort,
      limitWait: null,
      ...(readString(request.cwd) ? { cwd: readString(request.cwd) } : {}),
      ...(existing ? {} : { createdAtMs: Date.now() }),
    })
    const instructions = await this.instructionsFor(threadId)
    const descriptions = await this.describeTools(threadId)
    // A tool this chat doesn't get is null, which joins as '', so gaining or losing one restarts it too.
    const settingsKey = [stored.model, stored.effort ?? '', cwd, ...(instructions ? [instructions] : []), ...descriptions].join('|')
    // A chat continued elsewhere since this process last ran must reload its history.
    if (runner && (runner.closed || runner.settingsKey !== settingsKey || external.since)) {
      this.closeRunner(sessionId)
      runner = undefined
    }
    if (!runner) runner = await this.createRunner(threadId, sessionId, stored, cwd, settingsKey, instructions, descriptions)

    const turn = this.beginTurn(runner, readString(userMessage.uuid), cwd, userMessage, { condense: extra.condense === true })
    turn.goalContinuation = extra.goalContinuation === true
    turn.limitRecoveryAccountNumbers = [...new Set(extra.limitRecoveryAccountNumbers ?? [])]
    this.setLimitContinuationNeeded(sessionId, false)
    runner.pushedCommands.set(turn.turnId, userMessage)
    if (!runner.input.push(userMessage)) {
      this.finishTurn(runner, 'failed', 'Claude Code closed before the message was sent.')
      throw new Error('Claude Code closed before the message was sent. Send it again.')
    }
    if (stored.rewindAt) await this.store.update(sessionId, { rewindAt: null })
    return { turn: { id: turn.turnId, items: [], status: 'inProgress', error: null } }
  }

  /**
   * Each host tool's description as it is now for the chat `threadId`: its describe(), else its
   * fixed one; null for a tool this chat doesn't get (availableIn), or whose check fails.
   */
  private async describeTools(threadId: string): Promise<Array<string | null>> {
    return Promise.all(this.tools.map(async (hostTool) => {
      if (hostTool.availableIn) {
        const available = await hostTool.availableIn(threadId).catch((error: unknown) => {
          console.warn(`[claude-backend] Could not tell whether a chat gets the ${hostTool.name} tool:`, error instanceof Error ? error.message : error)
          return false
        })
        if (!available) return null
      }
      if (!hostTool.describe) return hostTool.description
      try {
        return await hostTool.describe()
      } catch (error) {
        console.warn(`[claude-backend] Could not describe the ${hostTool.name} tool:`, error instanceof Error ? error.message : error)
        return hostTool.description
      }
    }))
  }

  /**
   * Host tools load with every request. A chat that found one with tool search before then has
   * Claude Code keep the definition it found; forget it, so the chat gets the tools as they are now.
   * Each chat has one to forget at most once.
   */
  private async forgetKeptHostTools(sessionId: string, transcriptPath: string): Promise<void> {
    try {
      if (!await forgetKeptToolDefinitions(transcriptPath, HOST_TOOL_PREFIX)) return
    } catch (error) {
      console.warn('[claude-backend] Could not refresh the tools a Claude chat kept:', error instanceof Error ? error.message : error)
      return
    }
    // CodexUI's own write, not another app's. The file shrank, so read it whole next time.
    this.ownActivityMs.set(sessionId, Date.now())
    this.transcriptCache.delete(transcriptPath)
  }

  /** The chat's own instructions (ClaudeBackendOptions.chatInstructions); none when they can't be read. */
  private async instructionsFor(threadId: string): Promise<string | null> {
    try {
      return (await this.chatInstructions?.(threadId)) || null
    } catch (error) {
      console.warn('[claude-backend] Could not read the chat\'s instructions:', error instanceof Error ? error.message : error)
      return null
    }
  }

  /** Whether another Claude Code process has written this session. */
  private async externalActivity(sessionId: string, cwd: string): Promise<{ since: boolean; recent: boolean }> {
    const path = await this.findTranscriptPath(sessionId, cwd)
    const info = path ? await stat(path).catch(() => null) : null
    if (!info) return { since: false, recent: false }
    const own = this.ownActivityMs.get(sessionId) ?? 0
    const since = info.mtimeMs > own + OWN_WRITE_SLACK_MS
    return { since, recent: since && Date.now() - info.mtimeMs < EXTERNAL_ACTIVITY_MS }
  }

  private async createRunner(
    threadId: string,
    sessionId: string,
    stored: StoredThread,
    cwd: string,
    settingsKey: string,
    instructions: string | null = null,
    /** describeTools() as the reply that starts this process read it; read now when left out. */
    descriptions: Array<string | null> | null = null,
  ): Promise<SessionRunner> {
    const sdk = await this.sdk()
    // A missing or broken computer-use plugin must not stop the chat itself.
    const computerUse = await loadClaudeComputerUseMcpConfig({
      sessionId,
      turnFile: join(this.cuaTurnDirectory, sessionId),
    }).catch((error: unknown) => {
      console.warn('[claude-backend] Computer use unavailable:', error instanceof Error ? error.message : error)
      return null
    })
    const computerUseMcp = computerUse?.server ?? null
    const computerUseApproval = Boolean(computerUseMcp) && claudeComputerUseNeedsApproval()
    const runtime = await this.readRuntime().catch(() => null)
    const modelValue = claudeModelValue(stored.model, runtime?.models ?? [])
    const modelInfo = runtime?.models.find((model) => model.value === modelValue)
    const transcriptPath = await this.findTranscriptPath(sessionId, cwd)
    const exists = Boolean(transcriptPath)
    if (transcriptPath && this.tools.length > 0) await this.forgetKeptHostTools(sessionId, transcriptPath)
    const transcript = exists ? await this.readTranscript(sessionId, cwd) : null
    const history = transcript ? buildTurnsFromChain(transcript.chain, cwd) : null
    const input = createInputStream()
    const runner = {
      sessionId,
      accountNumber: this.accounts.activeAccountNumber(),
      threadId,
      cwd,
      settingsKey,
      input,
      activeTurn: null,
      pushedCommands: new Map(),
      idleTimer: null,
      interruptTimer: null,
      totalUsage: history?.totalUsage ?? emptyUsage(),
      lastUsage: history?.lastUsage ?? null,
      contextWindow: stored.contextWindow ?? null,
      model: history?.model ?? '',
      chosenModel: stored.model,
      savedReplyModel: '',
      backgroundTasks: [],
      wakeAtMs: null,
      closed: false,
      cuaTurnFile: computerUse?.controlsChrome ? join(this.cuaTurnDirectory, sessionId) : null,
    } as unknown as SessionRunner

    const askQuestion: HookCallback = async (hookInput, toolUseId, { signal }) => {
      const record = asRecord(hookInput)
      const toolInput = asRecord(record?.tool_input) ?? {}
      const outcome = await this.askUser(runner, toolUseId ?? '', toolInput, signal)
      if (outcome.kind !== 'answered') {
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: outcome.kind === 'away' ? QUESTION_AWAY_REASON : 'The user did not answer the question.',
          },
        }
      }
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { ...toolInput, answers: outcome.answers },
        },
      }
    }

    const approveComputerUse: HookCallback = async (hookInput, toolUseId, { signal }) => {
      const record = asRecord(hookInput)
      const toolInput = asRecord(record?.tool_input) ?? {}
      const accepted = await this.askComputerUsePermission(
        runner,
        toolUseId ?? '',
        'Allow Claude to control this Mac?',
        'Claude requested a Computer Use action. Review the current task before allowing it.',
        signal,
      )
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: accepted ? 'allow' : 'deny',
          ...(accepted
            ? { updatedInput: toolInput }
            : { permissionDecisionReason: 'Computer Use was not approved.' }),
        },
      }
    }

    const options: Options = {
      ...this.baseOptions(cwd),
      model: modelValue,
      ...(stored.effort ? { effort: stored.effort } : {}),
      ...(exists ? { resume: sessionId } : { sessionId }),
      ...(exists && stored.rewindAt ? { resumeSessionAt: stored.rewindAt } : {}),
      ...(!exists && stored.title ? { title: stored.title } : {}),
      // Without instructions, the SDK's empty custom prompt. Rendered for each request: a snapshot
      // would record the prompt and inline tools once and replay them for the rest of the chat, so
      // changed instructions or host tools would never reach it.
      systemPrompt: { type: 'custom' as const, prompt: instructions ?? '', snapshot: false },
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      // Chrome goes through computer use when it can, which works on any Claude
      // account. Otherwise use Claude in Chrome, which needs the extension signed
      // into the active account. Only conversational runners get either.
      ...(computerUse?.controlsChrome ? {} : { extraArgs: { chrome: null } }),
      includePartialMessages: true,
      // Stream readable reasoning, as Codex does, where the model supports it.
      ...(modelInfo?.supportsAdaptiveThinking ? { thinking: { type: 'adaptive' as const, display: 'summarized' as const } } : {}),
      hooks: {
        PreToolUse: [
          { matcher: 'AskUserQuestion', hooks: [askQuestion], timeout: QUESTION_HOOK_TIMEOUT_SECONDS },
          ...(computerUseApproval ? [{ matcher: 'mcp__cua_repl__js', hooks: [approveComputerUse] }] : []),
        ],
      },
      ...(computerUseMcp ? {
        onElicitation: async (request, { signal }) => {
          if (request.serverName !== 'cua_repl' || request.mode === 'url') return { action: 'decline' as const }
          if (!computerUseApproval) return { action: 'accept' as const }
          const accepted = await this.askComputerUsePermission(
            runner,
            '',
            request.title || 'Allow Claude to control this Mac?',
            request.description || request.message || 'Computer Use needs your approval to continue.',
            signal,
          )
          return { action: accepted ? 'accept' as const : 'decline' as const }
        },
      } : {}),
      // Headless Claude Code offers AskUserQuestion only when its host can
      // answer permission prompts. Bypass mode never prompts for other tools,
      // and the hook above answers the question before any prompt would.
      permissionPromptToolName: 'stdio',
    }
    const mcpServers: NonNullable<Options['mcpServers']> = {}
    if (computerUseMcp) mcpServers.cua_repl = computerUseMcp
    const described = this.tools.length > 0 ? descriptions ?? await this.describeTools(threadId) : []
    const offered = this.tools.flatMap((hostTool, index) => {
      const description = described[index]
      return description === null ? [] : [{ hostTool, description: description ?? hostTool.description }]
    })
    if (offered.length > 0) {
      mcpServers[HOST_TOOL_SERVER] = sdk.createSdkMcpServer({
          name: HOST_TOOL_SERVER,
          version: '1.0.0',
          // With every request, not behind tool search: Claude Code keeps the definition a search
          // found for the rest of the chat, so a tool CodexUI changed would never reach it.
          alwaysLoad: true,
          tools: offered.map(({ hostTool, description }) => sdk.tool(
            hostTool.name,
            description,
            hostTool.shape as Parameters<typeof sdk.tool>[2],
            async (args) => {
              try {
                const text = await hostTool.handler(
                  { threadId, turnId: runner.activeTurn?.turnId ?? '', model: stored.model },
                  asRecord(args) ?? {},
                )
                return { content: [{ type: 'text' as const, text: text || 'Done.' }] }
              } catch (error) {
                return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
              }
            },
          )),
        })
    }
    if (Object.keys(mcpServers).length > 0) options.mcpServers = mcpServers
    runner.query = sdk.query({ prompt: input.stream, options })
    this.runners.set(sessionId, runner)
    void this.consumeRunner(runner)
    return runner
  }

  private beginTurn(runner: SessionRunner, turnId: string, cwd: string, userMessage: SDKUserMessage | null, options: { condense?: boolean } = {}): LiveTurn {
    if (runner.cuaTurnFile) this.queueCuaTurn(runner.cuaTurnFile, turnId)
    if (runner.idleTimer) clearTimeout(runner.idleTimer)
    runner.idleTimer = null
    const turn: LiveTurn = {
      turnId,
      threadId: runner.threadId,
      sessionId: runner.sessionId,
      cwd,
      startedAtMs: Date.now(),
      interrupted: false,
      userMessage,
      tools: new Map(),
      textCounts: new Map(),
      reasoningCounts: new Map(),
      streamItems: new Map(),
      finalCounts: new Map(),
      usageMessageIds: new Set(),
      currentMessageId: '',
      lastAgentText: '',
      lastAgentItemId: '',
      usage: emptyUsage(),
      goalContinuation: false,
      limitRecoveryAccountNumbers: [],
      settled: false,
      condense: options.condense === true,
    }
    runner.activeTurn = turn
    const turnPayload = { id: turnId, items: [], status: 'inProgress', error: null, startedAt: new Date(turn.startedAtMs).toISOString() }
    this.emit('turn/started', { threadId: runner.threadId, turn: turnPayload, ...(turn.condense ? { [CONDENSE_TURN_FLAG]: true } : {}) })
    this.emit('thread/status/changed', { threadId: runner.threadId, status: { type: 'active' } })
    this.invalidateList()
    return turn
  }

  private finishTurn(
    runner: SessionRunner,
    status: 'completed' | 'interrupted' | 'failed',
    errorMessage = '',
    options: { checkAccounts?: boolean; limitRetry?: boolean; unreadMessage?: boolean } = {},
  ): void {
    const turn = runner.activeTurn
    if (!turn || turn.settled) return
    turn.settled = true
    if (runner.cuaTurnFile && !runner.closed) this.queueCuaTurn(runner.cuaTurnFile, turn.turnId, true)
    runner.activeTurn = null
    runner.pushedCommands.delete(turn.turnId)
    if (runner.interruptTimer) clearTimeout(runner.interruptTimer)
    runner.interruptTimer = null
    const completedAtMs = Date.now()
    const durationMs = Math.max(0, completedAtMs - turn.startedAtMs)
    const items = turn.lastAgentText
      ? [{ type: 'agentMessage', id: turn.lastAgentItemId, text: turn.lastAgentText, phase: 'final_answer' }]
      : []
    const threadTitle = this.titleFor(turn.sessionId)
    const continuation = turn.condense ? null : continuationAfter(runner, turn, status, {
      limitRetry: options.limitRetry === true,
      unreadMessage: options.unreadMessage === true,
    })
    this.emit('turn/completed', {
      threadId: turn.threadId,
      ...(threadTitle ? { threadTitle } : {}),
      ...(continuation ? { codexuiContinuation: continuation } : {}),
      ...(turn.condense ? { [CONDENSE_TURN_FLAG]: true } : {}),
      durationMs,
      turn: {
        id: turn.turnId,
        items,
        status,
        error: status === 'failed' ? turnError(errorMessage || 'Claude stopped with an error.') : null,
        startedAt: new Date(turn.startedAtMs).toISOString(),
        completedAt: new Date(completedAtMs).toISOString(),
        durationMs,
      },
    })
    this.emit('thread/status/changed', { threadId: turn.threadId, status: { type: 'idle' } })
    this.invalidateList()
    void this.recordGoalProgress(turn, status).catch(() => undefined)
    this.cancelRequests(turn.turnId)
    this.scheduleIdleClose(runner)
    if (options.checkAccounts !== false) void this.accounts.tick()
    if (turn.condense) this.sendHeldMessages(runner)
  }

  /**
   * Condenses a chat at rest with Claude Code's /compact, as a quiet reply of its own
   * (CONDENSE_TURN_FLAG). A chat replying, waiting on background work or paused at a usage limit
   * refuses; the condenser tries again after its next reply.
   */
  private async condense(threadId: string): Promise<unknown> {
    if (this.limitContinuationNeeded.has(toSessionId(threadId))) throw new Error('This chat is paused at a usage limit. It condenses after its next reply.')
    return this.startTurn({ threadId, input: [{ type: 'text', text: CONDENSE_COMMAND }] }, { condense: true })
  }

  /** The messages that came while the chat condensed, now as a reply of their own, in order. */
  private sendHeldMessages(runner: SessionRunner): void {
    const held = runner.heldForCondense?.splice(0) ?? []
    if (held.length === 0) return
    void (async () => {
      for (const { request, userMessage } of held) {
        try {
          await this.startTurn(request, { userMessage })
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error)
          console.warn(`[claude-backend] A message held while chat ${runner.threadId} condensed could not be sent: ${why}`)
          this.failHeldMessage(runner.threadId, userMessage, why)
        }
      }
    })()
  }

  /** A held message that could not go out, as a failed reply holding it, so it shows and can be sent again. */
  private failHeldMessage(threadId: string, userMessage: SDKUserMessage, why: string): void {
    const turnId = readString(userMessage.uuid)
    const at = new Date().toISOString()
    const content = readUserContent(userMessage.message.content)
    const items = content ? [userMessageItem(turnId, content)] : []
    this.emit('turn/started', { threadId, turn: { id: turnId, items: [], status: 'inProgress', error: null, startedAt: at } })
    this.emit('turn/completed', {
      threadId,
      turn: { id: turnId, items, status: 'failed', error: turnError(`Couldn't send your message after the chat condensed: ${why} Send it again.`), startedAt: at, completedAt: at, durationMs: 0 },
    })
  }

  private failTurn(runner: SessionRunner, turn: LiveTurn, errorMessage: string): void {
    const hardLimit = isClaudeHardLimitError(errorMessage)
    if (turn.condense) {
      // Condensing never waits for usage or switches accounts to carry on: the condenser tries
      // again after the chat's next reply. A process on an exhausted account still retires.
      console.warn(`[claude-backend] Could not condense chat ${turn.threadId}: ${errorMessage}`)
      this.finishTurn(runner, 'failed', errorMessage)
      if (hardLimit) this.closeRunner(runner.sessionId, { expected: runner, immediately: true })
      return
    }
    const stoppedAtMs = Date.now()
    const exhaustedAccountNumber = hardLimit ? this.accounts.limitedAccountNumber(runner.accountNumber ?? null) : null
    this.finishTurn(runner, 'failed', errorMessage, { checkAccounts: !hardLimit, limitRetry: hardLimit })
    if (hardLimit) {
      // This process cannot continue on the exhausted account. Retire it before
      // recovery so its own background commands cannot keep the global account
      // switch waiting forever. Other Claude runners still retain the busy guard.
      this.closeRunner(runner.sessionId, { expected: runner, immediately: true })
      void this.recoverLimitedTurn(turn, exhaustedAccountNumber, stoppedAtMs)
    }
  }

  private async recoverLimitedTurn(turn: LiveTurn, exhaustedAccountNumber: number | null, stoppedAtMs: number): Promise<void> {
    const stop = (accountNumber = exhaustedAccountNumber): ClaudeLimitStop => ({ accountNumber, sinceMs: stoppedAtMs })
    const attemptedAccountNumbers = [...new Set([
      ...turn.limitRecoveryAccountNumbers,
      ...(exhaustedAccountNumber === null ? [] : [exhaustedAccountNumber]),
    ])]
    const recovery = await this.accounts.recoverFromLimit(exhaustedAccountNumber, attemptedAccountNumbers)
    // The retired process can stay registered as busy while it shuts down. Wait
    // for it rather than give up; the active-elsewhere guard is never bypassed,
    // so a chat genuinely running in a terminal still refuses the continuation.
    const deadline = Date.now() + this.limitContinuationWaitMs
    await this.waitForRetiredProcess(turn.sessionId, deadline)
    if (recovery.kind !== 'ready') {
      // No account can take over: continue once one can instead of stopping for good.
      // Recovery read the accounts and switched nothing, so the active one is the one that stopped the chat.
      if (!this.disposed) await this.waitForUsage(turn.sessionId, turn.cwd, stop(exhaustedAccountNumber ?? this.accounts.activeAccountNumber()), limitBlockWords(recovery))
      return
    }
    for (;;) {
      try {
        await this.startTurn({
          threadId: turn.threadId,
          input: [{ type: 'text', text: SWITCH_CONTINUE_TEXT }],
        }, { limitRecoveryAccountNumbers: attemptedAccountNumbers })
        return
      } catch (error) {
        if (error instanceof ClaudeSessionAlreadyResumedError || this.disposed) return
        if (error instanceof ClaudeSessionActiveElsewhereError && Date.now() < deadline) {
          await delay(LIMIT_CONTINUATION_POLL_MS)
          continue
        }
        // Try again later; the wait ends by itself if another app really is using the chat.
        const why = error instanceof ClaudeSessionActiveElsewhereError
          ? 'the chat is still active in another app'
          : `its continuation could not start: ${error instanceof Error ? error.message : String(error)}`
        await this.waitForUsage(turn.sessionId, turn.cwd, { ...stop(), retryAtMs: Date.now() + LIMIT_WAIT_RETRY_MS }, why)
        return
      }
    }
  }

  private async transcriptMtimeMs(sessionId: string, cwd: string): Promise<number> {
    const path = await this.findTranscriptPath(sessionId, cwd)
    return (path ? await stat(path).catch(() => null) : null)?.mtimeMs ?? 0
  }

  private async waitForUsage(
    sessionId: string,
    cwd: string,
    stop: ClaudeLimitStop & { retryAtMs?: number },
    why: string,
  ): Promise<void> {
    if (this.runners.has(sessionId)) return
    await this.store.update(sessionId, {
      limitWait: { ...stop, transcriptMtimeMs: await this.transcriptMtimeMs(sessionId, cwd) },
    })
    this.setLimitContinuationNeeded(sessionId, true)
    // The service log has no times of its own, and "why" is what a later look needs.
    const on = stop.accountNumber === null ? '' : ` on account ${String(stop.accountNumber)}`
    console.info(`[claude-backend] Claude session ${sessionId} stopped at a usage limit${on} at ${new Date(stop.sinceMs).toISOString()} and waits: ${why}. CodexUI continues it once an account has usage.`)
  }

  /**
   * Continue the chats that stopped with no account to carry on with, as soon as one can take
   * them: the account they stopped on once its usage is back, or another one with room, which
   * this switches to when nothing else has.
   */
  private continueChatsWaitingForUsage(): Promise<void> {
    this.limitWaitCheck ??= (async () => {
      const threads = (await this.store.read()).threads
      const waiting: Array<[string, StoredThread, NonNullable<StoredThread['limitWait']>]> = []
      for (const [sessionId, thread] of Object.entries(threads)) {
        if (!thread.limitWait) continue
        if (thread.archived) {
          await this.store.update(sessionId, { limitWait: null })
          continue
        }
        // A restart forgets the banner; the stored wait brings it back.
        this.setLimitContinuationNeeded(sessionId, true)
        if (Date.now() >= (thread.limitWait.retryAtMs ?? 0)) waiting.push([sessionId, thread, thread.limitWait])
      }
      if (waiting.length === 0 || this.disposed) return
      const ready = await this.accounts.accountForWaitingChats(
        waiting.map(([, , wait]) => ({ accountNumber: wait.accountNumber ?? null, sinceMs: wait.sinceMs })),
      )
      if (!ready) return
      for (const [sessionId, thread, wait] of waiting) {
        if (this.disposed) return
        // Another chat took over meanwhile (cancelLimitContinuation): this one stays as it is.
        if (!(await this.store.get(sessionId))?.limitWait) continue
        if (await this.transcriptMtimeMs(sessionId, thread.cwd) > wait.transcriptMtimeMs + OWN_WRITE_SLACK_MS) {
          // Continued in another app meanwhile. Leave the Continue button rather than interrupt it.
          await this.store.update(sessionId, { limitWait: null })
          continue
        }
        // The chat reads which of the two happened, and so does its page.
        const moved = wait.accountNumber == null ? ready.switched : wait.accountNumber !== ready.accountNumber
        try {
          await this.startTurn({
            threadId: toThreadId(sessionId),
            input: [{ type: 'text', text: moved ? SWITCH_CONTINUE_TEXT : LIMIT_CONTINUE_TEXT }],
          }, { limitRecoveryAccountNumbers: [] })
        } catch (error) {
          if (error instanceof ClaudeSessionAlreadyResumedError) continue
          const elsewhere = error instanceof ClaudeSessionActiveElsewhereError
          console.warn(`[claude-backend] Could not continue Claude session ${sessionId} after its usage limit: ${error instanceof Error ? error.message : String(error)}`)
          // Retry later unless another app has the chat; the Continue button stays either way.
          await this.store.update(sessionId, { limitWait: elsewhere ? null : { ...wait, retryAtMs: Date.now() + LIMIT_WAIT_RETRY_MS } })
        }
      }
    })().catch((error: unknown) => {
      console.warn('[claude-backend] Could not check chats waiting for Claude usage:', error instanceof Error ? error.message : error)
    }).finally(() => { this.limitWaitCheck = null })
    return this.limitWaitCheck
  }

  /**
   * Poll Claude Code's session registry until the process CodexUI just closed
   * has exited. Its final transcript writes then belong to CodexUI, not to
   * another app, so they must not trip the recent-external-write guard.
   */
  private async waitForRetiredProcess(sessionId: string, deadline: number): Promise<void> {
    for (;;) {
      if (this.disposed || this.runners.has(sessionId)) return
      const scan = await this.refreshClaudeSessionStates()
      if (!isClaudeSessionActive(scan.states.get(sessionId))) {
        this.ownActivityMs.set(sessionId, Date.now())
        return
      }
      if (Date.now() >= deadline) return
      await delay(LIMIT_CONTINUATION_POLL_MS)
    }
  }

  private setLimitContinuationNeeded(sessionId: string, needed: boolean): void {
    if (this.limitContinuationNeeded.has(sessionId) === needed) return
    if (needed) this.limitContinuationNeeded.add(sessionId)
    else this.limitContinuationNeeded.delete(sessionId)
    this.emit('thread/limitContinuation/updated', { threadId: toThreadId(sessionId), needed })
  }

  private queueCuaTurn(turnFile: string, turnId: string, ended = false): void {
    this.queueCuaTurnWrite(turnFile, () => this.recordCuaTurn(turnFile, turnId, ended))
  }

  private queueCuaTurnRemoval(turnFile: string): void {
    this.queueCuaTurnWrite(turnFile, () => rm(turnFile, { force: true }).catch(() => undefined))
  }

  private queueCuaTurnWrite(turnFile: string, write: () => Promise<void>): void {
    const next = (this.cuaTurnWrites.get(turnFile) ?? Promise.resolve()).then(write)
    this.cuaTurnWrites.set(turnFile, next)
    void next.then(() => { if (this.cuaTurnWrites.get(turnFile) === next) this.cuaTurnWrites.delete(turnFile) })
  }

  /** Tell the cua relay the current turn, and when it ends so it can release Chrome tabs. */
  private async recordCuaTurn(turnFile: string, turnId: string, ended = false): Promise<void> {
    try {
      await mkdir(dirname(turnFile), { recursive: true, mode: 0o700 })
      await writeFile(turnFile, ended ? `${turnId}\nended` : turnId, { mode: 0o600 })
    } catch (error) {
      console.warn('[claude-backend] Could not record the Chrome turn:', error instanceof Error ? error.message : error)
    }
  }

  /** Closing the process would kill background work or a pending wakeup, so wait until none is left. */
  private scheduleIdleClose(runner: SessionRunner): void {
    if (runner.closed || runner.activeTurn || runner.idleTimer || runner.backgroundTasks.length > 0) return
    const untilWakeup = runner.wakeAtMs === null ? 0 : runner.wakeAtMs + WAKEUP_GRACE_MS - Date.now()
    runner.idleTimer = setTimeout(() => this.closeRunner(runner.sessionId, { expected: runner }), Math.max(RUNNER_IDLE_MS, untilWakeup))
    runner.idleTimer.unref?.()
  }

  private setBackgroundTasks(
    runner: SessionRunner,
    tasks: ClaudeBackgroundTask[],
    options: { checkAccounts?: boolean } = {},
  ): void {
    if (runner.backgroundTasks.length === 0 && tasks.length === 0) return
    runner.backgroundTasks = tasks
    this.emit('thread/backgroundTasks/updated', { threadId: runner.threadId, tasks })
    if (tasks.length > 0) {
      if (runner.idleTimer) clearTimeout(runner.idleTimer)
      runner.idleTimer = null
    } else {
      this.scheduleIdleClose(runner)
      if (options.checkAccounts !== false) void this.accounts.tick()
    }
  }

  private async stopBackgroundTask(threadId: string, taskId: string): Promise<Record<string, never>> {
    const runner = this.runners.get(toSessionId(threadId))
    if (!runner || runner.closed || !runner.backgroundTasks.some((task) => task.id === taskId)) {
      throw new Error('This background task has already finished.')
    }
    await runner.query.stopTask(taskId)
    return {}
  }

  private titleFor(sessionId: string): string {
    const known = this.sessionTitles.get(sessionId)
    if (known) return known
    for (const [path, transcript] of this.transcriptCache) {
      if (path.endsWith(`${sessionId}.jsonl`)) return transcript.title || transcript.firstPrompt.slice(0, 80)
    }
    return ''
  }

  private closeRunner(sessionId: string, options: { expected?: SessionRunner; immediately?: boolean } = {}): void {
    const runner = this.runners.get(sessionId)
    if (!runner || (options.expected && runner !== options.expected)) return
    if (runner.idleTimer) clearTimeout(runner.idleTimer)
    runner.idleTimer = null
    runner.closed = true
    this.runners.delete(sessionId)
    if (runner.cuaTurnFile) this.queueCuaTurnRemoval(runner.cuaTurnFile)
    this.setBackgroundTasks(runner, [], { checkAccounts: false })
    runner.input.release()
    if (runner.activeTurn) {
      runner.activeTurn.interrupted = true
      void runner.query.interrupt().catch(() => undefined)
    }
    // Closing the input normally gives Claude Code time to exit. A hard-limit
    // runner must close now because it cannot consume another command and may
    // still own a background process that would block account recovery.
    const close = (): void => {
      try {
        runner.query.close()
      } catch {
        // already closed
      }
    }
    if (options.immediately) {
      close()
      return
    }
    const timer = setTimeout(close, 10_000)
    timer.unref?.()
  }

  private async consumeRunner(runner: SessionRunner): Promise<void> {
    let failure = ''
    try {
      for await (const message of runner.query) this.handleMessage(runner, message)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
      // The SDK reports only the exit code; a vanished host is the usual cause.
      if (/exited with code/u.test(failure) && await this.hostIsDown()) failure = CLAUDE_HOST_DOWN_MESSAGE
    } finally {
      runner.closed = true
      if (this.runners.get(runner.sessionId) === runner) this.runners.delete(runner.sessionId)
      if (runner.cuaTurnFile) this.queueCuaTurnRemoval(runner.cuaTurnFile)
      if (runner.idleTimer) clearTimeout(runner.idleTimer)
      const turn = runner.activeTurn
      const hardLimitFailure = Boolean(turn && !turn.interrupted && isClaudeHardLimitError(failure))
      this.setBackgroundTasks(runner, [], { checkAccounts: !hardLimitFailure })
      if (turn) {
        if (turn.interrupted) this.finishTurn(runner, 'interrupted')
        else this.failTurn(runner, turn, failure || 'Claude Code stopped unexpectedly.')
      }
      if (failure && !turn?.interrupted) {
        console.warn(`[claude-backend] Claude session ${runner.sessionId} ended: ${failure}`)
      }
    }
  }

  private turnFor(runner: SessionRunner, commandUuid = ''): LiveTurn {
    if (runner.activeTurn) return runner.activeTurn
    // A message queued as the previous reply ended starts its own turn.
    const userMessage = commandUuid ? runner.pushedCommands.get(commandUuid) ?? null : null
    return this.beginTurn(runner, commandUuid || randomUUID(), runner.cwd, userMessage)
  }

  private handleMessage(runner: SessionRunner, message: SDKMessage): void {
    this.ownActivityMs.set(runner.sessionId, Date.now())
    const record = message as unknown as Record<string, unknown>
    if (typeof record.parent_tool_use_id === 'string' && record.parent_tool_use_id) return

    if (record.type === 'command_lifecycle') {
      const commandUuid = readString(record.command_uuid)
      if (record.state === 'started' && !runner.activeTurn && runner.pushedCommands.has(commandUuid)) {
        this.turnFor(runner, commandUuid)
      }
      if (record.state === 'completed') {
        runner.pushedCommands.delete(commandUuid)
        if (!runner.activeTurn) void this.accounts.tick()
      }
      return
    }

    if (message.type === 'rate_limit_event') {
      this.usageCache = null
      return
    }

    if (message.type === 'stream_event') {
      const turn = this.turnFor(runner)
      const event = message.event
      const itemParams = (item: ThreadItem) => ({ threadId: turn.threadId, turnId: turn.turnId, item })
      if (event.type === 'message_start') {
        turn.currentMessageId = event.message.id
        turn.streamItems.clear()
      } else if (event.type === 'content_block_start' && event.content_block.type === 'text') {
        const index = turn.textCounts.get(turn.currentMessageId) ?? 0
        turn.textCounts.set(turn.currentMessageId, index + 1)
        const itemId = textItemId(turn.currentMessageId, index)
        turn.streamItems.set(event.index, { type: 'text', itemId })
        this.emit('item/started', itemParams({ type: 'agentMessage', id: itemId, text: '' }))
      } else if (event.type === 'content_block_start' && (event.content_block.type === 'thinking' || event.content_block.type === 'redacted_thinking')) {
        const index = turn.reasoningCounts.get(turn.currentMessageId) ?? 0
        turn.reasoningCounts.set(turn.currentMessageId, index + 1)
        const itemId = reasoningItemId(turn.currentMessageId, index)
        turn.streamItems.set(event.index, { type: 'thinking', itemId })
        this.emit('item/started', itemParams({ type: 'reasoning', id: itemId, summary: [], content: [] }))
      } else if (event.type === 'content_block_delta') {
        const block = turn.streamItems.get(event.index)
        if (!block) return
        if (event.delta.type === 'text_delta' && block.type === 'text') {
          this.emit('item/agentMessage/delta', { threadId: turn.threadId, turnId: turn.turnId, itemId: block.itemId, delta: event.delta.text })
        } else if (event.delta.type === 'thinking_delta' && block.type === 'thinking') {
          this.emit('item/reasoning/summaryTextDelta', {
            threadId: turn.threadId, turnId: turn.turnId, itemId: block.itemId, delta: event.delta.thinking, summaryIndex: 0,
          })
        }
      }
      return
    }

    if (message.type === 'assistant') {
      const turn = this.turnFor(runner)
      const itemParams = (item: ThreadItem) => ({ threadId: turn.threadId, turnId: turn.turnId, item })
      const messageId = message.message.id
      if (message.message.model && message.message.model !== '<synthetic>') this.noteReplyModel(runner, message.message.model)
      const usage = readApiUsage(message.message.usage)
      if (usage) this.publishLiveUsage(runner, turn, usage, messageId)
      for (const block of message.message.content) {
        if (block.type === 'text') {
          const itemId = this.claimItemId(turn, messageId, 'text')
          if (!block.text.trim()) continue
          turn.lastAgentText = block.text
          turn.lastAgentItemId = itemId
          this.emit('item/completed', itemParams({ type: 'agentMessage', id: itemId, text: block.text }))
        } else if (block.type === 'thinking') {
          const itemId = this.claimItemId(turn, messageId, 'thinking')
          this.emit('item/completed', itemParams({ type: 'reasoning', id: itemId, summary: block.thinking ? [block.thinking] : [], content: [] }))
        } else if (block.type === 'tool_use') {
          const tool: ClaudeToolUse = { id: block.id, name: block.name, input: asRecord(block.input) ?? {} }
          turn.tools.set(tool.id, tool)
          this.emit('item/started', itemParams(toolUseItem(tool, turn.cwd, null)))
        }
      }
      return
    }

    if (message.type === 'user') {
      const content = message.message.content
      if (!Array.isArray(content)) return
      const turn = runner.activeTurn
      if (!turn) return
      for (const block of content) {
        const result = asRecord(block)
        if (result?.type !== 'tool_result') continue
        const tool = turn.tools.get(readString(result.tool_use_id))
        if (!tool) continue
        const outcome = {
          text: capToolOutput(stringifyToolResult(result.content)),
          isError: result.is_error === true,
          structured: (message as { tool_use_result?: unknown }).tool_use_result,
        }
        if (tool.name === 'ScheduleWakeup' && !outcome.isError) runner.wakeAtMs = wakeupAtMs(tool.input, Date.now())
        this.emit('item/completed', { threadId: turn.threadId, turnId: turn.turnId, item: toolUseItem(tool, turn.cwd, outcome) })
      }
      return
    }

    if (message.type === 'system') {
      if (record.subtype === 'background_tasks_changed') {
        this.setBackgroundTasks(runner, readBackgroundTasks(record.tasks))
        return
      }
      const turn = runner.activeTurn
      if (record.subtype === 'status' && record.compact_result === 'failed') {
        console.warn(`[claude-backend] Claude Code could not condense chat ${runner.threadId}: ${readString(record.compact_error) || 'no reason given'}`)
      }
      if (record.subtype === 'compact_boundary' && turn) {
        const item = { type: 'contextCompaction', id: readString(record.uuid) || randomUUID() }
        this.emit('item/started', { threadId: turn.threadId, turnId: turn.turnId, item })
        this.emit('item/completed', { threadId: turn.threadId, turnId: turn.turnId, item })
      }
      return
    }

    if (message.type === 'result') {
      const turn = runner.activeTurn
      const contextWindow = chatModelContextWindow(message.modelUsage ?? {}, runner.model)
      if (contextWindow && contextWindow !== runner.contextWindow) {
        runner.contextWindow = contextWindow
        void this.store.update(runner.sessionId, { contextWindow })
        if (turn) this.publishUsage(runner, turn)
      }
      if (!turn) return
      // Messages sent during this reply that it took in are not waiting for another one.
      const consumed = message.user_message_uuids ?? (message.user_message_uuid ? [message.user_message_uuid] : [])
      for (const uuid of consumed) runner.pushedCommands.delete(uuid)
      // Claude Code can answer a task notification before it reads the message this turn was started for.
      const unreadMessage = runner.pushedCommands.has(turn.turnId)
      if (turn.interrupted) {
        this.finishTurn(runner, 'interrupted')
      } else if (message.subtype === 'success' && !message.is_error) {
        this.finishTurn(runner, 'completed', '', { unreadMessage })
      } else {
        const detail = message.subtype === 'success' ? message.result : message.errors.join('\n')
        this.failTurn(runner, turn, detail)
      }
    }
  }

  /**
   * Claude Code emits one final message per content block, in stream order,
   * so the n-th final text block of a message is the n-th streamed one.
   */
  private claimItemId(turn: LiveTurn, messageId: string, type: 'text' | 'thinking'): string {
    const key = `${type}:${messageId}`
    const index = turn.finalCounts.get(key) ?? 0
    turn.finalCounts.set(key, index + 1)
    const streamCounts = type === 'text' ? turn.textCounts : turn.reasoningCounts
    if (index >= (streamCounts.get(messageId) ?? 0)) streamCounts.set(messageId, index + 1)
    return type === 'text' ? textItemId(messageId, index) : reasoningItemId(messageId, index)
  }

  private publishLiveUsage(runner: SessionRunner, turn: LiveTurn, usage: ClaudeTokenUsage, messageId: string): void {
    // Each content block repeats its message's usage; count a message once.
    if (turn.usageMessageIds.has(messageId)) return
    turn.usageMessageIds.add(messageId)
    turn.usage = addUsage(turn.usage, usage)
    runner.totalUsage = addUsage(runner.totalUsage, usage)
    runner.lastUsage = usage
    this.publishUsage(runner, turn)
  }

  private publishUsage(runner: SessionRunner, turn: LiveTurn): void {
    if (!runner.lastUsage) return
    this.emit('thread/tokenUsage/updated', {
      threadId: turn.threadId,
      turnId: turn.turnId,
      tokenUsage: {
        total: toCodexUsage(runner.totalUsage),
        last: toCodexUsage(runner.lastUsage),
        modelContextWindow: contextWindowFor(runner.contextWindow, runner.lastUsage),
      },
      ...(runner.savedReplyModel ? { replyModel: { model: runner.savedReplyModel, chosen: runner.chosenModel } } : {}),
    })
  }

  /** Records the model that wrote a reply, so the composer names the model that answers, not only the one picked. */
  private noteReplyModel(runner: SessionRunner, model: string): void {
    runner.model = model
    if (runner.savedReplyModel === model) return
    runner.savedReplyModel = model
    void this.store.update(runner.sessionId, { replyModel: { model, chosen: runner.chosenModel } })
  }

  private async interrupt(threadId: string) {
    const sessionId = toSessionId(threadId)
    const runner = this.runners.get(sessionId)
    const turn = runner?.activeTurn
    if (!runner || !turn) return {}
    turn.interrupted = true
    this.cancelRequests(turn.turnId)
    await runner.query.interrupt().catch(() => undefined)
    // Claude Code normally ends the turn with a result; do not wait forever.
    runner.interruptTimer = setTimeout(() => {
      if (runner.activeTurn === turn) {
        this.finishTurn(runner, 'interrupted')
        this.closeRunner(sessionId, { expected: runner })
      }
    }, INTERRUPT_SETTLE_MS)
    runner.interruptTimer.unref?.()
    return {}
  }

  // ── Questions (AskUserQuestion) ──

  private async askUser(
    runner: SessionRunner,
    toolUseId: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<QuestionOutcome> {
    const turn = runner.activeTurn
    const rawQuestions = Array.isArray(input.questions) ? input.questions.map(asRecord).filter(Boolean) as Array<Record<string, unknown>> : []
    if (!turn || rawQuestions.length === 0 || signal.aborted) return { kind: 'dismissed' }
    const questions = rawQuestions.map((question, index) => ({ id: `q${String(index)}`, text: readString(question.question) }))
    const id = ++this.nextRequestId
    const askedAtMs = Date.now()
    const pending: ClaudePendingServerRequest = {
      id,
      method: 'item/tool/requestUserInput',
      receivedAtIso: new Date(askedAtMs).toISOString(),
      params: {
        threadId: turn.threadId,
        turnId: turn.turnId,
        itemId: toolUseId,
        /** When Claude carries on without an answer; the card shows it. */
        expiresAtIso: new Date(askedAtMs + QUESTION_ANSWER_WAIT_MS).toISOString(),
        questions: rawQuestions.map((question, index) => ({
          id: `q${String(index)}`,
          header: readString(question.header),
          question: readString(question.question),
          isOther: true,
          isSecret: false,
          multiSelect: question.multiSelect === true,
          options: (Array.isArray(question.options) ? question.options : []).map(asRecord).filter(Boolean).map((option) => ({
            label: readString(option?.label),
            description: readString(option?.description),
            // Mockups and code keep their leading whitespace.
            ...(typeof option?.preview === 'string' && option.preview.trim() ? { preview: option.preview } : {}),
          })),
        })),
      },
    }
    const outcome = await new Promise<QuestionOutcome>((resolve) => {
      const away = setTimeout(() => resolve({ kind: 'away' }), QUESTION_ANSWER_WAIT_MS)
      away.unref?.()
      const settle = (value: QuestionOutcome) => {
        clearTimeout(away)
        resolve(value)
      }
      this.questions.set(id, { pending, questions, resolve: settle })
      signal.addEventListener('abort', () => settle({ kind: 'dismissed' }), { once: true })
      this.emit('server/request', pending)
    })
    if (this.questions.delete(id)) {
      this.emit('server/request/resolved', {
        id, method: pending.method, threadId: turn.threadId, mode: outcome.kind === 'answered' ? 'manual' : 'cancelled', resolvedAtIso: new Date().toISOString(),
      })
    }
    return outcome
  }

  private async askComputerUsePermission(
    runner: SessionRunner,
    itemId: string,
    title: string,
    reason: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const turn = runner.activeTurn
    if (!turn || signal.aborted) return false
    if (this.computerUseAllowedThreads.has(turn.threadId)) return true
    const id = ++this.nextRequestId
    const pending: ClaudePendingServerRequest = {
      id,
      method: 'item/permissions/requestApproval',
      receivedAtIso: new Date().toISOString(),
      params: {
        threadId: turn.threadId,
        turnId: turn.turnId,
        itemId,
        title,
        reason,
        permissionKind: 'computerUse',
        availableDecisions: ['accept', 'acceptForSession', 'decline'],
      },
    }
    const accepted = await new Promise<boolean>((resolve) => {
      this.permissions.set(id, { pending, resolve })
      signal.addEventListener('abort', () => resolve(false), { once: true })
      this.emit('server/request', pending)
    })
    if (this.permissions.delete(id)) {
      this.emit('server/request/resolved', {
        id, method: pending.method, threadId: turn.threadId, mode: accepted ? 'manual' : 'cancelled', resolvedAtIso: new Date().toISOString(),
      })
    }
    return accepted
  }

  private cancelRequests(turnId: string): void {
    for (const [id, request] of this.questions) {
      if (asRecord(request.pending.params)?.turnId !== turnId) continue
      request.resolve({ kind: 'dismissed' })
      if (this.questions.delete(id)) {
        this.emit('server/request/resolved', {
          id, method: request.pending.method, threadId: readString(asRecord(request.pending.params)?.threadId),
          mode: 'cancelled', resolvedAtIso: new Date().toISOString(),
        })
      }
    }
    for (const [id, request] of this.permissions) {
      if (asRecord(request.pending.params)?.turnId !== turnId) continue
      request.resolve(false)
      if (this.permissions.delete(id)) {
        this.emit('server/request/resolved', {
          id, method: request.pending.method, threadId: readString(asRecord(request.pending.params)?.threadId),
          mode: 'cancelled', resolvedAtIso: new Date().toISOString(),
        })
      }
    }
  }

  /**
   * Chats whose Claude process is doing work a restart would stop: a reply, a
   * queued message, background tasks, or a session Claude Code itself reports as
   * busy. Restart recovery records these at shutdown alongside the turn events.
   */
  activeThreadIds(): string[] {
    return [...this.runners.values()]
      .filter((runner) => !runner.closed && (runnerIsBusy(runner) || isClaudeSessionActive(this.claudeSessionStates.get(runner.sessionId))))
      .map((runner) => runner.threadId)
  }

  listPendingServerRequests(): ClaudePendingServerRequest[] {
    return [...this.questions.values(), ...this.permissions.values()].map((request) => request.pending)
  }

  ownsServerRequest(id: unknown): boolean {
    return typeof id === 'number' && (this.questions.has(id) || this.permissions.has(id))
  }

  async respondToServerRequest(payload: unknown): Promise<void> {
    const body = asRecord(payload)
    const id = body?.id
    const permission = typeof id === 'number' ? this.permissions.get(id) : undefined
    if (permission && typeof id === 'number') {
      const decision = readString(asRecord(body?.result)?.decision)
      const threadId = readString(asRecord(permission.pending.params)?.threadId)
      if (decision === 'acceptForSession' && threadId) this.computerUseAllowedThreads.add(threadId)
      permission.resolve(decision === 'accept' || decision === 'acceptForSession')
      return
    }
    const request = typeof id === 'number' ? this.questions.get(id) : undefined
    if (!request || typeof id !== 'number') throw new Error('This Claude question is no longer waiting for an answer.')
    if (asRecord(body?.error)) {
      request.resolve({ kind: 'dismissed' })
      return
    }
    const rawAnswers = asRecord(asRecord(body?.result)?.answers) ?? {}
    const answers: Record<string, string> = {}
    for (const question of request.questions) {
      const values = asRecord(rawAnswers[question.id])?.answers
      const text = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string').join(', ') : ''
      if (question.text) answers[question.text] = text
    }
    request.resolve({ kind: 'answered', answers })
  }

  dispose(): void {
    this.disposed = true
    this.accounts.dispose()
    if (this.claudeSessionTimer) clearInterval(this.claudeSessionTimer)
    this.claudeSessionTimer = null
    if (this.limitWaitTimer) clearInterval(this.limitWaitTimer)
    this.limitWaitTimer = null
    this.cancelLogin()
    for (const sessionId of [...this.runners.keys()]) this.closeRunner(sessionId)
  }
}
