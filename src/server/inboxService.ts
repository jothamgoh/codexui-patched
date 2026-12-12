import { INBOX_UPDATED_METHOD } from '../api/inbox'
import type { InboxAnswer, InboxSnapshot, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'
import { inboxReplyText } from '../utils/inbox'
import { INBOX_ALERT_METHOD, shouldAlertInboxItem } from './inboxAlert'
import type { InboxPostDraft, InboxStore } from './inboxStore'

type Rpc = (method: string, params: unknown) => Promise<unknown>

type InboxServiceOptions = {
  store: InboxStore
  /** Reaches Codex and Claude chats alike: reads the posting chat, and sends it the answers. */
  rpc: Rpc
  /** Tells open pages, and the notification router, what changed. */
  publish: (method: string, params: unknown) => void
  /** Whether the chat has a reply running now; its answers wait until the reply ends. */
  isReplying: (threadId: string) => boolean
  retryIntervalMs?: number
  /** Pause after a reply ends before sending, so a chat that carries on by itself starts first. */
  settleDelayMs?: number
}

/** A card as the posting chat describes it; the service adds which chat that is. */
export type InboxPostRequest = Omit<InboxPostDraft, 'threadId' | 'threadTitle' | 'cwd'>

const DEFAULT_RETRY_INTERVAL_MS = 30_000
const DEFAULT_SETTLE_DELAY_MS = 1_500
const THREAD_READ_TIMEOUT_MS = 3_000
const MAX_THREAD_TITLE_LENGTH = 120

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const text = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
    if (text) return text
  }
  return ''
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Answers not sent yet, in the order the user gave them. */
function waitingAnswers(snapshot: InboxSnapshot, threadId?: string): ResolvedInboxItem[] {
  return snapshot.items
    .filter((item): item is ResolvedInboxItem =>
      item.status === 'resolved' && item.delivery.state === 'waiting' && (!threadId || item.threadId === threadId))
    .sort((left, right) => left.resolution.resolvedAtIso.localeCompare(right.resolution.resolvedAtIso))
}

/**
 * The inbox's server side. Chats post cards with the inbox_post tool, the user answers them in the
 * browser, and each answer goes back to its chat as an [Inbox] message once that chat is not
 * mid-reply. Every answer waiting for one chat goes out as one message.
 */
