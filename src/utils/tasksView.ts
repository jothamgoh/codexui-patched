import type { TodoItem } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID } from '../types/channels'
import type { InboxItem, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'
import {
  inboxAnswerSummary,
  inboxCardLine,
  inboxCardThumbnail,
  inboxDeliveryView,
  inboxRowKindLabel,
  isPressingInboxItem,
  orderedInboxOptions,
  type InboxOptionView,
} from './inboxCards'
import { isSuggestedTodo, matchesSearch, searchText, sortOpenTodos, todoDue, type TodoDue } from './inboxTasks'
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
import { compactNotificationText } from './notificationText'

/**
 * The Tasks screen, as Duet's: what needs Jo, what chats suggested, what his started tasks are
 * doing, what waits for review, his own to-dos, and what is resolved. Tasks are to-dos (his own,
 * or suggested by a chat, started as a chat or not) and the cards chats post. Kept free of Vue
 * so the tests can load it.
 */

export type TasksFilter = 'today' | 'all'

/** The groups, top to bottom. */
export type TaskGroupId = 'needs_you' | 'suggested' | 'working' | 'ready' | 'todo' | 'resolved'
export const TASK_GROUP_IDS: readonly TaskGroupId[] = ['needs_you', 'suggested', 'working', 'ready', 'todo', 'resolved']

export const TASK_GROUP_TITLES: Record<TaskGroupId, string> = {
  needs_you: 'Needs you',
  suggested: 'Suggested',
  working: 'Working',
  ready: 'Ready for review',
  todo: 'To do',
  resolved: 'Resolved',
}

/** A to-do on a row: its item, when it is due, and whether it was started as a chat. */
export type TaskTodo = { item: TodoItem; due: TodoDue | null; started: boolean }

/** A card on a row: a decision's options (recommended first) and the picture a review shows. */
export type TaskCard = { item: InboxItem; options: InboxOptionView[]; thumbnail: { src: string; label: string } | null }

export type TaskRow = {
  key: string
  title: string
  state: InboxState
  stateLabel: string
  /** One line of what happened last: a started task's step or reply, a card's recommendation. */
  update: string
  /** What the row belongs to, named before its update: the chat a card came from. */
  context: string
  /** When it happened, for the time on the right; '' for a to-do not started. */
  at: string
  unread: boolean
  todo?: TaskTodo
  card?: TaskCard
  /** A started task's chat whose last reply is unknown: the screen looks it up, as the bell does. */
  lookupThreadId?: string
  /** When it was resolved: ticked off, its chat marked done, or its card answered. */
  resolvedAt?: string
}

export type TaskGroup = { id: TaskGroupId; rows: TaskRow[] }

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
  /** A chat's title by id, for the chat a card came from; '' when unknown. */
  chatTitle: (threadId: string) => string
  scope: TaskScope
  filter: TasksFilter
  /** The time now, in ms. */
  now: number
}

