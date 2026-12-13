import { computed, inject, provide, ref, watch, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import { getClaudeUsage } from '../api/providerAccounts'
import type { UiServerRequest, UiThread } from '../types/codex'
import { chatStatusReader, selectNotificationActivity, type ChatActivityInput, type NotificationActivity } from '../utils/notificationActivity'
import { claudeLimitWindowMinutes } from '../utils/phoneChrome'
import type { TaskMessageSender } from '../utils/taskMessages'
import { runningTasksFor, taskRowsByTodoId, type TaskRow } from '../utils/tasksView'
import type { ThreadSourceMap } from '../utils/threadHelpers'
import { useChatActivityFeed } from './useChatActivityFeed'
import { useInboxCards } from './useInboxCards'
import { useRelativeTimeClock } from './useRelativeTimeClock'
import { useTaskSeen } from './useTaskSeen'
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
  /** Chats stopped at a usage limit the page has heard of (thread/limitContinuation/updated). */
  pausedThreadIds?: Ref<ReadonlySet<string>>
  openTask: (todoId: string) => void
  openSender: (from: TaskMessageSender) => void
}

/** How often a paused task asks again when Claude's 5-hour limit resets. */
const LIMIT_RESET_REFRESH_MS = 5 * 60_000

/**
 * When Claude's 5-hour limit resets, read while a chat is paused at a usage limit: a paused task
 * says it resumes then. Null when no chat is paused, or the usage can't be read.
 */
function useLimitReset(paused: ComputedRef<boolean>): Ref<string | null> {
  const resetsAt = ref<string | null>(null)
  let readAt = 0
  const read = async () => {
    readAt = Date.now()
    try {
      const usage = await getClaudeUsage()
      resetsAt.value = usage?.limits.find((limit) => claudeLimitWindowMinutes(limit.label) === 300)?.resetsAt ?? null
    } catch {
      resetsAt.value = null
    }
  }
  watch(paused, (isPaused) => {
    if (isPaused && Date.now() - readAt > LIMIT_RESET_REFRESH_MS) void read()
  }, { immediate: true })
  return resetsAt
}

/** Builds the app's task states from its chats and provides them to every screen below. */
export function provideTaskStates(sources: TaskStatesSources): TaskStates & { activity: ComputedRef<NotificationActivity> } {
  const feed = useChatActivityFeed()
  const { todos, loaded } = useTodos()
  const inboxCards = useInboxCards()
  const now = useRelativeTimeClock()
  const taskSeen = useTaskSeen()
  // A device new to the seen list starts with today's results and returns seen: no old dots light.
  watch(loaded, (isLoaded) => { if (isLoaded) taskSeen.primeSeen(todos.value, now.value) }, { immediate: true })
  const pausedThreadIds = computed<ReadonlySet<string>>(() => new Set([
    ...(sources.pausedThreadIds?.value ?? []),
    ...sources.threads.value.filter((thread) => thread.needsLimitContinuation).map((thread) => thread.id),
  ]))
  const limitResetsAtIso = useLimitReset(computed(() => todos.value.some((todo) => todo.threadId && !todo.completedAtIso && pausedThreadIds.value.has(todo.threadId))))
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
    latestByThreadId: feed.latestByThreadId.value,
    pausedThreadIds: pausedThreadIds.value,
    limitResetsAtIso: limitResetsAtIso.value,
  }))
  // A started task's chat's open decision is the task's question, on its row and its page.
  const rowsById = computed(() => taskRowsByTodoId(todos.value, chatStatusReader(chatActivity.value), now.value, inboxCards.items.value, taskSeen.seenKeys.value))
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
