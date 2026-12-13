import { open, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { MAX_THREAD_OUTCOME_IDS, type ThreadOutcome } from '../api/threadOutcomes'
import { isClaudeThreadId } from '../utils/chatProvider'
import { replySummary } from '../utils/notificationText'
import { isSilentReply } from '../utils/silentReplies'
import { asRecord, GOAL_CONTINUATION_TAG, isInterruptMarker, normalizeCommandText, readString } from './claudeTranscript'

/**
 * GET /codex-api/thread-outcomes: the last reply of chats the inbox shows with no outcome of their
 * own, such as chats that finished in another app. Claude chats are read from the end of their
 * transcript, Codex chats from the app-server's turn summaries. Each answer is kept until its chat
 * changes, so opening the inbox again reads nothing. Nothing here writes.
 */

// ── Claude transcripts ──────────────────────────────────────────────────

/** Most chats' last reply is in their last few kilobytes; each further read doubles. */
const FIRST_TAIL_BYTES = 64 * 1024
/** A last reply further from the end than this is not worth the read. */
export const MAX_TAIL_BYTES = 8 * 1024 * 1024

const CHAIN_TYPES = new Set(['user', 'assistant', 'attachment', 'system'])

/** What one conversation entry means to a turn, read newest first. */
type Step =
  /** A person's message: the turn it starts is over, and the one before it begins. */
  | { kind: 'prompt' }
  | { kind: 'interrupt' }
  | { kind: 'other' }
  | { kind: 'reply'; text: string; endsTurn: boolean; failed: boolean; synthetic: boolean }

type ChainEntry = { uuid: string; parent: string; at: number | null; step: Step }

/** The kind of a user entry, as buildTurnsFromChain reads it: a prompt, an interrupt, or a tool result. */
function userStep(entry: Record<string, unknown>): Step {
  if (entry.isMeta === true || entry.isCompactSummary === true) return { kind: 'other' }
  const content = asRecord(entry.message)?.content
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    const texts: string[] = []
    let image = false
    for (const raw of content) {
      const block = asRecord(raw)
      if (block?.type === 'text') texts.push(readString(block.text))
      else if (block?.type === 'image') image = true
    }
    if (texts.length === 0 && !image) return { kind: 'other' }
    text = texts.join('\n')
  } else return { kind: 'other' }
  if (isInterruptMarker(text)) return { kind: 'interrupt' }
  if (text.trimStart().startsWith(GOAL_CONTINUATION_TAG)) return { kind: 'prompt' }
  // A slash command's local output is filed as a user message but is not a prompt.
  return normalizeCommandText(text) === null ? { kind: 'other' } : { kind: 'prompt' }
}

function assistantStep(entry: Record<string, unknown>): Step {
  const message = asRecord(entry.message)
  const content = message?.content
  let text = typeof content === 'string' ? content : ''
  let toolUse = false
  for (const raw of Array.isArray(content) ? content : []) {
    const block = asRecord(raw)
    if (block?.type === 'text' && readString(block.text).trim()) text = readString(block.text)
    else if (block?.type === 'tool_use') toolUse = true
  }
  return {
    kind: 'reply',
    text,
    endsTurn: !toolUse && message?.stop_reason !== 'tool_use',
    failed: entry.isApiErrorMessage === true,
    // Claude Code's own stand-ins, such as "No response requested." after an interrupt.
    synthetic: message?.model === '<synthetic>',
  }
}

/** One transcript line as an entry of the conversation chain, or null for anything else. */
function readChainEntry(line: string): ChainEntry | null {
  let entry: Record<string, unknown> | null
  try {
    entry = asRecord(JSON.parse(line))
  } catch {
    // A half-written last line while Claude is replying.
    return null
  }
  const type = readString(entry?.type)
  const uuid = readString(entry?.uuid)
  if (!entry || !uuid || !CHAIN_TYPES.has(type) || entry.isSidechain === true) return null
  const at = Date.parse(readString(entry.timestamp))
  return {
    uuid,
    parent: readString(entry.parentUuid) || readString(entry.logicalParentUuid),
    at: Number.isFinite(at) ? at : null,
    step: type === 'assistant' ? assistantStep(entry) : type === 'user' ? userStep(entry) : { kind: 'other' },
  }
}

