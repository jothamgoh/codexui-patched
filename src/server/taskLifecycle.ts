import type { TodoItem } from '../api/chatTasks'
import type { ResolvedInboxItem } from '../types/inbox'
import { isSuggestedTodo } from '../utils/inboxTasks'
import { firstPlainSentence } from '../utils/notificationText'
import { isFollowUpTurn, TASK_LINE_TAG } from '../utils/turnAlerts'
import type { TodoStore, TodoStoreChange } from './todoStore'

type Notification = { method: string; params: unknown }

type TaskLifecycleOptions = {
  todos: Pick<TodoStore, 'list' | 'update' | 'subscribe'>
  /** Tells open pages the to-dos changed. */
  publishTodos: (todos: TodoItem[]) => void
}

/** Each chat's latest reply in its current turn is kept to this many characters, for this many chats. */
const MAX_REMEMBERED_REPLY_LENGTH = 4_000
const MAX_REMEMBERED_REPLIES = 200

function warn(error: unknown): void {
  console.warn('[task-lifecycle]', error instanceof Error ? error.message : error)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readThreadId(params: Record<string, unknown> | null): string {
  return readString(params?.threadId ?? asRecord(params?.thread)?.id).trim()
}

/** The last reply a completed turn carries (Claude sends it; Codex sends its items on their own). */
function turnReply(turn: Record<string, unknown> | null): string {
  const items = Array.isArray(turn?.items) ? turn.items.map(asRecord) : []
  return items.filter((item) => item?.type === 'agentMessage').map((item) => readString(item?.text).trim()).filter(Boolean).at(-1) ?? ''
}

/**
 * What the user does, and what a task's chat does, that opens, closes or rewrites a task a chat
 * runs (isSuggestedTodo), besides ticking it:
 * - Approving a review card the task's chat posted marks the task done.
 * - Writing into the chat of a done task opens it again, so the chat finishes it once that work is
 *   handled.
 * - A new reply in the task's chat puts it back to work: the line it had for the user, and any
 *   result waiting for review, give way to what this reply writes.
 * - A reply that ends without writing a line leaves its first plain sentence as the task's line;
 *   one that wrote a line alerts with it (TASK_LINE_TAG).
 * The user's own to-dos change only when ticked, and so do tasks a chat works on here, among other
 * things, since its cards, its replies and the user's messages there need not be about them.
 * Nothing here ever fails what the user or the chat did.
 */
export class TaskLifecycle {
  private readonly todos: TaskLifecycleOptions['todos']
  private readonly publishTodos: TaskLifecycleOptions['publishTodos']
  /** Open tasks run in a chat of their own, by that chat, as of the last change heard. */
  private tasksByChat = new Map<string, TodoItem[]>()
  /** Each chat's latest reply in its current turn, for completions that don't repeat it. */
  private readonly replies = new Map<string, string>()
  private unsubscribe: (() => void) | null = null

  constructor(options: TaskLifecycleOptions) {
    this.todos = options.todos
    this.publishTodos = options.publishTodos
  }

  async start(): Promise<void> {
    this.unsubscribe ??= this.todos.subscribe((change: TodoStoreChange) => this.index(change.todos))
    this.index(await this.todos.list())
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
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
      await this.change(latest.id, { completed: false })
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
      if (open.length === 1) await this.change(open[0].id, { completed: true })
    } catch (error) {
      warn(error)
    }
  }

  /**
   * Turn events, before the alerts read them: a task's chat starting a reply, its reply's text, and
   * its reply ending, whose completion gets the task's line when the reply wrote one.
   */
  handleNotification(notification: Notification): void {
    const params = asRecord(notification.params)
    const threadId = readThreadId(params)
    if (!params || !threadId) return
    switch (notification.method) {
      case 'turn/started':
        this.replies.delete(threadId)
        this.backToWork(threadId)
        return
      case 'item/completed':
        this.rememberReply(threadId, params)
        return
      case 'turn/completed':
        this.replyEnded(threadId, params)
    }
  }

  /** A new reply in a task's chat: the task's line and its wait for review give way to it. */
  private backToWork(threadId: string): void {
    for (const task of this.tasksByChat.get(threadId) ?? []) {
      if (!task.headline && !task.readyAtIso) continue
      // Worked out from the task as it is when the store gets to it, so a line this reply writes stays.
      void this.change(task.id, (current) => (
        current.threadId === threadId && !current.completedAtIso ? { headline: null, ready: false } : {}
      )).catch(warn)
    }
  }

  /**
   * A task's chat ended a reply. A line it wrote goes with its alert, as is; with none, the reply's
   * first plain sentence becomes the line. An interrupted or failed reply, or one that only answered
   * [Task] notes, says nothing about the task.
   */
  private replyEnded(threadId: string, params: Record<string, unknown>): void {
    const tasks = this.tasksByChat.get(threadId) ?? []
    const turn = asRecord(params.turn)
    const reply = this.replies.get(threadId) || turnReply(turn)
    this.replies.delete(threadId)
    if (tasks.length === 0 || readString(turn?.status || 'completed') !== 'completed' || isFollowUpTurn(params)) return
    const written = tasks.find((task) => task.headline)?.headline?.text
    if (written) {
      params[TASK_LINE_TAG] = written
      return
    }
    const line = firstPlainSentence(reply)
    if (!line) return
    for (const task of tasks) {
      void this.change(task.id, (current) => (
        current.threadId === threadId && !current.completedAtIso && !current.headline ? { headline: line } : {}
      )).catch(warn)
    }
  }

  private rememberReply(threadId: string, params: Record<string, unknown>): void {
    const item = asRecord(params.item)
    const text = readString(item?.text).trim()
    if (item?.type !== 'agentMessage' || !text || !this.tasksByChat.has(threadId)) return
    this.replies.delete(threadId)
    this.replies.set(threadId, text.slice(0, MAX_REMEMBERED_REPLY_LENGTH))
    const oldest = this.replies.keys().next().value
    if (this.replies.size > MAX_REMEMBERED_REPLIES && oldest !== undefined) this.replies.delete(oldest)
  }

  /** Open tasks a chat runs as their own, by chat; a task worked on here is its chat's business among others. */
  private index(todos: readonly TodoItem[]): void {
    const tasksByChat = new Map<string, TodoItem[]>()
    for (const todo of todos) {
      if (todo.threadId && !todo.completedAtIso && !todo.runHere) tasksByChat.set(todo.threadId, [...tasksByChat.get(todo.threadId) ?? [], todo])
    }
    this.tasksByChat = tasksByChat
  }

  private async change(todoId: string, patch: Parameters<TaskLifecycleOptions['todos']['update']>[1]): Promise<void> {
    const change = await this.todos.update(todoId, patch)
    if (change) this.publishTodos(change.todos)
  }
}
