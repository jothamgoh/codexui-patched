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
import { checklistProgress, dueDateLabel, effectiveDueAtIso, matchesSearch, searchText, sortOpenTodos, stepsAreChecklist, todoDue, type TodoDue } from './inboxTasks'
import {
  chatPhase,
  normalizeActivityLabel,
  shownInboxCards,
  undeliveredInboxCards,
  type ChatStatus,
} from './notificationActivity'
import { compactNotificationText, firstPlainSentence } from './notificationText'
import { formatWhen } from './relativeTime'
import { dayClockWords, nextRunWords } from './scheduleParts'
import type { RepeatTiming } from './schedulesView'
import {
  DUE_SOON_DAYS,
  JUST_STARTED_MS,
  TASK_GROUPS,
  TASK_STATE_LABELS,
  TASK_STATE_ORDER,
  TASK_STATE_TONES,
  cardState,
  needsYou,
  notYetBackLine,
  putOffUntil,
  taskGroup,
  taskState,
  type TaskGroupId,
  type TaskState,
  type TaskTone,
} from './taskStates'

/**
 * The Tasks screen, as Duet's: one list per channel in folding groups (taskStates.ts TASK_GROUPS),
 * each row saying its own state, in the order that matters to Jo: what waits on him (Needs input,
 * Ready for review, his own To do), what Claude is on (In progress), what chats suggest, then what
 * can wait, what repeats and what is resolved, folded away at the end. Tasks are to-dos (his own,
 * or suggested by a chat, started as a chat or not) and the cards chats post. Every row's state
 * comes from taskStates.ts. Kept free of Vue so the tests can load it.
 */

export { DUE_SOON_DAYS }

/** An open group of the list: every group but Resolved, which closes the list apart (TasksView.resolved). */
export type OpenTaskGroupId = Exclude<TaskGroupId, 'resolved'>
export type TaskGroup = { id: OpenTaskGroupId; rows: TaskRow[] }

/** Each fold on the list, the groups and Resolved. */
export type TaskFold = TaskGroupId

/** Whether each fold starts open: what needs Jo, his to-dos, what's in progress and Suggested do; the rest wait folded. */
export const TASK_FOLDS_OPEN: Readonly<Record<TaskFold, boolean>> = {
  needs_input: true,
  ready: true,
  todo: true,
  in_progress: true,
  suggested: true,
  later: false,
  repeating: false,
  resolved: false,
}

/** The groups that replaced the old "Important": a device that folded Important opens with these folded. */
const IMPORTANT_FOLDS: ReadonlySet<TaskFold> = new Set(['needs_input', 'ready', 'todo', 'in_progress'])

/**
 * Which folds are open, from what this device saved (`{"later":true}`): each one as Jo last left it,
 * whatever the channel, and the rest as they start. A device that saved the old Important group
 * (`{"important":false}`) carries it over to the four groups that replace it. Anything unreadable is
 * ignored.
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
    if (typeof value === 'boolean') return value
    if (IMPORTANT_FOLDS.has(fold) && typeof record.important === 'boolean') return record.important
    return TASK_FOLDS_OPEN[fold]
  }
  return Object.fromEntries(TASK_GROUPS.map((fold) => [fold, open(fold)])) as Record<TaskFold, boolean>
}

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
  /** Its one state (taskStates.ts). */
  state: TaskState
  /**
   * The state word before the line, such as "Ready for review"; '' for a to-do or an idea, whose
   * glyph says it. "Done by you", "Dismissed" and a repeat's "Last run failed" say more.
   */
  stateLabel: string
  /**
   * The one line for the user about what matters now (todoRowFacts): a task's line from its chat,
   * else what its state says; a card's recommendation; when a put-off row comes back.
   */
  update: string
  /** What the row belongs to, named before its update: the chat a card came from. */
  context: string
  /** When it happened, for the time on the right; '' for a to-do not started and a row put off. */
  at: string
  /** News Jo hasn't opened on this device: a result, a card, a row back from Not yet, an Idle task's unread reply. */
  unread: boolean
  todo?: TaskTodo
  card?: TaskCard
  /** A started task's chat whose last reply is unknown: the screen looks it up. */
  lookupThreadId?: string
  /** When it was resolved: ticked off, its chat marked done, or its card answered or closed by its chat. */
  resolvedAt?: string
  /** In Later: the day it comes back or is due, which it sorts and is grouped by month by. */
  laterAt?: string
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
  /** Results and returns from Not yet Jo has opened on this device (seenKey); the rest show an unread dot. */
  seenKeys?: ReadonlySet<string>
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
   * Every open row, in its group (taskGroup), in the order that matters to Jo: on Everything's
   * screen every channel's, each from another channel tagged with it; on a channel's, its own.
   */
  groups: TaskGroup[]
  /** Ticked-off tasks, dismissed ideas, and cards answered or closed by their chat; newest first. */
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
 * "Dismissed" for an idea Jo dismissed; "Done" when nobody was recorded. Rows name no chat: "Done by
 * you", else "Done" (doneLine).
 */