/**
 * Follows a conversation from its newest entry back through parent links, as resolveMainChain
 * does, and stops at the final reply of the newest turn that finished: one Claude ended itself,
 * not interrupted, not failed, not stopped mid tool call, and not one whose last words were only
 * NO_REPLY (silentReplies.ts). Takes lines newest first.
 */
class LastReplyWalk {
  outcome: ThreadOutcome | null = null
  done = false
  /** Entries read but not reached yet: newer branches, or lines written out of order. */
  private readonly waiting = new Map<string, ChainEntry>()
  private readonly visited = new Set<string>()
  /** The entry the walk needs next; '' until the newest chain entry is read. */
  private next: string
  private turn = { replied: false, skipped: false, latestAt: null as number | null }

  constructor(endUuid: string | null) {
    this.next = endUuid ?? ''
  }

  /** Reads one line; true once the walk has its answer or ran out of conversation. */
  add(line: string): boolean {
    const entry = readChainEntry(line)
    if (!entry) return false
    if (!this.next) this.next = entry.uuid
    this.waiting.set(entry.uuid, entry)
    let current = this.waiting.get(this.next)
    while (current) {
      this.waiting.delete(current.uuid)
      if (this.visited.has(current.uuid)) return this.finish(null)
      this.visited.add(current.uuid)
      const outcome = this.visit(current)
      if (outcome) return this.finish(outcome)
      if (!current.parent) return this.finish(null)
      this.next = current.parent
      current = this.waiting.get(this.next)
    }
    return false
  }

  private finish(outcome: ThreadOutcome | null): true {
    this.outcome = outcome
    this.done = true
    return true
  }

  private visit(entry: ChainEntry): ThreadOutcome | null {
    const { step } = entry
    if (step.kind === 'prompt') {
      this.turn = { replied: false, skipped: false, latestAt: null }
      return null
    }
    if (entry.at !== null) this.turn.latestAt = Math.max(this.turn.latestAt ?? entry.at, entry.at)
    if (step.kind === 'interrupt') this.turn.skipped = true
    if (step.kind !== 'reply' || this.turn.skipped) return null
    if (step.failed) {
      this.turn.skipped = true
      return null
    }
    if (step.synthetic) return null
    if (!this.turn.replied) {
      this.turn.replied = true
      // The turn's last message asked for a tool: it is still running, or it never finished.
      if (!step.endsTurn) {
        this.turn.skipped = true
        return null
      }
    }
    // A turn whose last words were only NO_REPLY said nothing: the reply before it is the chat's last.
    if (step.text.trim() && isSilentReply(step.text)) {
      this.turn.skipped = true
      return null
    }
    const body = replySummary(step.text)
    if (!body) return null
    return { body, completedAt: this.turn.latestAt === null ? '' : new Date(this.turn.latestAt).toISOString() }
  }
}

/**
 * The final reply of the newest finished turn in a Claude transcript, read from the end of the
 * file: 64 KB first, then twice as much each time, up to `maxBytes`. `endUuid` ends the
 * conversation at that entry, as rolling a chat back does.
 */
