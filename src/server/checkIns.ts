import type { TodoItem, TodoStep } from '../api/chatTasks'
import type { ReasoningEffort } from '../types/codex'
import { EVERYTHING_CHANNEL_ID, type Channel } from '../types/channels'
import type { ChannelCheckIn } from '../types/checkIns'
import type { OpenInboxItem } from '../types/inbox'
import type { Schedule, ScheduleRule, ScheduleRun, SchedulesSnapshot } from '../types/schedules'
import { CHECK_IN_NOTHING_REPLY, checkInDay, checkInPushBody, checkInTitle, checkInWhen, isNothingReply } from '../utils/checkIns'
import { ruleWords } from '../utils/scheduleParts'
import { waitingInboxItems } from '../utils/inbox'
import { checklistProgress, effectiveDueAtIso, stepsAreChecklist } from '../utils/inboxTasks'
import { BRIEF_DEFAULT_NAME, greetingForHour, hourIn, quietHoursEnd, ruleAtTime, type QuietHours } from '../utils/morningBrief'
import { cardHome, homesByChat, isRootChannel, subChannels, taskHome } from '../utils/channelTree'
import { chatPageHref, todoMarkdownLink } from '../utils/taskLinks'
import { taskNoteTitle } from '../utils/taskNotes'
import type { RunTurnTag } from '../utils/turnAlerts'
import { CALENDAR_RULE, DRAFT_RULE, FINDINGS_RULE, LEGWORK_RULE, type ChannelService } from './channelService'
import { ChannelRequestError } from './channelStore'
import type { InboxService } from './inboxService'
import { CHECK_IN_GRACE_MS } from './scheduleRules'
import type { Scheduler, ScheduleOwnerAdapter } from './scheduler'
import { ScheduleRequestError } from './schedules'
import { putOffUntil, TASK_GROUP_LABELS } from '../utils/taskStates'
import { plainTaskProgress, type TaskProgress } from './taskFollower'
import type { TodoStore } from './todoStore'
import type { CustomNotification } from './webPushTurnNotifier'

/**
 * Check-ins, as in Claude Duet: each channel may have one, off until the user switches it on. At
 * its time the scheduler sends the channel's chat a [Check-in] message: a digest of what the
 * channel has now (its tasks by state, its open cards, what finished since the last check-in), the
 * user's own wishes for it, and how to answer. The chat replies with what needs the user, and its
 * reply alerts once, titled "Check-in · <channel>", with its first line; "Nothing needs you right
 * now." alerts nobody. While the reply runs, the chat can't start tasks and only its urgent cards
 * alert.
 *
 * Everything's check-in is the morning brief: on once by default (applyBriefDefault), daily when
 * quiet hours end, its push titled with a greeting ("Good morning"), and telling what quiet hours
 * held back in place of their own summary when both would come at once (takesAway). It also has
 * the chat read the user's mail and calendar: a first look the first time, then only what's new.
 */

/** A check-in never set is off, every day at 8:00 AM. */
export const DEFAULT_CHECK_IN_RULE: ScheduleRule = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' }
/**
 * Every check-in's reply, the morning brief's among them, runs at least at this effort, as Duet puts
 * more effort into its brief and check-ins so they come out clearer and shorter. The channel's chat
 * gets its own effort back with its next message (chatMailbox.ts).
 */
export const CHECK_IN_EFFORT: ReasoningEffort = 'high'
/** What the morning brief's alerts are titled when they aren't its greeting, such as when it failed. */
export const MORNING_BRIEF_TITLE = 'Morning brief'
/** The brief stands in for quiet hours' summary when it sends its message within this long. */
export const BRIEF_STAND_IN_MS = 2 * 60_000
/** A check-in that is due waits while the user wrote in its channel this recently, up to its grace. */
export const USER_WROTE_WAIT_MS = 10 * 60_000
/** How long a waiting check-in's digest serves before it is built again: the mailbox asks often. */
export const DIGEST_TTL_MS = 60_000
/** Before the first check-in, "since then" is this long. */
const FIRST_CHECK_IN_WINDOW_MS = 24 * 60 * 60_000
/** Rows one group of the digest lists; the rest are counted. */
const GROUP_ROWS = 8
const REPLY_EXCERPT_LENGTH = 300
/** A task's milestones the digest tells, the latest; the earlier ones since are counted. */
const MILESTONES_PER_TASK = 5

/** The morning brief's first look at mail and the calendar, before any brief has run. */
const FIRST_LOOK = [
  'Mail and calendar: take a first look with your mail and calendar tools, in every account you can reach:',
  '- the last 6 months of mail, for anything still ahead: bookings, itineraries, tickets, reservations, renewals, bills, deadlines and appointments. Search by kind of mail, such as "booking confirmation" or "itinerary", not only by date;',
  "- the last 4 weeks of mail from people, for any still waiting for the user's reply;",
  '- the next 3 months of the calendar.',
].join('\n')
/** Every later brief's look: only what's new since the last, then what's coming up. */
const LATER_LOOK = 'Mail and calendar: with your mail and calendar tools, in every account you can reach, read only what\'s new since the last check-in. Then remind the user of what\'s coming up, from their calendar, the tasks due later and their notes.'
/**
 * What every brief does as it reads mail and the calendar: clashes and what a coming trip still needs
 * (CALENDAR_RULE), and replies the user owes become drafts (DRAFT_RULE).
 */