export function taskDoneByLabel(todo: Pick<TodoItem, 'completedBy' | 'threadId' | 'runHere' | 'dismissed'>, chatTitle: (threadId: string) => string): string {
  if (todo.dismissed) return 'Dismissed'
  const by = todo.completedBy
  if (!by) return 'Done'
  if (by.kind === 'user') return 'Done by you'
  if (by.threadId === todo.threadId && !todo.runHere) return 'Done by the task’s chat'
  return `Done by ${chatTitle(by.threadId) || 'another chat'}`
}

/** A done task's state word on its row: "Dismissed" for an idea Jo dismissed, "Done by you" when he ticked it, else "Done". */
export function doneLine(todo: Pick<TodoItem, 'completedBy' | 'dismissed'>): string {
  if (todo.dismissed) return 'Dismissed'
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
  if (!todo.threadId) return todo.suggestedByThreadId && !todo.userDoes ? 'suggested' : 'todo'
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

/**
 * A paused task's line: when its chat goes on, from when Claude's 5-hour limit resets: "Resumes 4:10
 * PM", "Resumes tomorrow 9:00 AM"; "Resumes when usage is back" when that isn't known.
 */
export function resumesLine(resumesAtIso: string | undefined, now: number): string {
  const when = resumesAtIso && Date.parse(resumesAtIso) > now ? formatWhen(resumesAtIso, now) : ''
  return when ? `Resumes ${when}` : 'Resumes when usage is back'
}

/**
 * The keys this device remembers news under once Jo opens it: a task's result (`ready`, by when it
 * became ready) and a task's or card's return from Not yet (`back`, by when it came back). New news
 * has a new key, so it shows its dot again.
 */
export function seenKey(kind: 'todo' | 'card', id: string, event: 'ready' | 'back', atIso: string): string {
  return `${kind}:${id}@${event}:${atIso}`
}

/** The news a task has for Jo now, by its keys (seenKey): its result waiting, and its return from Not yet. */
export function taskNewsKeys(todo: Pick<TodoItem, 'id' | 'readyAtIso' | 'snoozedUntilIso' | 'completedAtIso'>, now: number): string[] {
  if (todo.completedAtIso) return []
  return [
    ...(todo.readyAtIso ? [seenKey('todo', todo.id, 'ready', todo.readyAtIso)] : []),
    ...(todo.snoozedUntilIso && putOffUntil(todo.snoozedUntilIso, now) === null ? [seenKey('todo', todo.id, 'back', todo.snoozedUntilIso)] : []),
  ]
}

/** A card's return from Not yet as news, by its key (seenKey); null for a card that wasn't put off or isn't back yet. */
export function cardBackKey(card: Pick<OpenInboxItem, 'id' | 'snoozedUntilIso'>, now: number): string | null {
  return card.snoozedUntilIso && Number.isFinite(Date.parse(card.snoozedUntilIso)) && putOffUntil(card.snoozedUntilIso, now) === null ? seenKey('card', card.id, 'back', card.snoozedUntilIso) : null
}

/** A started task's chat's open question: the newest decision card it posted, which the task's row says. */
export type TaskQuestion = { title: string; at: string; unread: boolean }

/** What a to-do's row says: its state, the word for it, its one line and when, as todoRowFacts works them out. */
type TodoRowFacts = Pick<TaskRow, 'state' | 'stateLabel' | 'update' | 'at' | 'unread'> & Partial<Pick<TaskRow, 'lookupThreadId' | 'resolvedAt' | 'laterAt'>>

/**
 * What a to-do's row says, by its state (taskState). Every line speaks to the user about what matters
 * now, and names no chat and no tool; the line its chat wrote (headline) leads wherever it fits:
 * - an idea: its line, else why it matters: its note's first sentence, which leaves what the chat
 *   will do to its page; no state word, its lightbulb says it;
 * - the user's own to-do: its line (the row adds its due date, and its note when it has no line);
 * - queued: why it waits ("Starts once the current work is done");
 * - working: its line, else its latest update, "Just started" in its first minutes; never the step
 *   its chat's tool is on;
 * - paused: when its chat goes on ("Resumes 4:10 PM");
 * - needs input: the exact question or approval its chat waits on, else its open decision card;
 * - failed: what went wrong;
 * - ready for review: what is ready (its line), else its chat's last reply, with a dot until Jo
 *   opens it on this device (`seen`);
 * - idle, its chat at rest with nothing new flagged: its line, else its chat's last reply. Opening a
 *   result leaves it Ready for review, as Duet keeps unopened results for days; Jo replying puts it
 *   back to work, and an answer that flags nothing new leaves it Idle;
 * - not yet: when it comes back ("Back Mon 21 Dec, 9:00 AM"); back, it is as it was, with a dot until
 *   Jo opens it;
 * - done: "Done by you", "Done" or "Dismissed", then the line it ended with, as Duet's "Resolved · <line>".
 * A task worked on in a chat among its other work (runHere) takes its state from that chat, and the
 * chat's question or error when it waits or failed, but never that chat's last reply or its dot:
 * those are about more than this task, so at rest it says its own line.
 */
export function todoRowFacts(todo: TodoItem, chat: ChatStatus | null, question: TaskQuestion | null, now: number, seen: ReadonlySet<string> = new Set()): TodoRowFacts {
  const line = todo.headline?.text ?? ''
  const working = line || todo.updates.at(-1)?.text || ''
  const ownChat = Boolean(todo.threadId) && !todo.runHere
  const status: ChatStatus = chat ?? { state: 'started', update: '', unread: false, at: '' }
  const state = taskState(todo, todo.threadId ? chatPhase(status) : null, { question: Boolean(question), now })
  const label = TASK_STATE_LABELS[state]
  const looked = (shown: string) => (!shown && status.lookupThreadId ? { lookupThreadId: status.lookupThreadId } : {})
  const back = taskNewsKeys(todo, now).filter((key) => key.includes('@back:') && !seen.has(key)).length > 0
  switch (state) {
    case 'done':
      return { state, stateLabel: doneLine(todo), update: line, at: todo.completedAtIso ?? '', unread: false, resolvedAt: todo.completedAtIso ?? '' }
    case 'todo':
      return { state, stateLabel: label, update: line, at: '', unread: back }
    case 'suggested':
      return { state, stateLabel: label, update: line || firstPlainSentence(todo.note ?? '', 200), at: '', unread: back }
    case 'queued':
      return { state, stateLabel: label, update: queuedLine(todo.queued?.reason), at: todo.updatedAtIso, unread: false }
    case 'not_yet':
      return { state, stateLabel: label, update: notYetBackLine(todo.snoozedUntilIso ?? '', now), at: '', unread: false, laterAt: todo.snoozedUntilIso ?? '' }
    case 'working': {
      const fresh = ownChat && status.state === 'started' && !line && todo.updates.length === 0 && now - (Date.parse(todo.updatedAtIso) || 0) < JUST_STARTED_MS
      return { state, stateLabel: label, update: fresh ? 'Just started' : working, at: ownChat && !fresh ? status.at || todo.updatedAtIso : todo.updatedAtIso, unread: false }
    }
    case 'paused':
      return { state, stateLabel: label, update: resumesLine(status.resumesAtIso, now), at: status.at, unread: false }
    case 'needs_input':
      if (todo.threadId && (status.state === 'needs_ok' || status.state === 'needs_answer')) return { state, stateLabel: label, update: status.update || line, at: status.at, unread: back }
      return { state, stateLabel: label, update: question?.title ?? line, at: question?.at ?? '', unread: Boolean(question?.unread) || back }
    case 'failed':
      if (!ownChat) return { state, stateLabel: label, update: status.update || working, at: status.at, unread: back }
      return { state, stateLabel: label, update: status.update, at: status.at, unread: status.unread || back, ...looked(status.update) }
    case 'ready': {
      const update = line || (ownChat ? status.update : '')
      const fresh = Boolean(todo.readyAtIso) && !seen.has(seenKey('todo', todo.id, 'ready', todo.readyAtIso ?? ''))
      return { state, stateLabel: label, update, at: todo.readyAtIso ?? '', unread: fresh || back, ...(ownChat ? looked(update) : {}) }
    }
    default: {
      // Its chat finished a reply, or isn't loaded, and flagged nothing new: Idle, with its line.
      // (Repeating comes from its repeat, which buildTasks weighs apart; Note is a card's.)
      if (!ownChat) return { state: 'idle', stateLabel: TASK_STATE_LABELS.idle, update: working, at: todo.updatedAtIso, unread: back }
      const update = line || status.update
      return { state: 'idle', stateLabel: TASK_STATE_LABELS.idle, update, at: status.at || todo.updatedAtIso, unread: status.unread || back, ...looked(update) }
    }
  }
}

/** The row of one to-do: its title, its stage, and what todoRowFacts says of it. */
function taskTodoRow(todo: TodoItem, chatStatus: TasksInput['chatStatus'], now: number, question: TaskQuestion | null = null, seen?: ReadonlySet<string>): TaskRow & { todo: TaskTodo } {
  const title = normalizeActivityLabel(todo.text) || 'Untitled task'
  const stage = taskStage(todo)
  // Started: in a chat of its own, or worked on in another, whose live state it takes.
  const chat = (stage === 'chat' || stage === 'here') && todo.threadId ? chatStatus(todo.threadId, title) : null
  const facts = todoRowFacts(todo, chat, question, now, seen)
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
      // Put off, it waits quietly in Later: its page still starts it.
      startable: (stage === 'suggested' || (stage === 'todo' && !todo.userDoes)) && facts.state !== 'not_yet',
      source: stage === 'suggested' ? todoSource(todo) : null,
    },
  }
}

