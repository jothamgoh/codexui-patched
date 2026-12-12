import type { TodoItem } from '../api/chatTasks'
import type { ThreadOutcome } from '../api/threadOutcomes'
import { compactNotificationText, replySummary } from '../utils/notificationText'
import { taskNoteExcerpt, taskNoteText, taskNoteTitle } from '../utils/taskNotes'
import { isFollowUpTurn } from '../utils/turnAlerts'
import { readTurnContinuation } from '../utils/turnContinuation'
import type { ChatMailbox, MailSource } from './chatMailbox'
import type { NewTaskNote, StoredTaskNote, TaskNoteStore } from './taskNoteStore'
import type { TodoStore, TodoStoreChange } from './todoStore'

type Notification = { method: string; params: unknown }

type TaskFollowerOptions = {
  todos: Pick<TodoStore, 'list' | 'subscribe' | 'update'>
  notes: TaskNoteStore
  /** Sends the notes; the follower hands it them as a source. */
  mailbox: Pick<ChatMailbox, 'addSource' | 'wake'>
  /** Whether a chat is replying now, or running background work it will reply about. */
  isWorking: (threadId: string) => boolean
  /** Chats that wait on the user: for an approval, a question, or an open decision or review card. */
  chatsWaitingOnUser: () => Promise<Set<string>>
  /** The last reply of chats the follower has not seen finish since the server started. */
  readOutcomes?: (threadIds: string[]) => Promise<Record<string, ThreadOutcome>>
  /** Tells open pages the to-dos changed when the follower stops following one. */
  publishTodos: (todos: TodoItem[]) => void
  /** How long a task's chat stays idle before the chat that follows it hears how its reply ended. */
  settleMs?: number
  /** The same after a reply that said its chat carries on by itself, such as after background work. */
  continuationSettleMs?: number
  now?: () => Date
}

/** A reply that ended and that the following chat has not heard about yet. */
type Finish = { status: 'completed' | 'failed'; text: string; atIso: string }

/** A started task's chat, as the follower sees it. */
type ChatRun = { pending: Finish | null; timer: ReturnType<typeof setTimeout> | null }

/** How a task is going, as todo_update list reports it to a chat. */
export type TaskState = 'suggested' | 'not started' | 'working' | 'waiting on the user' | 'started' | 'finished' | 'failed' | 'done'

export type TaskProgress = {
  state: TaskState
  /** When it finished, failed or was done. */
  atIso: string | null
  /** For finished and failed: the reply's first sentence or two, or the error. */
  outcome: string
}

const DEFAULT_SETTLE_MS = 20_000
const DEFAULT_CONTINUATION_SETTLE_MS = 120_000
const MAX_REMEMBERED_REPLIES = 200
const MAX_REMEMBERED_REPLY_LENGTH = 4_000

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readThreadId(params: Record<string, unknown> | null): string {
  return readString(params?.threadId ?? asRecord(params?.thread)?.id).trim()
}

function warn(error: unknown): void {
  console.warn('[task-follow]', error instanceof Error ? error.message : error)
}

/** The last reply a completed turn carries (Claude sends it; Codex sends its items on their own). */
function turnReply(turn: Record<string, unknown> | null): string {
  const items = Array.isArray(turn?.items) ? turn.items.map(asRecord) : []
  return items.filter((item) => item?.type === 'agentMessage').map((item) => readString(item?.text).trim()).filter(Boolean).at(-1) ?? ''
}

/**
 * Whether the chat that suggested a to-do hears how it goes: it is followed, not done, and its
 * own chat is another chat, since a chat is never told about itself.
 */
export function isFollowed(todo: TodoItem): boolean {
  return todo.follow && Boolean(todo.suggestedByThreadId) && todo.suggestedByThreadId !== todo.threadId && !todo.completedAtIso
}

