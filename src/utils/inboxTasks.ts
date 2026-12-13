import type { TodoItem, TodoLink, TodoResource } from '../api/chatTasks'
import { chatPageHref } from './taskLinks'

/**
 * The rules behind the inbox's task features, kept free of Vue so the tests can load them:
 * when a chat counts as done, how long a finished chat waits for review, and how to-dos
 * are dated and ordered.
 */

/** A finished chat Jo has not marked done stays under "Ready for review" this long; then it is Earlier. */
export const REVIEW_WINDOW_MS = 48 * 60 * 60 * 1000

/** Whole seconds: Claude chats keep their activity times to the second. */
function wholeSeconds(iso: string | undefined): number {
  const time = Date.parse(iso ?? '')
  return Number.isFinite(time) ? Math.floor(time / 1000) : Number.NaN
}

/** Marked done, with no activity since. Activity newer than `doneAt` makes the chat live again. */
export function isMarkedDone(doneAtIso: string | undefined, activityAtIso: string): boolean {
  const doneAt = wholeSeconds(doneAtIso)
  if (!Number.isFinite(doneAt)) return false
  const activityAt = wholeSeconds(activityAtIso)
  return !Number.isFinite(activityAt) || activityAt <= doneAt
}

/** Where a finished chat belongs: done, waiting for review, or older than the review window. */
export type FinishedChatState = 'done' | 'ready' | 'finished'

export function finishedChatState(input: { unread: boolean; activityAt: string; doneAt?: string; now: number }): FinishedChatState {
  if (isMarkedDone(input.doneAt, input.activityAt)) return 'done'
  if (input.unread) return 'ready'
  const activityAt = Date.parse(input.activityAt)
  return Number.isFinite(activityAt) && input.now - activityAt <= REVIEW_WINDOW_MS ? 'ready' : 'finished'
}

// --- Due dates -----------------------------------------------------------------

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 24 * 60 * 60 * 1000

/** The local calendar day as a whole number, so two dates compare by day whatever their time. */
function localDay(date: Date): number {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS)
}

/** The date a to-do is due, as the row shows it: "Today", "Tomorrow", "Sun 13 Dec", or "Overdue". */
export type TodoDue = {
  label: string
  overdue: boolean
  /** Days from today: negative when overdue. */
  inDays: number
}

export function todoDue(dueAtIso: string | null | undefined, now: Date): TodoDue | null {
  const time = Date.parse(dueAtIso ?? '')
  if (!Number.isFinite(time)) return null
  const due = new Date(time)
  const inDays = localDay(due) - localDay(now)
  if (inDays < 0) return { label: 'Overdue', overdue: true, inDays }
  if (inDays === 0) return { label: 'Today', overdue: false, inDays }
  if (inDays === 1) return { label: 'Tomorrow', overdue: false, inDays }
  return { label: dueDateLabel(due, now), overdue: false, inDays }
}

/** "Sun 13 Dec", with the year when it is not this year's. */
export function dueDateLabel(due: Date, now: Date): string {
  const label = `${DAY_NAMES[due.getDay()]} ${due.getDate().toString()} ${MONTH_NAMES[due.getMonth()]}`
  return due.getFullYear() === now.getFullYear() ? label : `${label} ${due.getFullYear().toString()}`
}

/** The quick dates offered when adding or editing a to-do; "Pick a date" uses the date field. */
export type DueChoice = 'today' | 'tomorrow' | 'weekend' | 'none'

/** A day at local noon, which stays on the same date in any nearby time zone. */
function localNoon(year: number, month: number, day: number): string {
  return new Date(year, month, day, 12, 0, 0, 0).toISOString()
}

/** The Saturday this chip means: this week's, or next week's from Saturday on. */
function weekendDay(now: Date): Date {
  const daysToSaturday = (6 - now.getDay() + 7) % 7
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + (daysToSaturday === 0 ? 7 : daysToSaturday))
}

/** "This weekend" on a weekday; from Saturday on, the chip means the weekend after. */
export function weekendChoiceLabel(now: Date): string {
  return now.getDay() === 6 || now.getDay() === 0 ? 'Next weekend' : 'This weekend'
}

