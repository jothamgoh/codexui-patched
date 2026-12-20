import type { Channel, ChannelChat, ChannelCover, ChannelsSnapshot } from '../types/channels'
import { dollars, type ProactiveSettings } from '../types/proactive'
import { channelChatIds, onDutyChat } from '../utils/channelChats'
import { activeCover, nextCoverMinMs } from '../utils/channelCover'
import { isCondenseTurn } from '../utils/turnAlerts'
import { buildHandover } from './channelHandover'
import type { ChannelHistory } from './channelHistory'
import type { NextChannelChat } from './channelService'
import type { CoverChange } from './channelStore'
import type { CoverSpend } from './coverSpend'
import type { InboxPostRequest } from './inboxService'

/**
 * Covering: when a channel's chat on duty stops because its model ran out of usage (Claude paused
 * at a limit with no account to switch to, Codex at its usage limit, OpenCode out of credit or at a
 * limit), and that model can't run now, the first of Jo's backup models that can takes the channel.
 * Its earlier chat in the channel comes back when it has one, else a new chat starts; either is
 * handed what it hasn't seen and answers what waits. Exactly one chat acts for a channel: the switch
 * happens between replies, never with a question waiting on Jo, and the chat that ran out stops going
 * on by itself. Mail for the channel goes to the backup meanwhile (the chat on duty takes it).
 *
 * Once that model has room again, the backup idle and covering for at least its minimum (30 minutes,
 * longer after a handback that didn't hold), the channel's own chat comes back on duty, handed what
 * happened meanwhile. A backup that runs out moves the channel to the next one that can run; none
 * able, the channel waits as before. Covering is off unless Settings › Proactive work switches it on,
 * each channel can opt out, and backups that charge per use stop for the day at Jo's cap.
 *
 * Nothing runs mid-reply. It hears replies end, checks every few minutes, and keeps the cover on
 * the channel (ChannelCover in types/channels.ts), so a restart carries on where it was.
 */

/** How often covers and paused channels are checked, besides after each reply. */
export const COVER_CHECK_INTERVAL_MS = 5 * 60_000
/** Pause after a reply ends, or a chat pauses, before weighing: the agent records the limit meanwhile. */
const SETTLE_MS = 2_000
/** The first check after a start, which carries on a cover a restart interrupted. */
const FIRST_CHECK_MS = 10_000