export async function readTranscriptOutcome(
  path: string,
  options: { endUuid?: string | null; maxBytes?: number } = {},
): Promise<{ outcome: ThreadOutcome | null; bytesRead: number }> {
  const maxBytes = options.maxBytes ?? MAX_TAIL_BYTES
  const walk = new LastReplyWalk(options.endUuid ?? null)
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    let position = size
    let bytesRead = 0
    // The start of the region read last: the end of a line that begins further back.
    let carry = Buffer.alloc(0)
    while (position > 0 && bytesRead < maxBytes && !walk.done) {
      const length = Math.min(position, Math.max(FIRST_TAIL_BYTES, bytesRead), maxBytes - bytesRead)
      const start = position - length
      const chunk = Buffer.alloc(length)
      const { bytesRead: read } = await handle.read(chunk, 0, length, start)
      bytesRead += read
      const region = carry.length > 0 ? Buffer.concat([chunk.subarray(0, read), carry]) : chunk.subarray(0, read)
      let end = region.length
      while (end > 0 && !walk.done) {
        const newline = region.lastIndexOf(0x0a, end - 1)
        if (newline === -1) break
        if (newline + 1 < end) walk.add(region.toString('utf8', newline + 1, end))
        end = newline
      }
      carry = region.subarray(0, end)
      position = start
    }
    if (position === 0 && carry.length > 0 && !walk.done) walk.add(carry.toString('utf8'))
    return { outcome: walk.outcome, bytesRead }
  } finally {
    await handle.close()
  }
}

// ── Codex chats ─────────────────────────────────────────────────────────

type Rpc = (method: string, params: unknown) => Promise<unknown>

/** Turns looked through for one that finished with a reply. */
const CODEX_TURNS_PAGE = 5
const CODEX_TURN_PAGES = 2

/** A Codex turn's final reply, from a `summary` view of it; null when it did not finish or said nothing, or only NO_REPLY. */
export function codexTurnOutcome(value: unknown): ThreadOutcome | null {
  const turn = asRecord(value)
  if (readString(turn?.status) !== 'completed') return null
  const items = Array.isArray(turn?.items) ? turn.items.map(asRecord) : []
  let reply = ''
  for (const item of items) {
    if (item?.type !== 'agentMessage' || !readString(item.text).trim()) continue
    if (item.phase === 'final_answer' || !reply) reply = readString(item.text)
  }
  const body = isSilentReply(reply) ? '' : replySummary(reply)
  if (!body) return null
  const completedAt = typeof turn?.completedAt === 'number' ? new Date(turn.completedAt * 1000).toISOString() : ''
  return { body, completedAt }
}

function firstTurn(result: unknown): Record<string, unknown> | null {
  const data = asRecord(result)?.data
  return Array.isArray(data) ? asRecord(data[0]) : null
}

// ── Lookups ─────────────────────────────────────────────────────────────

/** Forgets the least recently used entry once it holds `limit`. */
export class LruCache<Key, Value> {
  private readonly entries = new Map<Key, Value>()

  constructor(private readonly limit: number) {}

  get size(): number {
    return this.entries.size
  }

  get(key: Key): Value | undefined {
    const value = this.entries.get(key)
    if (value === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, value)
    return value
  }

  set(key: Key, value: Value): void {
    this.entries.delete(key)
    this.entries.set(key, value)
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.limit) break
      this.entries.delete(oldest)
    }
  }
}

/** Where a Claude chat's transcript is, and the entry its conversation ends at once rolled back. */
export type TranscriptLocation = { path: string; endUuid: string | null }

export type ThreadOutcomeReaderOptions = {
  /** Null for a chat with no transcript. */
  locateClaudeTranscript: (threadId: string) => Promise<TranscriptLocation | null>
  /** A request to the Codex app-server. */
  codexRpc: Rpc
  /** Chats remembered per provider. */
  cacheSize?: number
  maxTailBytes?: number
  /** How long one chat may take before it is left out. */
  timeoutMs?: number
}

export type ThreadOutcomeReader = {
  read: (threadIds: string[]) => Promise<Record<string, ThreadOutcome>>
}