/** A task's state as a chat that follows it names it: "Working", "Ready for review", "Idle", "Done". */
export function taskLiveState(row: Pick<TaskRow, 'state' | 'stateLabel'>): { label: string; tone: TaskTone } {
  return { label: row.stateLabel, tone: TASK_STATE_TONES[row.state] }
}

/**
 * Whether a task that repeats rests between runs, quiet in Repeating: done (its last result
 * cleared, or a run with nothing new), not started, or Idle, a reply that ended without flagging
 * anything new. A run at work, waiting on the user or failed, or a result waiting for review shows
 * in its state's group instead.
 */
function restsBetweenRuns(todo: TodoItem, row: Pick<TaskRow, 'state'>): boolean {
  return Boolean(todo.completedAtIso) || row.state === 'todo' || row.state === 'suggested' || row.state === 'idle' || row.state === 'not_yet'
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
export function restingRepeatLine(todo: TodoItem, row: Pick<TaskRow, 'state'>, timing: RepeatTiming, now: number, timeZone: string): { label: string; update: string } | null {
  if (!restsBetweenRuns(todo, row)) return null
  const repeat = repeatWords(timing, now, zone(timeZone), true)
  return { label: `Repeats ${repeat.when}`, update: repeat.failed ? `last run failed: ${repeat.failed}` : `next ${repeat.next}` }
}

function zone(timeZone: string | undefined): string {
  return timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** An open row, the group it goes in, and what it sorts by there. */
type Placed = {
  group: OpenTaskGroupId
  channelId: string
  row: TaskRow
  /** When the task or card last changed, in ms. */
  updatedAt: number
  /** A repeat between runs: its next run, in ms. */
  nextAt?: number
  /** The order it was placed in: Jo's own to-dos come in due order (sortOpenTodos) and keep it. */
  index: number
}

/** Urgent and high cards lead the groups that wait on Jo. */
function pressing(entry: Placed): boolean {
  return Boolean(entry.row.card && isPressingInboxItem(entry.row.card.item))
}

/**
 * The order within each group:
 * - Needs input: questions, then what failed; urgent and high first, then the newest;
 * - Ready for review: results, then Notes; urgent and high first, then the newest;
 * - To do: overdue first, then the soonest due, then undated, newest first (sortOpenTodos);
 * - In progress: Working, Paused, Queued, then Idle, newest first within each;
 * - Suggested: newest first;
 * - Later: the soonest back or due first;
 * - Repeating: the soonest next run first.
 */
function placedOrder(left: Placed, right: Placed): number {
  const rank = TASK_STATE_ORDER.indexOf(left.row.state) - TASK_STATE_ORDER.indexOf(right.row.state)
  switch (left.group) {
    case 'needs_input':
    case 'ready':
      if (rank !== 0) return rank
      if (pressing(left) !== pressing(right)) return pressing(left) ? -1 : 1
      return newestFirst(left.row, right.row)
    case 'todo':
      return left.index - right.index
    case 'in_progress':
      if (rank !== 0) return rank
      return left.row.state === 'queued' ? right.updatedAt - left.updatedAt : newestFirst(left.row, right.row)
    case 'suggested':
      return right.updatedAt - left.updatedAt
    case 'later':
      return timeOrZero(left.row.laterAt) - timeOrZero(right.row.laterAt) || left.index - right.index
    case 'repeating':
      return (left.nextAt ?? 0) - (right.nextAt ?? 0)
  }
}

/**
 * The Tasks screen for a scope: every open row in its group (taskGroup), in that group's order
 * (placedOrder). Everything's screen shows every channel's rows in this one order, as Duet's list
 * does, each from another channel tagged with it; a card belongs to the channel whose chat, or whose
 * task's chat, posted it. A started task's chat's newest open decision card folds into the task's
 * row as its question. Snoozed cards wait in Later as Not yet. Resolved rows come apart, newest
 * first: done tasks, dismissed ideas, answered cards, and cards their chat closed.
 */
export function buildTasks(input: TasksInput): TasksView {
  const { scope, now } = input
  const today = localDay(now)
  const opened = input.openedCardIds ?? new Set<string>()
  const seen = input.seenKeys ?? new Set<string>()
  const scopedTodos = input.todos.filter((todo) => todoInScope(todo, scope))
  const taskThreadIds = new Set(scopedTodos.flatMap((todo) => todo.threadId ? [todo.threadId] : []))
  const scopedCards = input.cards.filter((card) => cardInScope(card, scope, taskThreadIds))
  const cardContext = (card: InboxItem) => input.chatTitle(card.threadId) || normalizeActivityLabel(card.threadTitle) || 'A chat'
  const cardTitle = (card: InboxItem) => normalizeActivityLabel(card.title) || 'Untitled card'
  const channelOfChat = new Map((input.channels ?? []).flatMap((channel) => channel.threadId ? [[channel.threadId, channel.id] as const] : []))
  const channelOfTaskChat = new Map(scopedTodos.flatMap((todo) => todo.threadId ? [[todo.threadId, todoChannelId(todo)] as const] : []))
  const cardChannel = (card: InboxItem) => channelOfChat.get(card.threadId) ?? channelOfTaskChat.get(card.threadId) ?? EVERYTHING_CHANNEL_ID
  const timeZone = zone(input.timeZone)

  const openCardRow = (card: OpenInboxItem): TaskRow => {
    const state = cardState(card, now)
    if (state === 'not_yet') {
      return {
        key: `card:${card.id}`,
        title: cardTitle(card),
        state,
        stateLabel: TASK_STATE_LABELS.not_yet,
        update: notYetBackLine(card.snoozedUntilIso, now),
        context: cardContext(card),
        at: '',
        unread: false,
        laterAt: card.snoozedUntilIso,
        card: { item: card, options: [], thumbnail: null },
      }
    }
    const back = cardBackKey(card, now)
    return {
      key: `card:${card.id}`,
      title: cardTitle(card),
      state,
      stateLabel: inboxRowKindLabel(card),
      update: inboxCardLine(card),
      context: cardContext(card),
      at: card.createdAtIso,
      unread: !opened.has(card.id) || (back !== null && !seen.has(back)),
      card: { item: card, options: card.kind === 'decision' ? orderedInboxOptions(card.options, card.recommendation) : [], thumbnail: inboxCardThumbnail(card) },
    }
  }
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

  const placed: Placed[] = []
  const resolved: TaskRow[] = []
  const place = (entry: Omit<Placed, 'index'>) => placed.push({ ...entry, index: placed.length })
  /**
   * A repeating task between runs: quiet in Repeating, with one line (restingRowLine): its latest
   * result, why its last run failed (a run that couldn't start leaves its task as it was), which
   * needs Jo, or before any run has finished, when it runs next. Its schedule's details stay on its page.
   */
  const resting = (item: TodoItem, row: TaskRow & { todo: TaskTodo }, timing: RepeatTiming): void => {
    const { lookupThreadId: _lookup, resolvedAt: _resolved, laterAt: _later, ...kept } = row
    const repeat = repeatWords(timing, now, timeZone, true)
    const state: TaskState = repeat.failed ? 'failed' : 'repeating'
    place({
      group: repeat.failed ? 'needs_input' : 'repeating',
      channelId: todoChannelId(item),
      row: { ...kept, state, unread: false, ...restingRowLine(item, timing, repeat), todo: { ...row.todo, due: null, startable: false, repeat } },
      updatedAt: timeOrZero(item.updatedAtIso),
      nextAt: timeOrZero(timing.nextAtIso),
    })
  }
  // Shown cards, and snoozed ones, which wait in Later until their time.
  const answering = input.answeringCardIds ?? new Set<string>()
  const openCards = shownInboxCards(scopedCards, now, answering)
  const snoozedCards = scopedCards.filter((card): card is OpenInboxItem => card.status === 'open' && putOffUntil(card.snoozedUntilIso, now) !== null && !answering.has(card.id))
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
  // sortOpenTodos puts Jo's own to-dos in due order, which To do keeps.
  for (const item of sortOpenTodos(scopedTodos.filter((entry) => !entry.completedAtIso))) {
    const question = questionOf(item)
    const row = taskTodoRow(item, input.chatStatus, now, question, seen)
    const timing = input.repeats?.get(item.id)
    const phase = item.threadId ? chatPhase(input.chatStatus(item.threadId, row.title)) : null
    if (timing && taskState(item, phase, { question: Boolean(question), repeat: { failed: false }, now }) === 'repeating') {
      resting(item, row, timing)
      continue
    }
    const addedToday = localDay(timeOrZero(item.createdAtIso)) === today
    const group = taskGroup(row.state, { dueInDays: row.todo.due?.inDays, addedToday })
    if (group === 'resolved') continue
    const laterAt = group === 'later' && row.state === 'todo' ? effectiveDueAtIso(item) ?? '' : row.laterAt
    place({
      group,
      channelId: todoChannelId(item),
      row: { ...row, ...(laterAt ? { laterAt } : {}), ...(timing ? { todo: { ...row.todo, repeat: repeatWords(timing, now, timeZone, false) } } : {}) },
      updatedAt: timeOrZero(item.updatedAtIso),
    })
  }
  for (const item of scopedTodos) {
    if (!item.completedAtIso) continue
    const row = taskTodoRow(item, input.chatStatus, now, null, seen)
    const timing = input.repeats?.get(item.id)
    if (timing) resting(item, row, timing)
    else resolved.push(row)
  }
  const folded = new Set([...questions.values()].map((card) => card.id))
  for (const card of [...openCards, ...snoozedCards]) {
    if (folded.has(card.id)) continue
    const row = openCardRow(card)
    place({ group: taskGroup(row.state) as OpenTaskGroupId, channelId: cardChannel(card), row, updatedAt: timeOrZero(card.updatedAtIso) })
  }
  for (const card of undeliveredInboxCards(scopedCards, answering)) {
    place({ group: 'needs_input', channelId: cardChannel(card), row: undeliveredRow(card), updatedAt: timeOrZero(card.updatedAtIso) })
  }
  for (const card of scopedCards) {
    if (card.status === 'resolved' && card.delivery.state !== 'failed' && !answering.has(card.id)) resolved.push(answeredRow(card))
    if (card.status === 'closed') resolved.push(closedRow(card))
  }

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
    if (id === 'resolved') return []
    const rows = placed.filter((entry) => entry.group === id).sort(placedOrder).map((entry) => tag(entry.row, entry.channelId))
    return rows.length > 0 ? [{ id, rows }] : []
  })

  return {
    groups,
    resolved: resolved.map((row) => tag(row, rowChannel(row))).sort((left, right) => timeOrZero(right.resolvedAt) - timeOrZero(left.resolvedAt)),
  }
}

