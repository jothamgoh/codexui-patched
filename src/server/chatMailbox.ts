import type { ReasoningEffort } from '../types/codex'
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
  /**
   * At least this effort for the reply the message starts, such as a check-in's high; the chat's own
   * effort comes back with its next message. Left out, the reply runs on the chat's own effort.
   */
  effort?: ReasoningEffort
}

/** Reasoning efforts from least to most. */
const EFFORTS: readonly ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

function effortRank(effort: ReasoningEffort): number {
  return EFFORTS.indexOf(effort)
}

/** The most effort any of the parts asks for; null when none asks. */
function strongestEffort(parts: MailPart[]): ReasoningEffort | null {
  return parts.reduce<ReasoningEffort | null>((best, part) => (part.effort && (!best || effortRank(part.effort) > effortRank(best)) ? part.effort : best), null)
}

/** A chat's own effort while mail runs its replies at a higher one, and that higher one. */
type RaisedEffort = { own: ReasoningEffort; raised: ReasoningEffort }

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
  /**
   * The chat that takes mail addressed to this one at the moment it goes out: a channel's chat on
   * duty for any of the channel's chats (ChannelService.onDutyFor). Each chat its own when left out.
   */
  onDuty?: (threadId: string) => Promise<string>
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

/** A reasoning effort, or null for anything else. */
export function readReasoningEffort(value: unknown): ReasoningEffort | null {
  return EFFORTS.find((effort) => effort === value) ?? null
}

/** The chat's effort as `thread/resume` answers it; null when it names none. */
function readEffort(resumed: unknown): ReasoningEffort | null {
  return readReasoningEffort(asRecord(resumed)?.reasoningEffort)
}

/**
 * Sends chats the messages CodexUI writes for the user. Whatever is waiting for one chat goes out
 * as one message, its parts separated by a blank line, once that chat is not mid-reply: after its
 * reply ends, when a source has something new, and every 30 seconds for what a failure or a
 * restart left waiting. A part may ask for more effort than the chat has, as a check-in does: that
 * reply runs at it, and the chat's next message from here brings its own effort back.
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
  /** Chats whose last reply mail started ran at more effort than their own (effortFor), by chat. */
  private readonly raisedEfforts = new Map<string, RaisedEffort>()
  private readonly now: () => number
  private readonly onDuty: ((threadId: string) => Promise<string>) | null
  private retryTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: ChatMailboxOptions) {
    this.rpc = options.rpc
    this.isReplying = options.isReplying
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
    this.settleDelayMs = options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS
    this.onUserWrote = options.onUserWrote ?? null
    this.now = options.now ?? Date.now
    this.onDuty = options.onDuty ?? null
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

  /**
   * A source has something new for this chat: it goes out now to the chat on duty for it, unless
   * that chat is mid-reply.
   */
  wake(threadId: string): void {
    if (!this.onDuty) {
      this.waitingThreadIds.add(threadId)
      void this.send(threadId)
      return
    }
    void this.target(threadId).then((target) => {
      this.waitingThreadIds.add(target)
      return this.send(target)
    })
  }

  /** The chat that takes this chat's mail now; the chat itself when that can't be told. */
  private async target(threadId: string): Promise<string> {
    if (!this.onDuty) return threadId
    try {
      return (await this.onDuty(threadId)) || threadId
    } catch (caught) {
      console.warn(`[mailbox] Could not tell which chat takes mail for ${threadId}:`, errorMessage(caught))
      return threadId
    }
  }

  /** Each chat that parts are addressed to, with the chat that takes its mail now. */
  private async targets(parts: readonly MailPart[]): Promise<Map<string, string>> {
    const ids = [...new Set(parts.map((part) => part.threadId))]
    return new Map(await Promise.all(ids.map(async (threadId) => [threadId, await this.target(threadId)] as const)))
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

  /**
   * A reply CodexUI started itself with a message only it wrote, such as a channel's new chat
   * answering its handover: like one quiet mail started, it alerts the user only if it fails.
   */
  quietReply(threadId: string, turnId: string): void {
    if (threadId && turnId) this.quietTurnIds.set(threadId, turnId)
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
      const parts = await source.waiting()
      for (const target of (await this.targets(parts)).values()) this.waitingThreadIds.add(target)
    }
  }

  /**
   * Sends everything waiting for one chat as one message, unless the chat is mid-reply: what is
   * addressed to it, and to any chat it is on duty for.
   */
  private async send(threadId: string): Promise<void> {
    if (this.sendingThreadIds.has(threadId) || this.isReplying(threadId)) return
    this.sendingThreadIds.add(threadId)
    const writesBefore = this.userWrites.get(threadId)?.count ?? 0
    try {
      const batches = await Promise.all(this.sources.map(async (source) => {
        const waiting = await source.waiting()
        const targets = await this.targets(waiting)
        return { source, parts: waiting.filter((part) => targets.get(part.threadId) === threadId) }
      }))
      const parts = batches.flatMap((batch) => batch.parts).sort((left, right) => left.atIso.localeCompare(right.atIso))
      if (parts.length === 0) {
        this.waitingThreadIds.delete(threadId)
        return
      }
      const sending = batches.filter((batch) => batch.parts.length > 0)
      const { error, turnId } = await this.deliver(threadId, parts.map((part) => part.text).join(CHAT_MAIL_SEPARATOR), strongestEffort(parts))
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

  /**
   * The effort a message brings, given the most its parts ask for (`wanted`) and the chat's effort
   * now (`current`, as `thread/resume` answers it), and what to remember once the chat takes it. A
   * chat keeps the effort a message brings, so a reply raised to `wanted` is followed by a message
   * that brings the chat's own effort back. An effort the user chose in between is the chat's own
   * from then on. A chat at more than `wanted`, or whose effort can't be read, keeps its own.
   */
  private effortFor(threadId: string, wanted: ReasoningEffort | null, current: ReasoningEffort | null): { effort: ReasoningEffort | null; raised: RaisedEffort | null } {
    const earlier = this.raisedEfforts.get(threadId) ?? null
    if (!current) return { effort: null, raised: earlier }
    const own = earlier?.raised === current ? earlier.own : current
    if (wanted && effortRank(wanted) > effortRank(own)) return { effort: wanted === current ? null : wanted, raised: { own, raised: wanted } }
    return { effort: own === current ? null : own, raised: null }
  }

  /** error is '' when the chat took the message, else why it did not; turnId is the reply it started. */
  private async deliver(threadId: string, text: string, wanted: ReasoningEffort | null): Promise<{ error: string; turnId: string }> {
    try {
      // A saved chat may not be loaded yet; native clients resume before starting a turn. The answer names its effort.
      const resumed = await this.rpc('thread/resume', { threadId }).catch(() => undefined)
      const { effort, raised } = this.effortFor(threadId, wanted, readEffort(resumed))
      const turnId = readTurnId(await this.rpc('turn/start', { threadId, input: [{ type: 'text', text }], ...(effort ? { effort } : {}) }))
      if (raised) this.raisedEfforts.set(threadId, raised)
      else this.raisedEfforts.delete(threadId)
      return { error: '', turnId }
    } catch (caught) {
      return { error: errorMessage(caught) || 'The chat did not take the message.', turnId: '' }
    }
  }
}
