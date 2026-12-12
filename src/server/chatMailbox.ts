import type { MailDelivery, WaitingMailDelivery } from '../types/mailbox'
import { CHAT_MAIL_SEPARATOR } from '../utils/chatMail'
import { FOLLOW_UP_TURN_FLAG } from '../utils/turnAlerts'

type Rpc = (method: string, params: unknown) => Promise<unknown>

/** One part of a message CodexUI sends a chat for the user: an [Inbox] answer or a [Task] note. */
export type MailPart = {
  id: string
  /** The chat it goes to. */
  threadId: string
  text: string
  /** Parts for one chat go out in this order. */
  atIso: string
}

/** The reply one send started, so a source can tell that reply's `turn/completed` from any other. */
export type MailTurn = {
  /** '' when the chat did not take the message, or named no turn. */
  id: string
  /**
   * The reply answers more than this source's parts: the message carried other sources' parts too,
   * or the user wrote to the chat while it went out (a running reply takes both messages).
   */
  shared: boolean
}

/**
 * Where parts come from. Each source keeps its parts, and their delivery, in its own store; the
 * mailbox asks for the ones still waiting and reports how each send went.
 */
export type MailSource = {
  /** Every part waiting to go out, to any chat. */
  waiting: () => Promise<MailPart[]>
  /** One send of these parts: error is '' when the chat took the message, else why it did not. */
  record: (parts: MailPart[], error: string, turn: MailTurn) => Promise<void>
  /** A reply to a message made only of quiet parts alerts the user only if it fails (see turnAlerts.ts). */
  quiet?: boolean
  /** The user wrote to the chat: a reply this source's message started answers them too from now on. */
  userWrote?: (threadId: string) => void
}

/** Failed sends before a part stops retrying. */
export const MAX_DELIVERY_ATTEMPTS = 5

/** A waiting part's delivery after one send: delivered, waiting to retry, or failed for good. */
export function deliveryAfterSend(delivery: WaitingMailDelivery, error: string, nowIso: string): MailDelivery {
  if (!error) return { state: 'delivered', deliveredAtIso: nowIso }
  const attempts = delivery.attempts + 1
  return attempts >= MAX_DELIVERY_ATTEMPTS
    ? { state: 'failed', attempts, lastError: error }
    : { state: 'waiting', attempts, lastError: error }
}

type ChatMailboxOptions = {
  /** Reaches Codex and Claude chats alike. */
  rpc: Rpc
  /** Whether the chat has a reply running now; its mail waits until the reply ends. */
  isReplying: (threadId: string) => boolean
  retryIntervalMs?: number
  /** Pause after a reply ends before sending, so a chat that carries on by itself starts first. */
  settleDelayMs?: number
  /** Hears each message the user writes to a chat, after the sources: never mail the mailbox sends. */
  onUserWrote?: (threadId: string) => void
  now?: () => number
}

const DEFAULT_RETRY_INTERVAL_MS = 30_000
const DEFAULT_SETTLE_DELAY_MS = 1_500
/** Chats whose user writes are counted; the ones written to longest ago are forgotten past this. */
const MAX_REMEMBERED_CHATS = 500

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readThreadId(params: unknown): string {
  const record = asRecord(params)
  const value = record?.threadId ?? asRecord(record?.thread)?.id
  return typeof value === 'string' ? value.trim() : ''
}

function readTurnId(params: unknown): string {
  const record = asRecord(params)
  const value = asRecord(record?.turn)?.id ?? record?.turnId
  return typeof value === 'string' ? value : ''
}

/**
 * Sends chats the messages CodexUI writes for the user. Whatever is waiting for one chat goes out
 * as one message, its parts separated by a blank line, once that chat is not mid-reply: after its
 * reply ends, when a source has something new, and every 30 seconds for what a failure or a
 * restart left waiting.
 */
