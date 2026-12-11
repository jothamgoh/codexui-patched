import type { TodoItem } from '../api/chatTasks'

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

/** The first message of a chat started from a to-do: its text, then its note. */
export function todoChatMessage(todo: Pick<TodoItem, 'text' | 'note'>): string {
  const text = todo.text.trim()
  const note = (todo.note ?? '').trim()
  return note && note !== text ? `${text}\n\n${note}` : text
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
