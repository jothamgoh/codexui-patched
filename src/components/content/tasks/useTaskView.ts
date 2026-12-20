import { computed, ref, watch, type Ref } from 'vue'
import { isFollowedTodo } from '../../../api/chatTasks'
import { readThreadSummaryOnce } from '../../../api/threadSummaryCache'
import { useChannels } from '../../../composables/useChannels'
import { useSchedules } from '../../../composables/useSchedules'
import { useTaskStates } from '../../../composables/useTaskStates'
import { useTodos } from '../../../composables/useTodos'
import type { UiThread } from '../../../types/codex'
import { chatResourceView, resourcesListChat, todoResources } from '../../../utils/inboxTasks'
import { agentNameForThreadId } from '../../../utils/chatProvider'
import type { InboxTone } from '../../../utils/notificationActivity'
import { displayFolderPath } from '../../../utils/phoneChrome'
import { linkFallbackLabel } from '../../../utils/taskLinks'
import { taskRepeatLine } from '../../../utils/schedulesView'
import { restingRepeatLine, taskDoneByLabel } from '../../../utils/tasksView'
import { TASK_STATE_NAMES, TASK_STATE_TONES } from '../../../utils/taskStates'
import type { TaskChatState, TaskResourceView } from './TaskBrief.vue'
import { useTaskChatPlan } from './useTaskChatPlan'

/** A task's state line on its page: the word in its colour, then what it says next. */
export type TaskStateLine = { label: string; tone: InboxTone; detail: string }

/**
 * Everything a task's page shows about one to-do: the to-do, its chat's state and plan, the chat
 * that follows it, and its resources with the names of the chats they point to. The task page
 * (a task not started) and a started task's conversation both read it.
 */
