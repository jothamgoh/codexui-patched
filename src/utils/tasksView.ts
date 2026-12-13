import type { TodoItem } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID, type Channel } from '../types/channels'
import type { ClosedInboxItem, InboxItem, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'
import {
  inboxAnswerSummary,
  inboxCardLine,
  inboxClosedBy,
  inboxCardThumbnail,
  inboxDeliveryView,
  inboxRowKindLabel,
  isPressingInboxItem,
  orderedInboxOptions,
  type InboxOptionView,
} from './inboxCards'
import { cardHome, homesByChat, isRootChannel, taskHome } from './channelTree'
import { checklistProgress, dueDateLabel, effectiveDueAtIso, isSuggestedTodo, matchesSearch, searchText, sortOpenTodos, stepsAreChecklist, todoDue, type TodoDue } from './inboxTasks'
import {
  INBOX_STATE_LABELS,
  INBOX_STATE_TONES,
  normalizeActivityLabel,
  shownInboxCards,
  undeliveredInboxCards,
  type ChatStatus,
  type InboxState,
  type InboxTone,
} from './notificationActivity'
import { compactNotificationText, firstPlainSentence } from './notificationText'
import { dayClockWords, nextRunWords } from './scheduleParts'
import type { RepeatTiming } from './schedulesView'

/**
 * The Tasks screen, as Duet's: one list per channel in folding groups (TaskGroupId), each row saying
 * its own state, in the order that matters to Jo: what needs him, what runs, what is ready for
 * review, his own to-dos, then what chats suggest; then what can wait, what repeats, and what is
 * resolved, folded away at the end. Tasks are to-dos (his own, or suggested by a chat, started as a
 * chat or not) and the cards chats post. Kept free of Vue so the tests can load it.
 */

/**
 * Jo's own to-dos due within this many days are Important, so a deadline is in sight before its
 * day; one due later, added before today, waits in Later.
 */
export const DUE_SOON_DAYS = 7

/**
 * The list's groups, top to bottom, each under a header that folds it, as Duet's "Important · 9":
 * - Important: what needs Jo, what's at work, queued or ready for review, his to-dos due within
 *   DUE_SOON_DAYS (overdue, undated, or added today, whenever due), and Idle tasks that moved today.
 *   Open until he folds it.
 * - Suggested: ideas chats suggested that he hasn't started, as Duet's Suggested tab, so they never
 *   push his own work down. Open until he folds it.
 * - Later: his to-dos due further out, and Idle tasks that last moved before today. Folded.
 * - Repeating: tasks that repeat, between runs. Folded.
 * A group with no rows is left out. Resolved closes the list, apart (TasksView.resolved).
 */
export type TaskGroupId = 'important' | 'suggested' | 'later' | 'repeating'
export const TASK_GROUPS: readonly TaskGroupId[] = ['important', 'suggested', 'later', 'repeating']
export type TaskGroup = { id: TaskGroupId; rows: TaskRow[] }

/** Each fold on the list, the groups and Resolved, and whether it starts open: Important and Suggested do. */
export type TaskFold = TaskGroupId | 'resolved'
export const TASK_FOLDS_OPEN: Readonly<Record<TaskFold, boolean>> = { important: true, suggested: true, later: false, repeating: false, resolved: false }

/**
 * Which folds are open, from what this device saved (`{"later":true}`): each one as Jo last left it,
 * whatever the channel, and the rest as they start. Anything unreadable is ignored.
 */
export function openTaskFolds(saved: string | null): Record<TaskFold, boolean> {
  let stored: unknown = null
  try {
    stored = JSON.parse(saved ?? 'null')
  } catch {
    // Not ours, or cut short: every fold starts as it does on a new device.
  }
  const record: Record<string, unknown> = stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {}
  const open = (fold: TaskFold): boolean => {
    const value = record[fold]
    return typeof value === 'boolean' ? value : TASK_FOLDS_OPEN[fold]
  }
  return { important: open('important'), suggested: open('suggested'), later: open('later'), repeating: open('repeating'), resolved: open('resolved') }
}

/**
 * A task row's state: its chat's, as the bell names it, or Idle, Duet's dotted grey ring: started,
 * its chat at rest, and nothing new flagged for Jo. Ready for review is a result he hasn't cleared;
 * once he replies and the chat answers without flagging a new one, the task is Idle.
 */
export type TaskState = InboxState | 'idle'
export const TASK_STATE_LABELS: Readonly<Record<TaskState, string>> = { ...INBOX_STATE_LABELS, idle: 'Idle' }
export const TASK_STATE_TONES: Readonly<Record<TaskState, InboxTone>> = { ...INBOX_STATE_TONES, idle: 'quiet' }

/** Where an open row stands, top to bottom: what needs Jo first, what needs nothing (Idle) last. */
export type TaskRank = 'needs_you' | 'working' | 'queued' | 'ready' | 'repeating' | 'todo' | 'suggested' | 'idle'
export const TASK_RANKS: readonly TaskRank[] = ['needs_you', 'working', 'queued', 'ready', 'repeating', 'todo', 'suggested', 'idle']

/** How long a started task whose chat the page doesn't know yet reads as "Working · Just started". */
const JUST_STARTED_MS = 2 * 60 * 1000

/**
 * Where a to-do is, so nobody wonders whether it ran: Jo's own to do; a chat's idea waiting for
 * him to start it (only an idea shows a lightbulb); queued by a chat that starts it itself;
 * started in a chat of its own; worked on in a chat that took it on itself ("here"); or done.
 */
export type TaskStage = 'todo' | 'suggested' | 'queued' | 'chat' | 'here' | 'done'

/**
 * A to-do on a row: its item, when it is due, whether it was started as a chat, its stage, whether
 * its row offers Start (a chat's idea, and Jo's own to-do he jotted down; a queued task's chat
 * starts it, and one a chat wrote down for him is his to do), and where an idea came from: mail,
 * whose row shows a mail glyph in place of the lightbulb.
 */
export type TaskTodo = {
  item: TodoItem
  /** When it is due: for a checklist, when its next item is, unless its own date comes first (effectiveDueAtIso). */
  due: TodoDue | null
  /**
   * Jo's own open to-do with a checklist (stepsAreChecklist): how many items are ticked off of how
   * many, and the next one with its date, for the row's "1 of 8 · Next: Book the rental car, Sun 20
   * Dec", or "All 8 done" once every item is.
   */
  checklist?: TaskChecklist
  started: boolean
  stage: TaskStage
  startable: boolean
  source: TaskSource | null
  /**
   * The task's repeat, switched on with a run to come. `resting` between runs: the row waits,
   * quiet, in Repeating with one line (restingRowLine): its latest result, why its last run failed
   * (`failed`), or before any run has finished, when it runs next (`nextRun`: "Next run tomorrow
   * 8:45 AM"). Otherwise a run is live or its result waits for review, and the row is the task's,
   * in its state's group, with a small repeat mark.
   */
  repeat?: { when: string; next: string; nextRun: string; resting: boolean; failed: string | null }
}

/** A checklist's progress on its row (TaskTodo.checklist). */
export type TaskChecklist = { done: number; total: number; next: { text: string; due: TodoDue | null } | null }

/** A card on a row: a decision's options (recommended first) and the picture a review shows. */
export type TaskCard = { item: InboxItem; options: InboxOptionView[]; thumbnail: { src: string; label: string } | null }

export type TaskRow = {
  key: string
  title: string
  state: TaskState
  /** The state word before the line, such as "Ready for review"; '' for an idea, whose lightbulb says it. */
  stateLabel: string
  /**
   * The one line for the user about what matters now (todoRowFacts): a task's line from its chat,
   * else what its state says; a card's recommendation.
   */
  update: string
  /** What the row belongs to, named before its update: the chat a card came from. */
  context: string
  /** When it happened, for the time on the right; '' for a to-do not started. */
  at: string
  unread: boolean
  todo?: TaskTodo
  card?: TaskCard
  /** A started task's chat whose last reply is unknown: the screen looks it up. */
  lookupThreadId?: string
  /** When it was resolved: ticked off, its chat marked done, or its card answered or closed by its chat. */
  resolvedAt?: string
  /** On Everything's screen, the channel of a row from another channel, which its line ends with ("#holiday-plans"). */
  channelId?: string
}

/** Which tasks a screen shows: Everything shows all; a channel its own tasks and its chats' cards. */
export type TaskScope = { channelId: string; channelThreadId: string | null }

export const EVERYTHING_SCOPE: TaskScope = { channelId: EVERYTHING_CHANNEL_ID, channelThreadId: null }

export type TasksInput = {
  todos: readonly TodoItem[]
  cards: readonly InboxItem[]
  /** Cards Jo has opened or answered here; the rest show an unread dot. */
  openedCardIds?: ReadonlySet<string>
  /** Cards whose answer is on its way; they leave the list at once. */
  answeringCardIds?: ReadonlySet<string>
  /** How a started task's chat is doing (chatStatusReader). */
  chatStatus: (threadId: string, title: string) => ChatStatus
  /** A chat's title by id, for the chat a card came from and the chat that ticked a task off; '' when unknown. */
  chatTitle: (threadId: string) => string
  /** The channels, Everything first: a card goes with the channel of the chat that posted it, and Everything's rows from another one are tagged with it. */
  channels?: readonly Pick<Channel, 'id' | 'threadId'>[]
  /** Each task that repeats, switched on with a run to come, by to-do id (schedulesView.repeatTimings). */
  repeats?: ReadonlyMap<string, RepeatTiming>
  /** The home time zone, on whose clock repeats run and their rows say when; this device's when left out. */
  timeZone?: string
  scope: TaskScope
  /** The time now, in ms. */
  now: number
}

export type TasksView = {
  /**
   * Every open row, in its group (TaskGroupId), in the order that matters to Jo: on Everything's
   * screen every channel's, each from another channel tagged with it; on a channel's, its own.
   */
  groups: TaskGroup[]
  /** Ticked-off tasks, started tasks whose chat is marked done, and cards answered or closed by their chat; newest first. */
  resolved: TaskRow[]
}

const DAY_MS = 24 * 60 * 60 * 1000

/** The local calendar day, so two times compare by day. */
function localDay(time: number): number {
  const date = new Date(time)
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS)
}

