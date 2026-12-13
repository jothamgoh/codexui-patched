import type { TodoItem } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID, type Channel } from '../types/channels'
import type { ChannelCheckIn } from '../types/checkIns'
import type { OpenInboxItem } from '../types/inbox'
import type { Schedule, ScheduleRule, ScheduleRun, SchedulesSnapshot } from '../types/schedules'
import { CHECK_IN_NOTHING_REPLY, checkInDay, checkInPushBody, checkInTitle, checkInWhen, isNothingReply } from '../utils/checkIns'
import { waitingInboxItems } from '../utils/inbox'
import { isSuggestedTodo } from '../utils/inboxTasks'
import { todoMarkdownLink } from '../utils/taskLinks'
import { taskNoteTitle } from '../utils/taskNotes'
import { cardInScope, todoChannelId, todoInScope, type TaskScope } from '../utils/tasksView'
import type { RunTurnTag } from '../utils/turnAlerts'
import type { ChannelService } from './channelService'
import { ChannelRequestError } from './channelStore'
import type { InboxService } from './inboxService'
import { CHECK_IN_GRACE_MS } from './scheduleRules'
import type { Scheduler, ScheduleOwnerAdapter } from './scheduler'
import { ScheduleRequestError } from './schedules'
import type { TaskProgress } from './taskFollower'
import type { TodoStore } from './todoStore'

/**
 * Check-ins, as in Claude Duet: each channel may have one, off until the user switches it on. At
 * its time the scheduler sends the channel's chat a [Check-in] message: a digest of what the
 * channel has now (its tasks by state, its open cards, what finished since the last check-in) and
 * how to answer. The chat replies with what needs the user, and its reply alerts once, titled
 * "Check-in · <channel>", with its first line; "Nothing needs you right now." alerts nobody.
 * While the reply runs, the chat can't start tasks and only its urgent cards alert.
 */

/** A check-in never set is off, every day at 8:00 AM. */
export const DEFAULT_CHECK_IN_RULE: ScheduleRule = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' }
/** A check-in that is due waits while the user wrote in its channel this recently, up to its grace. */
export const USER_WROTE_WAIT_MS = 10 * 60_000
/** How long a waiting check-in's digest serves before it is built again: the mailbox asks often. */
export const DIGEST_TTL_MS = 60_000
/** Before the first check-in, "since then" is this long. */
const FIRST_CHECK_IN_WINDOW_MS = 24 * 60 * 60_000
/** Rows one group of the digest lists; the rest are counted. */
const GROUP_ROWS = 8
const REPLY_EXCERPT_LENGTH = 300

export type CheckInsOptions = {
  scheduler: Pick<Scheduler, 'read' | 'create' | 'update' | 'runNow' | 'deleteOwnedBy'>
  channels: Pick<ChannelService, 'read' | 'ensureChat'>
  todos: Pick<TodoStore, 'list'>
  /** How each task is going (taskFollower.progress). */
  progress: (todos: TodoItem[]) => Promise<Map<string, TaskProgress>>
  inbox: Pick<InboxService, 'read'>
  /** When the user last wrote to a chat, in ms; null when not since the server started (mailbox.lastUserWrite). */
  lastUserWrite: (threadId: string) => number | null
  /** The home time zone: the quiet-hours setting's. */
  timeZone: () => string
  now?: () => number
}

export type CheckIns = ReturnType<typeof createCheckIns>

/** Whether a check-in's reply runs in the chat now: todo_update start refuses, and only urgent cards alert. */
export function checkInRunsIn(scheduler: Pick<Scheduler, 'activeRun'>, threadId: string): boolean {
  return scheduler.activeRun(threadId)?.owner === 'checkIn'
}

/** A check-in's reply alerts with its first line; one saying nothing needs the user alerts only if it fails. */
export function checkInReplyTag(tag: RunTurnTag, reply: string): RunTurnTag {
  if (isNothingReply(reply)) return { ...tag, notify: tag.notify === 'never' ? 'never' : 'failure' }
  const body = checkInPushBody(reply)
  return body ? { ...tag, body } : tag
}