export class ChatMailbox {
  private readonly rpc: Rpc
  private readonly isReplying: (threadId: string) => boolean
  private readonly retryIntervalMs: number
  private readonly settleDelayMs: number
  private readonly sources: MailSource[] = []
  private readonly onUserWrote: ((threadId: string) => void) | null
  /** Chats that may have mail waiting; a send that finds none forgets the chat. */
  private readonly waitingThreadIds = new Set<string>()
  private readonly sendingThreadIds = new Set<string>()
  /** The reply, by chat, that a message of quiet parts started and nobody has written into since. */
  private readonly quietTurnIds = new Map<string, string>()
  /**
   * How often the user wrote to each chat, so a send can tell whether they wrote while it went out,
   * and when they last did.
   */
  private readonly userWrites = new Map<string, { count: number; atMs: number }>()
  private readonly now: () => number
  private retryTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: ChatMailboxOptions) {
    this.rpc = options.rpc
    this.isReplying = options.isReplying
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
    this.settleDelayMs = options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS
    this.onUserWrote = options.onUserWrote ?? null
    this.now = options.now ?? Date.now
  }

  addSource(source: MailSource): void {
    this.sources.push(source)
  }

  /** Retries waiting mail on a timer, including what a restart left behind. */
  async start(): Promise<void> {
    if (this.retryTimer) return
    await this.findWaiting()
    this.retryTimer = setInterval(() => void this.retry(), this.retryIntervalMs)
    this.retryTimer.unref?.()
  }

  stop(): void {
    if (this.retryTimer) clearInterval(this.retryTimer)
    this.retryTimer = null
  }

  /** A source has something new for this chat: it goes out now unless the chat is mid-reply. */
  wake(threadId: string): void {
    this.waitingThreadIds.add(threadId)
    void this.send(threadId)
  }

  /**
   * A finished reply frees its chat for the mail waiting on it. A reply that quiet mail started is
   * marked on its completion, before the notifiers see it.
   */
  handleNotification(notification: { method: string; params: unknown }): void {
    if (notification.method !== 'turn/completed') return
    const threadId = readThreadId(notification.params)
    const params = asRecord(notification.params)
    const quietTurnId = this.quietTurnIds.get(threadId)
    if (params && quietTurnId && quietTurnId === readTurnId(params)) {
      params[FOLLOW_UP_TURN_FLAG] = true
      this.quietTurnIds.delete(threadId)
    }
    if (!threadId || !this.waitingThreadIds.has(threadId)) return
    const timer = setTimeout(() => void this.send(threadId), this.settleDelayMs)
    timer.unref?.()
  }

  /** The user wrote to the chat, perhaps into a reply mail started: that reply alerts as usual. */
  userWrote(threadId: string): void {
    this.quietTurnIds.delete(threadId)
    const count = (this.userWrites.get(threadId)?.count ?? 0) + 1
    this.userWrites.delete(threadId)
    this.userWrites.set(threadId, { count, atMs: this.now() })
    const oldest = this.userWrites.keys().next().value
    if (this.userWrites.size > MAX_REMEMBERED_CHATS && oldest !== undefined) this.userWrites.delete(oldest)
    for (const source of this.sources) {
      try {
        source.userWrote?.(threadId)
      } catch (caught) {
        console.warn('[mailbox] A source could not hear that the user wrote:', errorMessage(caught))
      }
    }
    try {
      this.onUserWrote?.(threadId)
    } catch (caught) {
      console.warn('[mailbox] Could not tell that the user wrote:', errorMessage(caught))
    }
  }

  /** When the user last wrote to the chat, in ms; null when they haven't since the server started. */
  lastUserWrite(threadId: string): number | null {
    return this.userWrites.get(threadId)?.atMs ?? null
  }

  private async retry(): Promise<void> {
    try {
      await this.findWaiting()
    } catch (caught) {
      console.warn('[mailbox] Could not read waiting mail:', errorMessage(caught))
    }
    for (const threadId of [...this.waitingThreadIds]) void this.send(threadId)
  }

  private async findWaiting(): Promise<void> {
    for (const source of this.sources) {
      for (const part of await source.waiting()) this.waitingThreadIds.add(part.threadId)
    }
  }

  /** Sends everything waiting for one chat as one message, unless the chat is mid-reply. */
  private async send(threadId: string): Promise<void> {
    if (this.sendingThreadIds.has(threadId) || this.isReplying(threadId)) return
    this.sendingThreadIds.add(threadId)
    const writesBefore = this.userWrites.get(threadId)?.count ?? 0
    try {
      const batches = await Promise.all(this.sources.map(async (source) => ({
        source,
        parts: (await source.waiting()).filter((part) => part.threadId === threadId),
      })))
      const parts = batches.flatMap((batch) => batch.parts).sort((left, right) => left.atIso.localeCompare(right.atIso))
      if (parts.length === 0) {
        this.waitingThreadIds.delete(threadId)
        return
      }
      const sending = batches.filter((batch) => batch.parts.length > 0)
      const { error, turnId } = await this.deliver(threadId, parts.map((part) => part.text).join(CHAT_MAIL_SEPARATOR))
      // The user wrote since this send began: a running reply took their message and this one.
      const userJoined = (this.userWrites.get(threadId)?.count ?? 0) !== writesBefore
      if (!error && turnId && !userJoined && sending.every((batch) => batch.source.quiet)) this.quietTurnIds.set(threadId, turnId)
      const turn: MailTurn = { id: turnId, shared: sending.length > 1 || userJoined }
      await Promise.all(sending.map((batch) => batch.source.record(batch.parts, error, turn)))
    } catch (caught) {
      console.warn(`[mailbox] Could not send mail to ${threadId}:`, errorMessage(caught))
    } finally {
      this.sendingThreadIds.delete(threadId)
    }
  }

  /** error is '' when the chat took the message, else why it did not; turnId is the reply it started. */
  private async deliver(threadId: string, text: string): Promise<{ error: string; turnId: string }> {
    try {
      // A saved chat may not be loaded yet; native clients resume before starting a turn.
      await this.rpc('thread/resume', { threadId }).catch(() => undefined)
      return { error: '', turnId: readTurnId(await this.rpc('turn/start', { threadId, input: [{ type: 'text', text }] })) }
    } catch (caught) {
      return { error: errorMessage(caught) || 'The chat did not take the message.', turnId: '' }
    }
  }
}
