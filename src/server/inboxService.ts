import { INBOX_UPDATED_METHOD } from '../api/inbox'
import type { InboxAnswer, InboxSnapshot, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'
import { clipAtWord } from '../utils/clipText'
import { inboxReplyText } from '../utils/inbox'
import type { ChatMailbox, MailSource } from './chatMailbox'
import { INBOX_ALERT_METHOD, shouldAlertInboxItem } from './inboxAlert'
import type { InboxCloseResult, InboxPostDraft, InboxStore } from './inboxStore'

type Rpc = (method: string, params: unknown) => Promise<unknown>

type InboxServiceOptions = {
  store: InboxStore
  /** Reaches Codex and Claude chats alike: reads the chat that posts a card. */
  rpc: Rpc
  /** Tells open pages, and the notification router, what changed. */
  publish: (method: string, params: unknown) => void
  /** Sends each answer to its chat; the service hands it its answers as a source. */
  mailbox: Pick<ChatMailbox, 'addSource' | 'wake'>
  /** Hears each answer once it is saved, such as an approval that ends the task whose chat asked. */
  answered?: (item: ResolvedInboxItem) => Promise<void>
  /**
   * Whether a check-in's reply runs in the chat now: only urgent cards it posts alert then, since
   * the check-in's own push says what needs the user. Without it, none ever does.
   */
  isCheckInTurn?: (threadId: string) => boolean
}

/** A card as the posting chat describes it; the service adds which chat that is. */
export type InboxPostRequest = Omit<InboxPostDraft, 'threadId' | 'threadTitle' | 'cwd'>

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
function waitingAnswers(snapshot: InboxSnapshot): ResolvedInboxItem[] {
  return snapshot.items
    .filter((item): item is ResolvedInboxItem => item.status === 'resolved' && item.delivery.state === 'waiting')
    .sort((left, right) => left.resolution.resolvedAtIso.localeCompare(right.resolution.resolvedAtIso))
}

/**
 * The inbox's server side. Chats post cards with the inbox_post tool, the user answers them in the
 * browser, and each answer goes back to its chat as an [Inbox] message through the chat mailbox,
 * which waits while the chat is replying and sends everything waiting for a chat as one message.
 * A chat may also close a card it posted, saying why, when the user answered it in the chat or it
 * no longer applies.
 */
export class InboxService {
  private readonly store: InboxStore
  private readonly rpc: Rpc
  private readonly publish: (method: string, params: unknown) => void
  private readonly mailbox: Pick<ChatMailbox, 'wake'>
  private readonly answered: InboxServiceOptions['answered']
  private readonly isCheckInTurn: (threadId: string) => boolean

  constructor(options: InboxServiceOptions) {
    this.store = options.store
    this.rpc = options.rpc
    this.publish = options.publish
    this.mailbox = options.mailbox
    this.answered = options.answered
    this.isCheckInTurn = options.isCheckInTurn ?? (() => false)
    options.mailbox.addSource(this.mail)
  }

  /** Answers not sent yet, as the mailbox sends them; it records each send on the card. */
  private readonly mail: MailSource = {
    waiting: async () => waitingAnswers(await this.store.read()).map((item) => ({
      id: item.id,
      threadId: item.threadId,
      text: inboxReplyText(item),
      atIso: item.resolution.resolvedAtIso,
    })),
    record: async (parts, error) => {
      this.publishSnapshot(await this.store.recordDelivery(parts.map((part) => part.id), error))
    },
  }

  read(): Promise<InboxSnapshot> {
    return this.store.read()
  }

  /** Posts a card from the chat `threadId`, which receives the answer. A check-in's cards alert only when urgent. */
  async post(threadId: string, request: InboxPostRequest): Promise<{ item: OpenInboxItem; replacedId: string }> {
    const thread = await this.readThreadSummary(threadId)
    const { snapshot, item, replacedId } = await this.store.post({ ...request, threadId, threadTitle: thread.title, cwd: thread.cwd })
    this.publishSnapshot(snapshot)
    if (shouldAlertInboxItem(item) && (item.priority === 'urgent' || !this.isCheckInTurn(threadId))) this.publish(INBOX_ALERT_METHOD, { item })
    return { item, replacedId }
  }

  async answer(id: string, answer: InboxAnswer): Promise<InboxSnapshot> {
    const { snapshot, item } = await this.store.resolve(id, answer)
    this.publishSnapshot(snapshot)
    // Before the answer goes, so the chat's reply to it comes after what the answer did to its task.
    await this.answered?.(item).catch((error: unknown) => {
      console.warn('[inbox] Could not act on an answer:', error instanceof Error ? error.message : error)
    })
    if (item.delivery.state === 'waiting') this.mailbox.wake(item.threadId)
    return snapshot
  }

  /**
   * The chat `threadId` closes a card it posted, saying why. Nothing goes back to the chat and
   * nothing alerts: open pages see the card closed, and that is all.
   */
  async close(threadId: string, id: string, reason: string): Promise<InboxCloseResult> {
    const result = await this.store.close(id, threadId, reason)
    if (result.closed) this.publishSnapshot(result.snapshot)
    return result
  }

  async snooze(id: string, untilIso: string): Promise<InboxSnapshot> {
    return this.publishSnapshot(await this.store.snooze(id, untilIso))
  }

  async retryDelivery(id: string): Promise<InboxSnapshot> {
    const { snapshot, item } = await this.store.retryDelivery(id)
    this.publishSnapshot(snapshot)
    this.mailbox.wake(item.threadId)
    return snapshot
  }

  private async readThreadSummary(threadId: string): Promise<{ title: string; cwd: string }> {
    try {
      const result = asRecord(await withTimeout(this.rpc('thread/read', { threadId, includeTurns: false }), THREAD_READ_TIMEOUT_MS))
      const thread = asRecord(result?.thread)
      const title = firstText(thread?.name, thread?.title, thread?.preview)
      return {
        title: clipAtWord(title, MAX_THREAD_TITLE_LENGTH),
        cwd: typeof thread?.cwd === 'string' ? thread.cwd : '',
      }
    } catch {
      return { title: '', cwd: '' }
    }
  }

  private publishSnapshot(snapshot: InboxSnapshot): InboxSnapshot {
    this.publish(INBOX_UPDATED_METHOD, { snapshot })
    return snapshot
  }
}