// ── The digest ──────────────────────────────────────────────────────────

/** What a check-in's message says: what the channel has now, as CodexUI read it. */
export type CheckInDigest = {
  channel: Pick<Channel, 'id' | 'name'>
  /** The chat the check-in runs in, which may itself work on a task. */
  chatThreadId: string
  /** The channels Everything's check-in leaves out, since each has its own; [] for any other. */
  leftOut: string[]
  /** When it was due. */
  atMs: number
  nowMs: number
  timeZone: string
  /** When the last check-in that finished ran; null before the first. */
  lastCheckInMs: number | null
  tasks: Array<{ todo: TodoItem; progress: TaskProgress }>
  cards: OpenInboxItem[]
  /** What CodexUI couldn't read, each a sentence saying so: "CodexUI couldn't read the cards (…), so none are listed." */
  gaps: string[]
}

const dayKeys = new Map<string, Intl.DateTimeFormat>()

/** The calendar day, YYYY-MM-DD, in `timeZone`. */
function dayKey(instantMs: number, timeZone: string): string {
  let format = dayKeys.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dayKeys.set(timeZone, format)
  }
  return format.format(instantMs)
}

function oneLine(text: string, maxLength: number): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > maxLength ? `${line.slice(0, maxLength - 1).trimEnd()}…` : line
}