/**
 * Follows the tasks chats suggest, as Duet does: once the user starts a task, the chat that
 * suggested it (C) hears how the task's chat (T) is doing. Each time T finishes a reply and then
 * stays idle for a short while, so replies in a row make one note, C gets a [Task] note with the
 * start of T's last reply, or the error it stopped with. Marking the task done or deleting it,
 * by anyone, sends a last note; when T is still replying, that note waits for T's reply note.
 * Nothing is sent while T waits on the user, who is alerted directly. Notes go out through the
 * chat mailbox, with any inbox answers waiting for C; a note C never takes stops the following.
 */
export class TaskFollower {
  private readonly todos: TaskFollowerOptions['todos']
  private readonly notes: TaskNoteStore
  private readonly mailbox: Pick<ChatMailbox, 'wake'>
  private readonly isWorking: (threadId: string) => boolean
  private readonly chatsWaitingOnUser: () => Promise<Set<string>>
  private readonly readOutcomes: TaskFollowerOptions['readOutcomes']
  private readonly publishTodos: (todos: TodoItem[]) => void
  private readonly settleMs: number
  private readonly continuationSettleMs: number
  private readonly now: () => Date
  /** Started to-dos that are not done, by their chat. */
  private tasksByChat = new Map<string, TodoItem[]>()
  private readonly runs = new Map<string, ChatRun>()
  /** Each task chat's latest finished reply since the server started, for list. */
  private readonly lastFinishes = new Map<string, Finish>()
  /** Chats with a done or deleted note held until their reply's note. */
  private readonly holdingChats = new Set<string>()
  /** Each chat's latest reply in its current turn, for replies whose completion does not repeat it. */
  private readonly replies = new Map<string, string>()
  private unsubscribe: (() => void) | null = null

  constructor(options: TaskFollowerOptions) {
    this.todos = options.todos
    this.notes = options.notes
    this.mailbox = options.mailbox
    this.isWorking = options.isWorking
    this.chatsWaitingOnUser = options.chatsWaitingOnUser
    this.readOutcomes = options.readOutcomes
    this.publishTodos = options.publishTodos
    this.settleMs = options.settleMs ?? DEFAULT_SETTLE_MS
    this.continuationSettleMs = options.continuationSettleMs ?? DEFAULT_CONTINUATION_SETTLE_MS
    this.now = options.now ?? (() => new Date())
    options.mailbox.addSource(this.mail)
  }

  /** Notes ready to go, as the mailbox sends them; a note that fails for good stops its following. */
  private readonly mail: MailSource = {
    waiting: async () => (await this.notes.ready()).map((note) => ({
      id: note.id,
      threadId: note.threadId,
      text: taskNoteText(note),
      atIso: note.createdAtIso,
    })),
    record: async (parts, error) => {
      const changed = await this.notes.recordDelivery(parts.map((part) => part.id), error)
      for (const note of changed) if (note.delivery.state === 'failed') await this.stopFollowing(note)
    },
    // The task's own chat alerted the user already.
    quiet: true,
  }

