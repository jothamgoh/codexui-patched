import type { LocationQuery, RouteLocationRaw } from 'vue-router'
import type { TodoItem } from '../api/chatTasks'
import type { Channel } from '../types/channels'
import { taskOfChat } from './inboxTasks'
import { queryWithoutActivityLink, type ActivityLink, type ChatsLanding } from './voiceLanding'

/**
 * Where the app's addresses lead, kept free of Vue so the tests can load it. The phone has three
 * tabs, as Duet does: Chat (a channel's conversation), Tasks and Chats (Jo's Mac mini chats). A
 * chat, a started task, the new-chat screen and the hubs open full screen, without the tab bar.
 */

export type PhoneTab = 'chat' | 'tasks' | 'chats'

/** The tab a route belongs to; null for the full-screen pages. */
export function phoneTabFor(routeName: unknown): PhoneTab | null {
  if (routeName === 'channel') return 'chat'
  if (routeName === 'tasks') return 'tasks'
  if (routeName === 'chats') return 'chats'
  return null
}

/** The card an old push link names: `/#/?activity=all&card=<id>`, from before cards moved to Tasks. */
export function legacyCardFromQuery(query: LocationQuery): string {
  return query.activity !== undefined && typeof query.card === 'string' ? query.card.trim() : ''
}

/**
 * Where `/#/` lands, keeping what its query asks for:
 * - an old card push (`?activity=all&card=<id>`) opens Tasks with that card's sheet;
 * - `?activity=todos`, a chat's link to the to-do list, opens Tasks;
 * - a voice command's new chat (`?voice=<code>`) opens the new-chat screen with it typed in;
 * - anything else opens the current channel's chat, where `?todo=<id>` opens a task page over it
 *   and `?activity=<section>` (old pushes, Telegram, voice) opens Chats on that section; a phone
 *   the link opens cold lands on Tasks instead (coldTaskLanding).
 */
export function landingRoute(query: LocationQuery, channelId: string): RouteLocationRaw {
  const card = legacyCardFromQuery(query)
  if (card) return { name: 'tasks', query: { card } }
  if (query.activity === 'todos') return { name: 'tasks', query: {} }
  if (typeof query.voice === 'string' && query.activity === undefined) return { name: 'new-chat', query }
  return { name: 'channel', params: { channelId }, query }
}

export type ActivityLinkLanding =
  | { kind: 'tasks'; route: RouteLocationRaw }
  | { kind: 'chats'; focus: ChatsLanding['focus']; route: RouteLocationRaw }

/**
 * Where an `?activity=` link lands, now that Chats lists what the bell did: a card's old push opens
 * the card's sheet in Tasks, the old to-do list opens Tasks, and every chats section opens Chats,
 * brought into view there: a phone's Chats tab, or on a wide screen the channel it was on, with the
 * chats beside it in the sidebar. Never an error: an unknown section is the top of Chats.
 */
export function activityLinkLanding(link: ActivityLink, query: LocationQuery, phone: boolean): ActivityLinkLanding {
  if (link.card) return { kind: 'tasks', route: { name: 'tasks', query: { card: link.card } } }
  if (link.focus === 'todos') return { kind: 'tasks', route: { name: 'tasks', query: {} } }
  return { kind: 'chats', focus: link.focus, route: phone ? { name: 'chats' } : { query: queryWithoutActivityLink(query) } }
}

/**
 * Where a phone opens a task it was sent to cold, the app's first screen being a link to it
 * (`/#/task/<id>`, or `/#/?todo=<id>` from a push or a message): Tasks, with the task asked for in
 * its query, so the task opens over the Tasks screen as it does from Tasks, and going back from it
 * goes to Tasks. Null for any other address, and on Tasks itself, which opens it already.
 */