export class InboxService {
  private readonly store: InboxStore
  private readonly rpc: Rpc
  private readonly publish: (method: string, params: unknown) => void
  private readonly isReplying: (threadId: string) => boolean
  private readonly retryIntervalMs: number
  private readonly settleDelayMs: number
  /** Chats with answers to send, kept current from every published snapshot. */
  private readonly waitingThreadIds = new Set<string>()
  private readonly sendingThreadIds = new Set<string>()
  private retryTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: InboxServiceOptions) {
    this.store = options.store
    this.rpc = options.rpc
    this.publish = options.publish
    this.isReplying = options.isReplying
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
    this.settleDelayMs = options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS
  }

  /** Retries waiting answers on a timer, including the ones a restart left behind. */
  async start(): Promise<void> {
    if (this.retryTimer) return
    this.trackWaiting(await this.store.read())
    this.retryTimer = setInterval(() => {
      for (const threadId of [...this.waitingThreadIds]) void this.sendWaiting(threadId)
    }, this.retryIntervalMs)
    this.retryTimer.unref?.()
  }

  stop(): void {
    if (this.retryTimer) clearInterval(this.retryTimer)
    this.retryTimer = null
  }

  read(): Promise<InboxSnapshot> {
    return this.store.read()
  }

  /** Posts a card from the chat `threadId`, which receives the answer. */
  async post(threadId: string, request: InboxPostRequest): Promise<{ item: OpenInboxItem; replacedId: string }> {
    const thread = await this.readThreadSummary(threadId)
    const { snapshot, item, replacedId } = await this.store.post({ ...request, threadId, threadTitle: thread.title, cwd: thread.cwd })
    this.publishSnapshot(snapshot)
    if (shouldAlertInboxItem(item)) this.publish(INBOX_ALERT_METHOD, { item })
    return { item, replacedId }
  }

  async answer(id: string, answer: InboxAnswer): Promise<InboxSnapshot> {
    const { snapshot, item } = await this.store.resolve(id, answer)
    this.publishSnapshot(snapshot)
    if (item.delivery.state === 'waiting') void this.sendWaiting(item.threadId)
    return snapshot
  }

  async snooze(id: string, untilIso: string): Promise<InboxSnapshot> {
    return this.publishSnapshot(await this.store.snooze(id, untilIso))
  }

  async retryDelivery(id: string): Promise<InboxSnapshot> {
    const { snapshot, item } = await this.store.retryDelivery(id)
    this.publishSnapshot(snapshot)
    void this.sendWaiting(item.threadId)
    return snapshot
  }

  /** A finished reply frees its chat for the answers waiting on it. */
  handleNotification(notification: { method: string; params: unknown }): void {
    if (notification.method !== 'turn/completed') return
    const params = asRecord(notification.params)
    const threadId = firstText(params?.threadId, asRecord(params?.thread)?.id)
    if (!threadId || !this.waitingThreadIds.has(threadId)) return
    const timer = setTimeout(() => void this.sendWaiting(threadId), this.settleDelayMs)
    timer.unref?.()
  }

  /** Sends every answer waiting for one chat as one message, unless the chat is mid-reply. */
  private async sendWaiting(threadId: string): Promise<void> {
    if (this.sendingThreadIds.has(threadId) || this.isReplying(threadId)) return
    this.sendingThreadIds.add(threadId)
    try {
      const answers = waitingAnswers(await this.store.read(), threadId)
      if (answers.length === 0) return
      const error = await this.sendMessage(threadId, answers.map(inboxReplyText).join('\n\n'))
      this.publishSnapshot(await this.store.recordDelivery(answers.map((item) => item.id), error))
    } catch (caught) {
      console.warn(`[inbox] Could not send answers to ${threadId}:`, errorMessage(caught))
    } finally {
      this.sendingThreadIds.delete(threadId)
    }
  }

  /** '' when the chat took the message, else why it did not. */
  private async sendMessage(threadId: string, text: string): Promise<string> {
    try {
      // A saved chat may not be loaded yet; native clients resume before starting a turn.
      await this.rpc('thread/resume', { threadId }).catch(() => undefined)
      await this.rpc('turn/start', { threadId, input: [{ type: 'text', text }] })
      return ''
    } catch (caught) {
      return errorMessage(caught) || 'The chat did not take the message.'
    }
  }

  private async readThreadSummary(threadId: string): Promise<{ title: string; cwd: string }> {
    try {
      const result = asRecord(await withTimeout(this.rpc('thread/read', { threadId, includeTurns: false }), THREAD_READ_TIMEOUT_MS))
      const thread = asRecord(result?.thread)
      const title = firstText(thread?.name, thread?.title, thread?.preview)
      return {
        title: title.length > MAX_THREAD_TITLE_LENGTH ? `${title.slice(0, MAX_THREAD_TITLE_LENGTH - 1)}…` : title,
        cwd: typeof thread?.cwd === 'string' ? thread.cwd : '',
      }
    } catch {
      return { title: '', cwd: '' }
    }
  }

  private trackWaiting(snapshot: InboxSnapshot): void {
    this.waitingThreadIds.clear()
    for (const item of waitingAnswers(snapshot)) this.waitingThreadIds.add(item.threadId)
  }

  private publishSnapshot(snapshot: InboxSnapshot): InboxSnapshot {
    this.trackWaiting(snapshot)
    this.publish(INBOX_UPDATED_METHOD, { snapshot })
    return snapshot
  }
}