const DEFAULT_CACHE_SIZE = 500
const DEFAULT_TIMEOUT_MS = 5_000
/** Chats read at once. */
const CONCURRENCY = 4

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export function createThreadOutcomeReader(options: ThreadOutcomeReaderOptions): ThreadOutcomeReader {
  const cacheSize = options.cacheSize ?? DEFAULT_CACHE_SIZE
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  /** By transcript path, for the file version and end point it was read at. */
  const claudeCache = new LruCache<string, { mtimeMs: number; size: number; endUuid: string | null; outcome: ThreadOutcome | null }>(cacheSize)
  /** By chat id, for the newest turn it was read at. */
  const codexCache = new LruCache<string, { version: string; outcome: ThreadOutcome | null }>(cacheSize)

  const claudeOutcome = async (threadId: string): Promise<ThreadOutcome | null> => {
    const location = await options.locateClaudeTranscript(threadId)
    if (!location) return null
    const { mtimeMs, size } = await stat(location.path)
    const cached = claudeCache.get(location.path)
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size && cached.endUuid === location.endUuid) return cached.outcome
    const { outcome } = await readTranscriptOutcome(location.path, { endUuid: location.endUuid, maxBytes: options.maxTailBytes })
    claudeCache.set(location.path, { mtimeMs, size, endUuid: location.endUuid, outcome })
    return outcome
  }

  const codexOutcome = async (threadId: string): Promise<ThreadOutcome | null> => {
    // The newest turn without its items is the cheap check that nothing changed.
    const newest = firstTurn(await options.codexRpc('thread/turns/list', { threadId, limit: 1, itemsView: 'notLoaded' }))
    if (!newest) return null
    const version = [readString(newest.id), readString(newest.status), String(newest.completedAt ?? '')].join(':')
    const cached = codexCache.get(threadId)
    if (cached?.version === version) return cached.outcome
    let outcome: ThreadOutcome | null = null
    let cursor = ''
    for (let page = 0; page < CODEX_TURN_PAGES && !outcome; page += 1) {
      const result = asRecord(await options.codexRpc('thread/turns/list', {
        threadId,
        limit: CODEX_TURNS_PAGE,
        itemsView: 'summary',
        ...(cursor ? { cursor } : {}),
      }))
      for (const turn of Array.isArray(result?.data) ? result.data : []) {
        outcome = codexTurnOutcome(turn)
        if (outcome) break
      }
      cursor = readString(result?.nextCursor)
      if (!cursor) break
    }
    codexCache.set(threadId, { version, outcome })
    return outcome
  }

  return {
    async read(threadIds) {
      const outcomes: Record<string, ThreadOutcome> = {}
      let next = 0
      const worker = async () => {
        while (next < threadIds.length) {
          const threadId = threadIds[next++] ?? ''
          try {
            const outcome = await withTimeout(isClaudeThreadId(threadId) ? claudeOutcome(threadId) : codexOutcome(threadId), timeoutMs)
            if (outcome) outcomes[threadId] = outcome
          } catch {
            // A chat that cannot be read is left out, like an unknown one.
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, threadIds.length) }, worker))
      return outcomes
    },
  }
}

// ── Route ───────────────────────────────────────────────────────────────

/** Codex ids are UUIDs and Claude ids `claude-<session id>`; nothing that could name a path. */
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u

/**
 * The chats an `ids` parameter asks about: distinct, at most MAX_THREAD_OUTCOME_IDS, without
 * malformed ids, which like unknown ones are simply left out; or what is wrong with it.
 */
export function parseThreadOutcomeIds(value: string | null): { threadIds: string[] } | { error: string } {
  const listed = [...new Set((value ?? '').split(',').map((id) => id.trim()).filter(Boolean))]
  if (listed.length === 0) return { error: `ids is required: up to ${MAX_THREAD_OUTCOME_IDS.toString()} chat ids, separated by commas.` }
  if (listed.length > MAX_THREAD_OUTCOME_IDS) return { error: `ids may list at most ${MAX_THREAD_OUTCOME_IDS.toString()} chats.` }
  return { threadIds: listed.filter((id) => THREAD_ID.test(id)) }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Answers GET /codex-api/thread-outcomes; resolves false for any other request. */
export function createThreadOutcomeRoute(reader: ThreadOutcomeReader) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== '/codex-api/thread-outcomes' || req.method !== 'GET') return false
    const parsed = parseThreadOutcomeIds(url.searchParams.get('ids'))
    if ('error' in parsed) {
      sendJson(res, 400, { error: parsed.error })
      return true
    }
    sendJson(res, 200, { data: { outcomes: await reader.read(parsed.threadIds) } })
    return true
  }
}
