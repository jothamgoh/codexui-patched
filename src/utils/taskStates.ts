import type { TodoItem } from '../api/chatTasks'
import type { InboxItem } from '../types/inbox'
import { isSuggestedTodo } from './inboxTasks'
import { formatDayTime, formatWhen } from './relativeTime'

/**
 * Every task, and every card on the Tasks list, is in exactly one of these states, worked out here
 * from what is stored about it and what its chat is doing now, never stored itself (stored states
 * drift). The app's rows, pages and dots, and the words chats read (todo_update list, the channels
 * tool, the morning brief, [Task] notes) all come from this one file. Kept free of Vue and of the
 * server so both load it.
 *
 * Who moves a task into each state: Jo (adds, starts, ticks, puts off, answers), its chat (works,
 * asks, finishes), a chat that adds, queues or follows tasks, the scheduler (repeats, Not yet times)
 * and the server (errors, usage limits).
 *
 * - todo: Jo's own to-do: one he added, one a chat added that only he can do, or an idea he kept.
 * - suggested: a chat's idea, for Jo to start or dismiss.
 * - queued: a chat queued it and starts it itself.
 * - working: its chat is at work (for a task worked on here, the chat that works on it).
 * - paused: its Claude chat stopped at a usage limit, and goes on once usage is back.
 * - needs_input: its chat waits for Jo's OK or answer, or asked with a decision card.
 * - failed: its chat's reply ended in an error, an answer couldn't reach its chat, or a repeat's run
 *   couldn't start.
 * - ready: its chat finished with something for Jo to look at, until he clears it.
 * - idle: started, its chat at rest with nothing new for Jo.
 * - not_yet: Jo put it off until a time; it comes back by itself then, as it was.
 * - repeating: it repeats, between runs.
 * - done: over: ticked, finished with nothing to see, approved, or an idea dismissed.
 * - note: a card that needs no reply (an FYI).
 *
 * "Not started" is three states, by whose move it is: todo (Jo does it), suggested (Jo starts or
 * dismisses it) and queued (Claude starts it).
 */
export const TASK_STATES = ['todo', 'suggested', 'queued', 'working', 'paused', 'needs_input', 'failed', 'ready', 'idle', 'not_yet', 'repeating', 'done', 'note'] as const
export type TaskState = (typeof TASK_STATES)[number]

/** Each state's colour, as Duet's: blue while working, green when ready, amber when it needs Jo, red when it failed. */
export type TaskTone = 'working' | 'ready' | 'attention' | 'danger' | 'quiet'

/**
 * The mark that leads a row: a square tick box, a lightbulb, an hourglass, a turning dashed ring,
 * a dotted ring with two bars, a ring half filled, a ring with "!", a ring with a faint gap, a
 * dotted ring, a clock, the repeat mark, a check circle, a plain ring.
 */
export type TaskGlyph = 'box' | 'bulb' | 'hourglass' | 'ring' | 'paused' | 'half' | 'alert' | 'gap' | 'dotted' | 'clock' | 'repeat' | 'check' | 'circle'

/**
 * The Tasks list's groups, top to bottom: what waits on Jo first (Needs input, then Ready for
 * review, then his own To do), then what Claude is on (In progress), then ideas (Suggested); then,
 * folded, what can wait (Later), what repeats (Repeating) and what is over (Resolved). Nothing below
 * To do waits on him, and ideas are optional.
 */
export const TASK_GROUPS = ['needs_input', 'ready', 'todo', 'in_progress', 'suggested', 'later', 'repeating', 'resolved'] as const
export type TaskGroupId = (typeof TASK_GROUPS)[number]

/** Each group's header on the list, before its count: "Needs input · 1". */
export const TASK_GROUP_LABELS: Readonly<Record<TaskGroupId, string>> = {
  needs_input: 'Needs input',
  ready: 'Ready for review',
  todo: 'To do',
  in_progress: 'In progress',
  suggested: 'Suggested',
  later: 'Later',
  repeating: 'Repeating',
  resolved: 'Resolved',
}

