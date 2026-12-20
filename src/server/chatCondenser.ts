import { condenseSetPoint, type ProactiveSettings } from '../types/proactive'
import { providerForThreadId } from '../utils/chatProvider'
import { CONDENSE_TURN_FLAG, isCondenseTurn } from '../utils/turnAlerts'

type Notification = { method: string; params: unknown }

/**
 * What a chat is to the condenser. Only the kinds in CONDENSING_KINDS condense on their own: a
 * channel's chat, which replies all day and never starts afresh. A task's chat could join later.
 */
export type ChatKind = 'channel' | 'task' | 'other'
export const CONDENSING_KINDS: ReadonlySet<ChatKind> = new Set<ChatKind>(['channel'])

/** The context a reply left behind, and the window of the model that wrote it. */
export type ReplyContext = { contextTokens: number; contextWindow: number | null }

/** All the condenser knows about a chat whose reply just ended. */
export type CondenseCheck = {
  kind: ChatKind
  /** The reply that ended, and how it ended. */
  reply: { turnId: string; status: string }
  /** The context that reply left; null when it reported none. */
  context: ReplyContext | null
  /** Another reply, or background work, runs now. */
  busy: boolean
  /** A question or a permission waits on the user. */
  waitingOnUser: boolean
  /** Stopped at a usage limit, to go on by itself once usage is back. */
  paused: boolean
  /** The reply it last condensed after; null when it never has. */
  condensedAfter: string | null
  condenseAtTokens: number
}

export type CondenseDecision =
  | { condense: true; setPoint: number }
  | { condense: false; reason: string }

/**
 * Whether a chat condenses now, right after a reply ended: the provider's cache of its context is
 * still warm, and the user never waits for it. Only a chat of a condensing kind, after a reply that
 * finished, once per reply, while nothing runs or waits on the user, and once its context has
 * passed the set point (condenseSetPoint). Anything else waits for the next reply.
 */