/** How many open rows need Jo, whatever their group: a channel's badge, the Tasks tab's dot. A row put off waits in Later and counts not. */
export function tasksNeedingYou(view: TasksView): number {
  return view.groups.reduce((count, group) => count + group.rows.filter((row) => needsYou(row.state)).length, 0)
}

/**
 * Whether nothing needs Jo now, which the list says calmly ("Nothing needs you now"): nothing
 * Needs input or is Ready for review, and none of his to-dos is overdue or due today.
 */
export function tasksCalm(view: TasksView): boolean {
  return view.groups.every((group) => group.id !== 'needs_input' && group.id !== 'ready'
    && (group.id !== 'todo' || group.rows.every((row) => (row.todo?.due?.inDays ?? 1) > 0)))
}

/** A channel's mark in the channels drawer, as Duet marks one: something in it needs Jo, or it has news. */
export type ChannelDot = 'attention' | 'unread'

/**
 * The dot a list puts on the Tasks tab, and on its channel in the drawer: `attention` (amber) while
 * something in it needs Jo, else `unread` (orange) while one of its rows has news he hasn't opened
 * here: a result, a card, a row back from Not yet, an Idle task's unread reply; null for neither.
 * Working, paused, queued, put off and repeating rows, ideas and his own to-dos, even overdue, light
 * nothing.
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
  return labelRuns(rows, (row) => dayLabel(timeOrZero(row.resolvedAt)))
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/**
 * Later's rows by the month each comes back or is due, soonest first, drawn as Resolved's day
 * labels are: "December", "January", "March 2027". The year shows only past the next two months,
 * where a month name alone could mean this year's.
 */
