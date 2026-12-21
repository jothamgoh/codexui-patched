import { readonly, ref } from 'vue'

/**
 * A sheet for one task that its ⋯ or its page opens, wherever the task shows: Not yet, its due
 * date, its repeat, the channel it moves to, or the model it moves to.
 */
export type TaskSheet = { kind: 'notYet' | 'due' | 'repeat' | 'move' | 'model'; todoId: string }

/**
 * Which to-do's task page is open, which one's "Start as a chat" sheet, and which task sheet: one of
 * each for the page, so a row in Tasks, a link in a reply, a push or a task's ⋯ can open them from
 * anywhere. TaskPageHost renders them all. `openTask` is how most callers open a task: TaskPageHost
 * opens a started task as its conversation and any other as its page.
 */
const pageTodoId = ref<string | null>(null)
const startingTodoId = ref<string | null>(null)
const taskSheet = ref<TaskSheet | null>(null)
/** The last task asked for with openTask, numbered so asking twice for one task opens it twice. */
const taskRequest = ref<{ todoId: string; seq: number } | null>(null)
let requestCount = 0

export function useTaskPage() {
  return {
    pageTodoId: readonly(pageTodoId),
    startingTodoId: readonly(startingTodoId),
    taskSheet: readonly(taskSheet),
    taskRequest: readonly(taskRequest),
    /** Opens a task where it lives: its conversation once started, its page before. */
    openTask(todoId: string): void {
      const id = todoId.trim()
      if (id) taskRequest.value = { todoId: id, seq: ++requestCount }
    },
    openTaskPage(todoId: string): void {
      pageTodoId.value = todoId.trim() || null
    },
    closeTaskPage(): void {
      pageTodoId.value = null
    },
    /** Opens the Start sheet over whatever shows, the task page included. */
    startTask(todoId: string): void {
      startingTodoId.value = todoId.trim() || null
    },
    closeStart(): void {
      startingTodoId.value = null
    },
    /** Opens one of a task's sheets over whatever shows, the task page included. */
    openTaskSheet(kind: TaskSheet['kind'], todoId: string): void {
      const id = todoId.trim()
      taskSheet.value = id ? { kind, todoId: id } : null
    },
    closeTaskSheet(): void {
      taskSheet.value = null
    },
  }
}