export function condenseAfterReply(check: CondenseCheck): CondenseDecision {
  if (!CONDENSING_KINDS.has(check.kind)) return { condense: false, reason: 'it is not a channel\'s chat' }
  if (check.reply.status !== 'completed') return { condense: false, reason: 'its reply did not finish' }
  if (check.condensedAfter === check.reply.turnId) return { condense: false, reason: 'it already condensed after this reply' }
  if (check.busy) return { condense: false, reason: 'it is working' }
  if (check.waitingOnUser) return { condense: false, reason: 'it waits on the user' }
  if (check.paused) return { condense: false, reason: 'it is paused at a usage limit' }
  if (!check.context) return { condense: false, reason: 'its reply reported no context size' }
  const setPoint = condenseSetPoint(check.condenseAtTokens, check.context.contextWindow)
  if (check.context.contextTokens < setPoint) return { condense: false, reason: 'it is under the set point' }
  return { condense: true, setPoint }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * The context a `thread/tokenUsage/updated` says the chat holds: its last request's whole prompt,
 * cached reads included, and the answer to it, as the composer's meter reads it. Each backend
 * counts the whole prompt as input (Claude: new, cache read and cache written; OpenCode the same;
 * Codex: input with its cached part). Null when it says nothing.
 */
export function readReplyContext(params: unknown): ReplyContext | null {
  const usage = asRecord(asRecord(params)?.tokenUsage)
  const last = asRecord(usage?.last)
  if (!last) return null
  const contextTokens = readNumber(last.totalTokens) || readNumber(last.inputTokens) + readNumber(last.outputTokens)
  if (contextTokens <= 0) return null
  const window = readNumber(usage?.modelContextWindow)
  return { contextTokens, contextWindow: window > 0 ? window : null }
}

type ChatState = {
  /** Turns running now. */
  running: Set<string>
  background: boolean
  /** The reply that ended last, condense replies aside. */
  lastReply: { turnId: string; status: string } | null
  /** The context each recent turn left, newest last. */
  contexts: Map<string, ReplyContext>
  condensedAfter: string | null
  /** A check is weighing this chat now. */
  checking: boolean
  /** Codex marks nothing itself: the next turn this chat starts is the condense CodexUI asked for. */
  awaitingCodexCondense: boolean
  /** Turns that are condenses, so their ends are not taken for replies. */
  condenseTurns: Set<string>
}

const MAX_REMEMBERED_CHATS = 500
const MAX_REMEMBERED_TURNS = 8

export type ChatCondenserOptions = {
  /** What kind of chat a thread is (CONDENSING_KINDS). */
  chatKind: (threadId: string) => Promise<ChatKind>
  settings: () => Promise<Pick<ProactiveSettings, 'condenseAtTokens'>>
  /** Whether a question or a permission waits on the user in this chat. */
  waitingOnUser: (threadId: string) => boolean
  /** Whether the chat stopped at a usage limit and goes on by itself. */
  paused: (threadId: string) => boolean
  /** The router: `thread/compact/start` reaches whichever backend owns the chat. */
  rpc: (method: string, params: unknown) => Promise<unknown>
  log?: (line: string) => void
}

/**
 * Keeps channels' chats small: after each reply in a chat that condenses (CONDENSING_KINDS), it
 * weighs condenseAfterReply and, when it says so, asks the chat's own backend to condense it
 * (`thread/compact/start`). Claude and OpenCode mark that quiet reply themselves; Codex does not,
 * so this marks it (CONDENSE_TURN_FLAG), which is why it hears turn events before every listener
 * but the scheduler. Never on a timer and never retried: a condense that fails waits for the chat's
 * next reply.
 */
export class ChatCondenser {
  private readonly chats = new Map<string, ChatState>()
  private readonly log: (line: string) => void

  constructor(private readonly options: ChatCondenserOptions) {
    this.log = options.log ?? ((line) => console.log(`[condense] ${line}`))
  }

  handleNotification(notification: Notification): void {
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId ?? asRecord(params?.thread)?.id)
    if (!params || !threadId) return
    const turnId = readString(asRecord(params.turn)?.id ?? params.turnId)
    switch (notification.method) {
      case 'turn/started': {
        const chat = this.chat(threadId)
        chat.running.add(turnId)
        if (chat.awaitingCodexCondense && providerForThreadId(threadId) === 'openai') {
          chat.awaitingCodexCondense = false
          params[CONDENSE_TURN_FLAG] = true
        }
        if (isCondenseTurn(params)) chat.condenseTurns.add(turnId)
        return
      }
      case 'turn/completed': {
        const chat = this.chat(threadId)
        if (turnId) chat.running.delete(turnId)
        else chat.running.clear()
        if (chat.condenseTurns.delete(turnId) || isCondenseTurn(params)) {
          params[CONDENSE_TURN_FLAG] = true
          return
        }
        chat.lastReply = { turnId, status: readString(asRecord(params.turn)?.status) || readString(params.status) || 'completed' }
        void this.check(threadId)
        return
      }
      case 'thread/tokenUsage/updated': {
        const context = readReplyContext(params)
        if (!context || !turnId) return
        const chat = this.chat(threadId)
        chat.contexts.delete(turnId)
        chat.contexts.set(turnId, context)
        const oldest = chat.contexts.keys().next().value
        if (chat.contexts.size > MAX_REMEMBERED_TURNS && oldest !== undefined) chat.contexts.delete(oldest)
        // A backend that reports a reply's size after its end is weighed then.
        if (chat.lastReply?.turnId === turnId && chat.running.size === 0) void this.check(threadId)
        return
      }
      case 'thread/backgroundTasks/updated': {
        const tasks = params.tasks
        this.chat(threadId).background = Array.isArray(tasks) && tasks.length > 0
        return
      }
      case 'thread/deleted':
      case 'thread/archived':
        this.chats.delete(threadId)
    }
  }

  private chat(threadId: string): ChatState {
    let chat = this.chats.get(threadId)
    if (chat) {
      this.chats.delete(threadId)
    } else {
      chat = {
        running: new Set(), background: false, lastReply: null, contexts: new Map(), condensedAfter: null,
        checking: false, awaitingCodexCondense: false, condenseTurns: new Set(),
      }
    }
    // Newest last, so the chats heard from longest ago go first.
    this.chats.set(threadId, chat)
    const oldest = this.chats.keys().next().value
    if (this.chats.size > MAX_REMEMBERED_CHATS && oldest !== undefined) this.chats.delete(oldest)
    return chat
  }

  /** Weighs the chat's last reply, and condenses the chat when condenseAfterReply says so. */
  private async check(threadId: string): Promise<void> {
    const chat = this.chats.get(threadId)
    if (!chat?.lastReply || chat.checking) return
    chat.checking = true
    try {
      const [kind, settings] = await Promise.all([this.options.chatKind(threadId), this.options.settings()])
      // Read after the waits: a reply may have started meanwhile.
      const reply = chat.lastReply
      const context = chat.contexts.get(reply.turnId) ?? null
      const decision = condenseAfterReply({
        kind,
        reply,
        context,
        busy: chat.running.size > 0 || chat.background,
        waitingOnUser: this.options.waitingOnUser(threadId),
        paused: this.options.paused(threadId),
        condensedAfter: chat.condensedAfter,
        condenseAtTokens: settings.condenseAtTokens,
      })
      if (!decision.condense || !context) return
      chat.condensedAfter = reply.turnId
      chat.awaitingCodexCondense = providerForThreadId(threadId) === 'openai'
      this.log(`Condensing chat ${threadId}: its context is ${String(context.contextTokens)} tokens, past its set point of ${String(decision.setPoint)}.`)
      await this.options.rpc('thread/compact/start', { threadId })
    } catch (error) {
      chat.awaitingCodexCondense = false
      this.log(`Could not condense chat ${threadId}; it tries again after its next reply: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      chat.checking = false
    }
  }
}