export function laterByMonth(rows: readonly TaskRow[], now: number): Array<{ label: string; rows: TaskRow[] }> {
  const today = new Date(now)
  const monthLabel = (time: number): string => {
    const date = new Date(time)
    const ahead = (date.getFullYear() - today.getFullYear()) * 12 + date.getMonth() - today.getMonth()
    const name = MONTHS[date.getMonth()] ?? ''
    return date.getFullYear() !== today.getFullYear() && ahead > 2 ? `${name} ${date.getFullYear().toString()}` : name
  }
  return labelRuns(rows, (row) => monthLabel(timeOrZero(row.laterAt) || now))
}

/** Rows in runs under the label each gets, in their order: a new label starts a new run. */
function labelRuns(rows: readonly TaskRow[], labelOf: (row: TaskRow) => string): Array<{ label: string; rows: TaskRow[] }> {
  const runs: Array<{ label: string; rows: TaskRow[] }> = []
  for (const row of rows) {
    const label = labelOf(row)
    const last = runs.at(-1)
    if (last?.label === label) last.rows.push(row)
    else runs.push({ label, rows: [row] })
  }
  return runs
}

/**
 * The rows that match a search, in every group, folded or not, each match kept in its own group:
 * title, line, chat, a to-do's note, steps (a checklist's items), Jo's comments and repeat, and a
 * card's summary. A group with no match goes.
 */
