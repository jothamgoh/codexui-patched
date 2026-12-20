import type {
  ModelInfo,
  SessionInfo,
  SessionMessageAssistantTool,
  SessionMessageInfo,
} from '@opencode/client'

/**
 * Maps OpenCode V2 sessions, messages and tool calls onto the Codex thread shapes the CodexUI
 * frontend renders. Pure functions, shared by history reads and the live event stream.
 */

export type ThreadItem = Record<string, unknown>

export const OPENCODE_THREAD_PREFIX = 'opencode-'
export const OPENCODE_MODEL_PREFIX = 'opencode:'
export const OPENCODE_MODEL_PROVIDER = 'opencode'

export type OpenCodeModelRef = { providerID: string; id: string }

/** How long an OpenCode provider that ran out of credit or hit a limit is passed over for new work. */
export const OPENCODE_LIMIT_MEMORY_MS = 30 * 60_000

/** A reply that failed at a limit: on which provider's model, of what type, and when. */
export type OpenCodeLimitFailure = { providerID: string; modelID: string; type: string; atMs: number }

/**
 * Whether a failed reply's error (Session.StructuredError) is for want of credit or at a limit: a
 * free tier's, a plan's, a budget's or a rate limit, as OpenCode's `provider.*-limit` and
 * `provider.quota` types, or HTTP 402 or 429, say.
 */
export function isOpenCodeLimitError(error: unknown): boolean {
  const record = asRecord(error)
  if (record?.status === 402 || record?.status === 429) return true
  const type = typeof record?.type === 'string' ? record.type : ''
  return /^provider\.(?:[a-z-]+-limit|quota)$/u.test(type)
}

export type OpenCodeTurn = {
  id: string
  items: ThreadItem[]
  status: 'completed' | 'interrupted' | 'failed' | 'inProgress'
  error: { message: string; codexErrorInfo: null; additionalDetails: null } | null
  startedAtMs: number | null
  completedAtMs: number | null
}

export type CodexTokenUsage = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export function isOpenCodeThreadId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(OPENCODE_THREAD_PREFIX)
}

export function isOpenCodeModelId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(OPENCODE_MODEL_PREFIX)
}

export function toSessionId(threadId: string): string {
  return threadId.slice(OPENCODE_THREAD_PREFIX.length)
}

export function toThreadId(sessionId: string): string {
  return `${OPENCODE_THREAD_PREFIX}${sessionId}`
}

export function toModelId(model: OpenCodeModelRef): string {
  return `${OPENCODE_MODEL_PREFIX}${model.providerID}/${model.id}`
}