function timeOrZero(iso: string | null | undefined): number {
  const time = Date.parse(iso ?? '')
  return Number.isFinite(time) ? time : 0
}

function newestFirst(left: TaskRow, right: TaskRow): number {
  return timeOrZero(right.at) - timeOrZero(left.at)
}

/** A to-do's channel: missing or null means Everything only. */
export function todoChannelId(todo: Pick<TodoItem, 'channelId'>): string {
  return todo.channelId || EVERYTHING_CHANNEL_ID
}

/** Whether a to-do shows in a scope. Everything shows every to-do, whatever its channel. */
export function todoInScope(todo: Pick<TodoItem, 'channelId'>, scope: TaskScope): boolean {
  return scope.channelId === EVERYTHING_CHANNEL_ID || todoChannelId(todo) === scope.channelId
}

/**
 * Whether a card shows in a scope: in a channel, the cards its own chat posted and the cards its
 * tasks' chats posted (`taskThreadIds`).
 */
export function cardInScope(card: Pick<InboxItem, 'threadId'>, scope: TaskScope, taskThreadIds: ReadonlySet<string>): boolean {
  if (scope.channelId === EVERYTHING_CHANNEL_ID) return true
  return (scope.channelThreadId !== null && card.threadId === scope.channelThreadId) || taskThreadIds.has(card.threadId)
}