export type TasksView = {
  groups: TaskGroup[]
  /** Rows Today leaves to All: to-dos due after today, and what was resolved before today. */
  hiddenToday: number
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

/** The row of one to-do: its own state, or once started its chat's. */
export function taskTodoRow(todo: TodoItem, chatStatus: TasksInput['chatStatus'], now: number): TaskRow {
  const title = normalizeActivityLabel(todo.text) || 'Untitled task'
  const completed = Boolean(todo.completedAtIso)
  const chat = !completed && todo.threadId ? chatStatus(todo.threadId, title) : null
  const state: InboxState = completed ? 'done' : chat?.state ?? 'todo'
  const suggested = !completed && !todo.threadId && isSuggestedTodo(todo)
  return {
    key: `todo:${todo.id}`,
    title,
    state,
    stateLabel: suggested ? 'Suggested' : INBOX_STATE_LABELS[state],
    update: chat?.update ?? '',
    context: '',
    at: completed ? todo.completedAtIso ?? '' : chat?.at ?? '',
    unread: chat?.unread ?? false,
    todo: { item: todo, due: completed ? null : todoDue(todo.dueAtIso, new Date(now)), started: Boolean(todo.threadId) },
    ...(chat?.lookupThreadId ? { lookupThreadId: chat.lookupThreadId } : {}),
    ...(completed ? { resolvedAt: todo.completedAtIso ?? '' } : chat?.state === 'done' ? { resolvedAt: chat.at } : {}),
  }
}

/** A task's state as a chat that follows it names it: "Working", "Ready for review", "Done". */
export function taskLiveState(row: Pick<TaskRow, 'state' | 'stateLabel'>): { label: string; tone: InboxTone } {
  return { label: row.stateLabel, tone: INBOX_STATE_TONES[row.state] }
}

/**
 * The Tasks screen's groups for a scope:
 * - Needs you: open decision cards, started tasks whose chat waits on Jo, and answers that could
 *   not reach their chat; urgent and high cards first, then newest first.
 * - Suggested: what chats suggested and Jo has not started, newest first.
 * - Working: started tasks whose chat is at work, newest first.
 * - Ready for review: started tasks whose chat finished (or failed), and review and FYI cards.
 * - To do: Jo's own to-dos not started, dated first and soonest due first.
 * - Resolved: ticked-off to-dos, started tasks whose chat is marked done, and answered cards.
 * Today leaves out to-dos due after today and what was resolved before today; All shows them.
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

  const needsYou: TaskRow[] = []
  const suggested: TaskRow[] = []
  const working: TaskRow[] = []
  const ready: TaskRow[] = []
  const todo: TaskRow[] = []
  const resolved: TaskRow[] = []
  for (const item of sortOpenTodos(scopedTodos.filter((entry) => !entry.completedAtIso))) {
    const row = taskTodoRow(item, input.chatStatus, now)
    if (!item.threadId) (isSuggestedTodo(item) ? suggested : todo).push(row)
    else if (row.state === 'needs_ok' || row.state === 'needs_answer') needsYou.push(row)
    else if (row.state === 'working') working.push(row)
    else if (row.state === 'done') resolved.push(row)
    else ready.push(row)
  }
  for (const item of scopedTodos) if (item.completedAtIso) resolved.push(taskTodoRow(item, input.chatStatus, now))

  const shown = shownInboxCards(scopedCards, now, input.answeringCardIds)
  const decisions = shown.filter((card) => card.kind === 'decision')
  const reviews = shown.filter((card) => card.kind !== 'decision')
  /** Urgent and high cards lead; the rest of the group runs newest first. */
  const withCards = (rows: TaskRow[], cards: OpenInboxItem[]): TaskRow[] => [
    ...cards.filter(isPressingInboxItem).map(openCardRow),
    ...[...rows, ...cards.filter((card) => !isPressingInboxItem(card)).map(openCardRow)].sort(newestFirst),
  ]
  for (const card of scopedCards) {
    if (card.status === 'resolved' && card.delivery.state !== 'failed' && !input.answeringCardIds?.has(card.id)) resolved.push(answeredRow(card))
  }

  const groups: Record<TaskGroupId, TaskRow[]> = {
    needs_you: [...withCards(needsYou, decisions), ...undeliveredInboxCards(scopedCards, input.answeringCardIds).map(undeliveredRow)],
    suggested: suggested.sort((left, right) => timeOrZero(right.todo?.item.createdAtIso) - timeOrZero(left.todo?.item.createdAtIso)),
    working: working.sort(newestFirst),
    ready: withCards(ready, reviews),
    todo,
    resolved: resolved.sort((left, right) => timeOrZero(right.resolvedAt) - timeOrZero(left.resolvedAt)),
  }

  let hiddenToday = 0
  if (input.filter === 'today') {
    const keep = (rows: TaskRow[], test: (row: TaskRow) => boolean): TaskRow[] => {
      const kept = rows.filter(test)
      hiddenToday += rows.length - kept.length
      return kept
    }
    groups.todo = keep(groups.todo, (row) => (row.todo?.due?.inDays ?? 0) <= 0)
    groups.resolved = keep(groups.resolved, (row) => localDay(timeOrZero(row.resolvedAt)) >= today)
  }

  return { groups: TASK_GROUP_IDS.map((id) => ({ id, rows: groups[id] })), hiddenToday }
}

/** The rows that match a search, group by group: title, line, chat, a to-do's note and a card's summary. */
export function searchTasks(groups: TaskGroup[], query: string): TaskGroup[] {
  if (!searchText(query)) return groups
  return groups.map((group) => ({
    ...group,
    rows: group.rows.filter((row) => matchesSearch(query, [row.title, row.update, row.context, row.stateLabel, row.todo?.item.note, row.card?.item.summary])),
  }))
}

/** Every task's row by to-do id, whatever its channel: what a chat that follows a task shows of it. */
export function taskRowsByTodoId(todos: readonly TodoItem[], chatStatus: TasksInput['chatStatus'], now: number): Map<string, TaskRow> {
  return new Map(todos.map((todo) => [todo.id, taskTodoRow(todo, chatStatus, now)]))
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
