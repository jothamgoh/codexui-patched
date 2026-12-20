import { isFollowedTodo, type TodoItem } from '../api/chatTasks'
import type { ThreadOutcome } from '../api/threadOutcomes'
import { taskState, type TaskChatPhase, type TaskState } from '../utils/taskStates'
import { compactNotificationText, replySummary } from '../utils/notificationText'
import { isSilentTurn } from '../utils/silentReplies'
import { taskNoteExcerpt, taskNoteText, taskNoteTitle } from '../utils/taskNotes'
import { isCondenseTurn, isFollowUpTurn } from '../utils/turnAlerts'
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
  /**
   * What a task's state reads of those (taskStates.ts): chats waiting for an approval or an answer
   * (`requests`), and chats with an open decision card (`questions`). Without it, every chat
   * waiting on the user reads as asking.
   */
  chatsAsking?: () => Promise<{ requests: ReadonlySet<string>; questions: ReadonlySet<string> }>
  /** Whether a chat stopped at a usage limit, and goes on by itself once usage is back. */
  isPaused?: (threadId: string) => boolean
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

/** What a reply can change on a task that the chat following it wants to hear about (gainedNews). */
type TaskNews = { line: string; steps: string; made: string[]; updates: string[]; ready: boolean }

/**
 * A started task's chat, as the follower sees it. `before` holds how its tasks stood when the
 * first reply since the last note began, by task, so that note can tell what the replies changed;
 * `asked`, the tasks it was handed a follow-up for since (answerAwaited), whose next note carries
 * the answer whatever changed.
 */
type ChatRun = {
  pending: Finish | null
  timer: ReturnType<typeof setTimeout> | null
  before: Map<string, TaskNews> | null
  asked: Set<string>
}

/**
 * How a task is going, as todo_update list, the channels tool and the check-ins tell chats: its one
 * state (taskStates.ts), the same the app shows, when it got there, and what came of it.
 */
export type TaskProgress = {
  state: TaskState
  /** When its chat's last reply ended (Idle, Failed), its result came (Ready for review), or it was done. */
  atIso: string | null
  /** For Idle and Failed: the reply's first sentence or two, or the error; for Ready for review, the task's line. */
  outcome: string
}

/**
 * How a task is going from what is stored alone, when no follower can say how its chat is doing:
 * a started task's chat, or the chat it is worked on in, reads as not known yet.
 */