/**
 * Who ticked a done task off, as its page says: "Done by the task's chat", "Done by you", or the
 * chat that coordinates it by name ("Done by Everything"), as for a task a chat worked on itself;
 * "Done" when nobody was recorded. Rows name no chat: "Done by you", else "Done" (doneLine).
 */
export function taskDoneByLabel(todo: Pick<TodoItem, 'completedBy' | 'threadId' | 'runHere'>, chatTitle: (threadId: string) => string): string {
  const by = todo.completedBy
  if (!by) return 'Done'
  if (by.kind === 'user') return 'Done by you'
  if (by.threadId === todo.threadId && !todo.runHere) return 'Done by the task’s chat'
  return `Done by ${chatTitle(by.threadId) || 'another chat'}`
}

/** A done task's state word on its row: "Done by you" when the user ticked it, else "Done". */
export function doneLine(todo: Pick<TodoItem, 'completedBy'>): string {
  return todo.completedBy?.kind === 'user' ? 'Done by you' : 'Done'
}

/** A channel as a row's tag names it, as Duet's "#holiday-plans": lower case, a hyphen for each run of spaces. */
export function channelTagName(name: string): string {
  return `#${name.trim().toLocaleLowerCase().replace(/\s+/gu, '-')}`
}

/** Where an idea came from, when its row says so: mail. */
export type TaskSource = 'mail'

/** Mail apps on the web: a link to one of these is a message. */
const MAIL_HOSTS = /^(?:mail\.google\.com|inbox\.google\.com|outlook\.(?:live|office|office365)\.com|mail\.yahoo\.com|mail\.proton\.me|app\.fastmail\.com|(?:www\.)?icloud\.com\/mail)/iu

/** What a chat names mail by, as an update's source or a resource's second line: "Gmail", "Email". */
const MAIL_WORDS = /^(?:g-?mail|e-?mail|mail|outlook|inbox|apple mail|proton ?mail|fastmail)$/iu

/**
 * Where an idea came from, for its row's glyph: mail, when a link behind it opens a mail app or a
 * chat names its source as mail ("Read in Gmail on 13 Dec · Gmail", "Bill mail from 10 Dec ·
 * Email"); else null.
 */