/** `opencode:deepseek/deepseek-flash` → { providerID: 'deepseek', id: 'deepseek-flash' }. Model ids may hold slashes. */
export function parseModelId(modelId: string): OpenCodeModelRef | null {
  if (!isOpenCodeModelId(modelId)) return null
  const rest = modelId.slice(OPENCODE_MODEL_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash === rest.length - 1) return null
  return { providerID: rest.slice(0, slash), id: rest.slice(slash + 1) }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function firstLine(value: unknown, limit = 200): string {
  const line = readString(value).split('\n').find((part) => part.trim()) ?? ''
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

/** A model/list row for one OpenCode model, in the shape Codex and Claude models use. */
export function modelRow(model: ModelInfo, providerName: string): Record<string, unknown> {
  const efforts = model.variants.map((variant) => variant.id).filter((id) => id !== 'default')
  const preferred = model.experimental?.defaultVariant
  return {
    id: toModelId({ providerID: model.providerID, id: model.id }),
    model: toModelId({ providerID: model.providerID, id: model.id }),
    displayName: model.name,
    description: providerName,
    modelProvider: OPENCODE_MODEL_PROVIDER,
    providerName,
    isDefault: false,
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: preferred && efforts.includes(preferred) ? preferred : null,
    contextWindow: model.limit.context,
  }
}

/**
 * OpenCode's token counts as Codex's. OpenCode counts the prompt in three parts (new, read from the
 * cache, written to it); Codex's input is the whole prompt, as Claude's is, so the context meter and
 * the condenser read the same.
 */
export function toCodexUsage(tokens: SessionInfo['tokens'] | undefined): CodexTokenUsage {
  const cached = readNumber(tokens?.cache?.read)
  const input = readNumber(tokens?.input) + cached + readNumber(tokens?.cache?.write)
  const output = readNumber(tokens?.output)
  const reasoning = readNumber(tokens?.reasoning)
  return {
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    reasoningOutputTokens: reasoning,
    totalTokens: input + output + reasoning,
  }
}

// ── Tool calls ───────────────────────────────────────────────────────────

type ToolState = SessionMessageAssistantTool['state']

/** A tool call as the live stream and history both know it. */
export type OpenCodeToolCall = {
  id: string
  name: string
  input: Record<string, unknown>
  /** null while it runs. */
  outcome: { ok: boolean; text: string; metadata: Record<string, unknown> } | null
}

export function toolCallFromPart(part: SessionMessageAssistantTool): OpenCodeToolCall {
  const state: ToolState = part.state
  const input = asRecord('input' in state ? state.input : null) ?? {}
  if (state.status === 'completed' || state.status === 'error') {
    const content = state.content ?? []
    const text = content.map((block) => readString(asRecord(block)?.text)).filter(Boolean).join('\n')
    const ok = state.status === 'completed'
    const errorText = state.status === 'error' ? readString(state.error.message) : ''
    return { id: part.id, name: part.name, input, outcome: { ok, text: ok ? text : (errorText || text), metadata: asRecord(state.metadata) ?? {} } }
  }
  return { id: part.id, name: part.name, input, outcome: null }
}

/** Tool output read from a tool.success / tool.failed event's content. */
export function toolOutcomeFromEvent(data: Record<string, unknown>, ok: boolean): NonNullable<OpenCodeToolCall['outcome']> {
  const content = Array.isArray(data.content) ? data.content : []
  const text = content.map((block) => readString(asRecord(block)?.text)).filter(Boolean).join('\n')
  const error = readString(asRecord(data.error)?.message)
  return { ok, text: ok ? text : (error || text || 'The tool failed.'), metadata: asRecord(data.metadata) ?? {} }
}

const MAX_TOOL_OUTPUT_CHARS = 64 * 1024

function capOutput(text: string): string {
  return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… (output cut)` : text
}

function lines(text: string, mark: '+' | '-'): string[] {
  return text === '' ? [] : text.replace(/\n$/u, '').split('\n').map((line) => `${mark}${line}`)
}

/** A unified diff for one edit or write, from the call's own input. */
export function editDiff(name: string, input: Record<string, unknown>): string {
  if (name === 'write') return ['@@', ...lines(readString(input.content), '+')].join('\n')
  const removed = lines(readString(input.oldString), '-')
  const added = lines(readString(input.newString), '+')
  return ['@@', ...removed, ...added].join('\n')
}

const FILE_TOOLS = new Set(['edit', 'write', 'patch', 'multiedit'])

const TOOL_LABELS: Record<string, string> = {
  read: 'Read',
  glob: 'Find files',
  grep: 'Search',
  list: 'List folder',
  skill: 'Skill',
  execute: 'Code',
  todowrite: 'To-dos',
  todoread: 'To-dos',
}

function toolDetail(call: OpenCodeToolCall): string {
  const input = call.input
  return firstLine(input.path) || firstLine(input.pattern) || firstLine(input.id) || firstLine(input.description) || 'OpenCode'
}

/** The Codex thread item for one OpenCode tool call. */
export function toolItem(call: OpenCodeToolCall, cwd: string, options: { interrupted?: boolean } = {}): ThreadItem {
  const { outcome } = call
  const interrupted = options.interrupted === true
  const status = outcome ? (outcome.ok ? 'completed' : 'failed') : (interrupted ? 'failed' : 'inProgress')

  if (call.name === 'shell' || call.name === 'bash') {
    const exit = outcome?.metadata.exit
    const description = firstLine(call.input.description)
    return {
      type: 'commandExecution',
      id: call.id,
      command: readString(call.input.command),
      ...(description ? { description } : {}),
      cwd,
      status: outcome ? (outcome.ok && (exit === undefined || exit === 0) ? 'completed' : 'failed') : (interrupted ? 'interrupted' : 'inProgress'),
      aggregatedOutput: capOutput(outcome?.text ?? ''),
      exitCode: outcome ? (typeof exit === 'number' ? exit : (outcome.ok ? 0 : 1)) : null,
    }
  }

  if (FILE_TOOLS.has(call.name)) {
    const path = readString(call.input.path) || readString(call.input.filePath)
    return {
      type: 'fileChange',
      id: call.id,
      status: outcome ? (outcome.ok ? 'completed' : 'failed') : (interrupted ? 'declined' : 'inProgress'),
      changes: outcome?.ok && path
        ? [{ path, kind: { type: call.name === 'write' ? 'add' : 'update', move_path: null }, diff: editDiff(call.name, call.input) }]
        : [],
    }
  }

  if (call.name === 'webfetch') {
    const url = readString(call.input.url)
    return { type: 'webSearch', id: call.id, query: url, action: { type: 'openPage', url }, status }
  }
  if (call.name === 'websearch') {
    const query = firstLine(call.input.query, 300)
    return { type: 'webSearch', id: call.id, query, action: { type: 'search', query }, status }
  }

  if (call.name === 'task' || call.name === 'agent') {
    const kind = outcome ? (outcome.ok ? 'completed' : 'interrupted') : (interrupted ? 'interrupted' : 'started')
    return {
      type: 'subAgentActivity',
      id: call.id,
      kind,
      name: readString(call.input.subagent_type) || readString(call.input.agent) || 'Agent',
      prompt: readString(call.input.description) || firstLine(call.input.prompt, 600),
      agentThreadId: null,
    }
  }

  if (call.name === 'question') {
    const questions = Array.isArray(call.input.questions) ? call.input.questions.map(asRecord) : []
    const answers = Array.isArray(outcome?.metadata.answers) ? outcome.metadata.answers : []
    return {
      type: 'askedQuestions',
      id: call.id,
      status,
      questions: questions.flatMap((question, index) => question ? [{
        header: readString(question.header),
        question: readString(question.question),
        answer: (Array.isArray(answers[index]) ? answers[index] as unknown[] : []).filter((value): value is string => typeof value === 'string').join(', '),
      }] : []),
    }
  }

  const result = outcome
    ? (outcome.ok ? { result: { content: [{ type: 'text', text: capOutput(outcome.text) }] }, error: null } : { result: null, error: { message: outcome.text || 'The tool call failed.' } })
    : { result: null, error: null }
  return {
    type: 'mcpToolCall',
    id: call.id,
    server: toolDetail(call),
    tool: TOOL_LABELS[call.name] ?? call.name,
    arguments: call.input,
    status,
    ...result,
  }
}

// ── Messages ─────────────────────────────────────────────────────────────

export function textItemId(messageId: string, index: number): string {
  return `${messageId}:text:${String(index)}`
}

export function reasoningItemId(messageId: string, index: number): string {
  return `${messageId}:reasoning:${String(index)}`
}

type UserMessage = Extract<SessionMessageInfo, { type: 'user' }>

export function userMessageItem(message: Pick<UserMessage, 'id' | 'text' | 'files'>): ThreadItem {
  const images = (message.files ?? [])
    .filter((file) => file.mime.startsWith('image/'))
    .map((file) => ({ type: 'image', url: `data:${file.mime};base64,${file.data}` }))
  return {
    type: 'userMessage',
    id: message.id,
    content: [...(message.text ? [{ type: 'text', text: message.text }] : []), ...images],
  }
}

function turnError(message: string): OpenCodeTurn['error'] {
  return { message, codexErrorInfo: null, additionalDetails: null }
}

/**
 * Turns from a session's messages, oldest first. A user message opens a turn; an idle message
 * closes it with its outcome. `liveTurnId` keeps the last turn running while a reply streams.
 */
export function buildTurns(messages: readonly SessionMessageInfo[], cwd: string, options: { liveTurnId?: string | null } = {}): OpenCodeTurn[] {
  const turns: OpenCodeTurn[] = []
  let current: OpenCodeTurn | null = null
  const open = (id: string, atMs: number): OpenCodeTurn => {
    const turn: OpenCodeTurn = { id, items: [], status: 'inProgress', error: null, startedAtMs: atMs, completedAtMs: null }
    turns.push(turn)
    return turn
  }
  for (const message of messages) {
    if (message.type === 'user') {
      // A message sent while a reply ran steered it: it joins that turn.
      if (!current || current.status !== 'inProgress') current = open(message.id, message.time.created)
      current.items.push(userMessageItem(message))
      continue
    }
    if (message.type === 'assistant') {
      current ??= open(message.id, message.time.created)
      // Live events number texts and reasonings each from 0 within a message; ids match them.
      let texts = 0
      let reasonings = 0
      message.content.forEach((part) => {
        if (part.type === 'text') {
          const id = textItemId(message.id, texts++)
          if (part.text) current?.items.push({ type: 'agentMessage', id, text: part.text })
        } else if (part.type === 'reasoning') {
          const id = reasoningItemId(message.id, reasonings++)
          if (part.text) current?.items.push({ type: 'reasoning', id, summary: [part.text], content: [] })
        } else if (part.type === 'tool') {
          current?.items.push(toolItem(toolCallFromPart(part), cwd))
        }
      })
      continue
    }
    if (message.type === 'compaction') {
      // A condense mid-reply is part of that reply. One between replies is a turn of its own, over
      // with its summary, so a message after it starts a reply of its own. One that failed shows
      // nothing: the chat tries again after its next reply.
      const turn: OpenCodeTurn = current ?? open(message.id, message.time.created)
      // Its summary goes with the mark, for a channel's next chat to be handed (channelHandover.ts).
      if (message.status === 'completed') turn.items.push({ type: 'contextCompaction', id: message.id, ...(message.summary ? { summary: message.summary } : {}) })
      if (turn !== current && message.status !== 'running') {
        turn.status = 'completed'
        turn.completedAtMs = message.time.created
      }
      continue
    }
    if (message.type === 'idle' && current) {
      current.status = message.outcome === 'succeeded' ? 'completed' : message.outcome === 'interrupted' ? 'interrupted' : 'failed'
      if (message.outcome === 'failed') current.error = turnError(readString(asRecord(message.error)?.message) || 'OpenCode stopped with an error.')
      current.completedAtMs = message.time.created
      // Tool calls still open when a reply stopped did not finish.
      if (current.status !== 'completed') {
        current.items = current.items.map((item) => item.status === 'inProgress' ? { ...item, status: 'failed' } : item)
      }
      current = null
    }
  }
  const last = turns.at(-1)
  if (last && last.status === 'inProgress' && options.liveTurnId !== undefined && last.id !== options.liveTurnId) {
    // History ends mid-reply but nothing runs: the reply was cut off.
    last.status = 'interrupted'
  }
  return turns
}

/** The first prompt of a session, for list previews. */
export function firstPrompt(messages: readonly SessionMessageInfo[]): string {
  const first = messages.find((message) => message.type === 'user')
  return first?.type === 'user' ? firstLine(first.text, 300) : ''
}

// ── Composer input ───────────────────────────────────────────────────────

export type PromptFile = { uri: string; name?: string }

/** Composer input in Codex shape → OpenCode prompt text and file attachments. */
export function promptFromInput(input: unknown): { text: string; files: PromptFile[] } | null {
  const blocks = Array.isArray(input) ? input : []
  const texts: string[] = []
  const files: PromptFile[] = []
  for (const block of blocks) {
    const record = asRecord(block)
    if (!record) continue
    if (record.type === 'text' && readString(record.text)) texts.push(readString(record.text))
    else if (record.type === 'image' || record.type === 'localImage') {
      const url = readString(record.url) || readString(record.path)
      if (url.startsWith('data:')) files.push({ uri: url })
      else if (url.startsWith('file://')) files.push({ uri: url })
      else if (url.startsWith('/')) files.push({ uri: `file://${encodeURI(url)}` })
    }
  }
  const text = texts.join('\n')
    .replace(/my request for (?:codex|claude)/giu, 'My request for OpenCode')
    .replace(/from an earlier (?:Codex|Claude) response/giu, 'from an earlier response')
  if (!text.trim() && files.length === 0) return null
  return { text, files }
}