export function plainTaskProgress(todo: TodoItem, now = Date.now()): TaskProgress {
  const state = taskState(todo, todo.threadId ? 'unknown' : null, { now })
  if (state === 'ready') return { state, atIso: todo.readyAtIso ?? null, outcome: todo.headline?.text ?? '' }
  return { state, atIso: state === 'done' ? todo.completedAtIso : null, outcome: '' }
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

/** A note's say on how T's reply ended, for one of its tasks. */
function finishNote(finish: Finish, chatId: string): Pick<NewTaskNote, 'event' | 'chatId' | 'excerpt' | 'heldForChatId'> {
  return { event: finish.status === 'failed' ? 'failed' : 'finished', chatId, excerpt: taskNoteExcerpt(finish.text), heldForChatId: '' }
}

/** The last reply a completed turn carries (Claude sends it; Codex sends its items on their own). */
function turnReply(turn: Record<string, unknown> | null): string {
  const items = Array.isArray(turn?.items) ? turn.items.map(asRecord) : []
  return items.filter((item) => item?.type === 'agentMessage').map((item) => readString(item?.text).trim()).filter(Boolean).at(-1) ?? ''
}

function taskNews(todo: TodoItem): TaskNews {
  return {
    line: todo.headline?.text ?? '',
    steps: JSON.stringify(todo.steps.map((step) => [step.text, step.status, step.result ?? ''])),
    made: (todo.made ?? []).map((item) => JSON.stringify([item.link.target, item.label, item.detail])),
    updates: todo.updates.map((update) => JSON.stringify([update.text, update.source, update.link?.target ?? null])),
    ready: Boolean(todo.readyAtIso),
  }
}

/**
 * Whether a task gained news since `before`: a new line, a change to its steps, something listed as
 * made, a decision or update, or a result newly waiting for review. Losing its line or its wait for
 * review is no news: a new reply in its chat puts both aside, and gives the line back when it writes
 * none (taskLifecycle.ts).
 */
function gainedNews(before: TaskNews, now: TaskNews): boolean {
  return (now.line !== '' && now.line !== before.line)
    || now.steps !== before.steps
    || now.made.some((item) => !before.made.includes(item))
    || now.updates.some((update) => !before.updates.includes(update))
    || (now.ready && !before.ready)
}

/** Whether a chat queued tasks it starts itself later, which may wait on how another task ends. */
function queuesWork(todos: readonly TodoItem[], threadId: string): boolean {
  return todos.some((todo) => todo.queued?.byThreadId === threadId && !todo.completedAtIso)
}

/**
 * Follows the tasks chats suggest, as Duet does: once the user starts a task, the chat that
 * suggested it (C) hears how the task's chat (T) is doing, but only when there is news, since
 * each note costs C a reply in its feed. Each time T finishes a reply and then stays idle for a
 * short while, so replies in a row make one note, C gets a [Task] note with the start of T's last
 * reply when those replies changed the task (gainedNews) or answer a follow-up C sent T
 * (answerAwaited), and always when one stopped with an error. A reply that changed nothing, such
 * as T answering the user's thanks, sends nothing.
 * Marking the task done or deleting it sends a last note, unless C did it itself:
 * - T marking its own task done mid-reply holds the note for that reply's, and both go as one
 *   message. Should that reply fail, the task opens again and C hears only of the failure.
 * - The user ending it themselves, ticking it done or deleting it, sends nothing: they know, and C
 *   sees it in todo_update list. The mailbox has no way to keep a note for C's next reply without
 *   starting one, so it is dropped. A C with queued tasks still hears, since one may wait on it.
 * - Any other chat ending it stops the following at once: a reply T finished before goes with
 *   the note when it brought news, and one T is still writing sends nothing.
 * Nothing is sent while T waits on the user, who is alerted directly. Notes go out through the
 * chat mailbox, with any inbox answers waiting for C; a note C never takes stops the following.
 */
export class TaskFollower {
  private readonly todos: TaskFollowerOptions['todos']
  private readonly notes: TaskNoteStore
  private readonly mailbox: Pick<ChatMailbox, 'wake'>
  private readonly isWorking: (threadId: string) => boolean
  private readonly chatsWaitingOnUser: () => Promise<Set<string>>
  private readonly chatsAsking: TaskFollowerOptions['chatsAsking']
  private readonly isPaused: (threadId: string) => boolean
  private readonly readOutcomes: TaskFollowerOptions['readOutcomes']
  private readonly publishTodos: (todos: TodoItem[]) => void
  private readonly settleMs: number
  private readonly continuationSettleMs: number
  private readonly now: () => Date
  /** Started to-dos that are not done, by their chat. */
  private tasksByChat = new Map<string, TodoItem[]>()
  /** Chats that work on an open task here among their other work (runHere): how their replies end tells its state, never a note. */
  private hostChats = new Set<string>()
  private readonly runs = new Map<string, ChatRun>()
  /** Each task chat's, and each host chat's, latest finished reply since the server started, for list. */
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
    this.chatsAsking = options.chatsAsking
    this.isPaused = options.isPaused ?? (() => false)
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

  /**
   * Turn events from Codex and Claude, after the mailbox and the turn tracker saw them. The quiet
   * reply that condensed a chat tells its followers nothing.
   */
  handleNotification(notification: Notification): void {
    const params = asRecord(notification.params)
    const threadId = readThreadId(params)
    if (!threadId || isCondenseTurn(params)) return
    switch (notification.method) {
      case 'turn/started':
        // A note due now waits: fire finds the chat working, and this reply's end arms it again.
        this.replies.delete(threadId)
        for (const todo of this.tasksByChat.get(threadId) ?? []) this.rememberBefore(threadId, todo)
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
        const waiting = Boolean(this.runs.get(threadId)?.pending) || this.holdingChats.has(threadId)
        if (Array.isArray(tasks) && tasks.length === 0 && waiting) this.arm(threadId, this.settleMs)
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
    const follows = this.tasksByChat.has(chatId) || this.holdingChats.has(chatId)
    if (!follows && !this.hostChats.has(chatId)) return
    const turn = asRecord(params?.turn)
    const status = readString(turn?.status)
    const reply = this.replies.get(chatId) || turnReply(turn)
    // An interrupted reply is not news: the user stopped it. Nor is T's own reply to [Task] notes
    // about its tasks, which keeps two chats that follow each other from trading notes forever, nor
    // one that said only NO_REPLY, which told the user nothing. A finish noted earlier still goes.
    const ended = status === 'failed' || (status === 'completed' && !isSilentTurn(reply, false))
    if (ended && !isFollowUpTurn(params)) {
      const error = readString(asRecord(turn?.error)?.message).trim()
      const finish: Finish = {
        status,
        text: status === 'failed' ? error || reply || 'The chat stopped with an error.' : reply,
        atIso: this.now().toISOString(),
      }
      this.lastFinishes.set(chatId, finish)
      // A chat that only works on tasks here sends no notes: its finish tells their state alone.
      if (follows) this.run(chatId).pending = finish
    }
    if (this.runs.get(chatId)?.pending || this.holdingChats.has(chatId)) {
      this.arm(chatId, readTurnContinuation(params) ? this.continuationSettleMs : this.settleMs)
    }
  }

  /** Done or deleted by anyone but C: the last note (see the class comment for when it goes). */
  private async todoChanged({ before, after, todos, actorThreadId }: TodoStoreChange): Promise<void> {
    const chatId = before?.threadId ?? ''
    // Read before index() forgets a chat with no open task left: its last reply may go with the note.
    const run = chatId ? this.runs.get(chatId) : undefined
    this.index(todos)
    // Opened again, as when the user writes to a done task's chat: the reply that follows is
    // weighed against the task as it was when done, even if it began before the task opened.
    if (before?.completedAtIso && after?.threadId && !after.completedAtIso && !after.runHere) this.rememberBefore(after.threadId, before)
    if (!before || !isFollowedTodo(before) || !before.suggestedByThreadId) return
    const event = !after ? 'deleted' : after.completedAtIso ? 'done' : null
    // A chat that ended its own task knows: a note would only cost it a turn.
    if (!event || actorThreadId === before.suggestedByThreadId) return
    const note: NewTaskNote = { event, todoId: before.id, title: taskNoteTitle(before.text), chatId: '', excerpt: '', threadId: before.suggestedByThreadId, heldForChatId: '' }
    if (event === 'done' && chatId && actorThreadId === chatId && this.isWorking(chatId)) {
      this.holdingChats.add(chatId)
      await this.notes.add([{ ...note, heldForChatId: chatId }])
      return
    }
    const finish = run?.pending
    const replyNote = finish && (finish.status === 'failed' || run?.asked.has(before.id) || this.gained(run?.before ?? null, before))
      ? [{ ...finishNote(finish, chatId), todoId: before.id, title: note.title, threadId: note.threadId }]
      : []
    if (run && !this.tasksByChat.has(chatId) && !this.holdingChats.has(chatId)) this.forget(chatId)
    // The user ended it themselves, on a page or by approving its review: they know.
    const byUser = event === 'done' ? after?.completedBy?.kind === 'user' : actorThreadId === null
    if (byUser && replyNote.length === 0 && !queuesWork(todos, note.threadId)) return
    await this.notes.add([...replyNote, note])
    this.mailbox.wake(note.threadId)
  }

  /**
   * T has stayed idle: each chat following a task its replies changed hears how the last one
   * ended, as does every chat following one when it failed; then any last note.
   */
  private async fire(chatId: string): Promise<void> {
    const run = this.run(chatId)
    run.timer = null
    if (this.isWorking(chatId)) return
    const finish = run.pending
    const { before, asked } = run
    run.pending = null
    run.before = null
    run.asked = new Set()
    const ending = await this.endingNotes(chatId, finish)
    if (!finish && ending.length === 0) {
      this.holdingChats.delete(chatId)
      if (!this.tasksByChat.has(chatId)) this.runs.delete(chatId)
      return
    }
    if (finish && ending.length === 0 && (await this.chatsWaitingOnUser()).has(chatId)) {
      // The user is asked directly; the next reply, or the task's end, brings the news. A reply
      // begun meanwhile is weighed from where these began.
      run.pending ??= finish
      if (before) run.before = new Map([...run.before ?? [], ...before])
      for (const todoId of asked) run.asked.add(todoId)
      return
    }
    // Read through the store, so a line the reply's end gives back (taskLifecycle.ts) is in.
    const current = finish?.status === 'completed'
      ? new Map((await this.todos.list().catch(() => [])).map((todo) => [todo.id, todo]))
      : new Map<string, TodoItem>()
    const drafts: NewTaskNote[] = []
    if (finish) {
      const base = finishNote(finish, chatId)
      for (const todo of this.tasksByChat.get(chatId) ?? []) {
        if (!isFollowedTodo(todo) || !todo.suggestedByThreadId) continue
        if (finish.status === 'completed' && !asked.has(todo.id) && !this.gained(before, current.get(todo.id) ?? todo)) continue
        drafts.push({ ...base, todoId: todo.id, title: taskNoteTitle(todo.text), threadId: todo.suggestedByThreadId })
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
   * The done notes held for T's reply that still hold. A task T marked done in a reply that then
   * failed opens again, so it shows as failed; a note for a task open again by then (that, or the
   * user writing to T) is taken back.
   */
  private async endingNotes(chatId: string, finish: Finish | null): Promise<StoredTaskNote[]> {
    const held = await this.notes.heldFor(chatId)
    if (held.length === 0) return held
    if (finish?.status === 'failed') {
      for (const note of held) {
        const change = await this.todos.update(note.todoId, (todo) => (
          todo.completedBy?.kind === 'chat' && todo.completedBy.threadId === chatId ? { completed: false } : {}
        )).catch(() => null)
        if (change) this.publishTodos(change.todos)
      }
    }
    const open = new Set((this.tasksByChat.get(chatId) ?? []).map((todo) => todo.id))
    const stale = held.filter((note) => open.has(note.todoId))
    await this.notes.drop(stale.map((note) => note.id))
    return held.filter((note) => !open.has(note.todoId))
  }

  /**
   * How each to-do is going, in its one state (taskStates.ts taskState), as the app shows it: from
   * what is stored and what its chat is doing: waiting on the user's OK or answer, at work, stopped
   * at a usage limit, or how its last reply ended. A chat not seen finishing since the server
   * started is read from its transcript. A task worked on here follows the chat that works on it the
   * same way, but that chat's replies are about more than the task: at rest, it says when or what
   * they said only when the last one failed.
   */
  async progress(todos: readonly TodoItem[]): Promise<Map<string, TaskProgress>> {
    const asking = this.chatsAsking ? await this.chatsAsking() : { requests: await this.chatsWaitingOnUser(), questions: new Set<string>() }
    const now = this.now().getTime()
    const progress = new Map<string, TaskProgress>()
    const unseen: TodoItem[] = []
    /** Its own chat, as taskState reads it, and what that chat's last reply said. */
    const set = (todo: TodoItem, phase: TaskChatPhase | null, finish: { atIso: string | null; outcome: string } | null = null) => {
      const state = taskState(todo, phase, { question: Boolean(todo.threadId && asking.questions.has(todo.threadId)), now })
      const atIso = state === 'done' ? todo.completedAtIso : state === 'ready' ? todo.readyAtIso ?? null : state === 'idle' || state === 'failed' ? finish?.atIso ?? null : null
      const outcome = state === 'ready' ? todo.headline?.text ?? '' : state === 'idle' || state === 'failed' ? finish?.outcome ?? '' : ''
      progress.set(todo.id, { state, atIso, outcome })
    }
    for (const todo of todos) {
      const chatId = todo.threadId
      if (!chatId || todo.completedAtIso || todo.queued) {
        set(todo, null)
        continue
      }
      const finish = this.lastFinishes.get(chatId)
      if (asking.requests.has(chatId)) set(todo, 'asking')
      else if (this.isWorking(chatId)) set(todo, 'working')
      else if (this.isPaused(chatId)) set(todo, 'paused')
      else if (finish?.status === 'failed') set(todo, 'failed', { atIso: finish.atIso, outcome: compactNotificationText(finish.text, 'It stopped with an error.', 200) })
      else if (todo.runHere) set(todo, 'resting')
      else if (finish) set(todo, 'resting', { atIso: finish.atIso, outcome: replySummary(finish.text) })
      else unseen.push(todo)
    }
    const outcomes = unseen.length > 0 && this.readOutcomes
      ? await this.readOutcomes(unseen.flatMap((todo) => todo.threadId ? [todo.threadId] : [])).catch(() => ({}) as Record<string, ThreadOutcome>)
      : {}
    for (const todo of unseen) {
      const outcome = todo.threadId ? outcomes[todo.threadId] : undefined
      set(todo, outcome ? 'resting' : 'unknown', outcome ? { atIso: outcome.completedAt || null, outcome: outcome.body } : null)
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
    const hostChats = new Set<string>()
    for (const todo of todos) {
      if (!todo.threadId || todo.completedAtIso) continue
      // A task worked on here has no chat of its own to follow; the chat it is worked on in tells its state.
      if (todo.runHere) hostChats.add(todo.threadId)
      else tasksByChat.set(todo.threadId, [...tasksByChat.get(todo.threadId) ?? [], todo])
    }
    this.tasksByChat = tasksByChat
    this.hostChats = hostChats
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
      run = { pending: null, timer: null, before: null, asked: new Set() }
      this.runs.set(chatId, run)
    }
    return run
  }

  /**
   * A follow-up for one of T's open tasks reached T (todo_update message): the reply that answers
   * it goes to the chat that follows the task, whatever it changed, since that chat waits for it.
   */
  answerAwaited(chatId: string, todoId: string): void {
    if (this.tasksByChat.get(chatId)?.some((todo) => todo.id === todoId)) this.run(chatId).asked.add(todoId)
  }

  /**
   * How a task stood as T began a reply, unless an earlier reply since the last note already says:
   * replies in a row are weighed together, from before the first.
   */
  private rememberBefore(chatId: string, todo: TodoItem): void {
    const run = this.run(chatId)
    run.before ??= new Map()
    if (!run.before.has(todo.id)) run.before.set(todo.id, taskNews(todo))
  }

  /** Whether T's replies changed the task in a way C wants to hear; true when the follower never saw them begin. */
  private gained(before: ChatRun['before'], todo: TodoItem): boolean {
    const was = before?.get(todo.id)
    return !was || gainedNews(was, taskNews(todo))
  }

  /** Nothing more to tell about this chat: its reply waiting to be told, and its timer, go. */
  private forget(chatId: string): void {
    const run = this.runs.get(chatId)
    if (run?.timer) clearTimeout(run.timer)
    this.runs.delete(chatId)
  }

  private arm(chatId: string, delayMs: number): void {
    const run = this.run(chatId)
    if (run.timer) clearTimeout(run.timer)
    run.timer = setTimeout(() => void this.fire(chatId).catch(warn), delayMs)
    run.timer.unref?.()
  }

}