export function dueFromChoice(choice: DueChoice, now: Date): string | null {
  if (choice === 'none') return null
  const day = choice === 'today' ? now
    : choice === 'tomorrow' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      : weekendDay(now)
  return localNoon(day.getFullYear(), day.getMonth(), day.getDate())
}

/** A `<input type="date">` value ("2026-12-13") as a due time, or null when it is not a date. */
export function dueFromDateInput(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value.trim())
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  const date = new Date(year, month, day)
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null
  return localNoon(year, month, day)
}

/** The date field's value for a due time: its local date as "YYYY-MM-DD", or ''. */
export function dateInputValue(dueAtIso: string | null | undefined): string {
  const time = Date.parse(dueAtIso ?? '')
  if (!Number.isFinite(time)) return ''
  const date = new Date(time)
  const pad = (value: number) => value.toString().padStart(2, '0')
  return `${date.getFullYear().toString()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Which quick date a due time matches, so its chip shows as chosen; 'picked' for any other date. */
export function dueChoiceFor(dueAtIso: string | null | undefined, now: Date): DueChoice | 'picked' {
  if (!dueAtIso) return 'none'
  const time = Date.parse(dueAtIso)
  if (!Number.isFinite(time)) return 'none'
  const day = localDay(new Date(time))
  for (const choice of ['today', 'tomorrow', 'weekend'] as const) {
    if (localDay(new Date(dueFromChoice(choice, now)!)) === day) return choice
  }
  return 'picked'
}

// --- To-dos ----------------------------------------------------------------------

function timeOrZero(iso: string | null | undefined): number {
  const time = Date.parse(iso ?? '')
  return Number.isFinite(time) ? time : 0
}

/**
 * The To do group's order: dated to-dos first, soonest due first (so overdue ones lead),
 * then undated ones; newest first within each.
 */
export function sortOpenTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort((left, right) => {
    const leftDue = Date.parse(left.dueAtIso ?? '')
    const rightDue = Date.parse(right.dueAtIso ?? '')
    const leftDated = Number.isFinite(leftDue)
    const rightDated = Number.isFinite(rightDue)
    if (leftDated !== rightDated) return leftDated ? -1 : 1
    if (leftDated && rightDated && leftDue !== rightDue) return leftDue - rightDue
    return timeOrZero(right.createdAtIso) - timeOrZero(left.createdAtIso)
  })
}

/**
 * A to-do with a brief from the chat that suggested or started it, rather than one Jo jotted down
 * or a chat wrote down as his own (userDoes). Once started, its chat runs it to the end: the chat
 * finishes it when the work is complete, approving a review that chat posts marks it done, and Jo
 * writing into the chat after it is done opens it again. Jo's own to-dos are ticked off by him, or
 * by a chat he asks.
 */
export function isSuggestedTodo(todo: Pick<TodoItem, 'suggestedByThreadId'> & Partial<Pick<TodoItem, 'userDoes'>>): boolean {
  return Boolean(todo.suggestedByThreadId) && !todo.userDoes
}

/**
 * The task whose own chat this is: the chat it was started as, whether it is working, waiting for
 * review or done. A chat that took a task on itself among its other work (runHere) is no task's
 * own chat. Null for every other chat.
 */
export function taskOfChat<T extends Pick<TodoItem, 'threadId' | 'runHere'>>(threadId: string, todos: readonly T[]): T | null {
  return threadId ? todos.find((todo) => todo.threadId === threadId && !todo.runHere) ?? null : null
}

/** Every task's own chat (taskOfChat), whatever its task's state. */
export function taskChatIds(todos: readonly Pick<TodoItem, 'threadId' | 'runHere'>[]): Set<string> {
  return new Set(todos.flatMap((todo) => todo.threadId && !todo.runHere ? [todo.threadId] : []))
}

/** A chat's name in a brief: its title, cut short when a chat never got a short one. */
const BRIEF_CHAT_NAME_LENGTH = 60

/** How a link reads in a message: a chat as an in-app link, anything else as itself. */
function linkMarkdown(link: TodoLink, label: string): string {
  const short = label.length > BRIEF_CHAT_NAME_LENGTH ? `${label.slice(0, BRIEF_CHAT_NAME_LENGTH - 1).trimEnd()}…` : label
  const name = short.replace(/([\\[\]])/gu, '\\$1')
  return link.kind === 'chat' ? `[${name || 'chat'}](${chatPageHref(link.target)})` : link.target
}

type TodoBrief = Pick<TodoItem, 'text' | 'note'> & Partial<Pick<TodoItem, 'suggestedByThreadId' | 'steps' | 'updates' | 'resources' | 'instructions'>>

/**
 * A task's brief in its two parts. `shown` is what the user reads on the task's page, and may edit
 * before starting it from there: its text, note, steps, decisions and updates, and resources.
 * `told` is for its chat only: the instructions the chat that wrote the task left, then how a chat
 * runs a task to the end. A task started as a chat of its own is work Claude does for the user,
 * whoever wrote it down, so every brief ends with how its chat finishes it.
 */
export type TodoBriefParts = { shown: string; told: string }

/**
 * The first message of a chat started from a to-do: its whole brief, the user's part and then its
 * chat's, so the chat picks up where the suggestion left off. A plain to-do is its text, then its
 * note, then how its chat runs it. `chatTitle` names the chats the brief links to.
 */
export function todoChatMessage(todo: TodoBrief, chatTitle: (threadId: string) => string = () => ''): string {
  const { shown, told } = todoBriefParts(todo, chatTitle)
  return told ? `${shown}\n\n${told}` : shown
}

/** A task's brief, as the user reads it and as only its chat is told it (TodoBriefParts). */
export function todoBriefParts(todo: TodoBrief, chatTitle: (threadId: string) => string = () => ''): TodoBriefParts {
  const text = todo.text.trim()
  const note = (todo.note ?? '').trim()
  const parts = [note && note !== text ? `${text}\n\n${note}` : text]
  const steps = todo.steps ?? []
  const updates = todo.updates ?? []
  const resources = todoResources(todo)
  if (steps.length > 0) parts.push(['Suggested steps:', ...steps.map((step, index) => `${(index + 1).toString()}. ${step.text}`)].join('\n'))
  if (updates.length > 0) {
    parts.push(['Decisions and updates so far:', ...updates.map((update) => {
      const source = update.source ? ` · ${update.source}` : ''
      const link = update.link ? ` (${linkMarkdown(update.link, update.link.kind === 'chat' ? chatTitle(update.link.target) : '')})` : ''
      return `- ${update.text}${source}${link}`
    })].join('\n'))
  }
  if (resources.length > 0) {
    parts.push(['Resources:', ...resources.map((resource) => {
      const label = resource.label ?? (resource.link.kind === 'chat' ? chatTitle(resource.link.target) : '')
      if (resource.link.kind === 'chat') return `- ${linkMarkdown(resource.link, label)}${resource.detail ? ` (${resource.detail})` : ''}`
      return `- ${label ? `${label}: ` : ''}${resource.link.target}`
    })].join('\n'))
  }
  const instructions = (todo.instructions ?? '').trim()
  const told = [instructions ? `Instructions:\n${instructions}` : '', TASK_BRIEF_LIFECYCLE].filter(Boolean)
  return { shown: parts.join('\n\n'), told: told.join('\n\n') }
}

/**
 * How a chat started as a task runs it to the end: the brief's last lines. Its replies give the
 * result itself: models echo what they are told about the list, so this says how to finish, not
 * what the user's list then shows.
 */
export const TASK_BRIEF_LIFECYCLE = [
  "This task is the user's, and you run it. Each time where it stands changes, set its headline with todo_update update: one line in their words on what you're doing, what you need from them, or what's ready.",
  'Tick its steps with update as each starts and ends, a done one with a short result, and add decisions and updates as you go; your own steps, checks and follow-ups go there, not in new tasks.',
  "When the work is done, finish with todo_update complete (your own task needs no todoId) and a headline saying what's ready; a chore with nothing for them to see completes with review: false.",
  "If they must sign off on something that can't be undone, such as a draft to send or a purchase, also post a review card with inbox_post: approving it marks the task done.",
  "Reply with the result itself, as you would to someone reading on a phone: lead with it, give the real numbers and dates, and say what you didn't do and any step left for them, such as sending a draft.",
  'Never describe the Tasks list, the task\'s state (Working, Ready for review, Done) or clearing it.',
].join(' ')

/** What a task page lists under Resources: the chat that suggested it first, then its own, each link once. */
export function todoResources(todo: Partial<Pick<TodoItem, 'suggestedByThreadId' | 'resources'>>): TodoResource[] {
  const own = todo.resources ?? []
  const suggestedBy = todo.suggestedByThreadId
  if (!suggestedBy || own.some((resource) => resource.link.kind === 'chat' && resource.link.target === suggestedBy)) return own
  return [{ label: null, detail: null, link: { kind: 'chat', target: suggestedBy } }, ...own]
}

function clockTime(date: Date): string {
  const hours = date.getHours()
  return `${(hours % 12 || 12).toString()}:${date.getMinutes().toString().padStart(2, '0')} ${hours < 12 ? 'am' : 'pm'}`
}

/**
 * When something on a task page happened, as a phrase that follows "Noticed" or "Added":
 * "8:24 am" today, "yesterday, 8:24 am", "Tue, 8:24 am" this week, else "8 Dec" (with
 * the year when it is not this year's). '' for no time.
 */
export function taskTimeLabel(iso: string | null | undefined, now: Date): string {
  const time = Date.parse(iso ?? '')
  if (!Number.isFinite(time)) return ''
  const date = new Date(time)
  const days = localDay(now) - localDay(date)
  if (days <= 0) return clockTime(date)
  if (days === 1) return `yesterday, ${clockTime(date)}`
  if (days < 7) return `${DAY_NAMES[date.getDay()]}, ${clockTime(date)}`
  const day = `${date.getDate().toString()} ${MONTH_NAMES[date.getMonth()]}`
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear().toString()}`
}

