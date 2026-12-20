import type { Channel, ChannelsSnapshot } from '../types/channels'
import type { ReasoningEffort } from '../types/codex'
import { channelChatIds, onDutyChat } from '../utils/channelChats'
import { activeCover } from '../utils/channelCover'
import { isClaudeThreadId, isOpenCodeThreadId } from '../utils/chatProvider'
import { isCondenseTurn } from '../utils/turnAlerts'
import { buildHandover, type HistoryEntry } from './channelHandover'
import type { ChannelHistory } from './channelHistory'
import type { NextChannelChat } from './channelService'

/**
 * Chapters: a channel's chat replies all day and never starts afresh, so its history grows without
 * end, even while it condenses. Once the chat on duty has grown past CHAPTER_HISTORY_BYTES, right
 * after a reply, CodexUI starts the channel's next chapter: a new chat on the same model, opened
 * with the handover (channelHandover.ts), which goes on duty. The old chat stays in the channel's
 * list as its history, read and searched where its agent keeps it. Never mid-reply, never while a
 * question waits on the user, never on a timer: a chapter that can't start waits for the next reply.
 */

/**
 * How much history a channel's chat holds before its channel moves on to a new chat: a Claude chat's
 * transcript file, a Codex chat's rollout file, and an OpenCode chat's history as its agent gives it.
 */
export const CHAPTER_HISTORY_BYTES = 30 * 1024 * 1024

/**
 * At most one chapter per channel this often: a chat that came on duty less than this long ago, or a
 * channel that started a chapter as recently, waits. Whatever the size, chapters can't cascade.
 */
export const CHAPTER_MIN_INTERVAL_MS = 60 * 60_000

/** All the chapters know about a channel's chat whose reply just ended. */
export type ChapterCheck = {
  /** It is a channel's chat, on duty. */
  onDuty: boolean
  reply: { turnId: string; status: string }
  /** Another reply, or background work, runs now. */
  busy: boolean
  /** A question, a permission or a decision card waits on the user. */
  waitingOnUser: boolean
  /** Stopped at a usage limit, to go on by itself once usage is back. */
  paused: boolean
  /** A backup's chat covers for the channel's own chat now (channelCover.ts): the chapter waits for the cover to end. */
  covered?: boolean
  /** The reply it last weighed a chapter after; null when it never has. */
  chapteredAfter: string | null
  /** Its history's size; null when it can't be read. */
  historyBytes: number | null
  thresholdBytes: number
  /** When the chat came on duty (its entry's start); null when not recorded. */
  onDutySinceMs: number | null
  /** When this channel last started a chapter, as far as this server knows; null for never. */
  lastChapterAtMs: number | null
  nowMs: number
}

export type ChapterDecision = { chapter: true } | { chapter: false; reason: string }

/**
 * Whether a channel's next chapter starts now, right after its chat on duty ended a reply: once per
 * reply, after one that finished, while nothing runs or waits on the user, at most once an hour per
 * channel, and once the chat's history has passed the threshold. Anything else waits for the next
 * reply. (ChannelChapters also never weighs a new chat's answer to its handover, and moves on only
 * from a chat that holds a message besides its handover: holdsOwnMessages.)
 */
export function chapterAfterReply(check: ChapterCheck): ChapterDecision {
  if (!check.onDuty) return { chapter: false, reason: 'it is not a channel\'s chat on duty' }
  if (check.reply.status !== 'completed') return { chapter: false, reason: 'its reply did not finish' }
  if (check.chapteredAfter === check.reply.turnId) return { chapter: false, reason: 'it was weighed after this reply already' }
  if (check.busy) return { chapter: false, reason: 'it is working' }
  if (check.waitingOnUser) return { chapter: false, reason: 'a question waits on the user' }
  if (check.paused) return { chapter: false, reason: 'it is paused at a usage limit' }
  if (check.covered) return { chapter: false, reason: 'a backup covers its channel' }
  const recent = [check.onDutySinceMs, check.lastChapterAtMs].some((atMs) => atMs !== null && check.nowMs - atMs < CHAPTER_MIN_INTERVAL_MS)
  if (recent) return { chapter: false, reason: 'its channel moved on less than an hour ago' }
  if (check.historyBytes === null) return { chapter: false, reason: 'its history\'s size could not be read' }
  if (check.historyBytes < check.thresholdBytes) return { chapter: false, reason: 'its history is under the chapter size' }
  return { chapter: true }
}

/**
 * Whether a chat's history holds a message besides the handover it was opened with (which history
 * reads leave out): a chat only handed the conversation has had no exchange of its own to move on from.
 */
export function holdsOwnMessages(entries: readonly HistoryEntry[]): boolean {
  return entries.some((entry) => entry.kind === 'user' || entry.kind === 'mail')
}