export function searchTasks(view: TasksView, query: string): TasksView {
  if (!searchText(query)) return view
  const repeat = (row: TaskRow) => (row.todo?.repeat ? `Repeats ${row.todo.repeat.when}` : '')
  const steps = (row: TaskRow) => row.todo?.item.steps.map((step) => step.text).join('\n')
  const comments = (row: TaskRow) => row.todo?.item.comments?.map((comment) => comment.text).join('\n')
  const matches = (row: TaskRow) => matchesSearch(query, [row.title, row.update, row.context, row.stateLabel, row.todo?.item.note, steps(row), comments(row), repeat(row), row.card?.item.summary])
  return {
    groups: view.groups.map((group) => ({ ...group, rows: group.rows.filter(matches) })).filter((group) => group.rows.length > 0),
    resolved: view.resolved.filter(matches),
  }
}

/**
 * Every task's row by to-do id, whatever its channel: what a chat that follows a task, and a task's
 * page, show of it. A started task's chat's open decision card (`cards`) is its question.
 */
export function taskRowsByTodoId(todos: readonly TodoItem[], chatStatus: TasksInput['chatStatus'], now: number, cards: readonly InboxItem[] = [], seen?: ReadonlySet<string>): Map<string, TaskRow> {
  const newest = new Map<string, OpenInboxItem>()
  for (const card of shownInboxCards(cards, now)) {
    const known = newest.get(card.threadId)
    if (card.kind === 'decision' && (!known || card.createdAtIso > known.createdAtIso)) newest.set(card.threadId, card)
  }
  return new Map(todos.map((todo) => {
    const card = todo.threadId && !todo.runHere && !todo.completedAtIso ? newest.get(todo.threadId) : undefined
    const question = card ? { title: normalizeActivityLabel(card.title) || 'Untitled card', at: card.createdAtIso, unread: false } : null
    return [todo.id, taskTodoRow(todo, chatStatus, now, question, seen)]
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