/** Ends a line with a full stop unless it ends a sentence or a quote already. */
function sentence(text: string): string {
  return /[.!?…”"]$/u.test(text) ? text : `${text}.`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** How a task is going when the follower can't say: done, queued, started or not. */
function plainProgress(todo: TodoItem): TaskProgress {
  if (todo.readyAtIso && !todo.completedAtIso) return { state: 'ready for review', atIso: todo.readyAtIso, outcome: todo.headline?.text ?? '' }
  const state = todo.completedAtIso ? 'done' : todo.queued ? 'queued' : todo.runHere ? 'working here' : todo.threadId ? 'started' : isSuggestedTodo(todo) ? 'suggested' : 'not started'
  return { state, atIso: todo.completedAtIso, outcome: '' }
}

type GroupKey = 'waiting' | 'due' | 'cards' | 'ready' | 'since' | 'working' | 'suggested'

/** A row of the digest and where it sorts in its group: by each number in turn, smallest first. */
type Row = { sortBy: number[]; line: string }

function bySortKeys(left: Row, right: Row): number {
  for (let index = 0; index < left.sortBy.length; index += 1) {
    const difference = (left.sortBy[index] ?? 0) - (right.sortBy[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * The check-in's message after its [Check-in] head: when it was due, what the channel has now, in
 * groups by what each needs from the user (each task in one group, linked as a reply links it),
 * then how to reply. Kept free of blank lines followed by a mail head, so it stays one part.
 */
export function checkInMessage(digest: CheckInDigest): string {
  const { timeZone, nowMs } = digest
  const today = dayKey(nowMs, timeZone)
  /** "at 3:02 AM" today, "on Fri 11 Dec at 9:14 PM" another day. */
  const when = (instantMs: number) => (dayKey(instantMs, timeZone) === today
    ? `at ${checkInWhen(instantMs, timeZone, false)}`
    : `on ${checkInDay(instantMs, timeZone)} at ${checkInWhen(instantMs, timeZone, false)}`)
  const sinceMs = digest.lastCheckInMs ?? nowMs - FIRST_CHECK_IN_WINDOW_MS
  const atOf = (progress: TaskProgress) => Date.parse(progress.atIso ?? '')

  const dueNote = (todo: TodoItem): string => {
    const dueMs = Date.parse(todo.dueAtIso ?? '')
    if (todo.completedAtIso || !Number.isFinite(dueMs)) return ''
    const day = dayKey(dueMs, timeZone)
    if (day > today) return ''
    return day === today ? 'due today' : `overdue since ${checkInDay(dueMs, timeZone)}`
  }
  const state = (todo: TodoItem, progress: TaskProgress): string => {
    switch (progress.state) {
      case 'suggested': return 'an idea, waiting for the user to start it'
      case 'not started': return 'not started'
      case 'queued': return todo.queued?.reason ? `queued: ${oneLine(todo.queued.reason, 120)}` : 'queued, its chat starts it once it can'
      case 'working': return 'its chat is working on it'
      case 'working here': return todo.threadId === digest.chatThreadId ? 'you work on it in this chat' : 'a chat works on it itself'
      case 'waiting on the user': return "its chat waits for the user's answer or OK"
      case 'started': return "started; its chat hasn't reported back yet"
      // Tasks that ended show apart, with when (sinceLine), or not at all.
      case 'finished': return 'its chat finished'
      case 'ready for review': return progress.outcome ? `ready for the user to review: “${oneLine(progress.outcome, REPLY_EXCERPT_LENGTH)}”` : 'ready for the user to review'
      case 'failed': return 'its chat stopped with an error'
      case 'done': return 'done'
    }
  }
  const sinceLine = (progress: TaskProgress): string => {
    const at = when(atOf(progress))
    const excerpt = oneLine(progress.outcome, REPLY_EXCERPT_LENGTH)
    if (progress.state === 'done') return `marked done ${at}`
    if (progress.state === 'failed') return `stopped with an error ${at}${excerpt ? `: “${excerpt}”` : ''}`
    return `finished ${at}${excerpt ? `. Its last reply: “${excerpt}”` : ''}`
  }

  // Each task shows once, in the first group that fits it; most recent first, soonest due first.
  const groups: Record<GroupKey, Row[]> = { waiting: [], due: [], cards: [], ready: [], since: [], working: [], suggested: [] }
  for (const { todo, progress } of digest.tasks) {
    const link = todoMarkdownLink(taskNoteTitle(todo.text), todo.id)
    const due = dueNote(todo)
    const row = (text: string, sortBy: number[]): Row => ({ sortBy, line: `- ${link}: ${sentence([text, due].filter(Boolean).join('; '))}` })
    const recent = [-Date.parse(todo.updatedAtIso)]
    const ended = (progress.state === 'finished' || progress.state === 'failed' || progress.state === 'done') && atOf(progress) >= sinceMs
    if (progress.state === 'waiting on the user') groups.waiting.push(row(state(todo, progress), recent))
    else if (progress.state === 'ready for review') groups.ready.push(row(state(todo, progress), [-atOf(progress)]))
    else if (ended) groups.since.push(row(sinceLine(progress), [-atOf(progress)]))
    else if (progress.state === 'done' || progress.state === 'finished' || progress.state === 'failed') continue
    else if (due) groups.due.push({ sortBy: [Date.parse(todo.dueAtIso ?? '')], line: `- ${link}: ${sentence(`${due}; ${state(todo, progress)}`)}` })
    else if (progress.state === 'suggested') groups.suggested.push(row(state(todo, progress), recent))
    else if (progress.state !== 'not started') groups.working.push(row(state(todo, progress), recent))
  }
  // Urgent and high-priority cards first, then the newest.
  const pressing = (card: OpenInboxItem) => card.priority === 'urgent' || card.priority === 'high'
  for (const card of digest.cards) {
    const need = card.kind === 'decision' ? "needs the user's answer" : card.kind === 'review' ? "is ready for the user's review" : 'is a note, no reply needed'
    const parts = [
      `- “${oneLine(card.title, 120)}” ${need}, from “${oneLine(card.threadTitle, 80) || 'a chat'}”, posted ${when(Date.parse(card.createdAtIso))}${pressing(card) ? `, ${card.priority}` : ''}.`,
      ...(card.kind === 'decision' && card.options.length > 0 ? [`Options: ${card.options.map((option) => oneLine(option, 80)).join('; ')}.`] : []),
      ...(card.recommendation.trim() ? [sentence(`Recommended: ${oneLine(card.recommendation, 160)}`)] : []),
    ]
    groups.cards.push({ sortBy: [pressing(card) ? 0 : 1, -Date.parse(card.createdAtIso)], line: parts.join(' ') })
  }

  const since = digest.lastCheckInMs === null ? 'in the last 24 hours' : 'since the last check-in'
  const titles: Record<GroupKey, string> = {
    waiting: 'Waiting on the user',
    due: 'Due today or overdue',
    cards: 'Open cards',
    ready: 'Ready for the user to review',
    since: `Finished or failed ${since}`,
    working: 'Working or queued',
    suggested: 'Ideas, not started',
  }
  const sections = (Object.keys(titles) as GroupKey[]).flatMap((key) => {
    const rows = groups[key].sort(bySortKeys)
    if (rows.length === 0) return []
    const more = rows.length - GROUP_ROWS
    return [[`${titles[key]} (${String(rows.length)}):`, ...rows.slice(0, GROUP_ROWS).map((row) => row.line), ...(more > 0 ? [`- and ${String(more)} more.`] : [])].join('\n')]
  })

  const everything = digest.channel.id === EVERYTHING_CHANNEL_ID
  const about = [
    `This is the scheduled check-in for “${oneLine(digest.channel.name, 80)}”, sent by CodexUI, not typed by the user. Their phone shows the first line of your reply as the alert.`,
    ...(everything && digest.leftOut.length > 0
      ? [`It covers every channel except ${digest.leftOut.map((name) => `“${oneLine(name, 80)}”`).join(', ')}, which ${digest.leftOut.length === 1 ? 'has a check-in of its own' : 'have check-ins of their own'}.`]
      : []),
    digest.lastCheckInMs === null ? 'No check-in has run before, so this covers the last 24 hours.' : `The last check-in ran ${when(digest.lastCheckInMs)}.`,
    ...digest.gaps,
  ].join(' ')
  const have = sections.length > 0
    ? [`What the channel has now:`, ...sections]
    : ['Nothing is open in the channel: no task is waiting, due, working or suggested, and no card is open.']
  const reply = [
    'How to reply:',
    '- Make any tool calls first, then write your reply.',
    '- Start with one line of at most 80 characters on what needs the user, such as "Two things need you: the hotel choice and the visa form."',
    "- Then at most 5 bullets, one task each, with the task's link as written above.",
    '- Say what each has ready or needs in plain words ("Your heat pump note is ready to read"), never its state on the list ("Ready for review") or how to clear it.',
    "- Suggest at most 3 new ideas for the user with todo_update add, each about their own life or work, never your own steps or checks. You can't start tasks during a check-in.",
    '- Post a decision card with inbox_post only for a choice only the user can make.',
    '- If you have mail or calendar tools, use them to find what needs the user today.',
    `- If nothing needs the user, reply exactly: ${CHECK_IN_NOTHING_REPLY}`,
  ].join('\n')
  return [checkInWhen(digest.atMs, timeZone), about, '', ...have.flatMap((block) => [block, '']), reply].join('\n')
}

// ── The service ─────────────────────────────────────────────────────────

/** Reads PUT's body: { enabled?, rule? }; the scheduler checks the rule (checkNewRule). */
function readCheckInPatch(body: unknown): { enabled?: boolean; rule?: unknown } {
  const record = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
  if (!record) throw new ScheduleRequestError('Send the check-in as a JSON object: { enabled, rule }.')
  if (record.enabled === undefined && record.rule === undefined) throw new ScheduleRequestError('Send enabled, rule, or both.')
  if (record.enabled !== undefined && typeof record.enabled !== 'boolean') throw new ScheduleRequestError('enabled is true or false.')
  return { ...(record.enabled === undefined ? {} : { enabled: record.enabled }), ...(record.rule === undefined ? {} : { rule: record.rule }) }
}

function checkInOf(snapshot: SchedulesSnapshot, channelId: string): Schedule | null {
  return snapshot.schedules.find((schedule) => schedule.owner.kind === 'checkIn' && schedule.owner.channelId === channelId) ?? null
}

function channelIdOf(schedule: Schedule): string {
  return schedule.owner.kind === 'checkIn' ? schedule.owner.channelId : ''
}

/** When the last check-in that finished ran: when its message went out. */
function lastCheckInMs(snapshot: SchedulesSnapshot, scheduleId: string, exceptRunId: string): number | null {
  let latest: number | null = null
  for (const run of snapshot.runs) {
    if (run.scheduleId !== scheduleId || run.id === exceptRunId || run.status !== 'finished') continue
    const ran = Date.parse(run.startedAtIso ?? run.finishedAtIso ?? '')
    if (Number.isFinite(ran) && (latest === null || ran > latest)) latest = ran
  }
  return latest
}

/**
 * Check-ins on the scheduler: the owner adapter it runs them with, and reading, setting and running
 * a channel's check-in for the routes. Add `owner` with scheduler.addOwner.
 */
export function createCheckIns(options: CheckInsOptions) {
  const { scheduler, channels } = options
  const now = options.now ?? Date.now
  /** Each waiting run's digest, built at most once a minute however often the mailbox asks. */
  const digests = new Map<string, { atMs: number; text: Promise<string> }>()

  const findChannel = async (channelId: string): Promise<Channel | null> => (await channels.read()).channels.find((channel) => channel.id === channelId) ?? null

  const requireChannel = async (channelId: string): Promise<Channel> => {
    const channel = await findChannel(channelId)
    if (!channel) throw new ChannelRequestError('This channel no longer exists.', 404)
    return channel
  }

  const view = (channelId: string, schedule: Schedule | null): ChannelCheckIn => ({
    channelId,
    scheduleId: schedule?.id ?? null,
    enabled: schedule?.enabled ?? false,
    rule: schedule?.rule ?? DEFAULT_CHECK_IN_RULE,
  })

  const build = async (schedule: Schedule, run: ScheduleRun, nowMs: number): Promise<string> => {
    const channelId = channelIdOf(schedule)
    const [snapshot, { channels: all }] = await Promise.all([scheduler.read(), channels.read()])
    const channel = all.find((entry) => entry.id === channelId)
    if (!channel) throw new Error('Its channel was deleted.')
    const gaps: string[] = []
    const couldNotRead = (what: string, error: unknown, so: string) => gaps.push(`CodexUI couldn't read ${what} (${oneLine(errorMessage(error), 160)}), so ${so}.`)
    const scope: TaskScope = { channelId, channelThreadId: channel.threadId }
    // Everything's check-in leaves the channels that check in by themselves to them.
    const leftOut = channelId === EVERYTHING_CHANNEL_ID
      ? all.filter((entry) => entry.id !== EVERYTHING_CHANNEL_ID && checkInOf(snapshot, entry.id)?.enabled === true)
      : []
    const leftOutIds = new Set(leftOut.map((entry) => entry.id))
    const todos = await options.todos.list().catch((error: unknown) => {
      couldNotRead('the tasks', error, 'none are listed')
      return [] as TodoItem[]
    })
    const lastMs = lastCheckInMs(snapshot, schedule.id, run.id)
    const sinceMs = lastMs ?? nowMs - FIRST_CHECK_IN_WINDOW_MS
    const scoped = todos.filter((todo) => todoInScope(todo, scope) && !leftOutIds.has(todoChannelId(todo)))
    const shown = scoped.filter((todo) => !todo.completedAtIso || Date.parse(todo.completedAtIso) >= sinceMs)
    const progress = await options.progress(shown).catch((error: unknown) => {
      couldNotRead("how the tasks' chats are going", error, 'a started task shows only as started')
      return new Map<string, TaskProgress>()
    })
    const items = await options.inbox.read().then((inbox) => inbox.items).catch((error: unknown) => {
      couldNotRead('the cards', error, 'none are listed')
      return []
    })
    const threadsOf = (todosIn: TodoItem[]) => new Set(todosIn.flatMap((todo) => (todo.threadId ? [todo.threadId] : [])))
    const taskThreads = threadsOf(scoped)
    const otherScopes = leftOut.map((entry) => {
      const otherScope: TaskScope = { channelId: entry.id, channelThreadId: entry.threadId }
      return { scope: otherScope, threads: threadsOf(todos.filter((todo) => todoInScope(todo, otherScope))) }
    })
    const cards = waitingInboxItems(items, nowMs).filter((card) => (
      cardInScope(card, scope, taskThreads) && !otherScopes.some((other) => cardInScope(card, other.scope, other.threads))
    ))
    return checkInMessage({
      channel,
      chatThreadId: run.threadId ?? '',
      leftOut: leftOut.map((entry) => entry.name),
      atMs: Date.parse(run.occurrenceIso),
      nowMs,
      timeZone: options.timeZone(),
      lastCheckInMs: lastMs,
      tasks: shown.map((todo) => ({ todo, progress: progress.get(todo.id) ?? plainProgress(todo) })),
      cards,
      gaps,
    })
  }

  const digestOf = (schedule: Schedule, run: ScheduleRun): Promise<string> => {
    const nowMs = now()
    for (const [runId, entry] of digests) if (nowMs - entry.atMs >= DIGEST_TTL_MS) digests.delete(runId)
    const cached = digests.get(run.id)
    if (cached) return cached.text
    const text = build(schedule, run, nowMs)
    digests.set(run.id, { atMs: nowMs, text })
    // A digest that couldn't be built is tried again the next time.
    text.catch(() => {
      if (digests.get(run.id)?.text === text) digests.delete(run.id)
    })
    return text
  }

  const owner: ScheduleOwnerAdapter = {
    kind: 'checkIn',
    graceMs: CHECK_IN_GRACE_MS,
    describe: async (schedule) => {
      const channelId = channelIdOf(schedule)
      const channel = await findChannel(channelId).catch(() => null)
      return { title: checkInTitle(channel?.name ?? ''), url: `/#/channel/${encodeURIComponent(channelId)}` }
    },
    target: async (schedule) => {
      const channelId = channelIdOf(schedule)
      if (!(await findChannel(channelId))) {
        // The channel went without its check-in, as when another CodexUI process deleted it: it goes now.
        await scheduler.deleteOwnedBy(schedule.owner)
        throw new Error('Its channel was deleted.')
      }
      return { kind: 'chat', threadId: (await channels.ensureChat(channelId)).threadId }
    },
    message: async (schedule, run) => {
      // A check-in that came due waits while the user writes in the channel; one they asked for doesn't.
      const wroteAt = run.trigger === 'schedule' && run.threadId ? options.lastUserWrite(run.threadId) : null
      if (wroteAt !== null && now() - wroteAt < USER_WROTE_WAIT_MS) return null
      return digestOf(schedule, run)
    },
    replyTag: checkInReplyTag,
  }

  return {
    owner,

    /** A channel's check-in; off at the default time when it was never set. Throws ChannelRequestError. */
    async read(channelId: string): Promise<ChannelCheckIn> {
      await requireChannel(channelId)
      return view(channelId, checkInOf(await scheduler.read(), channelId))
    },

    /**
     * Sets a channel's check-in from { enabled?, rule? }, making it off at the default time when it
     * was never set. Throws ChannelRequestError or ScheduleRequestError.
     */
    async set(channelId: string, body: unknown): Promise<ChannelCheckIn> {
      const patch = readCheckInPatch(body)
      await requireChannel(channelId)
      const current = checkInOf(await scheduler.read(), channelId)
      const { schedule } = current
        ? await scheduler.update(current.id, patch)
        : await scheduler.create({ owner: { kind: 'checkIn', channelId }, rule: patch.rule ?? DEFAULT_CHECK_IN_RULE, enabled: patch.enabled ?? false })
      return view(channelId, schedule)
    },

    /** Runs a channel's check-in now, on or off, set before or not. Refused while its last run still goes. */
    async runNow(channelId: string): Promise<{ run: ScheduleRun; checkIn: ChannelCheckIn }> {
      await requireChannel(channelId)
      const schedule = checkInOf(await scheduler.read(), channelId)
        ?? (await scheduler.create({ owner: { kind: 'checkIn', channelId }, rule: DEFAULT_CHECK_IN_RULE, enabled: false })).schedule
      return { run: await scheduler.runNow(schedule.id), checkIn: view(channelId, schedule) }
    },

    /** A deleted channel's check-in goes with it, and its runs. */
    async channelRemoved(channelId: string): Promise<void> {
      await scheduler.deleteOwnedBy({ kind: 'checkIn', channelId })
    },
  }
}
