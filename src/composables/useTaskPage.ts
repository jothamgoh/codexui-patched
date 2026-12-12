import { readonly, ref } from 'vue'

/**
 * Which to-do's task page is open, and which one's "Start as a chat" sheet: one of each for the
 * page, so a row in the inbox, a link in a reply or a push can open them from anywhere.
 * TaskPageHost renders both.
 */
const pageTodoId = ref<string | null>(null)
const startingTodoId = ref<string | null>(null)

export function useTaskPage() {
  return {
    pageTodoId: readonly(pageTodoId),
    startingTodoId: readonly(startingTodoId),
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
  }
}
