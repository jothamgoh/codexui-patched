import type { TodoItem } from '../api/chatTasks'
import type { ResolvedInboxItem } from '../types/inbox'
import { isSuggestedTodo } from '../utils/inboxTasks'
import { firstPlainSentence } from '../utils/notificationText'
import { taskNoteTitle } from '../utils/taskNotes'
import { isSilentReply } from '../utils/silentReplies'
import { isCondenseTurn, isFollowUpTurn, TASK_LINE_TAG } from '../utils/turnAlerts'
import type { TodoStore, TodoStoreChange } from './todoStore'

type Notification = { method: string; params: unknown }

type TaskLifecycleOptions = {
  todos: Pick<TodoStore, 'list' | 'update' | 'subscribe'>
  /** Tells open pages the to-dos changed. */
  publishTodos: (todos: TodoItem[]) => void
  /** Names a chat, in its app and in CodexUI's list of names: a task's chat follows its title. */
  renameChat?: (threadId: string, name: string) => Promise<void>
}

/** Each chat's latest reply in its current turn is kept to this many characters, for this many chats. */
const MAX_REMEMBERED_REPLY_LENGTH = 4_000
const MAX_REMEMBERED_REPLIES = 200
/** Lines a reply put aside are kept for this many tasks, the oldest forgotten first. */
const MAX_REMEMBERED_LINES = 200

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
 *   result waiting for review, give way to what this reply writes, and Not yet is over.
 * - A reply that ends without writing a line gives the task back the line it had before, as Duet's
 *   Idle rows keep their last result ("Your six-item list for Saturday is ready"), however it ended;
 *   only a task with no line yet, or one the reply marked ready without one, gets the reply's first
 *   plain sentence. A reply that wrote a line alerts with it (TASK_LINE_TAG).
 * - A task run in a chat of its own names that chat: a new title renames it, as starting it named it.
 * The user's own to-dos change only when ticked, and so do tasks a chat works on here, among other
 * things, since its cards, its replies and the user's messages there need not be about them.
 * Nothing here ever fails what the user or the chat did.
 */
export class TaskLifecycle {
  private readonly todos: TaskLifecycleOptions['todos']
  private readonly publishTodos: TaskLifecycleOptions['publishTodos']
  private readonly renameChat: TaskLifecycleOptions['renameChat']
  /** Open tasks run in a chat of their own, by that chat, as of the last change heard. */
  private tasksByChat = new Map<string, TodoItem[]>()
  /** Each chat's latest reply in its current turn, for completions that don't repeat it. */
  private readonly replies = new Map<string, string>()
  /** The line each task had before a reply put it aside (backToWork, userWrote), by task, until that reply ends. */
  private readonly linesBefore = new Map<string, string>()
  /** The reply, by chat, in which a task's new chat takes in its handover as the task moves to it (taskMoves.ts). */
  private readonly handoverTurns = new Map<string, string>()
  private unsubscribe: (() => void) | null = null

  constructor(options: TaskLifecycleOptions) {
    this.todos = options.todos
    this.publishTodos = options.publishTodos
    this.renameChat = options.renameChat
  }