  async start(): Promise<void> {
    this.unsubscribe ??= this.todos.subscribe((change) => void this.todoChanged(change).catch(warn))
    this.index(await this.todos.list())
    // Notes held for a reply that a restart ended go now.
    for (const note of await this.notes.release()) this.mailbox.wake(note.threadId)
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const run of this.runs.values()) if (run.timer) clearTimeout(run.timer)
    this.runs.clear()
  }

  /** Turn events from Codex and Claude, after the mailbox and the turn tracker saw them. */
  handleNotification(notification: Notification): void {
    const params = asRecord(notification.params)
    const threadId = readThreadId(params)
    if (!threadId) return
    switch (notification.method) {
      case 'turn/started':
        this.replies.delete(threadId)
        this.disarm(threadId)
        return
      case 'item/completed':
        this.rememberReply(threadId, params)
        return
      case 'turn/completed':
        this.turnCompleted(threadId, params)
        return
      case 'thread/backgroundTasks/updated': {
        // Background work a reply waited on is over: a note that waited for it may go.
        const tasks = params?.tasks
        if (Array.isArray(tasks) && tasks.length === 0 && this.runs.get(threadId)?.pending) this.arm(threadId, this.settleMs)
      }
    }
  }

  private rememberReply(threadId: string, params: Record<string, unknown> | null): void {
    const item = asRecord(params?.item)
    const text = readString(item?.text).trim()
    if (item?.type !== 'agentMessage' || !text) return
    this.replies.delete(threadId)
    this.replies.set(threadId, text.slice(0, MAX_REMEMBERED_REPLY_LENGTH))
    const oldest = this.replies.keys().next().value
    if (this.replies.size > MAX_REMEMBERED_REPLIES && oldest !== undefined) this.replies.delete(oldest)
  }

  private turnCompleted(chatId: string, params: Record<string, unknown> | null): void {
    if (!this.tasksByChat.has(chatId) && !this.holdingChats.has(chatId)) return
    const turn = asRecord(params?.turn)
    const status = readString(turn?.status)
    // An interrupted reply is not news: the user stopped it. Nor is T's own reply to [Task] notes
    // about its tasks, which keeps two chats that follow each other from trading notes forever.
    // A finish noted earlier still goes.
    if ((status === 'completed' || status === 'failed') && !isFollowUpTurn(params)) {
      const reply = this.replies.get(chatId) || turnReply(turn)
      const error = readString(asRecord(turn?.error)?.message).trim()
      const finish: Finish = {
        status,
        text: status === 'failed' ? error || reply || 'The chat stopped with an error.' : reply,
        atIso: this.now().toISOString(),
      }
      this.run(chatId).pending = finish
      this.lastFinishes.set(chatId, finish)
    }
    if (this.runs.get(chatId)?.pending || this.holdingChats.has(chatId)) {
      this.arm(chatId, readTurnContinuation(params) ? this.continuationSettleMs : this.settleMs)
    }
  }

  /** Done or deleted, by anyone: the last note. It waits for the reply its chat is working on. */
  private async todoChanged({ before, after, todos }: TodoStoreChange): Promise<void> {
    this.index(todos)
    if (!before || !isFollowed(before) || !before.suggestedByThreadId) return
    const event = !after ? 'deleted' : after.completedAtIso ? 'done' : null
    if (!event) return
    const chatId = before.threadId ?? ''
    const run = chatId ? this.runs.get(chatId) : undefined
    const hold = Boolean(chatId) && (this.isWorking(chatId) || Boolean(run?.pending) || Boolean(run?.timer))
    if (hold) this.holdingChats.add(chatId)
    await this.notes.add([{
      event,
      todoId: before.id,
      title: taskNoteTitle(before.text),
      chatId: '',
      excerpt: '',
      threadId: before.suggestedByThreadId,
      heldForChatId: hold ? chatId : '',
    }])
    if (!hold) this.mailbox.wake(before.suggestedByThreadId)
    else if (!this.isWorking(chatId) && !run?.timer) this.arm(chatId, this.settleMs)
  }

  /** T has stayed idle: each chat following its tasks hears how its reply ended, then any last note. */
  private async fire(chatId: string): Promise<void> {
    const run = this.run(chatId)
    run.timer = null
    if (this.isWorking(chatId)) return
    const finish = run.pending
    run.pending = null
    const ending = await this.notes.heldFor(chatId)
    if (!finish && ending.length === 0) return
    if (finish && ending.length === 0 && (await this.chatsWaitingOnUser()).has(chatId)) {
      // The user is asked directly; the next reply, or the task's end, brings the news.
      run.pending ??= finish
      return
    }
    const drafts: NewTaskNote[] = []
    if (finish) {
      const base = { event: finish.status === 'failed' ? 'failed' as const : 'finished' as const, chatId, excerpt: taskNoteExcerpt(finish.text), heldForChatId: '' }
      for (const todo of this.tasksByChat.get(chatId) ?? []) {
        if (isFollowed(todo) && todo.suggestedByThreadId) drafts.push({ ...base, todoId: todo.id, title: taskNoteTitle(todo.text), threadId: todo.suggestedByThreadId })
      }
      for (const note of ending) {
        if (!drafts.some((draft) => draft.todoId === note.todoId)) drafts.push({ ...base, todoId: note.todoId, title: note.title, threadId: note.threadId })
      }
    }
    await this.notes.add(drafts)
    const released = ending.length > 0 ? await this.notes.release(chatId) : []
    this.holdingChats.delete(chatId)
    if (!this.tasksByChat.has(chatId)) this.runs.delete(chatId)
    for (const threadId of new Set([...drafts, ...released].map((note) => note.threadId))) this.mailbox.wake(threadId)
  }

  /**
   * How each to-do is going: not started yet, its chat working or waiting on the user, how its
   * chat's last reply ended, or done. A chat not seen finishing since the server started is read
   * from its transcript.
   */
  async progress(todos: readonly TodoItem[]): Promise<Map<string, TaskProgress>> {
    const waiting = await this.chatsWaitingOnUser()
    const progress = new Map<string, TaskProgress>()
    const unseen: Array<{ todoId: string; chatId: string }> = []
    for (const todo of todos) {
      const chatId = todo.threadId
      const set = (state: TaskState, atIso: string | null = null, outcome = '') => progress.set(todo.id, { state, atIso, outcome })
      const finish = chatId ? this.lastFinishes.get(chatId) : undefined
      if (todo.completedAtIso) set('done', todo.completedAtIso)
      else if (!chatId) set(todo.suggestedByThreadId ? 'suggested' : 'not started')
      else if (this.isWorking(chatId)) set('working')
      else if (waiting.has(chatId)) set('waiting on the user')
      else if (finish?.status === 'failed') set('failed', finish.atIso, compactNotificationText(finish.text, 'It stopped with an error.', 200))
      else if (finish) set('finished', finish.atIso, replySummary(finish.text))
      else unseen.push({ todoId: todo.id, chatId })
    }
    const outcomes = unseen.length > 0 && this.readOutcomes
      ? await this.readOutcomes(unseen.map((entry) => entry.chatId)).catch(() => ({}) as Record<string, ThreadOutcome>)
      : {}
    for (const { todoId, chatId } of unseen) {
      const outcome = outcomes[chatId]
      progress.set(todoId, outcome ? { state: 'finished', atIso: outcome.completedAt || null, outcome: outcome.body } : { state: 'started', atIso: null, outcome: '' })
    }
    return progress
  }

  private async stopFollowing(note: StoredTaskNote): Promise<void> {
    console.warn(`[task-follow] Stopped following "${note.title}" (task ${note.todoId}): chat ${note.threadId} did not take its notes (${note.delivery.state === 'failed' ? note.delivery.lastError : ''}).`)
    const change = await this.todos.update(note.todoId, { follow: false }).catch(() => null)
    if (change) this.publishTodos(change.todos)
  }

  private index(todos: TodoItem[]): void {
    const tasksByChat = new Map<string, TodoItem[]>()
    for (const todo of todos) {
      if (todo.threadId && !todo.completedAtIso) tasksByChat.set(todo.threadId, [...tasksByChat.get(todo.threadId) ?? [], todo])
    }
    this.tasksByChat = tasksByChat
    for (const [chatId, run] of this.runs) {
      if (!tasksByChat.has(chatId) && !this.holdingChats.has(chatId) && !run.timer) this.runs.delete(chatId)
    }
    for (const chatId of this.lastFinishes.keys()) {
      if (!todos.some((todo) => todo.threadId === chatId)) this.lastFinishes.delete(chatId)
    }
  }

  private run(chatId: string): ChatRun {
    let run = this.runs.get(chatId)
    if (!run) {
      run = { pending: null, timer: null }
      this.runs.set(chatId, run)
    }
    return run
  }

  private arm(chatId: string, delayMs: number): void {
    const run = this.run(chatId)
    if (run.timer) clearTimeout(run.timer)
    run.timer = setTimeout(() => void this.fire(chatId).catch(warn), delayMs)
    run.timer.unref?.()
  }

  private disarm(chatId: string): void {
    const run = this.runs.get(chatId)
    if (run?.timer) clearTimeout(run.timer)
    if (run) run.timer = null
  }
}