/** Codex's words for a reply its usage stopped; OpenCode's backend reports credit and limit failures the same way. */
const LIMIT_ERRORS = new Set(['usageLimitExceeded', 'rateLimitExceeded'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a finished reply stopped because its model ran out of usage (a `turn/completed`'s params). */
export function stoppedAtLimit(params: unknown): boolean {
  const turn = asRecord(asRecord(params)?.turn)
  if (turn?.status !== 'failed') return false
  return LIMIT_ERRORS.has(readString(asRecord(turn.error)?.codexErrorInfo))
}

/**
 * The one card a day that says covering stopped at the cap: news, no answer needed, which alerts no
 * device. It never names a provider's chat, only what Jo set and what he can change.
 */
export function coverCapCard(spentUsd: number, capUsd: number): InboxPostRequest {
  return {
    kind: 'fyi',
    priority: 'normal',
    title: 'Backups stopped covering your channels for today',
    summary: [
      `Backups that charge per use spent ${dollars(Math.round(spentUsd * 100) / 100)} today covering your channels, which reached your ${dollars(capUsd)} daily cap.`,
      "Channels: each waits for its own model again, as before, and carries on by itself once it's back.",
      'Tomorrow: backups cover again from midnight. You can change the cap in Settings › Proactive work.',
    ].join('\n'),
    recommendation: '',
    options: [],
    evidence: [],
    replacesItemId: '',
  }
}

/** All that decides whether a backup takes a channel whose own chat is on duty. */
export type CoverCheck = {
  /** Settings › Proactive work lets backups cover paused channels. */
  enabled: boolean
  /** The channel's own switch, "Let a backup cover it". */
  channelAllows: boolean
  hasBackups: boolean
  /** Its chat on duty stopped because its model ran out of usage. */
  stopped: boolean
  /** A reply, or background work, runs in it now. */
  busy: boolean
  /** A question, a permission or a decision card from it waits on the user. */
  waitingOnUser: boolean
  /** The model it ran out on can run again now. */
  mainCanRun: boolean
  /** Backups that charge per use spent the day's cap. */
  capReached: boolean
}

export type CoverDecision = { cover: true } | { cover: false; reason: string }

/** Whether a backup takes the channel now; the cheap reasons come first. */
export function coverDecision(check: CoverCheck): CoverDecision {
  if (!check.enabled) return { cover: false, reason: 'covering is off' }
  if (!check.channelAllows) return { cover: false, reason: 'the channel keeps to its own model' }
  if (!check.hasBackups) return { cover: false, reason: 'there are no backups' }
  if (!check.stopped) return { cover: false, reason: 'its chat has not run out' }
  if (check.busy) return { cover: false, reason: 'its chat is working' }
  if (check.waitingOnUser) return { cover: false, reason: 'a question waits on the user' }
  if (check.mainCanRun) return { cover: false, reason: 'its model can run again' }
  if (check.capReached) return { cover: false, reason: 'backups reached the daily cap' }
  return { cover: true }
}

/** All that decides what a cover does next, weighed while a backup's chat is on duty. */
export type CoveringCheck = {
  /** Covering may go on: on in Settings and for the channel, and under the day's cap. */
  mayCover: boolean
  /** The backup's chat ran out of usage itself. */
  coverStopped: boolean
  coverBusy: boolean
  /** A question, a permission or a decision card from the backup's chat waits on the user. */
  waitingOnUser: boolean
  coveredMs: number
  minMs: number
  /** The model the channel's own chat runs on has room again. */
  mainHasRoom: boolean
}

export type CoverStep =
  | { step: 'handBack'; why: string }
  | { step: 'nextBackup' }
  | { step: 'wait'; reason: string }

/**
 * What a cover does next. Never while the backup works or asks the user something. Covering
 * stopped (switched off, or at the cap), the channel's own chat comes back even without room, to
 * wait as before. A backup that ran out hands back when the main model has room, else moves to the
 * next backup. Otherwise the channel's own chat comes back once the main model has room and the
 * backup has covered for its minimum.
 */
export function stepWhileCovering(check: CoveringCheck): CoverStep {
  if (check.coverBusy) return { step: 'wait', reason: 'the backup is working' }
  if (check.waitingOnUser) return { step: 'wait', reason: 'a question waits on the user' }
  if (!check.mayCover) return { step: 'handBack', why: 'covering stopped' }
  if (check.coverStopped) return check.mainHasRoom ? { step: 'handBack', why: 'the backup ran out and the main model has room' } : { step: 'nextBackup' }
  if (check.coveredMs < check.minMs) return { step: 'wait', reason: 'it has covered for less than its minimum' }
  if (!check.mainHasRoom) return { step: 'wait', reason: 'the main model has no room yet' }
  return { step: 'handBack', why: 'the main model has room again' }
}

export type ChannelCoversOptions = {
  channels: {
    read: () => Promise<ChannelsSnapshot>
    startNextChat: (channelId: string, next: NextChannelChat) => Promise<{ threadId: string; turnId: string }>
    returnToDuty: (channelId: string, chat: { threadId: string; model: string }, cover: CoverChange) => Promise<unknown>
  }
  settings: () => Promise<Pick<ProactiveSettings, 'backupModels' | 'coverPausedChannels' | 'coverDailyCapUsd'>>
  /** Whether a model can take a reply now: its agent can start a chat and has usage left. */
  canRun: (model: string) => Promise<boolean>
  /** When a model's usage should be back, when its agent can tell. */
  backAt: (model: string) => Promise<number | null>
  /** Stopped at a usage limit, to go on by itself once usage is back (a Claude chat). */
  paused: (threadId: string) => boolean
  /** Stops such a chat going on by itself: another answers in its place now. */
  release: (threadId: string) => Promise<void>
  /** A reply, or background work, runs in the chat now. */
  busy: (threadId: string) => boolean
  /** Whether a question, a permission or a decision card from the chat waits on the user. */
  waitingOnUser: (threadId: string) => Promise<boolean>
  /** Whether the chat is still there: not deleted, not archived. */
  exists: (threadId: string) => Promise<boolean>
  /** The chat's model as its agent has it now; '' when it names none. */
  modelOf: (threadId: string) => Promise<string>
  contextWindowOf: (model: string) => Promise<number | null>
  history: Pick<ChannelHistory, 'readChats'>
  timeZone: () => string
  /** Sends a chat a message CodexUI wrote, starting a reply; that reply's id ('' when not named). */
  send: (threadId: string, text: string) => Promise<string>
  /** A reply CodexUI started that alerts nobody unless it fails. */
  quietReply: (threadId: string, turnId: string) => void
  /** Mail held for this chat goes out, to the chat on duty for it now. */
  wake: (threadId: string) => void
  spend: Pick<CoverSpend, 'today' | 'track' | 'untrack' | 'observe' | 'settle' | 'tellOnce'>
  /** Tells Jo, from the chat that ran out, that covering stopped for the day at the cap. */
  capReached: (notice: { threadId: string; spentUsd: number; capUsd: number }) => Promise<void>
  checkIntervalMs?: number
  settleMs?: number
  now?: () => number
  log?: (line: string) => void
}

/** A backup taking the channel: from the chat on duty to a chat on `toModel`, covering for `main`. */
type Move = {
  from: string
  toModel: string
  main: { threadId: string; model: string }
  sinceIso: string
  backAtIso: string | null
  minMs: number
}

/**
 * Covers channels whose chat ran out of usage (see the top of this file). It hears replies end
 * after the chapters do; while it switches a channel's chat, the chat going off duty takes no mail
 * (isChanging), so nothing reaches it once its conversation was read for the handover.
 */
export class ChannelCovers {
  /** Codex and OpenCode chats whose last reply stopped at a usage limit; a Claude chat says so itself (paused). */
  private readonly stopped = new Set<string>()
  /** Chats going off duty now: mail for them waits. */
  private readonly changing = new Set<string>()
  /** Channels being weighed now, and those to weigh again once that ends. */
  private readonly runs = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  /** The last reason logged for each channel waiting, so a long wait logs once. */
  private readonly noted = new Map<string, string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly now: () => number
  private readonly settleMs: number
  private readonly log: (line: string) => void

  constructor(private readonly options: ChannelCoversOptions) {
    this.now = options.now ?? Date.now
    this.settleMs = options.settleMs ?? SETTLE_MS
    this.log = options.log ?? ((line) => console.log(`[cover] ${line}`))
  }

  /** Checks every few minutes, and soon after a start, so a cover a restart interrupted carries on. */
  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.checkAll(), this.options.checkIntervalMs ?? COVER_CHECK_INTERVAL_MS)
    this.timer.unref?.()
    const first = setTimeout(() => void this.checkAll(), FIRST_CHECK_MS)
    first.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Whether this chat is going off duty now: mail for it waits. */
  isChanging(threadId: string): boolean {
    return this.changing.has(threadId)
  }

  /** Whether a chat stopped because its model ran out of usage. */
  private isStopped(threadId: string): boolean {
    return this.stopped.has(threadId) || this.options.paused(threadId)
  }

  handleNotification(notification: { method: string; params: unknown }): void {
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId ?? asRecord(params?.thread)?.id)
    if (!params || !threadId) return
    switch (notification.method) {
      case 'turn/started':
        if (!isCondenseTurn(params)) this.stopped.delete(threadId)
        return
      case 'turn/completed':
        if (isCondenseTurn(params)) return
        if (stoppedAtLimit(params)) this.stopped.add(threadId)
        void this.options.spend.settle(threadId).catch(() => undefined)
        this.later(threadId)
        return
      case 'thread/limitContinuation/updated':
        if (params.needed === true) this.later(threadId)
        return
      case 'thread/tokenUsage/updated': {
        const cost = params.costUsd
        if (typeof cost === 'number') void this.options.spend.observe(threadId, cost).catch(() => undefined)
        return
      }
      case 'thread/deleted':
      case 'thread/archived':
        this.stopped.delete(threadId)
    }
  }

  /** Weighs the channel of this chat once the reply's end has settled. */
  private later(threadId: string): void {
    const timer = setTimeout(() => {
      void this.options.channels.read()
        .then(({ channels }) => {
          const channel = channels.find((entry) => onDutyChat(entry)?.threadId === threadId)
          if (channel) return this.weigh(channel.id)
          return undefined
        })
        .catch((error: unknown) => this.log(`Could not read the channels: ${errorMessage(error)}`))
    }, this.settleMs)
    timer.unref?.()
  }

  /** Weighs every channel that a backup covers or whose chat ran out: on the timer, and when settings change. */
  async checkAll(): Promise<void> {
    let channels: Channel[]
    try {
      channels = (await this.options.channels.read()).channels
    } catch (error) {
      this.log(`Could not read the channels: ${errorMessage(error)}`)
      return
    }
    for (const channel of channels) {
      const onDuty = onDutyChat(channel)
      if (activeCover(channel) || (onDuty && this.isStopped(onDuty.threadId))) await this.weigh(channel.id)
    }
  }

  /**
   * Weighs one channel. A channel weighed already is weighed once more when that ends, and this
   * call resolves only after that, so awaiting it always means the channel was weighed since.
   */
  weigh(channelId: string): Promise<void> {
    const running = this.runs.get(channelId)
    if (running) {
      this.again.add(channelId)
      return running
    }
    const run = (async () => {
      try {
        do {
          this.again.delete(channelId)
          try {
            await this.weighNow(channelId)
          } catch (error) {
            this.log(`Could not weigh covering for channel ${channelId}; it tries again later: ${errorMessage(error)}`)
          }
        } while (this.again.has(channelId))
      } finally {
        this.runs.delete(channelId)
      }
    })()
    this.runs.set(channelId, run)
    return run
  }

  private async weighNow(channelId: string): Promise<void> {
    const channel = (await this.options.channels.read()).channels.find((entry) => entry.id === channelId)
    const onDuty = channel ? onDutyChat(channel) : null
    if (!channel || !onDuty) return
    const cover = activeCover(channel)
    if (cover) {
      if (cover.coverThreadId === onDuty.threadId) await this.whileCovering(channel, cover, onDuty)
      return
    }
    // Only a chat that ran out matters here; the rest return before any read.
    if (this.isStopped(onDuty.threadId)) await this.maybeCover(channel, onDuty)
  }

  /** What the cap leaves: whether it was reached today, telling Jo once when it was. */
  private async capReached(capUsd: number, threadId: string): Promise<boolean> {
    const spentUsd = await this.options.spend.today()
    if (spentUsd < capUsd) return false
    if (await this.options.spend.tellOnce()) {
      await this.options.capReached({ threadId, spentUsd, capUsd }).catch((error: unknown) => this.log(`Could not tell that covering stopped at the cap: ${errorMessage(error)}`))
    }
    return true
  }

  private async maybeCover(channel: Channel, onDuty: ChannelChat): Promise<void> {
    const settings = await this.options.settings()
    const threadId = onDuty.threadId
    const cheap: CoverCheck = {
      enabled: settings.coverPausedChannels,
      channelAllows: channel.backupCovers,
      hasBackups: settings.backupModels.length > 0,
      stopped: this.isStopped(threadId),
      busy: this.options.busy(threadId),
      waitingOnUser: false,
      mainCanRun: false,
      capReached: false,
    }
    if (!coverDecision(cheap).cover) return
    const mainModel = (await this.options.modelOf(threadId).catch(() => '')) || onDuty.model
    const checked: CoverCheck = {
      ...cheap,
      waitingOnUser: await this.options.waitingOnUser(threadId),
      mainCanRun: mainModel ? await this.options.canRun(mainModel).catch(() => false) : false,
    }
    // The cap is read last, so Jo hears of it only when it alone keeps a backup away.
    const decision = coverDecision(checked)
    const final = decision.cover ? coverDecision({ ...checked, capReached: await this.capReached(settings.coverDailyCapUsd, threadId) }) : decision
    if (!final.cover) {
      this.note(channel, `waits for its own chat: ${final.reason}`)
      return
    }
    const backup = await this.firstBackup(settings.backupModels, [mainModel])
    if (!backup) {
      this.note(channel, 'waits for its own chat: no backup can run now')
      return
    }
    const nowMs = this.now()
    const backAt = mainModel ? await this.options.backAt(mainModel).catch(() => null) : null
    await this.switchTo(channel, {
      from: threadId,
      toModel: backup,
      main: { threadId, model: mainModel },
      sinceIso: new Date(nowMs).toISOString(),
      backAtIso: backAt !== null && backAt > nowMs ? new Date(backAt).toISOString() : null,
      minMs: nextCoverMinMs(channel.cover, nowMs),
    })
  }

  private async whileCovering(channel: Channel, cover: ChannelCover, onDuty: ChannelChat): Promise<void> {
    // The chats that went off duty for this cover never go on by themselves, even after a restart.
    for (const chat of channel.chats) {
      if (chat.offDutyAtIso !== null && this.options.paused(chat.threadId)) await this.release(chat.threadId)
    }
    const settings = await this.options.settings()
    const threadId = onDuty.threadId
    const coverBusy = this.options.busy(threadId)
    const waitingOnUser = coverBusy ? false : await this.options.waitingOnUser(threadId)
    const quiet = !coverBusy && !waitingOnUser
    const capReached = quiet ? await this.capReached(settings.coverDailyCapUsd, cover.mainThreadId) : false
    const check: CoveringCheck = {
      mayCover: settings.coverPausedChannels && channel.backupCovers && settings.backupModels.length > 0 && !capReached,
      coverStopped: this.isStopped(threadId),
      coverBusy,
      waitingOnUser,
      coveredMs: this.now() - Date.parse(cover.sinceIso),
      minMs: cover.minMs,
      mainHasRoom: quiet ? await this.options.canRun(cover.mainModel).catch(() => false) : false,
    }
    const step = stepWhileCovering(check)
    if (step.step === 'handBack') {
      await this.handBack(channel, cover, step.why)
      return
    }
    if (step.step === 'wait') return
    const next = await this.firstBackup(settings.backupModels, [cover.mainModel, cover.coverModel])
    if (!next) {
      this.note(channel, 'its backup ran out and no other can run; it waits')
      return
    }
    await this.switchTo(channel, {
      from: threadId,
      toModel: next,
      main: { threadId: cover.mainThreadId, model: cover.mainModel },
      sinceIso: cover.sinceIso,
      backAtIso: cover.backAtIso,
      minMs: cover.minMs,
    })
  }

  /** Logs why a channel waits, once until the reason changes, rather than at every check. */
  private note(channel: Channel, line: string): void {
    if (this.noted.get(channel.id) === line) return
    this.noted.set(channel.id, line)
    this.log(`"${channel.name}" ${line}.`)
  }

  /** The first backup, in Jo's order, that can run now, leaving out the models given. */
  private async firstBackup(backups: readonly string[], leaveOut: readonly string[]): Promise<string | null> {
    for (const model of backups) {
      if (!model || leaveOut.includes(model)) continue
      if (await this.options.canRun(model).catch(() => false)) return model
    }
    return null
  }

  private async release(threadId: string): Promise<void> {
    await this.options.release(threadId).catch((error: unknown) => this.log(`Could not stop chat ${threadId} going on by itself: ${errorMessage(error)}`))
  }

  /** The channel's latest earlier chat on this model, to cover again; null when it has none. */
  private earlierChatOn(channel: Channel, model: string, leaveOut: readonly string[]): ChannelChat | null {
    for (let index = channel.chats.length - 1; index >= 0; index -= 1) {
      const chat = channel.chats[index]
      if (chat && chat.model === model && chat.offDutyAtIso !== null && !leaveOut.includes(chat.threadId)) return chat
    }
    return null
  }

  /**
   * A backup takes the channel: its earlier chat comes back, handed what it hasn't seen, or a new
   * chat starts with the whole conversation; either answers what waits. The chat going off duty
   * stops going on by itself, and the mail held for it goes to the backup.
   */
  private async switchTo(channel: Channel, move: Move): Promise<void> {
    const { from } = move
    this.changing.add(from)
    try {
      if (this.options.busy(from)) return
      let earlier = this.earlierChatOn(channel, move.toModel, [from, move.main.threadId])
      if (earlier && !(await this.options.exists(earlier.threadId).catch(() => false))) earlier = null
      const [histories, contextWindow] = await Promise.all([
        this.options.history.readChats(channelChatIds(channel)),
        this.options.contextWindowOf(move.toModel).catch(() => null),
      ])
      const handover = buildHandover({
        channel,
        histories,
        forThreadId: earlier?.threadId ?? '',
        seenUntilMs: earlier ? Date.parse(earlier.seenUntilIso) : 0,
        contextWindow,
        timeZone: this.options.timeZone(),
        answer: true,
      })
      // Never mid-reply: a message that reached the chat while its history was read waits for the next check.
      if (this.options.busy(from)) return
      const change: CoverChange = { covers: move.main, sinceIso: move.sinceIso, backAtIso: move.backAtIso, minMs: move.minMs }
      let to: string
      if (earlier) {
        await this.options.channels.returnToDuty(channel.id, { threadId: earlier.threadId, model: earlier.model }, change)
        to = earlier.threadId
        await this.options.spend.track(to, false).catch(() => undefined)
        if (handover) {
          try {
            await this.options.send(to, handover.text)
          } catch (error) {
            this.log(`"${channel.name}": the backup's chat ${to} could not take its handover: ${errorMessage(error)}`)
            this.stopped.add(to)
            this.again.add(channel.id)
          }
        }
      } else {
        const started = await this.options.channels.startNextChat(channel.id, {
          model: move.toModel,
          message: handover?.text ?? '',
          seenUntilIso: new Date(this.now()).toISOString(),
          cover: change,
        })
        to = started.threadId
        await this.options.spend.track(to, true).catch(() => undefined)
      }
      this.stopped.delete(from)
      await this.release(from)
      await this.options.spend.untrack(from).catch(() => undefined)
      this.noted.delete(channel.id)
      this.log(`"${channel.name}": ${move.toModel} covers in chat ${to}${earlier ? ' (again)' : ''} while chat ${move.main.threadId} on ${move.main.model || 'its model'} is out of usage. The handover gave ${String(handover?.kept ?? 0)} messages${handover?.condensed ? ' and a condensed version' : ''}.`)
    } finally {
      this.changing.delete(from)
      // Mail held meanwhile goes out, to the chat on duty now.
      this.options.wake(from)
    }
  }

  /**
   * The channel's own chat comes back on duty, handed what happened since it went off, and the
   * backup's chat stops going on by itself. Its answer to the handover alerts nobody.
   */
  private async handBack(channel: Channel, cover: ChannelCover, why: string): Promise<void> {
    const from = cover.coverThreadId
    const main = channel.chats.find((chat) => chat.threadId === cover.mainThreadId)
    if (!main) return
    this.changing.add(from)
    try {
      let turnId = ''
      if (this.options.busy(from)) return
      const [histories, contextWindow] = await Promise.all([
        this.options.history.readChats(channelChatIds(channel)),
        this.options.contextWindowOf(cover.mainModel).catch(() => null),
      ])
      const handover = buildHandover({
        channel,
        histories,
        forThreadId: main.threadId,
        seenUntilMs: Date.parse(main.seenUntilIso),
        contextWindow,
        timeZone: this.options.timeZone(),
      })
      if (this.options.busy(from)) return
      await this.options.channels.returnToDuty(channel.id, { threadId: main.threadId, model: main.model || cover.mainModel }, { ends: true })
      this.stopped.delete(main.threadId)
      await this.release(from)
      await this.options.spend.untrack(from).catch(() => undefined)
      if (handover) {
        try {
          turnId = await this.options.send(main.threadId, handover.text)
        } catch (error) {
          this.log(`"${channel.name}": its own chat ${main.threadId} could not take its handover: ${errorMessage(error)}`)
        }
      }
      if (turnId) this.options.quietReply(main.threadId, turnId)
      this.noted.delete(channel.id)
      this.log(`"${channel.name}": its own chat ${main.threadId} is back on duty (${why}) after ${String(Math.round((this.now() - Date.parse(cover.sinceIso)) / 60_000))} min of cover by ${cover.coverModel}.`)
    } finally {
      this.changing.delete(from)
      this.options.wake(from)
    }
  }
}