type Rpc = (method: string, params: unknown) => Promise<unknown>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * A chat's history size, measured where its agent keeps it: a Claude chat's transcript file, a
 * Codex chat's rollout file (thread/read names it), and for an OpenCode chat, which keeps its
 * history in a database, the history as its agent gives it. Null when it can't be read.
 */
export function createHistorySizer(options: {
  rpc: Rpc
  locateClaudeTranscript: (threadId: string) => Promise<{ path: string } | null>
  fileBytes: (path: string) => Promise<number>
}) {
  return async (threadId: string): Promise<number | null> => {
    try {
      if (isClaudeThreadId(threadId)) {
        const located = await options.locateClaudeTranscript(threadId)
        return located ? await options.fileBytes(located.path) : null
      }
      const includeTurns = isOpenCodeThreadId(threadId)
      const thread = asRecord(asRecord(await options.rpc('thread/read', { threadId, includeTurns }))?.thread)
      if (includeTurns) return Array.isArray(thread?.turns) ? Buffer.byteLength(JSON.stringify(thread.turns)) : null
      const path = readString(thread?.path)
      return path ? await options.fileBytes(path) : null
    } catch {
      return null
    }
  }
}

type ChatState = {
  running: Set<string>
  background: boolean
  lastReply: { turnId: string; status: string } | null
  chapteredAfter: string | null
  checking: boolean
  /** The window its model reported last, for a next chat on the same model. */
  contextWindow: number | null
  /**
   * A chat a chapter just opened: the reply to its handover, by turn ('' for its next reply), which
   * is never weighed, so a new chat never moves on before it has answered the user.
   */
  handoverTurnId: string | null
}

const MAX_REMEMBERED_CHATS = 500

export type ChannelChaptersOptions = {
  channels: {
    read: () => Promise<ChannelsSnapshot>
    startNextChat: (channelId: string, next: NextChannelChat) => Promise<{ threadId: string; turnId: string }>
  }
  history: Pick<ChannelHistory, 'readChats'>
  historyBytes: (threadId: string) => Promise<number | null>
  /** Whether a question, a permission or a decision card waits on the user in this chat. */
  waitingOnUser: (threadId: string) => Promise<boolean>
  paused: (threadId: string) => boolean
  /** The chat's model and effort as its agent has them now; '' when it names none. */
  modelOf: (threadId: string) => Promise<{ model: string; effort: ReasoningEffort | null }>
  /** A model's context window, as the model list gives it; null when it doesn't. */
  contextWindowOf: (model: string) => Promise<number | null>
  timeZone: () => string
  /** Hears each chapter once its chat is on duty: the mail held meanwhile goes to it, and its quiet first reply. */
  started?: (chapter: { channelId: string; from: string; to: string; turnId: string }) => void
  thresholdBytes?: number
  now?: () => number
  log?: (line: string) => void
}

/**
 * Starts channels' next chapters. It hears turn events, after the condenser, and weighs
 * chapterAfterReply after each reply of a channel's chat on duty. While a chapter is being made,
 * its channel's chat takes no mail (isChanging), so nothing reaches the old chat once its
 * conversation was read for the handover.
 */
export class ChannelChapters {
  private readonly chats = new Map<string, ChatState>()
  /** Chats whose channel is moving on to a new chat now. */
  private readonly changing = new Set<string>()
  /** When each channel last tried a chapter, by channel id. */
  private readonly lastChapterAt = new Map<string, number>()
  private readonly thresholdBytes: number
  private readonly now: () => number
  private readonly log: (line: string) => void

  constructor(private readonly options: ChannelChaptersOptions) {
    this.thresholdBytes = options.thresholdBytes ?? CHAPTER_HISTORY_BYTES
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((line) => console.log(`[chapters] ${line}`))
  }

  /** Whether this chat's channel is moving on to a new chat now: mail for it waits. */
  isChanging(threadId: string): boolean {
    return this.changing.has(threadId)
  }

  handleNotification(notification: { method: string; params: unknown }): void {
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId ?? asRecord(params?.thread)?.id)
    if (!params || !threadId) return
    const turnId = readString(asRecord(params.turn)?.id ?? params.turnId)
    switch (notification.method) {
      case 'turn/started':
        this.chat(threadId).running.add(turnId)
        return
      case 'turn/completed': {
        const chat = this.chat(threadId)
        if (turnId) chat.running.delete(turnId)
        else chat.running.clear()
        // A condense is no reply: the chapter is weighed after the chat's own replies.
        if (isCondenseTurn(params)) return
        if (chat.handoverTurnId !== null && (chat.handoverTurnId === '' || chat.handoverTurnId === turnId)) {
          chat.handoverTurnId = null
          return
        }
        chat.lastReply = { turnId, status: readString(asRecord(params.turn)?.status) || readString(params.status) || 'completed' }
        void this.check(threadId)
        return
      }
      case 'thread/tokenUsage/updated': {
        const window = asRecord(params.tokenUsage)?.modelContextWindow
        if (typeof window === 'number' && window > 0) this.chat(threadId).contextWindow = window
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
      chat = { running: new Set(), background: false, lastReply: null, chapteredAfter: null, checking: false, contextWindow: null, handoverTurnId: null }
    }
    this.chats.set(threadId, chat)
    const oldest = this.chats.keys().next().value
    if (this.chats.size > MAX_REMEMBERED_CHATS && oldest !== undefined) this.chats.delete(oldest)
    return chat
  }

