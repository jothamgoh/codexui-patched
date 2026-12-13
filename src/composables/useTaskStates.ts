import { computed, inject, provide, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import type { UiServerRequest, UiThread } from '../types/codex'
import { chatStatusReader, selectNotificationActivity, type ChatActivityInput, type NotificationActivity } from '../utils/notificationActivity'
import type { TaskMessageSender } from '../utils/taskMessages'
import { runningTasksFor, taskRowsByTodoId, type TaskRow } from '../utils/tasksView'
import type { ThreadSourceMap } from '../utils/threadHelpers'
import { useChatActivityFeed } from './useChatActivityFeed'
import { useInboxCards } from './useInboxCards'
import { useRelativeTimeClock } from './useRelativeTimeClock'
import { useThreadDone } from './useThreadDone'
import { useTodos } from './useTodos'

/**
 * How every task and its chat are doing, worked out once for the app: the Tasks screen groups
 * them, a task's page shows its state, and a chat that follows tasks shows their updates under
 * each task's live state, with a live row at the end of its feed while one is at work.
 */
export type TaskStates = {
  /** What tells how each chat is doing, for screens that add their own lookups. */
  chatActivity: ComputedRef<ChatActivityInput>
  /** Every task's row by to-do id: its live state and line. */
  rowsById: ComputedRef<ReadonlyMap<string, TaskRow>>
  /** The tasks at work whose live row ends this chat's feed: followed by it, or in its channel. */
  runningFor: (threadId: string) => TaskRow[]
  /** Opens a task: its conversation once started, its page before. */
  openTask: (todoId: string) => void
  /** Opens who sent a relayed message: a channel's Chat tab, or a chat. */
  openSender: (from: TaskMessageSender) => void
}

export const TASK_STATES_KEY: InjectionKey<TaskStates> = Symbol('task-states')

export type TaskStatesSources = {
  threads: Ref<UiThread[]>
  threadSources: Ref<ThreadSourceMap>
  pendingRequests: Ref<UiServerRequest[]>
  pinnedThreadIds: Ref<string[]>
  readAtByThreadId: Ref<Record<string, string>>
  /** The channel whose chat this is, for the live rows of a channel's tasks. */
  channelIdForThread: (threadId: string) => string | null
  openTask: (todoId: string) => void
  openSender: (from: TaskMessageSender) => void
}

/** Builds the app's task states from its chats and provides them to every screen below. */
export function provideTaskStates(sources: TaskStatesSources): TaskStates & { activity: ComputedRef<NotificationActivity> } {
  const feed = useChatActivityFeed()
  const { todos } = useTodos()
  const { doneAtByThreadId } = useThreadDone()
  const inboxCards = useInboxCards()
  const now = useRelativeTimeClock()
  const activity = computed(() => selectNotificationActivity({
    threads: sources.threads.value,
    threadSources: sources.threadSources.value,
    pendingRequests: sources.pendingRequests.value,
    history: feed.history.value,
    dismissedActivityByThreadId: feed.dismissedActivityByThreadId.value,
    pinnedThreadIds: sources.pinnedThreadIds.value,
    isThreadUnread: feed.isThreadUnread,
    readAtByThreadId: sources.readAtByThreadId.value,
  }))
  const chatActivity = computed<ChatActivityInput>(() => ({
    activity: activity.value,
    threads: sources.threads.value,
    liveSteps: feed.liveSteps.value,
    doneAtByThreadId: doneAtByThreadId.value,
    latestByThreadId: feed.latestByThreadId.value,
  }))
  // A started task's chat's open decision is the task's question, on its row and its page.
  const rowsById = computed(() => taskRowsByTodoId(todos.value, chatStatusReader(chatActivity.value), now.value, inboxCards.items.value))
  const states: TaskStates = {
    chatActivity,
    rowsById,
    runningFor: (threadId) => runningTasksFor(threadId, sources.channelIdForThread(threadId), todos.value, rowsById.value),
    openTask: sources.openTask,
    openSender: sources.openSender,
  }
  provide(TASK_STATES_KEY, states)
  return { ...states, activity }
}

/**
 * The app's task states, in components below App, which provides them; null in App itself (a root
 * component's inject reads the app's provides, not its own) and in a component rendered on its own.
 */
export function useTaskStates(): TaskStates | null {
  return inject(TASK_STATES_KEY, null)
}