/** A chat as Resources names it under its title: "Claude Code, 11 Dec" or "Codex, 11 Dec". */
export function chatResourceDetail(threadId: string, createdAtIso: string | null | undefined, now: Date): string {
  const agent = threadId.startsWith('claude-') ? 'Claude Code' : 'Codex'
  const time = Date.parse(createdAtIso ?? '')
  if (!Number.isFinite(time)) return agent
  const date = new Date(time)
  const day = `${date.getDate().toString()} ${MONTH_NAMES[date.getMonth()]}`
  return `${agent}, ${date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear().toString()}`}`
}

/** The small glyph a link to a to-do carries in a reply: open, started as a chat, or done. */
export type TodoLinkState = 'open' | 'started' | 'done' | 'missing'

export function todoLinkState(todo: Pick<TodoItem, 'threadId' | 'completedAtIso'> | null | undefined): TodoLinkState {
  if (!todo) return 'missing'
  if (todo.completedAtIso) return 'done'
  return todo.threadId ? 'started' : 'open'
}

/** The ids that are new in `next`: to-dos a chat or another device added while the list was showing. */
export function arrivedTodoIds(previous: TodoItem[], next: TodoItem[]): string[] {
  const known = new Set(previous.map((todo) => todo.id))
  return next.filter((todo) => !known.has(todo.id)).map((todo) => todo.id)
}

// --- Search ----------------------------------------------------------------------

/** Lower case, without accents, single spaces: so "Café  Plan" finds "cafe plan". */
export function searchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase().replace(/\s+/gu, ' ').trim()
}

/** Every word of the query appears somewhere in the fields. An empty query matches everything. */
export function matchesSearch(query: string, fields: Array<string | null | undefined>): boolean {
  const words = searchText(query).split(' ').filter(Boolean)
  if (words.length === 0) return true
  const haystack = searchText(fields.filter(Boolean).join(' \n '))
  return words.every((word) => haystack.includes(word))
}
