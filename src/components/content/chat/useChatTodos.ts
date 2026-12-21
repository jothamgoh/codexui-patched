import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import { TODOS_UPDATED_METHOD, listTodos, type TodoItem } from '../../../api/chatTasks'
import { subscribeCodexInPageNotifications } from '../../../api/codexGateway'
import { taskOfChat, taskOfEarlierChat } from '../../../utils/inboxTasks'
import { daysFromNow, formatDay } from '../../../utils/relativeTime'

/** Jo's to-dos as the chat needs them, loaded once and kept current by the server's broadcasts. */
const todos = ref<TodoItem[]>([])
let loaded = false
let subscribers = 0
let unsubscribe: (() => void) | null = null

function load(): void {
  if (loaded) return
  loaded = true
  void listTodos().then((items) => { todos.value = items }).catch(() => {
    // No to-do list yet (an older server): nothing links to a to-do.
    loaded = false
  })
}

/**
 * The to-do a chat was started from or works on, the task whose own chat it is (taskOfChat: not a
 * task it took on itself), and to-dos by id for the rows of the to-do tool.
 */
export function useChatTodos(threadId: Ref<string>) {
  subscribers += 1
  if (!unsubscribe) {
    unsubscribe = subscribeCodexInPageNotifications((notification) => {
      if (notification.method !== TODOS_UPDATED_METHOD) return
      const next = (notification.params as { todos?: TodoItem[] } | null)?.todos
      if (Array.isArray(next)) todos.value = next
    })
  }
  load()
  onBeforeUnmount(() => {
    subscribers -= 1
    if (subscribers === 0) {
      unsubscribe?.()
      unsubscribe = null
    }
  })

  const chatTodo = computed(() => threadId.value ? todos.value.find((todo) => todo.threadId === threadId.value) ?? null : null)
  const ownTask = computed(() => taskOfChat(threadId.value, todos.value))
  /** The task whose brief this chat opened with: its own, or the one that moved on from it to another model. */
  const briefTask = computed(() => ownTask.value ?? taskOfEarlierChat(threadId.value, todos.value))
  const todoById = computed(() => new Map(todos.value.map((todo) => [todo.id, todo])))
  return { chatTodo, ownTask, briefTask, todoById }
}

/** "Today", "Tomorrow", "Sun 13 Dec", or "Mon 13 Dec 2027" in another year. */
export function formatDue(iso: string | null, now = Date.now()): string {
  const days = iso ? daysFromNow(iso, now) : null
  if (days === null) return ''
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  return formatDay(iso ?? '', { nowMs: now })
}
