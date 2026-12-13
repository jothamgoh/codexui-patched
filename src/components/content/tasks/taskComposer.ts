import { computed, ref } from 'vue'
import type { TodoItem, TodoStart } from '../../../api/chatTasks'

/**
 * What Tasks' composer does with Jo's words, as Duet's: sending ("research nagano") adds the task
 * and lets Claude start on it at once; "Add to my list" keeps it as his own to-do instead. Either
 * way the words stay in the field until the task is saved, with the server's own words when it
 * can't be ("Claude isn't signed in on this computer."). Kept free of the component so the tests
 * drive it.
 */
export type TaskComposerDeps = {
  /** Adds the task and starts it in a new Claude chat (useTodos().startTask). */
  start: (input: Extract<TodoStart, { text: string }>) => Promise<TodoItem | null>
  /** Adds Jo's own to-do (useTodos().addTodo). */
  add: (input: { text: string; dueAtIso: string | null; channelId: string | null }) => Promise<TodoItem | null>
  /** The channel a new task belongs to; null for Everything. */
  channelId: () => string | null
}

export type ComposerMode = 'start' | 'add'

/**
 * What the empty composer says. A wide screen says what sending does, in Duet's words; a phone's
 * Tasks tab keeps its short "Add a task…".
 */
export function taskComposerPlaceholder(wide: boolean): string {
  return wide ? 'Add a task and Claude starts on it' : 'Add a task…'
}

export function createTaskComposer(deps: TaskComposerDeps) {
  const text = ref('')
  const dueAtIso = ref<string | null>(null)
  /** What is on its way: a start or an add; null when nothing is. */
  const busy = ref<ComposerMode | null>(null)
  const error = ref('')
  const canSend = computed(() => text.value.trim() !== '' && busy.value === null)

  /** Sends the words: `start` for Claude to start on it now, `add` for Jo's own list. */
  async function submit(mode: ComposerMode): Promise<TodoItem | null> {
    const words = text.value.trim()
    if (!words || busy.value) return null
    busy.value = mode
    error.value = ''
    const channelId = deps.channelId()
    try {
      const todo = mode === 'start'
        ? await deps.start({ text: words, dueAtIso: dueAtIso.value, channelId })
        : await deps.add({ text: words, dueAtIso: dueAtIso.value, channelId })
      text.value = ''
      dueAtIso.value = null
      return todo
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : mode === 'start' ? 'Couldn’t start the task.' : 'Couldn’t add the task.'
      return null
    } finally {
      busy.value = null
    }
  }

  return { text, dueAtIso, busy, error, canSend, submit }
}