type StateFacts = {
  /** The word a row says before its line; '' where its glyph says it (To do, Suggested, Repeating). */
  label: string
  /** The words chats read, in lower case, as todo_update list and the morning brief give them. */
  words: string
  tone: TaskTone
  glyph: TaskGlyph
  /** Its group; To do moves to Later when its date is far off (taskGroup). */
  group: TaskGroupId
}

const STATE_FACTS: Readonly<Record<TaskState, StateFacts>> = {
  todo: { label: '', words: 'to do', tone: 'quiet', glyph: 'box', group: 'todo' },
  suggested: { label: '', words: 'suggested', tone: 'quiet', glyph: 'bulb', group: 'suggested' },
  queued: { label: 'Queued', words: 'queued', tone: 'quiet', glyph: 'hourglass', group: 'in_progress' },
  working: { label: 'Working', words: 'working', tone: 'working', glyph: 'ring', group: 'in_progress' },
  paused: { label: 'Paused', words: 'paused', tone: 'quiet', glyph: 'paused', group: 'in_progress' },
  needs_input: { label: 'Needs input', words: 'needs input', tone: 'attention', glyph: 'half', group: 'needs_input' },
  failed: { label: 'Failed', words: 'failed', tone: 'danger', glyph: 'alert', group: 'needs_input' },
  ready: { label: 'Ready for review', words: 'ready for review', tone: 'ready', glyph: 'gap', group: 'ready' },
  idle: { label: 'Idle', words: 'idle', tone: 'quiet', glyph: 'dotted', group: 'in_progress' },
  not_yet: { label: 'Not yet', words: 'not yet', tone: 'quiet', glyph: 'clock', group: 'later' },
  repeating: { label: '', words: 'repeating', tone: 'quiet', glyph: 'repeat', group: 'repeating' },
  done: { label: 'Done', words: 'done', tone: 'quiet', glyph: 'check', group: 'resolved' },
  note: { label: 'No reply needed', words: 'no reply needed', tone: 'quiet', glyph: 'circle', group: 'ready' },
}

export const TASK_STATE_LABELS: Readonly<Record<TaskState, string>> = mapStates((facts) => facts.label)
/** Every state's name, as a task page's header says it, those a row leaves to its glyph included: "To do", "Suggested", "Repeating". */
export const TASK_STATE_NAMES: Readonly<Record<TaskState, string>> = { ...mapStates((facts) => facts.label), todo: 'To do', suggested: 'Suggested', repeating: 'Repeating' }
export const TASK_STATE_WORDS: Readonly<Record<TaskState, string>> = mapStates((facts) => facts.words)
export const TASK_STATE_TONES: Readonly<Record<TaskState, TaskTone>> = mapStates((facts) => facts.tone)
export const TASK_STATE_GLYPHS: Readonly<Record<TaskState, TaskGlyph>> = mapStates((facts) => facts.glyph)

function mapStates<T>(pick: (facts: StateFacts) => T): Record<TaskState, T> {
  return Object.fromEntries(TASK_STATES.map((state) => [state, pick(STATE_FACTS[state])])) as Record<TaskState, T>
}

/**
 * What each state means, for a chat reading the words (todo_update list): a model reads a bare
 * "idle" as not started, so the list says it once.
 */
export const TASK_STATE_MEANINGS: Readonly<Record<TaskState, string>> = {
  todo: "the user's own to-do",
  suggested: 'an idea for the user to start or dismiss',
  queued: 'a chat starts it itself once it can',
  working: 'its chat is at work on it',
  paused: 'its chat stopped at a usage limit and goes on once usage is back',
  needs_input: "its chat waits for the user's answer or OK",
  failed: 'it stopped with an error',
  ready: "its chat finished; the result waits for the user's review",
  idle: 'started; its chat finished a reply with nothing new for the user',
  not_yet: 'the user put it off until the time given; it comes back by itself then',
  repeating: 'it repeats, between runs',
  done: 'over',
  note: 'a note, no reply needed',
}

/**
 * The order rows run in, top to bottom: within a group, by this first. Failed comes after the
 * questions, Notes after the results, and In progress runs Working, Paused, Queued, then Idle.
 */
