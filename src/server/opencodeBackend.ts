import { homedir } from 'node:os'
import { OpenCode, type ModelInfo, type OpenCodeEvent, type SessionInfo, type SessionMessageInfo } from '@opencode/client'
import { Service } from '@opencode/client/service'
import { CONDENSE_TURN_FLAG, EXTERNAL_TURN_FLAG } from '../utils/turnAlerts'
import {
  OPENCODE_LIMIT_MEMORY_MS,
  OPENCODE_MODEL_PROVIDER,
  asRecord,
  buildTurns,
  firstPrompt,
  isOpenCodeLimitError,
  isOpenCodeModelId,
  isOpenCodeThreadId,
  modelRow,
  parseModelId,
  promptFromInput,
  reasoningItemId,
  readString,
  textItemId,
  toCodexUsage,
  toModelId,
  toSessionId,
  toThreadId,
  toolItem,
  toolOutcomeFromEvent,
  type CodexTokenUsage,
  type OpenCodeLimitFailure,
  type OpenCodeToolCall,
} from './opencodeTranscript'

type Notification = { method: string; params: unknown }
type NotificationListener = (notification: Notification) => void
export type OpenCodeClient = ReturnType<typeof OpenCode.make>

/** How the backend reaches the OpenCode service; tests pass their own. */
export type OpenCodeConnector = () => Promise<OpenCodeClient | null>

export type OpenCodeBackendOptions = {
  /**
   * A chat's own instructions, such as a channel's, or null for none. Read as CodexUI sends the chat
   * a message, so a change reaches it at its next reply, as a Claude chat's does.
   */
  chatInstructions?: (threadId: string) => Promise<string | null>
}

export type OpenCodeProviderStatus = {
  id: 'opencode'
  label: 'OpenCode'
  connected: boolean
  version: string | null
  notice: string | null
  providers: Array<{ id: string; name: string }>
}

export type OpenCodePendingServerRequest = {
  id: number
  method: string
  params: unknown
  receivedAtIso: string
}

const NOT_RUNNING_MESSAGE = "OpenCode isn't running on this computer. Open the OpenCode app, then try again."
const SERVER_REQUEST_ID_BASE = 1_800_000_000
const RECONNECT_MIN_MS = 2_000
const RECONNECT_MAX_MS = 30_000
const STATUS_CACHE_MS = 10_000
const MODELS_CACHE_MS = 30_000
const MESSAGE_PAGE = 200
/** The events the backend acts on; the rest (token-by-token tool input, PTYs, files) stay on the server. */
const STREAM_EVENTS = [
  'session.inbox.enqueued', 'session.inbox.delivered', 'session.step.started', 'session.step.ended',
  'session.text.started', 'session.text.delta', 'session.text.ended',
  'session.reasoning.started', 'session.reasoning.delta', 'session.reasoning.ended',
  'session.tool.input.started', 'session.tool.called', 'session.tool.success', 'session.tool.failed',
  'session.usage.updated', 'session.renamed', 'session.archived', 'session.unarchived', 'session.deleted',
  'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted',
  'session.compaction.ended', 'session.compaction.failed',
  'form.created', 'form.replied', 'form.cancelled', 'permission.asked', 'permission.replied',
  'model.updated', 'provider.updated', 'integration.updated', 'credential.updated', 'credential.switched',
] as const
/** OpenCode chats run without asking first, like Claude chats in CodexUI (bypass permissions). */
const ALLOW_ALL = [{ action: '*', resource: '*', effect: 'allow' as const }]
/** The one entry of a chat's instructions CodexUI owns. */
const INSTRUCTIONS_KEY = 'codexui'

/** Finds the background service the OpenCode app (or `opencode service start`) runs. */
export const discoverOpenCode: OpenCodeConnector = async () => {
  const endpoint = await Service.discover()
  if (!endpoint) return null
  return OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
}

type LiveTool = OpenCodeToolCall & { started: boolean }

type LiveTurn = {
  threadId: string
  sessionId: string
  turnId: string
  cwd: string
  startedAtMs: number
  texts: Map<string, string>
  tools: Map<string, LiveTool>
  lastAgentText: string
  lastAgentItemId: string
  /** The quiet reply that condenses the chat (thread/compact/start), which nobody asked for. */
  condense: boolean
  /**
   * CodexUI sent a message into it. A reply only the OpenCode app or another CodexUI (a test copy)
   * started shows in the chat but never alerts (EXTERNAL_TURN_FLAG), as with Claude's terminal chats.
   */
  own: boolean
}

type PendingForm = {
  kind: 'form'
  pending: OpenCodePendingServerRequest
  sessionId: string
  formId: string
  fields: FormField[]
}

type FormField = {
  key: string
  type: string
  /** Label on the card to the value OpenCode accepts; it refuses the label. */
  valueByLabel: Map<string, string>
  /** The field applies only when these earlier answers match; OpenCode refuses an answer to one that doesn't. */
  when: Array<{ key: string; op: string; value: unknown }>
}

type FormAnswerValue = string | number | boolean | string[]

function readFormField(field: Record<string, unknown>): FormField {
  const records = (value: unknown) => (Array.isArray(value) ? value : []).map(asRecord).filter((item): item is Record<string, unknown> => item !== null)
  return {
    key: readString(field.key),
    type: readString(field.type),
    valueByLabel: new Map(records(field.options).map((option) => [readString(option.label) || readString(option.value), readString(option.value)])),
    when: records(field.when).map((rule) => ({ key: readString(rule.key), op: readString(rule.op), value: rule.value })),
  }
}

function formFieldApplies(field: FormField, answer: Record<string, FormAnswerValue>): boolean {
  return field.when.every(({ key, op, value }) => {
    const given = answer[key]
    if (given === undefined) return false
    const matches = Array.isArray(given) ? given.some((item) => item === value) : given === value
    return op === 'eq' ? matches : !matches
  })
}

type PendingPermission = {
  kind: 'permission'
  pending: OpenCodePendingServerRequest
  sessionId: string
  requestId: string
}

type Pending = PendingForm | PendingPermission

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  const message = readString(asRecord(error)?.message)
  return message || fallback
}