export function useTaskView(todoId: Readonly<Ref<string | null>>, options: { threads: Readonly<Ref<UiThread[]>>; now: Readonly<Ref<number>>; homeDirectory: Readonly<Ref<string>> }) {
  const { todos, loaded } = useTodos()
  const taskStates = useTaskStates()
  const schedules = useSchedules()
  const channels = useChannels()
  /** Chats a task links to that the loaded list does not have, read once. */
  const fetchedThreads = ref<Record<string, UiThread>>({})

  const todo = computed(() => todos.value.find((item) => item.id === todoId.value) ?? null)
  const missing = computed(() => todoId.value !== null && loaded.value && !todo.value)
  // A chat that works on the task here does other things too: its plan is not this task's.
  const startedThreadId = computed(() => todo.value?.runHere ? '' : todo.value?.threadId ?? '')
  const plan = useTaskChatPlan(startedThreadId)

  function threadFor(threadId: string): UiThread | null {
    return options.threads.value.find((thread) => thread.id === threadId) ?? fetchedThreads.value[threadId] ?? null
  }

  /** A chat's name: its title, else its channel's name for a channel's chat, which the chat list may leave out. */
  function chatTitle(threadId: string): string {
    return threadFor(threadId)?.title.trim() || channels.channelForThread(threadId)?.name || ''
  }

  /** A started task's chat, as its row in Tasks shows it. */
  const chat = computed<TaskChatState | null>(() => {
    const item = todo.value
    if (!item?.threadId) return null
    const row = taskStates?.rowsById.value.get(item.id)
    const state = row ? { label: row.stateLabel, state: row.state, tone: TASK_STATE_TONES[row.state], update: row.update } : { label: TASK_STATE_NAMES.idle, state: 'idle' as const, tone: 'quiet' as const, update: '' }
    return { ...state, agent: agentNameForThreadId(item.threadId) }
  })

  const timeZone = computed(() => schedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)

  /** A task that repeats, between runs: its schedule, which the header then says (restingRepeatLine). */
  const resting = computed(() => {
    const item = todo.value
    const row = item ? taskStates?.rowsById.value.get(item.id) : undefined
    const timing = item ? schedules.repeatTimings.value.get(item.id) : undefined
    return item && row && timing ? restingRepeatLine(item, row, timing, options.now.value, timeZone.value) : null
  })

  /**
   * Where the task is: its one state, always named (taskStates.ts TASK_STATE_NAMES), as its row
   * says it, with what rows leave to the page: "Suggested" or "To do" alone (the note is right
   * below), who ticked it off by name ("Done by Everything"), and for a task that repeats, between
   * runs, its schedule: "Repeats daily at 8:45 AM · next tomorrow".
   */
  const state = computed<TaskStateLine | null>(() => {
    const item = todo.value
    const row = item ? taskStates?.rowsById.value.get(item.id) : undefined
    if (!item || !row) return null
    if (resting.value) return { label: resting.value.label, tone: 'quiet', detail: resting.value.update }
    if (row.state === 'done' && item.completedAtIso) return { label: taskDoneByLabel(item, chatTitle), tone: 'quiet', detail: '' }
    if (row.state === 'todo' || row.state === 'suggested') return { label: TASK_STATE_NAMES[row.state], tone: 'quiet', detail: '' }
    return { label: row.stateLabel || TASK_STATE_NAMES[row.state], tone: TASK_STATE_TONES[row.state], detail: row.update }
  })

  /**
   * The chat a task waits on or runs in, which its row doesn't name: "Queued by Everything",
   * "Worked on in Everything". None when Resources already lists that chat: the page names a chat once.
   */
  const byChat = computed(() => {
    const item = todo.value
    const by = item?.queued ? { words: 'Queued by', threadId: item.queued.byThreadId }
      : item?.runHere && item.threadId && !item.completedAtIso ? { words: 'Worked on in', threadId: item.threadId }
        : null
    if (!item || !by || resourcesListChat(item, by.threadId)) return null
    return { ...by, title: chatTitle(by.threadId) || 'a chat' }
  })

  /** How it repeats, as the page's line under "Noticed": "Repeats daily at 8:45 AM" (taskRepeatLine). */
  const repeatLine = computed(() => {
    const item = todo.value
    if (!item) return ''
    return taskRepeatLine({ schedule: schedules.taskSchedule(item.id), timeZone: timeZone.value, done: Boolean(item.completedAtIso), headerSaysIt: resting.value !== null })
  })

  /**
   * A started task the chat that suggested it follows: that chat, by name ("Followed by Everything"),
   * unless Resources lists it, as they do the chat that suggested a task.
   */
  const followedBy = computed(() => {
    const item = todo.value
    if (!item?.threadId || !item.suggestedByThreadId || !isFollowedTodo(item) || resourcesListChat(item, item.suggestedByThreadId)) return null
    return { threadId: item.suggestedByThreadId, title: chatTitle(item.suggestedByThreadId) || 'a chat' }
  })

  /**
   * Each resource with the name and second line it shows: a channel's chat as that channel ("holiday
   * plans · Channel", on its tile), any other chat its title and "Claude Code, 11 Dec" (chatResourceView).
   */
  const resources = computed<TaskResourceView[]>(() => {
    const item = todo.value
    if (!item) return []
    const nowDate = new Date(options.now.value)
    return todoResources(item).map((resource) => {
      const { link } = resource
      const key = `${link.kind}:${link.target}`
      if (link.kind === 'chat') {
        const thread = threadFor(link.target)
        const chat = { threadId: link.target, title: chatTitle(link.target), createdAtIso: thread?.createdAtIso, channel: channels.channelForThread(link.target) }
        return { key, link, ...chatResourceView(resource, chat, nowDate) }
      }
      const title = resource.label ?? linkFallbackLabel(link)
      const shown = link.kind === 'file' ? displayFolderPath(link.target, options.homeDirectory.value) : link.target.replace(/^https?:\/\/(www\.)?/u, '')
      return { key, link, title, detail: resource.detail ?? (shown === title ? '' : shown), channel: null }
    })
  })

  // The chats a shown task links to or names (the chat that follows it, queued it, or works on it),
  // when the sidebar has not loaded them.
  watch(() => {
    const item = todo.value
    if (!item) return []
    const named = [item.suggestedByThreadId, item.queued?.byThreadId, item.runHere ? item.threadId : null]
    return [...new Set([...todoResources(item).flatMap((resource) => resource.link.kind === 'chat' ? [resource.link.target] : []), ...named.filter((id): id is string => Boolean(id))])]
  }, async (threadIds) => {
    const missingIds = threadIds.filter((threadId) => !threadFor(threadId))
    if (missingIds.length === 0) return
    const summaries = await Promise.all(missingIds.map((threadId) => readThreadSummaryOnce(threadId)))
    const next = { ...fetchedThreads.value }
    for (const summary of summaries) if (summary) next[summary.id] = summary
    fetchedThreads.value = next
  }, { immediate: true })

  return { todo, missing, chat, state, plan, followedBy, byChat, resources, repeatLine, chatTitle }
}
