import { computed, ref, watch, type Ref } from 'vue'
import { isFollowedTodo } from '../../../api/chatTasks'
import { readThreadSummaryOnce } from '../../../api/threadSummaryCache'
import { useSchedules } from '../../../composables/useSchedules'
import { useTaskStates } from '../../../composables/useTaskStates'
import { useTodos } from '../../../composables/useTodos'
import type { UiThread } from '../../../types/codex'
import { chatResourceDetail, todoResources } from '../../../utils/inboxTasks'
import type { InboxTone } from '../../../utils/notificationActivity'
import { displayFolderPath } from '../../../utils/phoneChrome'
import { linkFallbackLabel } from '../../../utils/taskLinks'
import { restingRepeatLine, TASK_STATE_TONES, taskDoneByLabel, taskStage } from '../../../utils/tasksView'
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

  function chatTitle(threadId: string): string {
    return threadFor(threadId)?.title.trim() || ''
  }

  /** A started task's chat, as its row in Tasks shows it. */
  const chat = computed<TaskChatState | null>(() => {
    const item = todo.value
    if (!item?.threadId) return null
    const row = taskStates?.rowsById.value.get(item.id)
    const state = row ? { label: row.stateLabel, state: row.state, tone: TASK_STATE_TONES[row.state], update: row.update } : { label: 'Started', state: 'started' as const, tone: 'quiet' as const, update: '' }
    return { ...state, agent: item.threadId.startsWith('claude-') ? 'Claude' : 'Codex' }
  })

  /**
   * Where the task is, as its row in Tasks says it, with what rows leave to the page: "Not started"
   * for an idea (its why is right below), who ticked it off by name ("Done by Everything"), and for
   * a task that repeats, between runs, its schedule: "Repeats daily at 8:45 AM · next tomorrow".
   */
  const state = computed<TaskStateLine | null>(() => {
    const item = todo.value
    const row = item ? taskStates?.rowsById.value.get(item.id) : undefined
    if (!item || !row) return null
    const timing = schedules.repeatTimings.value.get(item.id)
    const resting = timing ? restingRepeatLine(item, row, timing, options.now.value, schedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone) : null
    if (resting) return { label: resting.label, tone: 'quiet', detail: resting.update }
    if (row.state === 'done' && item.completedAtIso) return { label: taskDoneByLabel(item, chatTitle), tone: 'quiet', detail: '' }
    if (taskStage(item) === 'suggested') return { label: 'Not started', tone: 'quiet', detail: '' }
    return { label: row.stateLabel, tone: TASK_STATE_TONES[row.state], detail: row.update }
  })

  /**
   * The chat a task waits on or runs in, which its row doesn't name: "Queued by Everything",
   * "Worked on in Everything".
   */
  const byChat = computed(() => {
    const item = todo.value
    if (item?.queued) return { words: 'Queued by', threadId: item.queued.byThreadId, title: chatTitle(item.queued.byThreadId) || 'a chat' }
    if (item?.runHere && item.threadId && !item.completedAtIso) return { words: 'Worked on in', threadId: item.threadId, title: chatTitle(item.threadId) || 'a chat' }
    return null
  })

  /** A started task the chat that suggested it follows: that chat, by name. */
  const followedBy = computed(() => {
    const item = todo.value
    if (!item?.threadId || !item.suggestedByThreadId || !isFollowedTodo(item)) return null
    return { threadId: item.suggestedByThreadId, title: chatTitle(item.suggestedByThreadId) || 'the chat that suggested it' }
  })

  /** Each resource with the name and second line it shows: a chat's title and "Claude Code, 11 Dec". */
  const resources = computed<TaskResourceView[]>(() => {
    const item = todo.value
    if (!item) return []
    const nowDate = new Date(options.now.value)
    return todoResources(item).map((resource) => {
      const { link } = resource
      const key = `${link.kind}:${link.target}`
      if (link.kind === 'chat') {
        const thread = threadFor(link.target)
        return {
          key,
          link,
          title: resource.label ?? (thread?.title.trim() || 'A chat'),
          detail: resource.detail ?? chatResourceDetail(link.target, thread?.createdAtIso, nowDate),
        }
      }
      const title = resource.label ?? linkFallbackLabel(link)
      const shown = link.kind === 'file' ? displayFolderPath(link.target, options.homeDirectory.value) : link.target.replace(/^https?:\/\/(www\.)?/u, '')
      return { key, link, title, detail: resource.detail ?? (shown === title ? '' : shown) }
    })
  })

  // The chats a shown task links to, when the sidebar has not loaded them.
  watch(() => todo.value ? todoResources(todo.value).flatMap((resource) => resource.link.kind === 'chat' ? [resource.link.target] : []) : [], async (threadIds) => {
    const missingIds = threadIds.filter((threadId) => !threadFor(threadId))
    if (missingIds.length === 0) return
    const summaries = await Promise.all(missingIds.map((threadId) => readThreadSummaryOnce(threadId)))
    const next = { ...fetchedThreads.value }
    for (const summary of summaries) if (summary) next[summary.id] = summary
    fetchedThreads.value = next
  }, { immediate: true })

  return { todo, missing, chat, state, plan, followedBy, byChat, resources, chatTitle }
}