export const TASK_STATE_ORDER: readonly TaskState[] = ['needs_input', 'failed', 'ready', 'note', 'todo', 'working', 'paused', 'queued', 'idle', 'suggested', 'not_yet', 'repeating', 'done']

/** Jo's own to-dos due further out than this many days, added before today, wait in Later. */
export const DUE_SOON_DAYS = 7

/** How long a started task whose chat nobody has heard from yet reads as "Working · Just started". */
export const JUST_STARTED_MS = 2 * 60 * 1000

/**
 * What a started task's chat is doing now, as the app (chatStatusReader) or the server
 * (taskFollower) tells it: waiting on Jo's OK or answer, at work, stopped at a usage limit, its last
 * reply failed, at rest, or not known yet (the chat list hasn't caught up). For a task worked on
 * here, it is the chat that works on it, which may be doing other work too.
 */
export type TaskChatPhase = 'asking' | 'working' | 'paused' | 'failed' | 'resting' | 'unknown'

/** What taskState reads of a to-do. */
export type TaskStateTodo = Pick<TodoItem, 'completedAtIso' | 'threadId' | 'suggestedByThreadId' | 'updatedAtIso' | 'updates'>
  & Partial<Pick<TodoItem, 'queued' | 'runHere' | 'readyAtIso' | 'userDoes' | 'headline'>>
  & { snoozedUntilIso?: string | null }

/** What else taskState reads: the task's open question, its repeat, and the time now in ms. */
export type TaskStateContext = {
  /** Its own chat posted a decision card that is still open: the task's question, folded into its row. */
  question?: boolean
  /** It repeats, with a run to come: `failed` when its last run failed or couldn't start. */
  repeat?: { failed: boolean } | null
  now: number
}

/** The states that wait on Jo, which Not yet can put off: never Working, Paused, Queued or Repeating. */
const PUT_OFF_STATES: ReadonlySet<TaskState> = new Set(['todo', 'suggested', 'needs_input', 'failed', 'ready', 'idle', 'note'])

/** Whether a task or card in this state can be put off with Not yet: it waits on Jo. */
export function canPutOff(state: TaskState): boolean {
  return PUT_OFF_STATES.has(state)
}

/** When a put-off task or card comes back, in ms; null when it isn't put off, or its time has come. */
export function putOffUntil(snoozedUntilIso: string | null | undefined, now: number): number | null {
  const until = Date.parse(snoozedUntilIso ?? '')
  return Number.isFinite(until) && until > now ? until : null
}

/** A task whose chat nobody has heard from yet, started a moment ago without a word of its own. */
function justStarted(todo: TaskStateTodo, now: number): boolean {
  return !todo.headline && todo.updates.length === 0 && now - (Date.parse(todo.updatedAtIso) || 0) < JUST_STARTED_MS
}

/**
 * The state of an open task as its chat and its question make it, leaving its repeat and Not yet
 * aside: queued, Jo's own, an idea; then by its chat: an OK or a question, at work, an open decision
 * card, paused, failed; then a result waiting for review, a chat just started, and otherwise Idle.
 *
 * A task worked on here follows the chat that works on it the same way, so a project worked on in a
 * chat for days says Idle while nothing runs, with two differences, since that chat does other work
 * too: a result it finished waits as Ready for review whatever the chat does next, and the chat's
 * decision cards are not this task's question.
 */
export function liveTaskState(todo: TaskStateTodo, chat: TaskChatPhase | null, context: TaskStateContext): TaskState {
  if (todo.queued) return 'queued'
  if (!todo.threadId) return isSuggestedTodo(todo) ? 'suggested' : 'todo'
  if (todo.runHere && todo.readyAtIso) return 'ready'
  if (chat === 'asking') return 'needs_input'
  if (chat === 'working') return 'working'
  if (context.question && !todo.runHere) return 'needs_input'
  if (chat === 'paused') return 'paused'
  if (chat === 'failed') return 'failed'
  if (todo.readyAtIso) return 'ready'
  if ((chat === 'unknown' || chat === null) && justStarted(todo, context.now)) return 'working'
  return 'idle'
}