export function todoSource(todo: Pick<TodoItem, 'updates' | 'resources'>): TaskSource | null {
  const links = [...todo.updates.map((update) => update.link), ...todo.resources.map((resource) => resource.link)]
  if (links.some((link) => link?.kind === 'url' && MAIL_HOSTS.test(link.target.replace(/^https?:\/\//iu, '')))) return 'mail'
  const words = [...todo.updates.map((update) => update.source), ...todo.resources.map((resource) => resource.detail)]
  return words.some((word) => word && MAIL_WORDS.test(word.trim())) ? 'mail' : null
}

/** Where a to-do is (TaskStage). */
export function taskStage(todo: Pick<TodoItem, 'completedAtIso' | 'queued' | 'threadId' | 'runHere' | 'suggestedByThreadId' | 'userDoes'>): TaskStage {
  if (todo.completedAtIso) return 'done'
  if (todo.queued) return 'queued'
  if (!todo.threadId) return isSuggestedTodo(todo) ? 'suggested' : 'todo'
  return todo.runHere ? 'here' : 'chat'
}

function sentenceCase(text: string): string {
  return text ? `${text.charAt(0).toLocaleUpperCase()}${text.slice(1)}` : text
}

/**
 * A queued task's line: why it waits, as a start. "Starts once the current work is done" when its
 * chat gave no reason; "Starts after the current builders finish" from "after the current builders
 * finish"; any other reason as it reads.
 */
export function queuedLine(reason: string | null | undefined): string {
  const said = (reason ?? '').replace(/\s+/gu, ' ').trim().replace(/\.$/u, '')
  if (!said) return 'Starts once the current work is done'
  if (/^(after|once|when|as soon|before|on|at|by|tomorrow|tonight|next|this|later)\b/iu.test(said)) return `Starts ${said}`
  return sentenceCase(said)
}

/** A started task's chat's open question: the newest decision card it posted, which the task's row says. */
export type TaskQuestion = { title: string; at: string; unread: boolean }

/** What a to-do's row says: its state, the word for it, its one line and when, as todoRowFacts works them out. */
type TodoRowFacts = Pick<TaskRow, 'state' | 'stateLabel' | 'update' | 'at' | 'unread'> & Partial<Pick<TaskRow, 'lookupThreadId' | 'resolvedAt'>>

/**
 * A task started a moment ago whose chat the page doesn't list yet, nor has written a word: Duet's
 * "Working · Just started", rather than Idle until the chat list catches up.
 */
function justStarted(todo: TodoItem, line: string, now: number | undefined): boolean {
  return now !== undefined && !line && todo.updates.length === 0 && now - (Date.parse(todo.updatedAtIso) || 0) < JUST_STARTED_MS
}

/**
 * What a to-do's row says, by its stage. Every line speaks to the user about what matters now, and
 * names no chat and no tool; the line its chat wrote (headline) leads wherever it fits:
 * - an idea: its line, else why it matters: its note's first sentence, which leaves what the chat
 *   will do to its page; no state word, its lightbulb says it;
 * - the user's own to-do: its line (the row adds its due date, and its note when it has no line);
 * - queued: why it waits ("Starts once the current work is done");
 * - working: its line, else its latest update; never the step its chat's tool is on;
 * - needs you: the exact question or approval its chat waits on, else its open decision card;
 * - failed: what went wrong;
 * - ready for review: what is ready (its line), else its chat's last reply;
 * - idle, its chat at rest with nothing new flagged: its line, else its chat's last reply. Opening a
 *   result leaves it Ready for review, as Duet keeps unopened results for days; Jo replying puts it
 *   back to work, and an answer that flags nothing new leaves it Idle;
 * - done: "Done by you" or "Done", then the line it ended with, as Duet's "Resolved · <line>".
 * `now` lets a task started a moment ago, whose chat isn't listed yet, say "Just started".
 */
export function todoRowFacts(todo: TodoItem, chat: ChatStatus | null, question: TaskQuestion | null = null, now?: number): TodoRowFacts {
  const line = todo.headline?.text ?? ''
  const working = line || todo.updates.at(-1)?.text || ''
  const quiet = { at: '', unread: false }
  switch (taskStage(todo)) {
    case 'done':
      return { state: 'done', stateLabel: doneLine(todo), update: line, at: todo.completedAtIso ?? '', unread: false, resolvedAt: todo.completedAtIso ?? '' }
    case 'todo':
      return { state: 'todo', stateLabel: INBOX_STATE_LABELS.todo, update: line, ...quiet }
    case 'suggested':
      return { state: 'todo', stateLabel: '', update: line || firstPlainSentence(todo.note ?? '', 200), ...quiet }
    case 'queued':
      return { state: 'todo', stateLabel: 'Queued', update: queuedLine(todo.queued?.reason), at: todo.updatedAtIso, unread: false }
    case 'here':
      return todo.readyAtIso
        ? { state: 'ready', stateLabel: INBOX_STATE_LABELS.ready, update: line, at: todo.readyAtIso, unread: false }
        : { state: 'working', stateLabel: INBOX_STATE_LABELS.working, update: working, at: todo.updatedAtIso, unread: false }
    case 'chat':
      break
  }
  const status: ChatStatus = chat ?? { state: 'started', update: '', unread: false, at: '' }
  const looked = (shown: string) => (!shown && status.lookupThreadId ? { lookupThreadId: status.lookupThreadId } : {})
  switch (status.state) {
    case 'needs_ok':
    case 'needs_answer':
      return { state: status.state, stateLabel: INBOX_STATE_LABELS[status.state], update: status.update || line, at: status.at, unread: false }
    case 'working':
      return { state: 'working', stateLabel: INBOX_STATE_LABELS.working, update: working, at: status.at, unread: false }
    default:
      break
  }
  if (question) return { state: 'needs_answer', stateLabel: INBOX_STATE_LABELS.needs_answer, update: question.title, at: question.at, unread: question.unread }
  if (status.state === 'failed') return { state: 'failed', stateLabel: INBOX_STATE_LABELS.failed, update: status.update, at: status.at, unread: status.unread, ...looked(status.update) }
  const update = line || status.update
  if (todo.readyAtIso) return { state: 'ready', stateLabel: INBOX_STATE_LABELS.ready, update, at: todo.readyAtIso, unread: status.unread, ...looked(update) }
  if (status.state === 'started' && justStarted(todo, line, now)) return { state: 'working', stateLabel: INBOX_STATE_LABELS.working, update: 'Just started', at: todo.updatedAtIso, unread: false }
  // Its chat finished a reply, or isn't loaded, and flagged nothing new: Idle, with its line.
  return { state: 'idle', stateLabel: TASK_STATE_LABELS.idle, update, at: status.at || todo.updatedAtIso, unread: status.unread, ...looked(update) }
}

/** The row of one to-do: its title, its stage, and what todoRowFacts says of it. */
function taskTodoRow(todo: TodoItem, chatStatus: TasksInput['chatStatus'], now: number, question: TaskQuestion | null = null): TaskRow & { todo: TaskTodo } {
  const title = normalizeActivityLabel(todo.text) || 'Untitled task'
  const stage = taskStage(todo)
  const chat = stage === 'chat' && todo.threadId ? chatStatus(todo.threadId, title) : null
  const facts = todoRowFacts(todo, chat, question, now)
  const checklist = stage === 'todo' && todo.steps.length > 0 && stepsAreChecklist(todo) ? checklistProgress(todo.steps) : null
  return {
    key: `todo:${todo.id}`,
    title,
    context: '',
    ...facts,
    // An idea and Jo's own to-do he jotted down offer Start: a queued task's chat starts it, and one
    // a chat wrote down for him is his to do.
    todo: {
      item: todo,
      due: stage === 'done' ? null : todoDue(effectiveDueAtIso(todo), new Date(now)),
      ...(checklist ? { checklist: { done: checklist.done, total: checklist.total, next: checklist.next ? { text: checklist.next.text, due: todoDue(checklist.next.dueAtIso, new Date(now)) } : null } } : {}),
      started: Boolean(todo.threadId),
      stage,
      startable: stage === 'suggested' || (stage === 'todo' && !todo.userDoes),
      source: stage === 'suggested' ? todoSource(todo) : null,
    },
  }
}

/** An open to-do's place, by its stage, and once at work by its row's state. A failed chat needs Jo. */
function todoRank(todo: TodoItem, row: TaskRow): TaskRank {
  const stage = row.todo?.stage ?? taskStage(todo)
  if (stage === 'todo' || stage === 'suggested' || stage === 'queued') return stage
  if (row.state === 'needs_ok' || row.state === 'needs_answer' || row.state === 'failed') return 'needs_you'
  if (row.state === 'idle') return 'idle'
  return row.state === 'working' ? 'working' : 'ready'
}

/** A task's state as a chat that follows it names it: "Working", "Ready for review", "Idle", "Done". */
export function taskLiveState(row: Pick<TaskRow, 'state' | 'stateLabel'>): { label: string; tone: InboxTone } {
  return { label: row.stateLabel, tone: TASK_STATE_TONES[row.state] }
}

/**
 * Whether a task that repeats rests between runs, quiet in Repeating: done (its last result
 * cleared, or a run with nothing new), not started, or Idle, a reply that ended without flagging
 * anything new. A run at work, waiting on the user or failed, or a result waiting for review shows
 * in its state's group instead.
 */
function restsBetweenRuns(todo: TodoItem, row: TaskRow): boolean {
  if (todo.completedAtIso || row.state === 'done') return true
  const rank = todoRank(todo, row)
  return rank === 'todo' || rank === 'suggested' || rank === 'idle'
}

/** A repeating task's repeat as its row and page say it: "daily at 8:45 AM", "next tomorrow", "Next run tomorrow 8:45 AM". */
function repeatWords(timing: RepeatTiming, now: number, zone: string, resting: boolean): NonNullable<TaskTodo['repeat']> {
  return {
    when: timing.when,
    next: nextRunWords(timing.nextAtIso, now, zone, timing.when),
    nextRun: `Next run ${dayClockWords(timing.nextAtIso, now, zone)}`,
    resting,
    failed: timing.failure,
  }
}

/**
 * A repeating task's row between runs says one thing, as Duet's repeats do: its latest result, with
 * when it came as the row's time ("Your six-item list for Saturday is ready", 1d). A last run that
 * failed says so in its place, as a state word before why ("Last run failed · Claude isn't signed
 * in…"); before any run has finished, the row says when it runs next, with no time. The schedule
 * and the next run stay on the task's page (restingRepeatLine).
 */
function restingRowLine(item: Pick<TodoItem, 'headline'>, timing: RepeatTiming, repeat: NonNullable<TaskTodo['repeat']>): Pick<TaskRow, 'stateLabel' | 'update' | 'at'> {
  if (repeat.failed) return { stateLabel: 'Last run failed', update: sentenceCase(repeat.failed), at: timing.lastRunAtIso ?? '' }
  const result = item.headline?.text ?? ''
  if (result && timing.lastResultAtIso) return { stateLabel: '', update: result, at: timing.lastResultAtIso }
  return { stateLabel: '', update: repeat.nextRun, at: '' }
}

/**
 * What a repeating task's page says under its title between runs: its schedule, "Repeats daily at
 * 8:45 AM · next tomorrow", or why its last run failed; null while a run is live or its result
 * waits for review. Its row says its latest result instead (restingRowLine).
 */
export function restingRepeatLine(todo: TodoItem, row: TaskRow, timing: RepeatTiming, now: number, timeZone: string): { label: string; update: string } | null {
  if (!restsBetweenRuns(todo, row)) return null
  const repeat = repeatWords(timing, now, timeZone, true)
  return { label: `Repeats ${repeat.when}`, update: repeat.failed ? `last run failed: ${repeat.failed}` : `next ${repeat.next}` }
}

/** An open row and where it goes; a repeating one sorts by its next run (`nextAt`). */
type Ranked = { rank: TaskRank; channelId: string; row: TaskRow; updatedAt: number; nextAt?: number
  /** When a to-do was added, in ms: one added today is Important, whenever it's due. */
  addedAt?: number }

/**
 * Within a rank, most recent first; pressing (urgent and high) cards lead what needs Jo and what is
 * ready. Jo's own to-dos run by due date instead (sortOpenTodos, before this).
 */
function sameRankOrder(left: Ranked, right: Ranked): number {
  const pressing = (entry: Ranked) => Boolean(entry.row.card && isPressingInboxItem(entry.row.card.item))
  if (pressing(left) !== pressing(right)) return pressing(left) ? -1 : 1
  if (left.rank === 'repeating') return (left.nextAt ?? 0) - (right.nextAt ?? 0)
  if (left.rank === 'suggested' || left.rank === 'queued') return right.updatedAt - left.updatedAt
  return newestFirst(left.row, right.row)
}

/**
 * Where an open row waits (TaskGroupId): a repeat between runs in Repeating, unless its last run
 * failed, which needs Jo and so stays in Important; a chat's idea he hasn't started in Suggested,
 * whenever it's due; Jo's own to-do due more than DUE_SOON_DAYS out, added before today, and an Idle
 * task that last moved before today, in Later; everything else in Important. A checklist is due when
 * its next item is, so it comes up by itself as that nears.
 */
function groupOf(entry: Ranked, today: number): TaskGroupId {
  if (entry.rank === 'repeating') return entry.row.todo?.repeat?.failed ? 'important' : 'repeating'
  if (entry.rank === 'suggested') return 'suggested'
  if (entry.rank === 'todo') return (entry.row.todo?.due?.inDays ?? 0) > DUE_SOON_DAYS && localDay(entry.addedAt ?? 0) < today ? 'later' : 'important'
  if (entry.rank === 'idle') return localDay(timeOrZero(entry.row.at)) < today ? 'later' : 'important'
  return 'important'
}

/**
 * The Tasks screen for a scope: every open row in its group (groupOf), and in each group one order:
 * - Needs you: open decision cards, started tasks whose chat waits on Jo or failed, and answers
 *   that could not reach their chat.
 * - Working: started tasks whose chat is at work, and tasks a chat works on itself.
 * - Queued: tasks a chat will start itself, once it can.
 * - Ready for review: started tasks whose chat finished, and review and FYI cards.
 * - Repeating: tasks that repeat, between runs, the soonest next run first. A run's task is open
 *   in its chat's group while the run is live, never in both: done, or not started, it is here.
 * - To do: Jo's own to-dos not started, dated first and soonest due first.
 * - Suggested: what chats suggested and Jo has not started.
 * - Idle: started tasks whose chat is at rest with nothing new for Jo, last of all.
 * Within each, most recently updated first. Everything's screen shows every channel's rows in this
 * one order, as Duet's list does, each from another channel tagged with it; a card belongs to the
 * channel whose chat, or whose task's chat, posted it. Resolved rows come apart, newest first: done
 * tasks, answered cards, and cards their chat closed, whenever that was.
 */
export function buildTasks(input: TasksInput): TasksView {
  const { scope, now } = input
  const today = localDay(now)
  const opened = input.openedCardIds ?? new Set<string>()
  const scopedTodos = input.todos.filter((todo) => todoInScope(todo, scope))
  const taskThreadIds = new Set(scopedTodos.flatMap((todo) => todo.threadId ? [todo.threadId] : []))
  const scopedCards = input.cards.filter((card) => cardInScope(card, scope, taskThreadIds))
  const cardContext = (card: InboxItem) => input.chatTitle(card.threadId) || normalizeActivityLabel(card.threadTitle) || 'A chat'
  const cardTitle = (card: InboxItem) => normalizeActivityLabel(card.title) || 'Untitled card'
  const channelOfChat = new Map((input.channels ?? []).flatMap((channel) => channel.threadId ? [[channel.threadId, channel.id] as const] : []))
  const channelOfTaskChat = new Map(scopedTodos.flatMap((todo) => todo.threadId ? [[todo.threadId, todoChannelId(todo)] as const] : []))
  const cardChannel = (card: InboxItem) => channelOfChat.get(card.threadId) ?? channelOfTaskChat.get(card.threadId) ?? EVERYTHING_CHANNEL_ID

  const openCardRow = (card: OpenInboxItem): TaskRow => ({
    key: `card:${card.id}`,
    title: cardTitle(card),
    state: card.kind === 'decision' ? 'needs_answer' : card.kind === 'fyi' ? 'finished' : 'ready',
    stateLabel: inboxRowKindLabel(card),
    update: inboxCardLine(card),
    context: cardContext(card),
    at: card.createdAtIso,
    unread: !opened.has(card.id),
    card: { item: card, options: card.kind === 'decision' ? orderedInboxOptions(card.options, card.recommendation) : [], thumbnail: inboxCardThumbnail(card) },
  })
  const undeliveredRow = (card: ResolvedInboxItem): TaskRow => ({
    key: `card:${card.id}`,
    title: cardTitle(card),
    state: 'failed',
    stateLabel: inboxDeliveryView(card.delivery).text,
    update: compactNotificationText(card.delivery.state === 'failed' ? card.delivery.lastError : '', '', 220),
    context: cardContext(card),
    at: card.resolution.resolvedAtIso,
    unread: false,
    card: { item: card, options: [], thumbnail: null },
  })
  const answeredRow = (card: ResolvedInboxItem): TaskRow => ({
    key: `card:${card.id}`,
    title: cardTitle(card),
    state: 'done',
    stateLabel: inboxAnswerSummary(card),
    update: '',
    context: cardContext(card),
    at: card.resolution.resolvedAtIso,
    unread: false,
    card: { item: card, options: [], thumbnail: null },
    resolvedAt: card.resolution.resolvedAtIso,
  })
  // Quietly, as Duet clears a question answered in chat: "Closed by Everything · You answered in chat".
  const closedRow = (card: ClosedInboxItem): TaskRow => ({
    key: `card:${card.id}`,
    title: cardTitle(card),
    state: 'done',
    stateLabel: inboxClosedBy(input.chatTitle(card.threadId) || normalizeActivityLabel(card.threadTitle)),
    update: card.reason,
    context: '',
    at: card.closedAtIso,
    unread: false,
    card: { item: card, options: [], thumbnail: null },
    resolvedAt: card.closedAtIso,
  })

  const ranked: Ranked[] = []
  const resolved: TaskRow[] = []
  const zone = input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  /**
   * A repeating task between runs: quiet in Repeating, with one line (restingRowLine): its latest
   * result, why its last run failed (a run that couldn't start leaves its task as it was), or before
   * any run has finished, when it runs next. Its schedule's details stay on its page.
   */
  const resting = (item: TodoItem, row: TaskRow & { todo: TaskTodo }, timing: RepeatTiming): Ranked => {
    const { lookupThreadId: _lookup, resolvedAt: _resolved, ...kept } = row
    const repeat = repeatWords(timing, now, zone, true)
    return {
      rank: 'repeating',
      channelId: todoChannelId(item),
      row: { ...kept, ...restingRowLine(item, timing, repeat), todo: { ...row.todo, due: null, startable: false, repeat } },
      updatedAt: timeOrZero(item.updatedAtIso),
      nextAt: timeOrZero(timing.nextAtIso),
    }
  }
  const openCards = shownInboxCards(scopedCards, now, input.answeringCardIds)
  // A started task's open question is its row's: its chat's newest decision card, folded into the row.
  const taskChats = new Set(scopedTodos.flatMap((todo) => todo.threadId && !todo.completedAtIso && !todo.runHere ? [todo.threadId] : []))
  const questions = new Map<string, OpenInboxItem>()
  for (const card of openCards) {
    const newest = questions.get(card.threadId)
    if (card.kind === 'decision' && taskChats.has(card.threadId) && (!newest || card.createdAtIso > newest.createdAtIso)) questions.set(card.threadId, card)
  }
  const questionOf = (todo: TodoItem): TaskQuestion | null => {
    const card = todo.threadId && !todo.runHere ? questions.get(todo.threadId) : undefined
    return card ? { title: cardTitle(card), at: card.createdAtIso, unread: !opened.has(card.id) } : null
  }
  // sortOpenTodos puts Jo's own to-dos in due order; the sort below keeps it.
  for (const item of sortOpenTodos(scopedTodos.filter((entry) => !entry.completedAtIso))) {
    const row = taskTodoRow(item, input.chatStatus, now, questionOf(item))
    const timing = input.repeats?.get(item.id)
    if (timing && restsBetweenRuns(item, row)) ranked.push(resting(item, row, timing))
    else if (row.state === 'done') resolved.push(row)
    else ranked.push({ rank: todoRank(item, row), channelId: todoChannelId(item), row: timing ? { ...row, todo: { ...row.todo, repeat: repeatWords(timing, now, zone, false) } } : row, updatedAt: timeOrZero(item.updatedAtIso), addedAt: timeOrZero(item.createdAtIso) })
  }
  for (const item of scopedTodos) {
    if (!item.completedAtIso) continue
    const row = taskTodoRow(item, input.chatStatus, now)
    const timing = input.repeats?.get(item.id)
    if (timing) ranked.push(resting(item, row, timing))
    else resolved.push(row)
  }
  const folded = new Set([...questions.values()].map((card) => card.id))
  for (const card of openCards) {
    if (folded.has(card.id)) continue
    ranked.push({ rank: card.kind === 'decision' ? 'needs_you' : 'ready', channelId: cardChannel(card), row: openCardRow(card), updatedAt: timeOrZero(card.updatedAtIso) })
  }
  for (const card of undeliveredInboxCards(scopedCards, input.answeringCardIds)) {
    ranked.push({ rank: 'needs_you', channelId: cardChannel(card), row: undeliveredRow(card), updatedAt: timeOrZero(card.updatedAtIso) })
  }
  for (const card of scopedCards) {
    if (card.status === 'resolved' && card.delivery.state !== 'failed' && !input.answeringCardIds?.has(card.id)) resolved.push(answeredRow(card))
    if (card.status === 'closed') resolved.push(closedRow(card))
  }

  const ordered = TASK_RANKS.flatMap((rank) => {
    const rows = ranked.filter((entry) => entry.rank === rank)
    // Jo's own to-dos keep their due order.
    return rank === 'todo' ? rows : rows.sort(sameRankOrder)
  })
  // On Everything's screen, a row from another channel ends its line with that channel; a task whose
  // channel is gone belongs to Everything, as it does everywhere else.
  const tagged = scope.channelId === EVERYTHING_CHANNEL_ID
  const otherChannels = new Set((input.channels ?? []).map((channel) => channel.id).filter((id) => id !== EVERYTHING_CHANNEL_ID))
  // A card its channel's own chat posted names that chat as the channel does: the tag says it once.
  const tag = (row: TaskRow, channelId: string): TaskRow => {
    if (!tagged || !otherChannels.has(channelId)) return row
    const fromChannelChat = row.card !== undefined && channelOfChat.get(row.card.item.threadId) === channelId
    return { ...row, channelId, ...(fromChannelChat ? { context: '' } : {}) }
  }
  const rowChannel = (row: TaskRow): string => (row.todo ? todoChannelId(row.todo.item) : row.card ? cardChannel(row.card.item) : EVERYTHING_CHANNEL_ID)
  const groups = TASK_GROUPS.flatMap((id): TaskGroup[] => {
    const rows = ordered.filter((entry) => groupOf(entry, today) === id).map((entry) => tag(entry.row, entry.channelId))
    return rows.length > 0 ? [{ id, rows }] : []
  })

  return {
    groups,
    resolved: resolved.map((row) => tag(row, rowChannel(row))).sort((left, right) => timeOrZero(right.resolvedAt) - timeOrZero(left.resolvedAt)),
  }
}

/** How many open rows need Jo, whatever their group: a channel's badge, the Tasks tab's dot. */
export function tasksNeedingYou(view: TasksView): number {
  return view.groups.reduce((count, group) => count + group.rows.filter((row) => row.state === 'needs_ok' || row.state === 'needs_answer' || row.state === 'failed').length, 0)
}

/** A channel's mark in the channels drawer, as Duet marks one: something in it needs Jo, or it has news. */
export type ChannelDot = 'attention' | 'unread'

/**
 * The dot a list puts on the Tasks tab, and on its channel in the drawer: `attention` while something
 * in it needs Jo, else `unread` while one of its rows has news, folded away or not; null for neither.
 */
export function tasksDot(view: TasksView): ChannelDot | null {
  if (tasksNeedingYou(view) > 0) return 'attention'
  return view.groups.some((group) => group.rows.some((row) => row.unread)) ? 'unread' : null
}

/**
 * Each channel's dot in the channels drawer, by id: `attention` when one of its tasks or cards needs
 * Jo, else `unread` when its chat (`unreadChats`) or one of its rows has news; none for a channel
 * with neither. Each task and card counts in the one channel it lives in (taskHome, cardHome), so
 * Everything is marked for what is its own, never again for a channel under it.
 */
export function channelDots(input: Omit<TasksInput, 'scope' | 'channels'>, channels: readonly Channel[], unreadChats: ReadonlySet<string>): Record<string, ChannelDot> {
  const homes = homesByChat(channels, input.todos)
  const dots: Record<string, ChannelDot> = {}
  for (const channel of channels) {
    const view = buildTasks({
      ...input,
      todos: input.todos.filter((todo) => taskHome(todo, channels) === channel.id),
      cards: input.cards.filter((card) => cardHome(card, homes) === channel.id),
      scope: isRootChannel(channel) ? EVERYTHING_SCOPE : { channelId: channel.id, channelThreadId: channel.threadId },
    })
    const dot = tasksDot(view)
    if (dot === 'attention') dots[channel.id] = 'attention'
    else if (dot === 'unread' || (channel.threadId !== null && unreadChats.has(channel.threadId))) dots[channel.id] = 'unread'
  }
  return dots
}

/** Resolved rows by the day they were resolved, newest day first: "Today", "Yesterday", "Wed 9 Dec". */
export function resolvedByDay(rows: readonly TaskRow[], now: number): Array<{ label: string; rows: TaskRow[] }> {
  const today = localDay(now)
  const dayLabel = (time: number): string => {
    const day = localDay(time)
    if (day === today) return 'Today'
    return day === today - 1 ? 'Yesterday' : dueDateLabel(new Date(time), new Date(now))
  }
  const days: Array<{ label: string; rows: TaskRow[] }> = []
  for (const row of rows) {
    const label = dayLabel(timeOrZero(row.resolvedAt))
    const last = days.at(-1)
    if (last?.label === label) last.rows.push(row)
    else days.push({ label, rows: [row] })
  }
  return days
}

/**
 * The rows that match a search, in every group, folded or not, each match kept in its own group:
 * title, line, chat, a to-do's note, steps (a checklist's items) and repeat, and a card's summary. A
 * group with no match goes.
 */
export function searchTasks(view: TasksView, query: string): TasksView {
  if (!searchText(query)) return view
  const repeat = (row: TaskRow) => (row.todo?.repeat ? `Repeats ${row.todo.repeat.when}` : '')
  const steps = (row: TaskRow) => row.todo?.item.steps.map((step) => step.text).join('\n')
  const matches = (row: TaskRow) => matchesSearch(query, [row.title, row.update, row.context, row.stateLabel, row.todo?.item.note, steps(row), repeat(row), row.card?.item.summary])
  return {
    groups: view.groups.map((group) => ({ ...group, rows: group.rows.filter(matches) })).filter((group) => group.rows.length > 0),
    resolved: view.resolved.filter(matches),
  }
}

/**
 * Every task's row by to-do id, whatever its channel: what a chat that follows a task, and a task's
 * page, show of it. A started task's chat's open decision card (`cards`) is its question.
 */
export function taskRowsByTodoId(todos: readonly TodoItem[], chatStatus: TasksInput['chatStatus'], now: number, cards: readonly InboxItem[] = []): Map<string, TaskRow> {
  const newest = new Map<string, OpenInboxItem>()
  for (const card of shownInboxCards(cards, now)) {
    const known = newest.get(card.threadId)
    if (card.kind === 'decision' && (!known || card.createdAtIso > known.createdAtIso)) newest.set(card.threadId, card)
  }
  return new Map(todos.map((todo) => {
    const card = todo.threadId && !todo.runHere && !todo.completedAtIso ? newest.get(todo.threadId) : undefined
    const question = card ? { title: normalizeActivityLabel(card.title) || 'Untitled card', at: card.createdAtIso, unread: false } : null
    return [todo.id, taskTodoRow(todo, chatStatus, now, question)]
  }))
}

/**
 * The tasks whose live row ends a chat's feed: started, at work, and followed by that chat, or in
 * its channel. Everything holds every task no other channel does, so its chat shows only the ones
 * it follows. Newest activity first.
 */
export function runningTasksFor(chatThreadId: string, channelId: string | null, todos: readonly TodoItem[], rows: ReadonlyMap<string, TaskRow>): TaskRow[] {
  if (!chatThreadId) return []
  const ownChannel = channelId !== null && channelId !== EVERYTHING_CHANNEL_ID ? channelId : null
  return todos
    .filter((todo) => !todo.completedAtIso && todo.threadId && todo.threadId !== chatThreadId)
    .filter((todo) => (todo.suggestedByThreadId === chatThreadId && todo.follow) || (ownChannel !== null && todoChannelId(todo) === ownChannel))
    .flatMap((todo) => {
      const row = rows.get(todo.id)
      return row && row.state === 'working' ? [row] : []
    })
    .sort(newestFirst)
}