const MAIL_RULES = `${CALENDAR_RULE} If a search fails, try a simpler query; if it still fails, your reply's first line says what you couldn't check. Write down facts worth keeping, such as flight times, in the user's notes: add to an existing note on the topic; don't start a new one. ${DRAFT_RULE}`

export type CheckInsOptions = {
  scheduler: Pick<Scheduler, 'read' | 'create' | 'update' | 'runNow' | 'deleteOwnedBy' | 'addDefaultOnce' | 'runsSoon'>
  channels: Pick<ChannelService, 'read' | 'ensureChat'>
  todos: Pick<TodoStore, 'list'>
  /** How each task is going (taskFollower.progress). */
  progress: (todos: TodoItem[]) => Promise<Map<string, TaskProgress>>
  inbox: Pick<InboxService, 'read'>
  /** When the user last wrote to a chat, in ms; null when not since the server started (mailbox.lastUserWrite). */
  lastUserWrite: (threadId: string) => number | null
  /** The home time zone: the quiet-hours setting's. */
  timeZone: () => string
  /** Quiet hours as set now: a check-in that comes when they end keeps its time with them. */
  quietHours: () => QuietHours
  /**
   * Takes what quiet hours held back, as the one summary they would send, once they are over: the
   * morning brief tells it instead. Null while quiet, or when nothing was held.
   */
  takeAwaySummary?: () => Promise<CustomNotification | null>
  now?: () => number
}

export type CheckIns = ReturnType<typeof createCheckIns>

/**
 * The morning brief as quiet hours reach it (notificationScheduler.ts): whether it takes over their
 * summary now, and that they changed. The notification scheduler hands back its summary for the
 * brief to take (useQuietHours).
 */
export type MorningBriefLink = {
  takesAway: () => Promise<boolean>
  quietHoursChanged: () => Promise<void>
  useQuietHours: (quietHours: { takeAwaySummary: () => Promise<CustomNotification | null> }) => void
}

/** Whether a check-in's reply runs in the chat now: todo_update start refuses, and only urgent cards alert. */
export function checkInRunsIn(scheduler: Pick<Scheduler, 'activeRun'>, threadId: string): boolean {
  return scheduler.activeRun(threadId)?.owner === 'checkIn'
}

/**
 * A check-in's reply alerts with its first line, under `greeting` when it has one (the morning
 * brief's "Good morning"); one saying nothing needs the user alerts only if it fails.
 */
export function checkInReplyTag(tag: RunTurnTag, reply: string, greeting = ''): RunTurnTag {
  if (isNothingReply(reply)) return { ...tag, notify: tag.notify === 'never' ? 'never' : 'failure' }
  const body = checkInPushBody(reply)
  return { ...tag, ...(greeting ? { title: greeting } : {}), ...(body ? { body } : {}) }
}

// ── The digest ──────────────────────────────────────────────────────────

/**
 * A channel under Everything as Everything's check-in, the morning brief, tells it: its tasks and
 * cards, or, while its own check-in is on, when that comes (`checksIn`, "daily at 9:00 AM") in
 * place of what it has.
 */
export type SubChannelDigest = {
  channel: Pick<Channel, 'id' | 'name' | 'threadId'>
  checksIn: string | null
  tasks: Array<{ todo: TodoItem; progress: TaskProgress }>
  cards: OpenInboxItem[]
}