  async start(): Promise<void> {
    this.unsubscribe ??= this.todos.subscribe((change: TodoStoreChange) => {
      this.index(change.todos)
      this.titleChanged(change)
    })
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
      // Opening it again starts its line afresh; the reply to what the user wrote gives it back unless it writes a new one.
      if (latest.headline) this.putLineAside(latest.id, latest.headline.text)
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
   * A task moved to a new chat, whose reply `turnId` takes in its handover: that reply puts nothing
   * aside, so the task keeps its line and its wait for review through the move, whenever the
   * reply's start is heard. Called once the chat started, before the task points at it.
   */
  handover(threadId: string, turnId: string): void {
    if (threadId && turnId) this.handoverTurns.set(threadId, turnId)
  }

  /**
   * Turn events, before the alerts read them: a task's chat starting a reply, its reply's text, and
   * its reply ending, whose completion gets the task's line when the reply wrote one. The quiet
   * reply that condensed the chat is none of these: the task keeps its line and its review. Nor is
   * a new chat's start on its handover as the task moves to it.
   */
  handleNotification(notification: Notification): void {
    const params = asRecord(notification.params)
    const threadId = readThreadId(params)
    if (!params || !threadId || isCondenseTurn(params)) return
    const handover = this.handoverTurns.get(threadId) === readString(asRecord(params.turn)?.id)
    switch (notification.method) {
      case 'turn/started':
        this.replies.delete(threadId)
        if (!handover) this.backToWork(threadId)
        return
      case 'item/completed':
        this.rememberReply(threadId, params)
        return
      case 'turn/completed':
        if (handover) this.handoverTurns.delete(threadId)
        this.replyEnded(threadId, params)
    }
  }

  /**
   * A new reply in a task's chat: the task's line and its wait for review give way to it, and a
   * task Jo put off is put off no more, since its chat is at work. The line is put aside for the
   * reply's end (replyEnded).
   */
  private backToWork(threadId: string): void {
    for (const task of this.tasksByChat.get(threadId) ?? []) {
      if (!task.headline && !task.readyAtIso && !task.snoozedUntilIso) continue
      // Worked out from the task as it is when the store gets to it, so a line this reply writes stays.
      void this.change(task.id, (current) => {
        if (current.threadId !== threadId || current.completedAtIso) return {}
        if (current.headline) this.putLineAside(current.id, current.headline.text)
        return { headline: null, ready: false, ...(current.snoozedUntilIso ? { snoozedUntilIso: null } : {}) }
      }).catch(warn)
    }
  }

  /**
   * A task's chat ended a reply. A line it wrote goes with its alert, as is. With none, the task
   * gets back the line it had before the reply, as Duet's Idle rows keep their last result, so
   * small talk ("Have a good day at the beach.") never becomes its line. The reply's first plain
   * sentence becomes the line only for a task that had none, or that the reply marked ready
   * without one, as complete asks it to lead with what's ready. An interrupted or failed reply, one
   * that only answered [Task] notes, or one that said only NO_REPLY, writes nothing from its words.
   */
  private replyEnded(threadId: string, params: Record<string, unknown>): void {
    const tasks = this.tasksByChat.get(threadId) ?? []
    const turn = asRecord(params.turn)
    const reply = this.replies.get(threadId) || turnReply(turn)
    this.replies.delete(threadId)
    if (tasks.length === 0) return
    const written = tasks.find((task) => task.headline)?.headline?.text
    if (written) {
      for (const task of tasks) this.takeLineAside(task.id)
      params[TASK_LINE_TAG] = written
      return
    }
    const said = readString(turn?.status || 'completed') === 'completed' && !isFollowUpTurn(params) && !isSilentReply(reply) ? firstPlainSentence(reply) : ''
    for (const task of tasks) {
      // Taken as the store gets to it, after the line backToWork put aside as the reply started.
      void this.change(task.id, (current) => {
        const kept = this.takeLineAside(task.id)
        if (current.threadId !== threadId || current.completedAtIso || current.headline) return {}
        const line = (current.readyAtIso && said) || kept || said
        return line ? { headline: line } : {}
      }).catch(warn)
    }
  }

  private putLineAside(todoId: string, line: string): void {
    this.linesBefore.delete(todoId)
    this.linesBefore.set(todoId, line)
    const oldest = this.linesBefore.keys().next().value
    if (this.linesBefore.size > MAX_REMEMBERED_LINES && oldest !== undefined) this.linesBefore.delete(oldest)
  }

  /** The line put aside for a task, once: '' when none was. */
  private takeLineAside(todoId: string): string {
    const line = this.linesBefore.get(todoId) ?? ''
    this.linesBefore.delete(todoId)
    return line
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

  /**
   * A started task got a new title, as when its chat gives a task typed in Tasks a short one: its
   * own chat takes the name too, so Chats says the same. A chat it is worked on here keeps its own.
   */
  private titleChanged({ before, after }: TodoStoreChange): void {
    if (!this.renameChat || !before || !after || before.text === after.text) return
    if (!after.threadId || after.threadId !== before.threadId || after.runHere) return
    void this.renameChat(after.threadId, taskNoteTitle(after.text)).catch(warn)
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