  /** The check as it stands now, with `historyBytes` as given. */
  private async checkNow(threadId: string, chat: ChatState, reply: { turnId: string; status: string }, channel: Channel | undefined, historyBytes: number | null): Promise<ChapterDecision> {
    const since = Date.parse(channel ? onDutyChat(channel)?.startedAtIso ?? '' : '')
    return chapterAfterReply({
      onDuty: Boolean(channel),
      onDutySinceMs: Number.isFinite(since) ? since : null,
      lastChapterAtMs: channel ? this.lastChapterAt.get(channel.id) ?? null : null,
      nowMs: this.now(),
      reply,
      busy: chat.running.size > 0 || chat.background,
      waitingOnUser: await this.options.waitingOnUser(threadId),
      paused: this.options.paused(threadId),
      covered: channel ? activeCover(channel) !== null : false,
      chapteredAfter: chat.chapteredAfter,
      historyBytes,
      thresholdBytes: this.thresholdBytes,
    })
  }

  /** Weighs the chat's last reply, and starts its channel's next chapter when chapterAfterReply says so. */
  private async check(threadId: string): Promise<void> {
    const chat = this.chats.get(threadId)
    const reply = chat?.lastReply
    if (!chat || !reply || chat.checking) return
    chat.checking = true
    let channel: Channel | undefined
    try {
      channel = (await this.options.channels.read()).channels.find((entry) => onDutyChat(entry)?.threadId === threadId)
      // Measuring costs a read: only once nothing else stands in the way.
      if (!(await this.checkNow(threadId, chat, reply, channel, this.thresholdBytes)).chapter || !channel) return
      const bytes = await this.options.historyBytes(threadId)
      const decision = await this.checkNow(threadId, chat, reply, channel, bytes)
      if (!decision.chapter) return
      chat.chapteredAfter = reply.turnId
      this.changing.add(threadId)
      await this.startChapter(channel, threadId, chat, bytes ?? 0)
    } catch (error) {
      this.log(`Could not start the next chapter of ${channel ? `"${channel.name}"` : `chat ${threadId}`}; it tries again after its next reply: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.changing.delete(threadId)
      chat.checking = false
    }
  }

  private async startChapter(channel: Channel, threadId: string, chat: ChatState, bytes: number): Promise<void> {
    const entry = onDutyChat(channel)
    const own = await this.options.modelOf(threadId).catch(() => ({ model: '', effort: null }))
    const model = own.model || entry?.model || ''
    if (!model) throw new Error('its chat names no model to start the next one on')
    const handedAtMs = this.now()
    const [histories, listedWindow] = await Promise.all([
      this.options.history.readChats(channelChatIds(channel)),
      this.options.contextWindowOf(model).catch(() => null),
    ])
    if (!holdsOwnMessages(histories[channelChatIds(channel).indexOf(threadId)] ?? [])) throw new Error('its chat holds nothing but its handover yet')
    const handover = buildHandover({
      channel,
      histories,
      forThreadId: '',
      seenUntilMs: 0,
      contextWindow: listedWindow ?? chat.contextWindow,
      timeZone: this.options.timeZone(),
    })
    if (!handover) throw new Error('its chats hold nothing to hand over')
    // Never mid-reply: a message that reached the chat while its history was read starts again later.
    if (chat.running.size > 0 || chat.background) {
      chat.chapteredAfter = null
      return
    }
    // Tried, whether the new chat starts or not: the channel tries again an hour on at the earliest.
    this.lastChapterAt.set(channel.id, this.now())
    const started = await this.options.channels.startNextChat(channel.id, {
      model,
      ...(own.effort ? { effort: own.effort } : {}),
      message: handover.text,
      seenUntilIso: new Date(handedAtMs).toISOString(),
    })
    // Its answer to the handover is no reply to weigh: it moves on only after replies of its own.
    if (!this.chat(started.threadId).lastReply) this.chat(started.threadId).handoverTurnId = started.turnId
    this.log(`"${channel.name}" moved on to a new chat ${started.threadId}: chat ${threadId} held ${(bytes / 1024 / 1024).toFixed(1)} MB of history. The handover gave ${String(handover.kept)} messages${handover.condensed ? ' and a condensed version' : ''} in ${String(handover.tokens)} tokens, leaving out ${String(handover.leftOut)}.`)
    this.options.started?.({ channelId: channel.id, from: threadId, to: started.threadId, turnId: started.turnId })
  }
}