export function coldTaskLanding(to: { name?: unknown; params?: Record<string, unknown>; query: LocationQuery }): RouteLocationRaw | null {
  if (to.name === 'tasks') return null
  const raw = to.name === 'task' ? to.params?.todoId : to.query.todo
  const todoId = typeof raw === 'string' ? raw.trim() : ''
  return todoId ? { name: 'tasks', query: { todo: todoId } } : null
}

/** The channel whose chat this is, if any. */
export function channelForThread(threadId: string, channels: readonly Channel[]): Channel | null {
  return threadId ? channels.find((channel) => channel.threadId === threadId) ?? null : null
}

/** A chat opens where it lives: a channel's chat in the Chat tab, any other chat full screen. */
export function chatRoute(threadId: string, channels: readonly Channel[]): RouteLocationRaw {
  const channel = channelForThread(threadId, channels)
  return channel ? { name: 'channel', params: { channelId: channel.id } } : { name: 'thread', params: { threadId } }
}

/** A started task opens as its conversation; one not started, as its page over the current view. */
export function taskRoute(todoId: string): RouteLocationRaw {
  return { name: 'task', params: { todoId } }
}

/**
 * Where a link to a chat lands when the chat is a started task's own (taskOfChat): that task, whose
 * page holds its conversation. Null for any other chat, a chat that works on a task among its other
 * work (runHere) included, which opens as itself.
 */
export function taskLandingForChat(threadId: string, todos: readonly Pick<TodoItem, 'id' | 'threadId' | 'runHere'>[]): RouteLocationRaw | null {
  const task = taskOfChat(threadId, todos)
  return task ? taskRoute(task.id) : null
}

/**
 * What the back button of a full-screen page does: go back in the app's own history when there is
 * one (vue-router records the page before in `history.state.back`), else open the Chats tab, where
 * every chat is.
 */
export function backAction(historyState: unknown): 'history' | 'chats' {
  const back = historyState && typeof historyState === 'object' ? (historyState as { back?: unknown }).back : null
  return typeof back === 'string' && back !== '' ? 'history' : 'chats'
}

/** The screens Tasks can open beside, on a wide screen, as Duet's panel opens beside a chat: a channel's chat, a chat, a new chat. */
const TASKS_PANEL_ROUTES = new Set(['channel', 'thread', 'new-chat'])

/** Whether the Tasks panel (and its toggle) has a place on this screen; the Tasks page and a task list the tasks themselves. */
export function tasksPanelFits(routeName: unknown, phone: boolean): boolean {
  return !phone && typeof routeName === 'string' && TASKS_PANEL_ROUTES.has(routeName)
}

/**
 * The narrowest window the desktop Tasks page shows its list beside a task in: below about 1,100 px,
 * list plus detail is cramped, so the list fills the page and a picked task opens full width.
 */
export const TASKS_SPLIT_MIN_WIDTH = 1100

/**
 * On a wide screen the Tasks page lists its tasks in a column, beside the task it opens; on a
 * narrow one (`narrow`, below TASKS_SPLIT_MIN_WIDTH) there is no column: the list fills the page
 * (tasksListFillsPage) and a task opens full width, with a back arrow to the list.
 */
export function tasksColumnShows(routeName: unknown, phone: boolean, narrow = false): boolean {
  return !phone && !narrow && (routeName === 'tasks' || routeName === 'task')
}

/** A narrow desktop's Tasks page: the list alone, full width, as a phone's Tasks tab shows it. */
export function tasksListFillsPage(routeName: unknown, phone: boolean, narrow: boolean): boolean {
  return routeName === 'tasks' && (phone || narrow)
}

/**
 * Where a task opens. A phone opens a started task as its conversation (the task route) and any
 * other, or one a chat works on among its other work (runHere), as its page over the screen it came
 * from (`sheet`). A wide screen opens every task on the Tasks page, beside its list (the task route).
 */
export function taskOpensAs(todo: { threadId: string | null; runHere?: true } | null, phone: boolean): 'route' | 'sheet' {
  if (!phone) return 'route'
  return todo?.threadId && !todo.runHere ? 'route' : 'sheet'
}