/** What a check-in's message says: what the channel has now, as CodexUI read it. */
export type CheckInDigest = {
  channel: Pick<Channel, 'id' | 'name'>
  /** The chat the check-in runs in, which may itself work on a task. */
  chatThreadId: string
  /**
   * For Everything's check-in, the channels under it, each told after Everything's own tasks and
   * cards (`tasks`, `cards`); [] for any other check-in, which tells its own channel alone.
   */
  subChannels: SubChannelDigest[]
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
  /** The user's own wishes for the check-in, in their words; '' for none. */
  wishes: string
  /** What quiet hours held back, which this check-in tells in place of their summary; '' for nothing. */
  away: string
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

/**
 * The digest's groups, by the names the Tasks list uses (taskStates.ts): Needs input, Ready for
 * review, Due today or overdue, Back today (put off until today), what finished or failed since the
 * last check-in, the milestones that landed since then, In progress, Suggested, and Later (due later).
 */
type GroupKey = 'needs' | 'ready' | 'due' | 'back' | 'since' | 'milestones' | 'progress' | 'suggested' | 'later'

/**
 * The milestones a task's chat ticked done after `sinceMs`, oldest first: its steps that landed
 * then (TodoStep.doneAtIso). None on the user's own checklist, whose ticks are their own doing.
 */
export function milestonesSince(todo: TodoItem, sinceMs: number): TodoStep[] {
  if (stepsAreChecklist(todo)) return []
  return todo.steps
    .filter((step) => step.status === 'done' && Date.parse(step.doneAtIso ?? '') > sinceMs)
    .sort((left, right) => Date.parse(left.doneAtIso ?? '') - Date.parse(right.doneAtIso ?? ''))
}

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
 * with the milestones its tasks reached since the last check-in, whatever their state, which the
 * reply tells as what got built or launched; then how to reply. Everything's, the morning brief,
 * tells every channel, grouped by channel:
 * its own first, then each channel under it, one line for a channel that checks in by itself.
 * It also has the chat read mail and the calendar, a first look when no check-in has run before
 * and only what's new after that. Every check-in uses judgment with what it finds (FINDINGS_RULE),
 * with no number capping what it adds, and does the part it can before it brings the user anything
 * (LEGWORK_RULE). Kept free of blank lines followed by a mail head, so it stays one part.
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

  /** When a task is due: a checklist when its next item is, unless its own date comes first (effectiveDueAtIso). */
  const dueMsOf = (todo: TodoItem) => Date.parse(effectiveDueAtIso(todo) ?? '')
  const dueNote = (todo: TodoItem): string => {
    const dueMs = dueMsOf(todo)
    if (todo.completedAtIso || !Number.isFinite(dueMs)) return ''
    const day = dayKey(dueMs, timeZone)
    if (day > today) return ''
    return day === today ? 'due today' : `overdue since ${checkInDay(dueMs, timeZone)}`
  }
  /** "due Fri 15 Jan" for an open task due after today, which shows under Due later; '' for any other. */
  const dueLaterNote = (todo: TodoItem): string => {
    const dueMs = dueMsOf(todo)
    return todo.completedAtIso || !Number.isFinite(dueMs) || dayKey(dueMs, timeZone) <= today ? '' : `due ${checkInDay(dueMs, timeZone)}`
  }
  /** "back today" for a task the user put off until a time today that has come; '' for any other. */
  const backNote = (todo: TodoItem): string => {
    const backMs = Date.parse(todo.snoozedUntilIso ?? '')
    return Number.isFinite(backMs) && backMs <= nowMs && dayKey(backMs, timeZone) === today ? `back today, put off until ${checkInWhen(backMs, timeZone, false)}` : ''
  }
  /**
   * The user's own checklist: how far it has got and its next item, which is what comes due:
   * "their checklist, 1 of 8 done, next “Book the rental car” (due Sun 20 Dec)"; '' for any other task.
   */
  const checklistNote = (todo: TodoItem): string => {
    if (todo.completedAtIso || todo.steps.length === 0 || !stepsAreChecklist(todo)) return ''
    const { done, total, next } = checklistProgress(todo.steps)
    if (!next) return `their checklist, all ${String(total)} items done, for them to close`
    const nextDue = Date.parse(next.dueAtIso ?? '')
    return `their checklist, ${String(done)} of ${String(total)} done, next “${oneLine(next.text, 120)}”${Number.isFinite(nextDue) ? ` (due ${checkInDay(nextDue, timeZone)})` : ''}`
  }
  /**
   * A task a chat works on here, among its other work, which takes that chat's state: "you work on
   * it in this chat" or "a chat works on it itself", with what that chat is doing when it isn't at
   * work. At rest, this chat needs no more: it is the one reading this.
   */
  const workedOnHere = (todo: TodoItem, progress: TaskProgress): string => {
    const own = todo.threadId === digest.chatThreadId
    const who = own ? 'you work on it in this chat' : 'a chat works on it itself'
    switch (progress.state) {
      case 'paused': return `${who}; ${own ? 'this' : 'that'} chat stopped at a usage limit and goes on once usage is back`
      case 'needs_input': return `${who}, and ${own ? 'you wait' : 'that chat waits'} for the user's input: an answer, an OK or a decision`
      case 'idle': return own ? who : `${who}, at rest now`
      default: return who
    }
  }
  /** What a task's state means, in a few words for the chat (it tells the user the result, never the state). */
  const state = (todo: TodoItem, progress: TaskProgress): string => {
    switch (progress.state) {
      case 'suggested': return 'an idea, waiting for the user to start it'
      case 'todo': return 'their own to-do'
      case 'queued': return todo.queued?.reason ? `queued: ${oneLine(todo.queued.reason, 120)}` : 'queued, its chat starts it once it can'
      case 'working': return todo.runHere ? workedOnHere(todo, progress) : 'its chat is working on it'
      case 'paused': return todo.runHere ? workedOnHere(todo, progress) : 'its chat stopped at a usage limit and goes on once usage is back'
      case 'needs_input': return todo.runHere ? workedOnHere(todo, progress) : "its chat needs the user's input: an answer, an OK or a decision"
      // Tasks that ended show apart, with when (sinceLine), or not at all.
      case 'idle':
        if (todo.runHere) return workedOnHere(todo, progress)
        return progress.atIso ? 'its chat finished' : "started; its chat hasn't reported back yet"
      case 'ready': return progress.outcome ? `ready for the user to review: “${oneLine(progress.outcome, REPLY_EXCERPT_LENGTH)}”` : 'ready for the user to review'
      case 'failed': return 'its chat stopped with an error'
      case 'not_yet': return 'put off by the user'
      case 'repeating': return 'it repeats, between runs'
      case 'note': return 'a note'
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

  const since = digest.lastCheckInMs === null ? 'in the last 24 hours' : 'since the last check-in'
  const titles: Record<GroupKey, string> = {
    needs: TASK_GROUP_LABELS.needs_input,
    ready: TASK_GROUP_LABELS.ready,
    due: 'Due today or overdue',
    back: 'Back today',
    since: `Finished or failed ${since}`,
    milestones: `Milestones done ${since}`,
    progress: TASK_GROUP_LABELS.in_progress,
    suggested: TASK_GROUP_LABELS.suggested,
    later: TASK_GROUP_LABELS.later,
  }

  /**
   * A task's milestones since the last check-in, after its link: each in its words, when it
   * landed and what came of it, the latest few: "“Put it on staging”, done at 6:40 PM: “Live on
   * staging for you to try”".
   */
  const milestoneLine = (steps: readonly TodoStep[]): string => {
    const told = steps.slice(-MILESTONES_PER_TASK).map((step) => {
      const result = step.result ? `: “${oneLine(step.result, 160)}”` : ''
      return `“${oneLine(step.text, 120)}”, done ${when(Date.parse(step.doneAtIso ?? ''))}${result}`
    })
    const earlier = steps.length - told.length
    return [...told, ...(earlier > 0 ? [`and ${String(earlier)} earlier ${earlier === 1 ? 'one' : 'ones'}`] : [])].join('; ')
  }
  /** Whether any channel's tasks reached a milestone since then, which the reply then tells. */
  let milestonesTold = false

  /**
   * One channel's tasks and cards in groups by what each needs from the user, named as the Tasks
   * list names them; [] when nothing is open. A task the user put off until later is left out; one
   * back today is listed as such. The milestones its tasks reached since the last check-in are
   * listed too, whatever their state, put off or done since.
   */
  const sectionsFor = (tasks: CheckInDigest['tasks'], cards: OpenInboxItem[]): string[] => {
    // Each task shows once, in the first group that fits it; most recent first, soonest due first.
    // What it reached since the last check-in is news of another kind, listed apart, latest first.
    const groups: Record<GroupKey, Row[]> = { needs: [], ready: [], due: [], back: [], since: [], milestones: [], progress: [], suggested: [], later: [] }
    for (const { todo, progress } of tasks) {
      const link = todoMarkdownLink(taskNoteTitle(todo.text), todo.id)
      const landed = milestonesSince(todo, sinceMs)
      if (landed.length > 0) groups.milestones.push({ sortBy: [-Date.parse(landed.at(-1)?.doneAtIso ?? '')], line: `- ${link}: ${sentence(milestoneLine(landed))}` })
      if (putOffUntil(todo.snoozedUntilIso, nowMs) !== null && !todo.completedAtIso) continue
      const due = dueNote(todo)
      const dueLater = dueLaterNote(todo)
      const back = backNote(todo)
      const list = checklistNote(todo)
      const row = (text: string, sortBy: number[]): Row => ({ sortBy, line: `- ${link}: ${sentence([text, due, list].filter(Boolean).join('; '))}` })
      const recent = [-Date.parse(todo.updatedAtIso)]
      const ended = (progress.state === 'idle' || progress.state === 'done') && Number.isFinite(atOf(progress)) && atOf(progress) >= sinceMs
      // Sorted as cards are, so urgent cards lead: [urgent?, a note?, newest].
      if (progress.state === 'needs_input') groups.needs.push(row(state(todo, progress), [1, 0, ...recent]))
      else if (progress.state === 'failed') groups.needs.push(row(todo.runHere ? `${workedOnHere(todo, progress)}; ${sinceLine(progress)}` : sinceLine(progress), [1, 0, -atOf(progress) || 0]))
      else if (progress.state === 'ready') groups.ready.push(row(state(todo, progress), [1, 0, -atOf(progress)]))
      else if (ended) groups.since.push(row(sinceLine(progress), [-atOf(progress)]))
      else if (progress.state === 'done' || (progress.state === 'idle' && progress.atIso)) continue
      else if (back) groups.back.push({ sortBy: [Date.parse(todo.snoozedUntilIso ?? '')], line: `- ${link}: ${sentence([back, state(todo, progress), due, list].filter(Boolean).join('; '))}` })
      else if (due) groups.due.push({ sortBy: [dueMsOf(todo)], line: `- ${link}: ${sentence([due, state(todo, progress), list].filter(Boolean).join('; '))}` })
      else if (dueLater) groups.later.push({ sortBy: [dueMsOf(todo)], line: `- ${link}: ${sentence([dueLater, state(todo, progress), list].filter(Boolean).join('; '))}` })
      else if (progress.state === 'suggested') groups.suggested.push(row(state(todo, progress), recent))
      else if (progress.state !== 'todo') groups.progress.push(row(state(todo, progress), recent))
    }
    // Decisions with what needs input, reviews and notes with what's ready; urgent and high first, then the newest.
    const pressing = (card: OpenInboxItem) => card.priority === 'urgent' || card.priority === 'high'
    for (const card of cards) {
      const need = card.kind === 'decision' ? "needs the user's answer" : card.kind === 'review' ? "is ready for the user's review" : 'is a note, no reply needed'
      const parts = [
        `- “${oneLine(card.title, 120)}” ${need}, from “${oneLine(card.threadTitle, 80) || 'a chat'}”, posted ${when(Date.parse(card.createdAtIso))}${pressing(card) ? `, ${card.priority}` : ''}.`,
        ...(card.kind === 'decision' && card.options.length > 0 ? [`Options: ${card.options.map((option) => oneLine(option, 80)).join('; ')}.`] : []),
        ...(card.recommendation.trim() ? [sentence(`Recommended: ${oneLine(card.recommendation, 160)}`)] : []),
      ]
      groups[card.kind === 'decision' ? 'needs' : 'ready'].push({ sortBy: [pressing(card) ? 0 : 1, card.kind === 'fyi' ? 1 : 0, -Date.parse(card.createdAtIso)], line: parts.join(' ') })
    }

    if (groups.milestones.length > 0) milestonesTold = true
    return (Object.keys(titles) as GroupKey[]).flatMap((key) => {
      const rows = groups[key].sort(bySortKeys)
      if (rows.length === 0) return []
      const more = rows.length - GROUP_ROWS
      return [[`${titles[key]} (${String(rows.length)}):`, ...rows.slice(0, GROUP_ROWS).map((row) => row.line), ...(more > 0 ? [`- and ${String(more)} more.`] : [])].join('\n')]
    })
  }

  const everything = isRootChannel(digest.channel)
  const named = (name: string) => `“${oneLine(name, 80)}”`
  /** A channel under Everything as a heading, with the link a reply gives its name when it has a chat to open. */
  const heading = (channel: Pick<Channel, 'name' | 'threadId'>) => {
    const label = oneLine(channel.name, 80).replace(/([\\[\]])/gu, '\\$1')
    const link = channel.threadId ? `, linked as [${label}](${chatPageHref(channel.threadId)})` : ''
    return `Channel ${named(channel.name)}${link}:`
  }
  const about = [
    `This is the scheduled check-in for ${named(digest.channel.name)}, sent by CodexUI, not typed by the user. Their phone shows the first line of your reply as the alert.`,
    ...(everything && digest.subChannels.length > 0 ? ['It covers every channel, grouped by channel, this one first.'] : []),
    digest.lastCheckInMs !== null ? `The last check-in ran ${when(digest.lastCheckInMs)}.`
      : everything ? 'No check-in has run before, so this one takes a first look at mail and the calendar.'
      : 'No check-in has run before, so this covers the last 24 hours.',
    ...digest.gaps,
    ...(digest.wishes ? [`The user's own wishes for this check-in, in their words: “${oneLine(digest.wishes, 1000)}” Follow them over the steps below where the two differ.`] : []),
    ...(digest.away ? [`The user's quiet hours just ended. Instead of a separate summary, this check-in tells them what happened while they were away: ${sentence(oneLine(digest.away, 400))}`] : []),
  ].join(' ')
  const own = sectionsFor(digest.tasks, digest.cards)
  const nothingOpen = 'no task is waiting, due, working or suggested, and no card is open.'
  const have = (() => {
    if (!everything || digest.subChannels.length === 0) return own.length > 0 ? ['What the channel has now:', ...own] : [`Nothing is open in the channel: ${nothingOpen}`]
    const parts = digest.subChannels.map((part) => ({ part, sections: part.checksIn ? [] : sectionsFor(part.tasks, part.cards) }))
    const quiet = parts.filter(({ part, sections }) => !part.checksIn && sections.length === 0).map(({ part }) => named(part.channel.name))
    const selfChecked = parts.filter(({ part }) => part.checksIn)
    if (own.length === 0 && quiet.length === parts.length) return [`Nothing is open in any channel: ${nothingOpen}`]
    return [
      `Channel ${named(digest.channel.name)}, the main channel, this chat:`,
      ...(own.length > 0 ? own : ['Nothing is open here.']),
      ...parts.flatMap(({ part, sections }) => (sections.length > 0 ? [heading(part.channel), ...sections] : [])),
      ...selfChecked.map(({ part }) => `${named(part.channel.name)} checks in by itself ${part.checksIn ?? ''}, so what it has isn't listed here.`),
      ...(quiet.length > 0 ? [`Nothing is open in ${quiet.length === 1 ? quiet[0] : `${quiet.slice(0, -1).join(', ')} or ${quiet.at(-1) ?? ''}`}.`] : []),
    ]
  })()
  const grouped = everything && digest.subChannels.length > 0
  // The morning brief also reads mail and the calendar: deep the first time, then only what's new.
  const mail = everything ? [`${digest.lastCheckInMs === null ? FIRST_LOOK : LATER_LOOK}\n${MAIL_RULES}`] : []
  const reply = [
    'How to reply:',
    '- Make any tool calls first, then write your reply.',
    '- Start with one line of at most 80 characters on what needs the user, such as "Two things need you: the hotel choice and the visa form."',
    grouped
      ? "- Then at most 5 bullets in all, one task each, with the task's link as written above, grouped by channel: each group under its channel's name, linked as written above, this channel's first, and the most pressing first in each. Leave out a channel with nothing for the user."
      : "- Then at most 5 bullets, the most pressing first, one task each, with the task's link as written above.",
    ...(grouped && digest.subChannels.some((part) => part.checksIn) ? ['- Unless nothing needs the user, end with one line naming each channel that checks in by itself, and when, as written above.'] : []),
    '- Say what each has ready or needs in plain words ("Your heat pump note is ready to read"), never its state on the list ("Ready for review") or how to clear it. Where one needs a decision, say what you suggest and why.',
    ...(milestonesTold ? [`- Then say in a line or two what got built or launched ${since}, from the milestones above, in plain words with each task's link, such as "Dark mode for gp-ai is on staging for you to try." Never a state or the list's bookkeeping. When nothing needs the user, lead with it.`] : []),
    ...(digest.away ? ['- Mention what happened while they were away only where it needs them.'] : []),
    `- ${FINDINGS_RULE} Never add your own steps or checks; you can't start tasks during a check-in.`,
    `- ${LEGWORK_RULE} Do quick legwork, such as a draft, now; suggest longer legwork as a task whose note says what you'll do once they start it, such as "Once you start, I'll compare winter cars and leave the booking to you."`,
    "- When something they said they'd do comes due, remind them, with a draft ready when one helps.",
    '- Post a decision card with inbox_post only for a choice only the user can make, with your recommendation.',
    ...(everything ? [] : ['- If you have mail or calendar tools, use them to find what needs the user today.']),
    // Milestones that landed are news, so the reply is never that nothing needs the user.
    ...(milestonesTold ? [] : [`- If nothing needs the user${everything ? ' and every search worked' : ''}, reply exactly: ${CHECK_IN_NOTHING_REPLY}`]),
  ].join('\n')
  return [checkInWhen(digest.atMs, timeZone), about, '', ...[...have, ...mail].flatMap((block) => [block, '']), reply].join('\n')
}

// ── The service ─────────────────────────────────────────────────────────

type CheckInPatch = { enabled?: boolean; rule?: unknown; prompt?: unknown; atQuietHoursEnd?: boolean }

const PATCH_FIELDS = ['enabled', 'rule', 'prompt', 'atQuietHoursEnd'] as const

/** Reads PUT's body: { enabled?, rule?, prompt?, atQuietHoursEnd? }; the scheduler checks the rule (checkNewRule) and the prompt. */
function readCheckInPatch(body: unknown): CheckInPatch {
  const record = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
  if (!record) throw new ScheduleRequestError('Send the check-in as a JSON object: { enabled, rule, prompt, atQuietHoursEnd }.')
  if (PATCH_FIELDS.every((field) => record[field] === undefined)) throw new ScheduleRequestError('Send enabled, rule, prompt or atQuietHoursEnd.')
  for (const field of ['enabled', 'atQuietHoursEnd'] as const) {
    if (record[field] !== undefined && typeof record[field] !== 'boolean') throw new ScheduleRequestError(`${field} is true or false.`)
  }
  return Object.fromEntries(PATCH_FIELDS.flatMap((field) => (record[field] === undefined ? [] : [[field, record[field]]]))) as CheckInPatch
}

function isRepeatRule(value: unknown): value is Extract<ScheduleRule, { kind: 'repeat' }> {
  const record = value !== null && typeof value === 'object' ? value as Record<string, unknown> : null
  return record?.kind === 'repeat' && typeof record.rrule === 'string'
}

function checkInOf(snapshot: SchedulesSnapshot, channelId: string): Schedule | null {
  return snapshot.schedules.find((schedule) => schedule.owner.kind === 'checkIn' && schedule.owner.channelId === channelId) ?? null
}

function channelIdOf(schedule: Schedule): string {
  return schedule.owner.kind === 'checkIn' ? schedule.owner.channelId : ''
}

/**
 * Each channel under Everything whose own check-in is on, by id, and when it comes on the home
 * clock ("daily at 9:00 AM"): Everything names these in a line instead of telling what they have.
 */
function ownCheckIns(snapshot: SchedulesSnapshot, timeZone: string): Map<string, string> {
  return new Map(snapshot.schedules.flatMap((schedule) => {
    const channelId = channelIdOf(schedule)
    return schedule.enabled && channelId && channelId !== EVERYTHING_CHANNEL_ID ? [[channelId, ruleWords(schedule.rule, timeZone)] as const] : []
  }))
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

  /** Each morning brief's greeting, by run, from when it was due: its push is titled with it. */
  const greetings = new Map<string, string>()
  /** What quiet hours held back, by the brief's run that tells it, kept while its digest is built again. */
  const awayByRun = new Map<string, string>()
  /** Keeps the newest few entries of a map kept by run, so a run that never replied isn't kept for good. */
  const trim = (byRun: Map<string, string>): void => {
    for (const runId of [...byRun.keys()].slice(0, Math.max(0, byRun.size - 20))) byRun.delete(runId)
  }

  const view = (channelId: string, schedule: Schedule | null): ChannelCheckIn => ({
    channelId,
    scheduleId: schedule?.id ?? null,
    enabled: schedule?.enabled ?? false,
    rule: schedule?.rule ?? DEFAULT_CHECK_IN_RULE,
    prompt: schedule?.prompt ?? null,
    atQuietHoursEnd: schedule?.atQuietHoursEnd ?? false,
  })

  /** When a check-in that comes when quiet hours end comes now: as they end, or 8:00 AM while they are off. */
  const quietEnd = (): string => quietHoursEnd(options.quietHours())

  /** What quiet hours held back, for the brief's run: taken once, then kept for the run's next digest. */
  const awayFor = async (run: ScheduleRun): Promise<string> => {
    const known = awayByRun.get(run.id)
    if (known !== undefined) return known
    const summary = await options.takeAwaySummary?.().catch(() => null)
    trim(awayByRun)
    awayByRun.set(run.id, summary?.body ?? '')
    return summary?.body ?? ''
  }

  const build = async (schedule: Schedule, run: ScheduleRun, nowMs: number): Promise<string> => {
    const channelId = channelIdOf(schedule)
    const [snapshot, { channels: all }] = await Promise.all([scheduler.read(), channels.read()])
    const channel = all.find((entry) => entry.id === channelId)
    if (!channel) throw new Error('Its channel was deleted.')
    const gaps: string[] = []
    const couldNotRead = (what: string, error: unknown, so: string) => gaps.push(`CodexUI couldn't read ${what} (${oneLine(errorMessage(error), 160)}), so ${so}.`)
    const root = isRootChannel(channel)
    const todos = await options.todos.list().catch((error: unknown) => {
      couldNotRead('the tasks', error, 'none are listed')
      return [] as TodoItem[]
    })
    const lastMs = lastCheckInMs(snapshot, schedule.id, run.id)
    const sinceMs = lastMs ?? nowMs - FIRST_CHECK_IN_WINDOW_MS
    // Each task and card lives in one channel: Everything's check-in tells each channel's apart.
    // A task done before then is told only for a milestone reached since.
    const tellable = todos.filter((todo) => !todo.completedAtIso || Date.parse(todo.completedAtIso) >= sinceMs || milestonesSince(todo, sinceMs).length > 0)
    const shown = root ? tellable : tellable.filter((todo) => taskHome(todo, all) === channelId)
    const progress = await options.progress(shown).catch((error: unknown) => {
      couldNotRead("how the tasks' chats are going", error, 'a started task shows only as started')
      return new Map<string, TaskProgress>()
    })
    const items = await options.inbox.read().then((inbox) => inbox.items).catch((error: unknown) => {
      couldNotRead('the cards', error, 'none are listed')
      return []
    })
    const homes = homesByChat(all, todos)
    const waiting = waitingInboxItems(items, nowMs)
    const partOf = (id: string) => ({
      tasks: shown.filter((todo) => taskHome(todo, all) === id).map((todo) => ({ todo, progress: progress.get(todo.id) ?? plainTaskProgress(todo, nowMs) })),
      cards: waiting.filter((card) => cardHome(card, homes) === id),
    })
    // A channel that checks in by itself is named in Everything's, with when, in place of what it has.
    const own = root ? ownCheckIns(snapshot, options.timeZone()) : new Map<string, string>()
    const away = root ? await awayFor(run) : ''
    return checkInMessage({
      channel,
      chatThreadId: run.threadId ?? '',
      subChannels: root ? subChannels(all).map((entry) => {
        const checksIn = own.get(entry.id) ?? null
        return { channel: entry, checksIn, ...(checksIn ? { tasks: [], cards: [] } : partOf(entry.id)) }
      }) : [],
      atMs: Date.parse(run.occurrenceIso),
      nowMs,
      timeZone: options.timeZone(),
      lastCheckInMs: lastMs,
      ...partOf(channelId),
      gaps,
      wishes: schedule.prompt ?? '',
      away,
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
    effort: CHECK_IN_EFFORT,
    describe: async (schedule) => {
      const channelId = channelIdOf(schedule)
      const url = `/#/channel/${encodeURIComponent(channelId)}`
      if (channelId === EVERYTHING_CHANNEL_ID) return { title: MORNING_BRIEF_TITLE, url }
      const channel = await findChannel(channelId).catch(() => null)
      return { title: checkInTitle(channel?.name ?? ''), url }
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
      // The brief's push is greeted by the hour it was due, as its reply in the chat is (checkInGreetings).
      if (channelIdOf(schedule) === EVERYTHING_CHANNEL_ID) {
        trim(greetings)
        greetings.set(run.id, greetingForHour(hourIn(Date.parse(run.occurrenceIso), options.timeZone())))
      }
      return digestOf(schedule, run)
    },
    replyTag: (tag, reply, run) => {
      const greeting = greetings.get(run.runId) ?? ''
      greetings.delete(run.runId)
      awayByRun.delete(run.runId)
      return checkInReplyTag(tag, reply, run.status === 'failed' ? '' : greeting)
    },
  }

  return {
    owner,

    /** A channel's check-in; off at the default time when it was never set. Throws ChannelRequestError. */
    async read(channelId: string): Promise<ChannelCheckIn> {
      await requireChannel(channelId)
      return view(channelId, checkInOf(await scheduler.read(), channelId))
    },

    /**
     * Sets a channel's check-in from { enabled?, rule?, prompt?, atQuietHoursEnd? }, making it off
     * at the default time when it was never set. One that comes when quiet hours end takes their
     * time, whatever time a rule names. Throws ChannelRequestError or ScheduleRequestError.
     */
    async set(channelId: string, body: unknown): Promise<ChannelCheckIn> {
      const patch = readCheckInPatch(body)
      await requireChannel(channelId)
      const current = checkInOf(await scheduler.read(), channelId)
      const atEnd = patch.atQuietHoursEnd ?? current?.atQuietHoursEnd ?? false
      // A rule the choices can't show, or a malformed one, goes on as it came, for the scheduler to check.
      const base = patch.rule === undefined ? current?.rule ?? DEFAULT_CHECK_IN_RULE : patch.rule
      const timed = atEnd && isRepeatRule(base) ? { rule: ruleAtTime(base, quietEnd()) } : {}
      const changes = { ...patch, ...timed }
      const { schedule } = current
        ? await scheduler.update(current.id, changes)
        : await scheduler.create({ owner: { kind: 'checkIn', channelId }, ...changes, rule: changes.rule ?? DEFAULT_CHECK_IN_RULE, enabled: changes.enabled ?? false })
      return view(channelId, schedule)
    },

    /** Quiet hours changed: each check-in that comes when they end moves with them. */
    async quietHoursChanged(): Promise<void> {
      const end = quietEnd()
      for (const schedule of (await scheduler.read()).schedules) {
        if (schedule.owner.kind !== 'checkIn' || !schedule.atQuietHoursEnd) continue
        const rule = ruleAtTime(schedule.rule, end)
        if (JSON.stringify(rule) !== JSON.stringify(schedule.rule)) await scheduler.update(schedule.id, { rule })
      }
    },

    /**
     * Switches the morning brief on, once: Everything's check-in, daily when quiet hours end. A
     * brief set before stays as it was. Either way the default is marked applied, so the user
     * switching it off later sticks. Answers the brief it made, or null.
     */
    applyBriefDefault(): Promise<Schedule | null> {
      return scheduler.addDefaultOnce(BRIEF_DEFAULT_NAME, {
        owner: { kind: 'checkIn', channelId: EVERYTHING_CHANNEL_ID },
        rule: ruleAtTime(DEFAULT_CHECK_IN_RULE, quietEnd()),
        enabled: true,
        atQuietHoursEnd: true,
      })
    },

    /**
     * Whether the morning brief takes over what quiet hours held back, because it sends its message
     * now (BRIEF_STAND_IN_MS): its digest then tells it, and quiet hours send no summary of their own.
     */
    async takesAway(): Promise<boolean> {
      if (!options.takeAwaySummary) return false
      const brief = checkInOf(await scheduler.read(), EVERYTHING_CHANNEL_ID)
      return brief !== null && await scheduler.runsSoon(brief.id, BRIEF_STAND_IN_MS)
    },

    /** Runs a channel's check-in now, on or off, set before or not. Refused while its last run still goes. */
    async runNow(channelId: string): Promise<{ run: ScheduleRun; checkIn: ChannelCheckIn }> {
      await requireChannel(channelId)
      const schedule = checkInOf(await scheduler.read(), channelId)
        ?? (await scheduler.create({ owner: { kind: 'checkIn', channelId }, rule: DEFAULT_CHECK_IN_RULE, enabled: false })).schedule
      return { run: await scheduler.runNow(schedule.id), checkIn: view(channelId, schedule) }
    },

    /** Each channel under Everything whose own check-in is on, and when it comes, for the channels tool's list. */
    async ownCheckIns(): Promise<Map<string, string>> {
      return ownCheckIns(await scheduler.read(), options.timeZone())
    },

    /** A deleted channel's check-in goes with it, and its runs. */
    async channelRemoved(channelId: string): Promise<void> {
      await scheduler.deleteOwnedBy({ kind: 'checkIn', channelId })
    },
  }
}