function isConnectionError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message} ${String((error as { cause?: unknown }).cause ?? '')}` : String(error)
  return /ECONNREFUSED|fetch failed|ECONNRESET|socket hang up|UnauthorizedError|401/u.test(text)
}

function seconds(ms: number | null | undefined): number | null {
  return typeof ms === 'number' && Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

/**
 * OpenCode chats for CodexUI. Talks to the OpenCode V2 service over its HTTP API and event stream
 * and speaks the Codex app-server protocol, so the router can treat it like Codex and Claude:
 * `opencode-<session id>` chats and `opencode:<provider>/<model>` models.
 */
export class OpenCodeBackend {
  private client: OpenCodeClient | null = null
  private connecting: Promise<OpenCodeClient | null> | null = null
  private readonly listeners = new Set<NotificationListener>()
  private readonly live = new Map<string, LiveTurn>()
  /** Messages CodexUI sent whose reply hasn't started yet. */
  private readonly ownInputs = new Set<string>()
  private readonly pending = new Map<number, Pending>()
  private readonly contextWindows = new Map<string, number>()
  private readonly lastStepUsage = new Map<string, CodexTokenUsage>()
  /** Inbox ids of condenses on their way, so each starts its quiet reply when OpenCode takes it in. */
  private readonly condenseInputs = new Set<string>()
  private nextRequestId = SERVER_REQUEST_ID_BASE
  private streamAbort: AbortController | null = null
  private streamTimer: NodeJS.Timeout | null = null
  private reconnectMs = RECONNECT_MIN_MS
  /** The stream's end was logged: CodexUI always listens, so an OpenCode that stays away is logged once. */
  private streamEndLogged = false
  private disposed = false
  private statusCache: { at: number; value: OpenCodeProviderStatus } | null = null
  private modelsCache: { at: number; value: Record<string, unknown>[] } | null = null
  /** Replies that failed for want of credit or at a limit in the last 30 minutes, oldest first. */
  private limitFailed: OpenCodeLimitFailure[] = []
  /** Each chat's model as CodexUI last saw it, by session, so a limit is remembered against it at once. */
  private readonly sessionModels = new Map<string, { providerID: string; id: string }>()
  /** The instructions CodexUI last gave each chat, by session, so an unchanged text isn't sent again. */
  private readonly instructed = new Map<string, string>()
  private readonly chatInstructions: OpenCodeBackendOptions['chatInstructions']

  constructor(private readonly connect: OpenCodeConnector = discoverOpenCode, options: OpenCodeBackendOptions = {}) {
    this.chatInstructions = options.chatInstructions
  }

  // ── Connection ──

  private async getClient(): Promise<OpenCodeClient | null> {
    if (this.client) return this.client
    this.connecting ??= this.connect()
      .catch((error: unknown) => {
        console.warn('[opencode-backend] Could not reach OpenCode:', errorMessage(error, 'unknown error'))
        return null
      })
      .finally(() => { this.connecting = null })
    this.client = await this.connecting
    if (this.client && this.listeners.size > 0) this.startStream()
    return this.client
  }

  private async requireClient(): Promise<OpenCodeClient> {
    const client = await this.getClient()
    if (!client) throw new Error(NOT_RUNNING_MESSAGE)
    return client
  }

  /** Runs a request; a refused connection (the service restarted on a new port) finds it again once. */
  private async call<T>(work: (client: OpenCodeClient) => Promise<T>): Promise<T> {
    const client = await this.requireClient()
    try {
      return await work(client)
    } catch (error) {
      if (!isConnectionError(error)) throw error
      this.forgetClient()
      const again = await this.requireClient()
      return work(again)
    }
  }

  private forgetClient(): void {
    this.client = null
    this.statusCache = null
    this.stopStream()
  }

  // ── Notifications ──

  onNotification(listener: NotificationListener): () => void {
    this.listeners.add(listener)
    if (this.listeners.size === 1) void this.getClient().then(() => this.startStream())
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.stopStream()
    }
  }

  private emit(method: string, params: unknown): void {
    for (const listener of this.listeners) {
      try {
        listener({ method, params })
      } catch (error) {
        console.warn('[opencode-backend] Notification listener failed:', errorMessage(error, 'unknown error'))
      }
    }
  }

  private startStream(): void {
    if (this.streamAbort || this.disposed || this.listeners.size === 0) return
    const abort = new AbortController()
    this.streamAbort = abort
    void (async () => {
      try {
        const client = await this.requireClient()
        const iterator = client.event.subscribe({ types: STREAM_EVENTS })[Symbol.asyncIterator]()
        // Subscriptions end when their iterator returns; nothing else cancels them.
        abort.signal.addEventListener('abort', () => { void iterator.return?.() }, { once: true })
        for (;;) {
          const next = await iterator.next()
          if (next.done || abort.signal.aborted) break
          this.reconnectMs = RECONNECT_MIN_MS
          this.streamEndLogged = false
          this.handleEvent(next.value)
        }
      } catch (error) {
        if (!abort.signal.aborted && !this.streamEndLogged) console.warn('[opencode-backend] Event stream ended; trying again until OpenCode is back:', errorMessage(error, 'unknown error'))
        this.streamEndLogged = true
      } finally {
        if (this.streamAbort === abort) {
          this.streamAbort = null
          this.scheduleReconnect()
        }
      }
    })()
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.listeners.size === 0 || this.streamTimer) return
    // The service may have restarted on another port: find it again.
    this.client = null
    this.streamTimer = setTimeout(() => {
      this.streamTimer = null
      void this.getClient().then(() => this.startStream())
    }, this.reconnectMs)
    this.streamTimer.unref?.()
    this.reconnectMs = Math.min(this.reconnectMs * 2, RECONNECT_MAX_MS)
  }

  private stopStream(): void {
    this.streamAbort?.abort()
    this.streamAbort = null
    if (this.streamTimer) clearTimeout(this.streamTimer)
    this.streamTimer = null
  }

  // ── Live events ──

  private beginTurn(sessionId: string, turnId: string, cwd = ''): LiveTurn {
    const existing = this.live.get(sessionId)
    if (existing) return existing
    const condense = this.condenseInputs.delete(turnId)
    const own = this.ownInputs.delete(turnId)
    const turn: LiveTurn = {
      threadId: toThreadId(sessionId),
      sessionId,
      turnId,
      cwd,
      startedAtMs: Date.now(),
      texts: new Map(),
      tools: new Map(),
      lastAgentText: '',
      lastAgentItemId: '',
      condense,
      own,
    }
    this.live.set(sessionId, turn)
    this.emit('turn/started', {
      threadId: turn.threadId,
      turn: { id: turnId, items: [], status: 'inProgress', error: null, startedAt: new Date(turn.startedAtMs).toISOString() },
      ...(condense ? { [CONDENSE_TURN_FLAG]: true } : {}),
    })
    this.emit('thread/status/changed', { threadId: turn.threadId, status: { type: 'active' } })
    return turn
  }

  /**
   * Ends the chat's reply. One that failed for want of credit or at a limit says so as Codex does,
   * with `codexErrorInfo: 'usageLimitExceeded'`, so a channel's backup can cover (channelCover.ts).
   */
  private finishTurn(sessionId: string, status: 'completed' | 'interrupted' | 'failed', message = '', limited = false): void {
    const turn = this.live.get(sessionId)
    if (!turn) return
    this.live.delete(sessionId)
    for (const tool of turn.tools.values()) {
      if (tool.started && !tool.outcome) {
        this.emit('item/completed', { threadId: turn.threadId, turnId: turn.turnId, item: toolItem(tool, turn.cwd, { interrupted: true }) })
      }
    }
    const completedAtMs = Date.now()
    const durationMs = Math.max(0, completedAtMs - turn.startedAtMs)
    this.emit('turn/completed', {
      threadId: turn.threadId,
      ...(turn.condense ? { [CONDENSE_TURN_FLAG]: true } : {}),
      ...(turn.own || turn.condense ? {} : { [EXTERNAL_TURN_FLAG]: true }),
      durationMs,
      turn: {
        id: turn.turnId,
        items: turn.lastAgentText ? [{ type: 'agentMessage', id: turn.lastAgentItemId, text: turn.lastAgentText, phase: 'final_answer' }] : [],
        status,
        error: status === 'failed' ? { message: message || 'OpenCode stopped with an error.', codexErrorInfo: limited ? 'usageLimitExceeded' : null, additionalDetails: null } : null,
        startedAt: new Date(turn.startedAtMs).toISOString(),
        completedAt: new Date(completedAtMs).toISOString(),
        durationMs,
      },
    })
    this.emit('thread/status/changed', { threadId: turn.threadId, status: { type: 'idle' } })
    this.cancelPending(sessionId)
  }

  /** The live turn of a session, opened when an event shows a reply already running. */
  private turnFor(sessionId: string, fallbackId: string): LiveTurn {
    return this.live.get(sessionId) ?? this.beginTurn(sessionId, fallbackId)
  }

  private handleEvent(event: OpenCodeEvent): void {
    const data = asRecord((event as { data?: unknown }).data) ?? {}
    const sessionId = readString(data.sessionID)
    const type = (event as { type: string }).type
    const item = (turn: LiveTurn, value: Record<string, unknown>) => ({ threadId: turn.threadId, turnId: turn.turnId, item: value })
    switch (type) {
      case 'server.connected':
        this.statusCache = null
        return
      case 'session.inbox.enqueued':
        if (readString(asRecord(data.item)?.type) === 'compaction' && readString(data.inboxID)) this.condenseInputs.add(readString(data.inboxID))
        return
      case 'session.inbox.delivered': {
        if (!sessionId) return
        const inboxId = readString(data.inboxID)
        const running = this.live.get(sessionId)
        // A message sent while the chat condensed comes in once that ends, in the same run: it is a
        // reply of its own, never part of the quiet condense reply.
        if (running?.condense && inboxId && inboxId !== running.turnId) this.finishTurn(sessionId, 'completed')
        this.turnFor(sessionId, inboxId)
        return
      }
      case 'session.compaction.ended': {
        const turn = this.live.get(sessionId)
        if (turn) this.emitItem(turn, { type: 'contextCompaction', id: turn.condense ? turn.turnId : `${turn.turnId}:compaction` })
        return
      }
      case 'session.compaction.failed':
        console.warn(`[opencode-backend] OpenCode could not condense chat ${toThreadId(sessionId)}: ${readString(asRecord(data.error)?.message) || 'no reason given'}`)
        return
      case 'session.step.started':
        if (sessionId) this.turnFor(sessionId, readString(data.assistantMessageID))
        return
      case 'session.text.started':
      case 'session.reasoning.started': {
        if (!sessionId) return
        const turn = this.turnFor(sessionId, readString(data.assistantMessageID))
        const messageId = readString(data.assistantMessageID)
        const ordinal = typeof data.ordinal === 'number' ? data.ordinal : 0
        if (type === 'session.text.started') {
          const id = textItemId(messageId, ordinal)
          turn.texts.set(id, '')
          this.emit('item/started', item(turn, { type: 'agentMessage', id, text: '' }))
        } else {
          const id = reasoningItemId(messageId, ordinal)
          turn.texts.set(id, '')
          this.emit('item/started', item(turn, { type: 'reasoning', id, summary: [], content: [] }))
        }
        return
      }
      case 'session.text.delta':
      case 'session.reasoning.delta': {
        const turn = this.live.get(sessionId)
        if (!turn) return
        const messageId = readString(data.assistantMessageID)
        const ordinal = typeof data.ordinal === 'number' ? data.ordinal : 0
        const delta = readString(data.delta)
        if (type === 'session.text.delta') {
          const itemId = textItemId(messageId, ordinal)
          turn.texts.set(itemId, `${turn.texts.get(itemId) ?? ''}${delta}`)
          this.emit('item/agentMessage/delta', { threadId: turn.threadId, turnId: turn.turnId, itemId, delta })
        } else {
          const itemId = reasoningItemId(messageId, ordinal)
          turn.texts.set(itemId, `${turn.texts.get(itemId) ?? ''}${delta}`)
          this.emit('item/reasoning/summaryTextDelta', { threadId: turn.threadId, turnId: turn.turnId, itemId, delta, summaryIndex: 0 })
        }
        return
      }
      case 'session.text.ended':
      case 'session.reasoning.ended': {
        const turn = this.live.get(sessionId)
        if (!turn) return
        const messageId = readString(data.assistantMessageID)
        const ordinal = typeof data.ordinal === 'number' ? data.ordinal : 0
        if (type === 'session.text.ended') {
          const id = textItemId(messageId, ordinal)
          const text = readString(data.text) || turn.texts.get(id) || ''
          turn.texts.delete(id)
          if (text) {
            turn.lastAgentText = text
            turn.lastAgentItemId = id
          }
          this.emit('item/completed', item(turn, { type: 'agentMessage', id, text }))
        } else {
          const id = reasoningItemId(messageId, ordinal)
          const text = readString(data.text) || turn.texts.get(id) || ''
          turn.texts.delete(id)
          this.emit('item/completed', item(turn, { type: 'reasoning', id, summary: text ? [text] : [], content: [] }))
        }
        return
      }
      case 'session.tool.input.started': {
        if (!sessionId) return
        const turn = this.turnFor(sessionId, readString(data.assistantMessageID))
        const id = readString(data.id)
        if (id) turn.tools.set(id, { id, name: readString(data.name), input: {}, outcome: null, started: false })
        return
      }
      case 'session.tool.called': {
        if (!sessionId) return
        const turn = this.turnFor(sessionId, readString(data.assistantMessageID))
        const id = readString(data.id)
        const tool = turn.tools.get(id) ?? { id, name: readString(data.name), input: {}, outcome: null, started: false }
        tool.input = asRecord(data.input) ?? {}
        tool.started = true
        turn.tools.set(id, tool)
        this.emit('item/started', item(turn, toolItem(tool, turn.cwd)))
        return
      }
      case 'session.tool.success':
      case 'session.tool.failed': {
        const turn = this.live.get(sessionId)
        const tool = turn?.tools.get(readString(data.id))
        if (!turn || !tool) return
        tool.outcome = toolOutcomeFromEvent(data, type === 'session.tool.success')
        if (!tool.started) {
          tool.started = true
          this.emit('item/started', item(turn, toolItem({ ...tool, outcome: null }, turn.cwd)))
        }
        this.emit('item/completed', item(turn, toolItem(tool, turn.cwd)))
        return
      }
      case 'session.step.ended': {
        const turn = this.live.get(sessionId)
        const tokens = asRecord(data.tokens)
        if (!turn || !tokens) return
        this.lastStepUsage.set(sessionId, toCodexUsage(tokens as SessionInfo['tokens']))
        return
      }
      case 'session.usage.updated': {
        if (!sessionId) return
        this.publishUsage(sessionId, asRecord(data.tokens) as SessionInfo['tokens'] | null, typeof data.cost === 'number' ? data.cost : null)
        return
      }
      case 'session.renamed':
        if (sessionId && readString(data.title)) this.emit('thread/name/updated', { threadId: toThreadId(sessionId), threadName: readString(data.title) })
        return
      case 'session.execution.succeeded':
        this.finishTurn(sessionId, 'completed')
        return
      case 'session.execution.interrupted':
        this.finishTurn(sessionId, 'interrupted')
        return
      case 'session.execution.failed': {
        const limited = Boolean(sessionId) && isOpenCodeLimitError(data.error)
        // Remembered first, at once when the chat's model is known, so whoever hears the reply end
        // finds its provider passed over already.
        if (limited) void this.rememberLimit(sessionId, readString(asRecord(data.error)?.type))
        this.finishTurn(sessionId, 'failed', readString(asRecord(data.error)?.message), limited)
        return
      }
      case 'session.archived':
        if (sessionId) this.emit('thread/archived', { threadId: toThreadId(sessionId) })
        return
      case 'session.unarchived':
        if (sessionId) this.emit('thread/unarchived', { threadId: toThreadId(sessionId) })
        return
      case 'session.deleted':
        if (sessionId) this.emit('thread/deleted', { threadId: toThreadId(sessionId) })
        return
      case 'form.created':
        this.openForm(asRecord(data.form))
        return
      case 'form.replied':
      case 'form.cancelled':
        this.settleForm(readString(data.id) || readString(asRecord(data.form)?.id), type === 'form.replied')
        return
      case 'permission.asked':
        this.openPermission(data)
        return
      case 'permission.replied':
        this.settlePermission(readString(data.id) || readString(data.requestID))
        return
      case 'model.updated':
      case 'provider.updated':
      case 'integration.updated':
      case 'credential.updated':
      case 'credential.switched':
        this.modelsCache = null
        this.statusCache = null
        return
      default:
    }
  }

  /** An item that starts and ends at once, such as the mark that the chat condensed. */
  private emitItem(turn: LiveTurn, item: Record<string, unknown>): void {
    this.emit('item/started', { threadId: turn.threadId, turnId: turn.turnId, item })
    this.emit('item/completed', { threadId: turn.threadId, turnId: turn.turnId, item })
  }

  /**
   * Remembers that the session's model hit a limit, so new work passes its provider over for a while:
   * at once when CodexUI knows the chat's model, else once OpenCode says which it is.
   */
  private async rememberLimit(sessionId: string, type: string): Promise<void> {
    const record = (model: { providerID: string; id: string }): void => {
      const now = Date.now()
      this.limitFailed = [...this.limitFailed.filter((failure) => now - failure.atMs < OPENCODE_LIMIT_MEMORY_MS), { providerID: model.providerID, modelID: model.id, type, atMs: now }]
    }
    const known = this.sessionModels.get(sessionId)
    if (known) {
      record(known)
      return
    }
    try {
      const model = (await this.call((client) => client.session.get({ sessionID: sessionId }))).model
      if (model) record(model)
    } catch (error) {
      console.warn('[opencode-backend] Could not tell which model hit a limit:', errorMessage(error, 'unknown error'))
    }
  }

  /** What the chat has cost so far, in US dollars, as OpenCode counts it; null when it can't be read. */
  async chatCost(threadId: string): Promise<number | null> {
    try {
      const session = await this.call((client) => client.session.get({ sessionID: toSessionId(threadId) }))
      return typeof session.cost === 'number' && Number.isFinite(session.cost) ? session.cost : null
    } catch {
      return null
    }
  }

  /** The replies that failed for want of credit or at a limit in the last 30 minutes. */
  limitFailures(): OpenCodeLimitFailure[] {
    const now = Date.now()
    return this.limitFailed.filter((failure) => now - failure.atMs < OPENCODE_LIMIT_MEMORY_MS)
  }

  private publishUsage(sessionId: string, tokens: SessionInfo['tokens'] | null, cost: number | null): void {
    const turnId = this.live.get(sessionId)?.turnId ?? ''
    const total = toCodexUsage(tokens ?? undefined)
    const last = this.lastStepUsage.get(sessionId) ?? total
    this.emit('thread/tokenUsage/updated', {
      threadId: toThreadId(sessionId),
      turnId,
      tokenUsage: { total, last, modelContextWindow: this.contextWindows.get(sessionId) ?? null },
      ...(cost === null ? {} : { costUsd: cost }),
    })
  }

  // ── Questions and permissions ──

  private openForm(form: Record<string, unknown> | null): void {
    const sessionId = readString(form?.sessionID)
    const formId = readString(form?.id)
    if (!form || !sessionId || !formId) return
    if ([...this.pending.values()].some((entry) => entry.kind === 'form' && entry.formId === formId)) return
    const turn = this.turnFor(sessionId, formId)
    const fields = (Array.isArray(form.fields) ? form.fields : []).map(asRecord).filter((field): field is Record<string, unknown> => field !== null)
    const toolCall = readString(asRecord(asRecord(form.metadata)?.tool)?.id)
    const id = ++this.nextRequestId
    const pending: OpenCodePendingServerRequest = {
      id,
      method: 'item/tool/requestUserInput',
      receivedAtIso: new Date().toISOString(),
      params: {
        threadId: turn.threadId,
        turnId: turn.turnId,
        itemId: toolCall || formId,
        questions: fields.map((field) => {
          const type = readString(field.type)
          const options = type === 'boolean'
            ? [{ label: 'Yes', description: '' }, { label: 'No', description: '' }]
            : (Array.isArray(field.options) ? field.options : []).map(asRecord).filter(Boolean).map((option) => ({
              label: readString(option?.label) || readString(option?.value),
              description: readString(option?.description),
            }))
          return {
            id: readString(field.key),
            header: readString(field.title).slice(0, 40),
            question: readString(field.description) || readString(field.title) || readString(form.title),
            isOther: options.length === 0 || field.custom === true,
            isSecret: false,
            multiSelect: type === 'multiselect',
            options,
          }
        }),
      },
    }
    this.pending.set(id, {
      kind: 'form',
      pending,
      sessionId,
      formId,
      fields: fields.map(readFormField),
    })
    this.emit('server/request', pending)
  }

  private settleForm(formId: string, answered: boolean): void {
    for (const [id, entry] of this.pending) {
      if (entry.kind !== 'form' || entry.formId !== formId) continue
      this.pending.delete(id)
      this.emit('server/request/resolved', {
        id, method: entry.pending.method, threadId: toThreadId(entry.sessionId), mode: answered ? 'manual' : 'cancelled', resolvedAtIso: new Date().toISOString(),
      })
    }
  }

  private openPermission(data: Record<string, unknown>): void {
    const sessionId = readString(data.sessionID)
    const requestId = readString(data.id)
    if (!sessionId || !requestId) return
    const turn = this.turnFor(sessionId, requestId)
    const action = readString(data.action)
    const resources = (Array.isArray(data.resources) ? data.resources : []).filter((value): value is string => typeof value === 'string')
    const id = ++this.nextRequestId
    const pending: OpenCodePendingServerRequest = {
      id,
      method: 'item/permissions/requestApproval',
      receivedAtIso: new Date().toISOString(),
      params: {
        threadId: turn.threadId,
        turnId: turn.turnId,
        itemId: requestId,
        title: readString(data.message) || `OpenCode asks to use ${action}`,
        reason: resources.join(', '),
        permissionKind: action,
        availableDecisions: ['accept', 'acceptForSession', 'decline'],
      },
    }
    this.pending.set(id, { kind: 'permission', pending, sessionId, requestId })
    this.emit('server/request', pending)
  }

  private settlePermission(requestId: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.kind !== 'permission' || entry.requestId !== requestId) continue
      this.pending.delete(id)
      this.emit('server/request/resolved', {
        id, method: entry.pending.method, threadId: toThreadId(entry.sessionId), mode: 'manual', resolvedAtIso: new Date().toISOString(),
      })
    }
  }

  private cancelPending(sessionId: string): void {
    for (const [id, entry] of this.pending) {
      if (entry.sessionId !== sessionId) continue
      this.pending.delete(id)
      this.emit('server/request/resolved', {
        id, method: entry.pending.method, threadId: toThreadId(sessionId), mode: 'cancelled', resolvedAtIso: new Date().toISOString(),
      })
    }
  }

  listPendingServerRequests(): OpenCodePendingServerRequest[] {
    return [...this.pending.values()].map((entry) => entry.pending)
  }

  ownsServerRequest(id: unknown): boolean {
    return typeof id === 'number' && this.pending.has(id)
  }

  async respondToServerRequest(payload: unknown): Promise<void> {
    const body = asRecord(payload)
    const id = body?.id
    const entry = typeof id === 'number' ? this.pending.get(id) : undefined
    if (!entry || typeof id !== 'number') throw new Error('This OpenCode question is no longer waiting for an answer.')
    if (entry.kind === 'permission') {
      const decision = readString(asRecord(body?.result)?.decision)
      const reply = decision === 'acceptForSession' ? 'always' : decision === 'accept' ? 'once' : 'reject'
      await this.call((client) => client.permission.reply({ sessionID: entry.sessionId, requestID: entry.requestId, decision: reply }))
      this.settlePermission(entry.requestId)
      return
    }
    if (asRecord(body?.error)) {
      await this.call((client) => client.session.form.cancel({ sessionID: entry.sessionId, formID: entry.formId })).catch(() => undefined)
      this.settleForm(entry.formId, false)
      return
    }
    const rawAnswers = asRecord(asRecord(body?.result)?.answers) ?? {}
    const answer: Record<string, FormAnswerValue> = {}
    for (const field of entry.fields) {
      if (!formFieldApplies(field, answer)) continue
      const values = (asRecord(rawAnswers[field.key])?.answers as unknown[] | undefined ?? [])
        .filter((value): value is string => typeof value === 'string')
        .map((value) => field.valueByLabel.get(value) ?? value)
      if (field.type === 'multiselect') answer[field.key] = values
      else if (field.type === 'boolean') answer[field.key] = /^y/iu.test(values[0] ?? '')
      else if (field.type === 'number' || field.type === 'integer') answer[field.key] = Number(values[0])
      else answer[field.key] = values.join(', ')
    }
    await this.call((client) => client.session.form.reply({ sessionID: entry.sessionId, formID: entry.formId, answer }))
    this.settleForm(entry.formId, true)
  }

  // ── Threads ──

  private threadPayload(session: SessionInfo, turns: unknown[] = [], preview = ''): Record<string, unknown> {
    const busy = this.live.has(session.id) || ((session.time.busy ?? 0) > (session.time.idle ?? 0))
    const title = session.title ?? ''
    return {
      id: toThreadId(session.id),
      preview: preview || title,
      name: title || null,
      modelProvider: OPENCODE_MODEL_PROVIDER,
      model: session.model ? toModelId(session.model) : null,
      createdAt: seconds(session.time.created),
      updatedAt: seconds(session.time.updated),
      path: null,
      cwd: session.location.directory,
      cliVersion: 'opencode',
      source: 'cli',
      gitInfo: null,
      status: { type: busy ? 'active' : 'idle' },
      costUsd: session.cost,
      turns,
    }
  }

  async listThreads(params: unknown): Promise<Record<string, unknown>[]> {
    const request = asRecord(params)
    const limit = typeof request?.limit === 'number' ? request.limit : 100
    const client = await this.getClient()
    if (!client) return []
    const result = await client.session.list({ limit, parentID: null, archived: request?.archived === true })
    return result.data.map((session) => this.threadPayload(session))
  }

  async searchThreads(params: unknown): Promise<Array<{ thread: Record<string, unknown>; snippet: string }>> {
    const request = asRecord(params)
    const term = readString(request?.searchTerm).trim()
    if (!term) return []
    const client = await this.getClient()
    if (!client) return []
    const limit = typeof request?.limit === 'number' ? request.limit : 50
    const result = await client.session.list({ search: term, limit, parentID: null })
    return result.data.map((session) => ({ thread: this.threadPayload(session), snippet: session.title ?? '' }))
  }

  private async readMessages(client: OpenCodeClient, sessionId: string): Promise<SessionMessageInfo[]> {
    const messages: SessionMessageInfo[] = []
    let cursor: string | undefined
    for (;;) {
      // A cursor carries its page's order; OpenCode refuses both together.
      const page = await client.message.list(cursor ? { sessionID: sessionId, limit: MESSAGE_PAGE, cursor } : { sessionID: sessionId, limit: MESSAGE_PAGE, order: 'asc' })
      messages.push(...page.data)
      const next = page.cursor.next
      if (!next || page.data.length === 0) break
      cursor = next
    }
    return messages
  }

  private async readThread(threadId: string, includeTurns: boolean): Promise<Record<string, unknown>> {
    const sessionId = toSessionId(threadId)
    return this.call(async (client) => {
      const session = await client.session.get({ sessionID: sessionId })
      if (!includeTurns) return this.threadPayload(session)
      const messages = await this.readMessages(client, sessionId)
      const live = this.live.get(sessionId)
      const busy = Boolean(live) || ((session.time.busy ?? 0) > (session.time.idle ?? 0))
      const turns = buildTurns(messages, session.location.directory, busy ? {} : { liveTurnId: null })
      if (live && !turns.some((turn) => turn.id === live.turnId)) {
        const last = turns.at(-1)
        if (last?.status === 'inProgress') last.id = live.turnId
        else turns.push({ id: live.turnId, items: [], status: 'inProgress', error: null, startedAtMs: live.startedAtMs, completedAtMs: null })
      }
      const payloadTurns = turns.map(({ startedAtMs, completedAtMs, ...turn }) => ({
        ...turn,
        startedAt: seconds(startedAtMs),
        completedAt: turn.status === 'inProgress' ? null : seconds(completedAtMs),
      }))
      return this.threadPayload(session, payloadTurns, firstPrompt(messages))
    })
  }

  /**
   * Turns newest first, as Codex lists them. Without items (`itemsView: 'notLoaded'`), one stand-in
   * turn from the session alone tells a caller whether anything changed, without reading history.
   */
  private async listTurns(threadId: string, request: Record<string, unknown>): Promise<unknown> {
    const sessionId = toSessionId(threadId)
    const limit = typeof request.limit === 'number' && request.limit > 0 ? request.limit : Number.POSITIVE_INFINITY
    if (request.itemsView === 'notLoaded') {
      const session = await this.call((client) => client.session.get({ sessionID: sessionId }))
      const busy = this.live.has(sessionId) || ((session.time.busy ?? 0) > (session.time.idle ?? 0))
      return {
        data: [{ id: `${sessionId}@${String(session.time.updated)}`, items: [], status: busy ? 'inProgress' : 'completed', error: null, completedAt: busy ? null : seconds(session.time.idle) }],
        nextCursor: null,
      }
    }
    const turns = asRecord(await this.readThread(threadId, true))?.turns
    return { data: (Array.isArray(turns) ? [...turns].reverse() : []).slice(0, limit), nextCursor: null }
  }

  private configResponse(thread: Record<string, unknown>, session: SessionInfo) {
    return {
      thread,
      model: session.model ? toModelId(session.model) : null,
      modelProvider: OPENCODE_MODEL_PROVIDER,
      cwd: session.location.directory,
      approvalPolicy: 'never',
      sandbox: { type: 'dangerFullAccess' },
      reasoningEffort: session.model?.variant && session.model.variant !== 'default' ? session.model.variant : null,
    }
  }

  private async rememberContextWindow(sessionId: string, model: SessionInfo['model']): Promise<void> {
    if (!model) return
    this.sessionModels.set(sessionId, { providerID: model.providerID, id: model.id })
    const row = (await this.listModels().catch(() => [])).find((entry) => entry.id === toModelId(model))
    if (typeof row?.contextWindow === 'number') this.contextWindows.set(sessionId, row.contextWindow)
  }

  /**
   * Gives a chat its instructions, which OpenCode keeps with the chat and shows its model at every
   * step; null takes CodexUI's away. Only a change is sent.
   */
  private async instruct(client: OpenCodeClient, sessionId: string, text: string | null): Promise<void> {
    const known = this.instructed.get(sessionId)
    if (text === null) {
      if (known === undefined) return
      await client.experimental.session.instructions.entry.remove({ sessionID: sessionId, key: INSTRUCTIONS_KEY })
      this.instructed.delete(sessionId)
      return
    }
    if (known === text) return
    await client.experimental.session.instructions.entry.put({ sessionID: sessionId, key: INSTRUCTIONS_KEY, value: text })
    this.instructed.set(sessionId, text)
  }

  /** Gives a chat CodexUI started its instructions, such as a channel's. */
  async setInstructions(threadId: string, text: string): Promise<void> {
    await this.call((client) => this.instruct(client, toSessionId(threadId), text))
  }

  /** A chat that is still there: OpenCode has it, not archived. Any other failure than a missing chat is passed on. */
  async isListedChat(threadId: string): Promise<boolean> {
    try {
      const session = await this.call((client) => client.session.get({ sessionID: toSessionId(threadId) }))
      return !session.time.archived
    } catch (error) {
      if (error instanceof Error && error.name === 'SessionNotFoundError') return false
      throw error
    }
  }

  private async startThread(request: Record<string, unknown>): Promise<unknown> {
    const model = parseModelId(readString(request.model))
    if (!model) throw new Error('Choose an OpenCode model for this chat.')
    const effort = readString(request.effort)
    const cwd = readString(request.cwd) || homedir()
    const session = await this.call((client) => client.session.create({
      location: { directory: cwd },
      model: { ...model, ...(effort ? { variant: effort } : {}) },
      permissions: ALLOW_ALL,
      metadata: { codexui: true },
    }))
    await this.rememberContextWindow(session.id, session.model)
    const thread = this.threadPayload(session)
    this.emit('thread/started', { thread })
    return this.configResponse(thread, session)
  }

  private async resumeThread(threadId: string): Promise<unknown> {
    const sessionId = toSessionId(threadId)
    const session = await this.call((client) => client.session.get({ sessionID: sessionId }))
    await this.rememberContextWindow(sessionId, session.model)
    this.publishUsage(sessionId, session.tokens, session.cost)
    return this.configResponse(this.threadPayload(session), session)
  }

  private async startTurn(request: Record<string, unknown>): Promise<unknown> {
    const threadId = readString(request.threadId)
    const sessionId = toSessionId(threadId)
    const prompt = promptFromInput(request.input)
    if (!prompt) throw new Error('The message is empty.')
    return this.call(async (client) => {
      const session = await client.session.get({ sessionID: sessionId })
      const wanted = parseModelId(readString(request.model))
      const effort = readString(request.effort)
      const current = session.model
      if (current) this.sessionModels.set(sessionId, { providerID: current.providerID, id: current.id })
      if (wanted && (wanted.providerID !== current?.providerID || wanted.id !== current?.id || (effort && effort !== current?.variant))) {
        await client.session.switchModel({ sessionID: sessionId, model: { ...wanted, ...(effort ? { variant: effort } : {}) } })
        await this.rememberContextWindow(sessionId, { ...wanted })
      } else if (!wanted && effort && current && effort !== current.variant) {
        await client.session.switchModel({ sessionID: sessionId, model: { providerID: current.providerID, id: current.id, variant: effort } })
      }
      // As a Claude chat reads its instructions at each reply, a channel's chat gets a changed purpose or rule now.
      if (this.chatInstructions) {
        await this.chatInstructions(threadId)
          .then((instructions) => this.instruct(client, sessionId, instructions))
          .catch((error: unknown) => {
            console.warn('[opencode-backend] Could not update a chat\'s instructions; it keeps the ones it has:', errorMessage(error, 'unknown error'))
          })
      }
      const sent = await this.sendOwn(client, sessionId, {
        sessionID: sessionId,
        text: prompt.text,
        ...(prompt.files.length > 0 ? { files: prompt.files } : {}),
        // A reply is running: steer it, as Claude chats do. OpenCode reads it before its next step.
        delivery: 'steer',
      })
      // Read once the message is in: a condense may have begun meanwhile. While the chat condenses,
      // the message waits for that to end and then starts its own reply.
      const running = this.live.get(sessionId)
      if (running?.condense) return { turn: { id: sent.id, items: [], status: 'inProgress', error: null } }
      // A message CodexUI steers into a reply makes that reply one to alert about.
      if (running && !running.condense) {
        running.own = true
        this.ownInputs.delete(sent.id)
      }
      const turn = running ?? this.beginTurn(sessionId, sent.id, session.location.directory)
      if (!turn.cwd) turn.cwd = session.location.directory
      return { turn: { id: turn.turnId, items: [], status: 'inProgress', error: null } }
    })
  }

  /**
   * Sends a message as CodexUI, remembering its id before OpenCode can start the reply with it: the
   * event stream may open the turn (inbox delivered) before the prompt call returns.
   */
  private async sendOwn(client: OpenCodeClient, sessionId: string, input: Parameters<OpenCodeClient['session']['prompt']>[0]) {
    const sent = await client.session.prompt(input)
    const live = this.live.get(sessionId)
    if (live?.turnId === sent.id) live.own = true
    else this.ownInputs.add(sent.id)
    return sent
  }

  /** Condenses a chat at rest, as a quiet reply of its own (CONDENSE_TURN_FLAG); one replying refuses. */
  private async condense(sessionId: string): Promise<unknown> {
    if (this.live.has(sessionId)) throw new Error('This chat is still working. It condenses once its reply ends.')
    const queued = await this.call((client) => client.session.compact({ sessionID: sessionId }))
    // The event stream may have started its reply already, from the inbox's own word.
    if (this.live.get(sessionId)?.turnId !== queued.id) this.condenseInputs.add(queued.id)
    return {}
  }

  async rpc(method: string, params: unknown): Promise<unknown> {
    const request = asRecord(params) ?? {}
    const threadId = readString(request.threadId)
    const sessionID = toSessionId(threadId)
    switch (method) {
      case 'thread/start':
        return this.startThread(request)
      case 'thread/read':
        return { thread: await this.readThread(threadId, request.includeTurns === true) }
      case 'thread/turns/list':
        return this.listTurns(threadId, request)
      case 'thread/resume':
        return this.resumeThread(threadId)
      case 'turn/start':
      case 'turn/steer':
        return this.startTurn(request)
      case 'turn/interrupt':
        await this.call((client) => client.session.interrupt({ sessionID }))
        return {}
      case 'thread/compact/start':
        return this.condense(sessionID)
      case 'thread/name/set': {
        const name = readString(request.name).trim()
        if (!name) throw new Error('A chat name cannot be empty.')
        await this.call((client) => client.session.update({ sessionID, title: name }))
        this.emit('thread/name/updated', { threadId, threadName: name })
        return {}
      }
      case 'thread/archive':
      case 'thread/unarchive':
        await this.call((client) => client.session.update({ sessionID, archived: method === 'thread/archive' }))
        this.emit(method === 'thread/archive' ? 'thread/archived' : 'thread/unarchived', { threadId })
        return {}
      case 'thread/delete':
        if (this.live.has(sessionID)) throw new Error('This chat is still working. Stop it before deleting it.')
        await this.call((client) => client.session.remove({ sessionID }))
        this.emit('thread/deleted', { threadId })
        return {}
      case 'thread/unsubscribe':
        return {}
      case 'thread/goal/get':
        return { goal: null }
      default:
        throw new Error(`${method} is not available for OpenCode chats.`)
    }
  }

  /** Chats with a reply running now, for restart recovery. */
  activeThreadIds(): string[] {
    return [...this.live.values()].map((turn) => turn.threadId)
  }

  // ── Models and providers ──

  async listModels(): Promise<Record<string, unknown>[]> {
    if (this.modelsCache && Date.now() - this.modelsCache.at < MODELS_CACHE_MS) return this.modelsCache.value
    const client = await this.getClient()
    if (!client) return []
    const [models, providers] = await Promise.all([client.model.list(), client.provider.list()])
    const names = new Map(providers.data.map((provider) => [provider.id, provider.name]))
    const value = models.data
      .filter((model: ModelInfo) => model.enabled && (model.type === undefined || model.type === 'chat') && model.status !== 'deprecated')
      .map((model: ModelInfo) => modelRow(model, names.get(model.providerID) ?? model.providerID))
    this.modelsCache = { at: Date.now(), value }
    return value
  }

  async readProviderStatus(force = false): Promise<OpenCodeProviderStatus> {
    if (!force && this.statusCache && Date.now() - this.statusCache.at < STATUS_CACHE_MS) return this.statusCache.value
    let value: OpenCodeProviderStatus
    try {
      const client = await this.getClient()
      if (!client) throw new Error(NOT_RUNNING_MESSAGE)
      const [info, providers] = await Promise.all([client.server.info(), client.provider.list()])
      value = {
        id: 'opencode',
        label: 'OpenCode',
        connected: true,
        version: info.version,
        notice: null,
        providers: providers.data.map((provider) => ({ id: provider.id, name: provider.name })),
      }
    } catch (error) {
      if (isConnectionError(error)) this.forgetClient()
      value = { id: 'opencode', label: 'OpenCode', connected: false, version: null, notice: errorMessage(error, NOT_RUNNING_MESSAGE), providers: [] }
    }
    this.statusCache = { at: Date.now(), value }
    return value
  }

  /** Every provider OpenCode can connect, with its connections; never a stored key. */
  async listIntegrations(): Promise<unknown[]> {
    return this.call(async (client) => {
      const [integrations, credentials] = await Promise.all([client.integration.list(), client.credential.list()])
      const active = new Set(credentials.filter((credential) => credential.active).map((credential) => credential.id))
      return integrations.data.map((integration) => ({
        id: integration.id,
        name: integration.name,
        methods: integration.methods,
        connections: integration.connections.map((connection) => {
          const record = asRecord(connection) ?? {}
          return {
            id: readString(record.id),
            label: readString(record.label),
            method: readString(record.method) || readString(record.type),
            active: active.has(readString(record.id)),
          }
        }),
      }))
    })
  }

  private async integration(id: string): Promise<unknown> {
    return (await this.listIntegrations()).find((entry) => asRecord(entry)?.id === id) ?? null
  }

  private changed(): void {
    this.modelsCache = null
    this.statusCache = null
  }

  async connectWithKey(integrationID: string, key: string, label?: string): Promise<unknown> {
    if (!key.trim()) throw new Error('Paste the API key first.')
    // A second key for the same provider gets its own name ("DeepSeek 2"), so the two can be told apart.
    const existing = asRecord(await this.integration(integrationID))
    const count = Array.isArray(existing?.connections) ? existing.connections.length : 0
    const name = label || (count > 0 ? `${readString(existing?.name) || integrationID} ${String(count + 1)}` : '')
    await this.call((client) => client.integration.connect.key({ integrationID, key: key.trim(), ...(name ? { label: name } : {}) }))
    this.changed()
    return this.integration(integrationID)
  }

  async startOAuth(integrationID: string, methodID: string, answer?: Record<string, string | number | boolean | string[]>): Promise<unknown> {
    const result = await this.call((client) => client.integration.oauth.connect({ integrationID, methodID, ...(answer ? { answer } : {}) }))
    return result.data
  }

  async oauthStatus(integrationID: string, attemptID: string): Promise<unknown> {
    const result = await this.call((client) => client.integration.oauth.status({ integrationID, attemptID }))
    if (asRecord(result.data)?.status === 'complete') this.changed()
    return result.data
  }

  async completeOAuth(integrationID: string, attemptID: string, code: string): Promise<void> {
    await this.call((client) => client.integration.oauth.complete({ integrationID, attemptID, code }))
    this.changed()
  }

  async cancelOAuth(integrationID: string, attemptID: string): Promise<void> {
    await this.call((client) => client.integration.oauth.cancel({ integrationID, attemptID }))
  }

  async removeCredential(credentialID: string): Promise<void> {
    await this.call((client) => client.credential.remove({ credentialID }))
    this.changed()
  }

  async activateCredential(credentialID: string): Promise<void> {
    await this.call((client) => client.credential.activate({ credentialID }))
    this.changed()
  }

  readonly label = 'opencode-backend'

  /** Whether a chat or model belongs here, for the router. */
  ownsThread(threadId: unknown): boolean {
    return isOpenCodeThreadId(threadId)
  }

  ownsModel(modelId: unknown): boolean {
    return isOpenCodeModelId(modelId)
  }

  dispose(): void {
    this.disposed = true
    this.stopStream()
  }
}