/**
 * A task's one state, in this order: Done, or Repeating while it rests between runs (Failed when
 * its last run failed); then Not yet, while Jo has put it off and it waits on him; then its live
 * state (liveTaskState). `chat` is what its chat is doing: its own, or the one it is worked on in.
 */
export function taskState(todo: TaskStateTodo, chat: TaskChatPhase | null, context: TaskStateContext): TaskState {
  const live = todo.completedAtIso ? 'done' : liveTaskState(todo, chat, context)
  const state = repeatingState(live, context.repeat ?? null)
  if (state === live && live !== 'done' && putOffUntil(todo.snoozedUntilIso, context.now) !== null && canPutOff(live)) return 'not_yet'
  return state
}

/**
 * A task that repeats, between runs: Repeating (Failed when its last run failed) while it is done,
 * not started or Idle; a run at work, waiting on Jo or with a result for review keeps its own state.
 * Without a repeat, the state as it is. The server applies it to a state its follower worked out.
 */
export function repeatingState(state: TaskState, repeat: { failed: boolean } | null): TaskState {
  if (!repeat || !(state === 'done' || state === 'todo' || state === 'suggested' || state === 'idle')) return state
  return repeat.failed ? 'failed' : 'repeating'
}

/** What the words of these states mean, by the words, for a chat reading them once (TASK_STATE_MEANINGS). */
export function chatStateLegend(states: Iterable<TaskState>): Record<string, string> {
  return Object.fromEntries([...new Set(states)].map((state) => [TASK_STATE_WORDS[state], TASK_STATE_MEANINGS[state]]))
}

/**
 * A card's state on the list: a decision is Needs input, a review Ready for review, an FYI a Note,
 * each Not yet while snoozed; an answer that couldn't reach its chat is Failed; an answered or
 * closed card is Done.
 */
export function cardState(card: Pick<InboxItem, 'kind' | 'status'> & { snoozedUntilIso?: string; delivery?: { state: string } }, now: number): TaskState {
  if (card.status === 'closed') return 'done'
  if (card.status === 'resolved') return card.delivery?.state === 'failed' ? 'failed' : 'done'
  if (putOffUntil(card.snoozedUntilIso, now) !== null) return 'not_yet'
  return card.kind === 'decision' ? 'needs_input' : card.kind === 'review' ? 'ready' : 'note'
}

/**
 * The group a row goes in by its state. Jo's own to-do due more than DUE_SOON_DAYS out waits in
 * Later, unless it was added today (`addedToday`), so what was just added shows; a checklist is due
 * when its next item is (effectiveDueAtIso), so it comes up by itself as that nears.
 */
export function taskGroup(state: TaskState, date: { dueInDays?: number | null; addedToday?: boolean } = {}): TaskGroupId {
  if (state === 'todo' && (date.dueInDays ?? 0) > DUE_SOON_DAYS && !date.addedToday) return 'later'
  return STATE_FACTS[state].group
}

/** The states whose rows need Jo now: the Tasks tab's and a channel's amber dot. */
export function needsYou(state: TaskState): boolean {
  return state === 'needs_input' || state === 'failed'
}

/**
 * A state as a chat reads it: its lower-case words, and for a task put off, when it comes back on
 * the home clock: "not yet, back Mon 21 Dec, 9:00 AM".
 */
export function chatStateWords(state: TaskState, options: { snoozedUntilIso?: string | null; timeZone?: string } = {}): string {
  const back = state === 'not_yet' && options.snoozedUntilIso ? formatDayTime(options.snoozedUntilIso, { timeZone: options.timeZone }) : ''
  return back ? `${TASK_STATE_WORDS.not_yet}, back ${back}` : TASK_STATE_WORDS[state]
}

/**
 * When a put-off task or card comes back, as its row and its ⋯ say it: "Back today 6:00 PM", "Back
 * tomorrow 9:00 AM", "Back Sat 9:00 AM", "Back Mon 21 Dec, 9:00 AM".
 */
export function notYetBackLine(snoozedUntilIso: string, now: number, timeZone?: string): string {
  const when = formatWhen(snoozedUntilIso, now, { timeZone, sayToday: true })
  return when ? `Back ${when}` : ''
}
