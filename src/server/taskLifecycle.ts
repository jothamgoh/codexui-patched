import type { TodoItem } from '../api/chatTasks'
import type { ResolvedInboxItem } from '../types/inbox'
import { isSuggestedTodo } from '../utils/inboxTasks'
import type { TodoStore } from './todoStore'

type TaskLifecycleOptions = {
  todos: Pick<TodoStore, 'list' | 'update'>
  /** Tells open pages the to-dos changed. */
  publishTodos: (todos: TodoItem[]) => void
}

function warn(error: unknown): void {
  console.warn('[task-lifecycle]', error instanceof Error ? error.message : error)
}

/**
 * What the user does that opens or closes a task a chat runs (isSuggestedTodo), besides ticking
 * it: approving a review card the task's chat posted marks the task done, and writing into the
 * chat of a done task opens it again, so the chat marks it done once that work is handled. The
 * user's own to-dos change only when ticked, and so do tasks a chat works on here, among other
 * things, since its cards and the user's messages there need not be about them. Neither step ever
 * fails what the user did.
 */
export class TaskLifecycle {
  private readonly todos: TaskLifecycleOptions['todos']
  private readonly publishTodos: TaskLifecycleOptions['publishTodos']

  constructor(options: TaskLifecycleOptions) {
    this.todos = options.todos
    this.publishTodos = options.publishTodos
  }

  /**
   * The user wrote into a chat (the composer, voice, the watch): a done task it runs opens again.
   * Notes, [From …] messages and scheduled runs reach chats another way and open nothing.
   */
  async userWrote(threadId: string): Promise<void> {
    try {
      const own = (await this.todos.list()).filter((todo) => todo.threadId === threadId && isSuggestedTodo(todo) && !todo.runHere)
      if (own.length === 0 || own.some((todo) => !todo.completedAtIso)) return
      const latest = own.reduce((last, todo) => (Date.parse(todo.completedAtIso ?? '') || 0) > (Date.parse(last.completedAtIso ?? '') || 0) ? todo : last)
      await this.change(latest.id, false)
    } catch (error) {
      warn(error)
    }
  }

  /** The user answered a card: approving a review from a task's chat marks that task done, by the user. */
  async cardAnswered(card: ResolvedInboxItem): Promise<void> {
    if (card.kind !== 'review' || card.resolution.verdict !== 'approve') return
    try {
      const open = (await this.todos.list()).filter((todo) => todo.threadId === card.threadId && !todo.completedAtIso && isSuggestedTodo(todo) && !todo.runHere)
      // A chat running several tasks at once can't say which one the review was for.
      if (open.length === 1) await this.change(open[0].id, true)
    } catch (error) {
      warn(error)
    }
  }

  private async change(todoId: string, completed: boolean): Promise<void> {
    const change = await this.todos.update(todoId, { completed })
    if (change) this.publishTodos(change.todos)
  }
}
