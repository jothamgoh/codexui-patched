import type { TodoItem } from '../api/chatTasks'
import { linkedChatIds, todoChatMessage } from '../utils/inboxTasks'
import { taskNoteTitle } from '../utils/taskNotes'
import { buildHandover } from './channelHandover'
import type { ChannelHistory } from './channelHistory'
import { unavailableWords, type ModelUnavailable, type StartedChat } from './proactiveChats'
import type { TodoStore } from './todoStore'

/**
 * Moving a started task to another model. CodexUI starts a new chat on the model Jo picked, in the
 * task's folder, opened with a handover built from the task's chats (its brief as it stands now, the
 * newest condensed version and the latest messages, sized to the new model: channelHandover.ts),
 * and points the task at it. The chat before stays readable as the task's earlier chat
 * (TodoItem.earlierChats), and from then on stops acting for the task: the follower, the lifecycle
 * and Archive follow the task's chat, and mail for the earlier chat goes to the new one
 * (taskOfEarlierChat). Always through a new chat, whatever agent either runs on, so a move reads
 * the same every time; within one agent, the composer's picker switches a chat's model in place.
 * Never mid-reply, nor while the chat waits on Jo: he hears why, and tries again after.
 */

/** Why a move can't go ahead, in words the page shows as they are, with the status the route answers. */
export class TaskMoveRefusal extends Error {
  constructor(readonly status: 400 | 404 | 409 | 503, message: string, readonly unavailable: { model: string; backup: string | null } | null = null) {
    super(message)
  }
}

export type TaskMove = { todo: TodoItem; todos: TodoItem[]; threadId: string }

type TaskMovesOptions = {
  todos: Pick<TodoStore, 'list' | 'update'>
  /** Starts the task's new chat on `model`, in `cwd`, named `name`, sent `message` first (proactiveChats.start). */
  startChat: (input: { cwd: string; name: string; message: string; model: string }) => Promise<StartedChat>
  /** Deletes a new chat the task couldn't move to after all. */
  deleteChat: (threadId: string) => Promise<void>
  /** Whether a model is one the agents list now. */
  modelListed: (model: string) => Promise<boolean>
  /** Null when the model can take a new chat now; else why not, and a backup that could (proactiveChats.unavailable). */
  unavailable: (model: string) => Promise<ModelUnavailable | null>
  /** Reads chats where they live, as plain history. */
  history: Pick<ChannelHistory, 'readChats'>
  /** Whether a chat is replying now, or running background work it will reply about. */
  busy: (threadId: string) => boolean
  /** Whether a chat waits on Jo: for an approval, a question, or a decision card. */
  waitingOnUser: (threadId: string) => Promise<boolean>
  /** A chat's folder, for a task saved without one. */
  readThreadCwd: (threadId: string) => Promise<string | null>
  /** A model's context window in tokens, for the handover's size; null when unknown. */
  contextWindowOf: (model: string) => Promise<number | null>
  /** A chat's title, for the chats the brief links to; '' when it has none. */
  chatTitle: (threadId: string) => Promise<string>
  /** The chat before stops going on by itself, as a Claude chat paused at a usage limit would. */
  release?: (threadId: string) => Promise<void>
  /**
   * The new chat started on its handover (reply `turnId`), and the task is about to point at it.
   * Called before the task does, so the lifecycle keeps the task's line through the handover reply.
   */
  handingOver?: (move: { todoId: string; from: string; to: string; turnId: string }) => void
  /** The task points at its new chat: tells open pages, and sends the earlier chat's waiting mail on. */
  moved?: (move: { todos: TodoItem[]; from: string; to: string }) => void
  timeZone: () => string
}

export type TaskMoves = ReturnType<typeof createTaskMoves>

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createTaskMoves(options: TaskMovesOptions) {
  /** Task chats moving now: their mail waits until the task points at its new chat (ChatMailbox.isReplying). */
  const moving = new Set<string>()

  /** Throws why a task can't move at all; answers its chat. */
  const chatOf = (todo: TodoItem): string => {
    if (todo.completedAtIso) throw new TaskMoveRefusal(409, `“${todo.text}” is done. Bring it back before moving it.`)
    if (todo.runHere) throw new TaskMoveRefusal(409, `“${todo.text}” is worked on in another chat, which keeps its own model.`)
    if (!todo.threadId) throw new TaskMoveRefusal(409, `“${todo.text}” hasn’t started yet. Pick its model as you start it.`)
    if (moving.has(todo.threadId)) throw new TaskMoveRefusal(409, `“${todo.text}” is moving already.`)
    return todo.threadId
  }

  /** Throws why the task can't move to `model` now. */
  const checkNow = async (from: string, model: string): Promise<void> => {
    if (!(await options.modelListed(model))) throw new TaskMoveRefusal(400, 'That model isn’t in the model list now. Pick another.')
    if (options.busy(from)) throw new TaskMoveRefusal(409, 'Its chat is replying now. Try again once the reply has finished.')
    if (await options.waitingOnUser(from)) throw new TaskMoveRefusal(409, 'Its chat is waiting for your answer. Answer it first, then try again.')
    const unavailable = await options.unavailable(model)
    if (unavailable) throw new TaskMoveRefusal(503, unavailableWords(unavailable, 'move'), { model, backup: unavailable.backup })
  }

  /** The handover for the task's new chat: its brief as it stands now, and what its chats said. */
  const handoverFor = async (todo: TodoItem, from: string, model: string) => {
    const chats = [...(todo.earlierChats ?? []).map((chat) => chat.threadId), from]
    const titles = new Map(await Promise.all(linkedChatIds(todo).map(async (id) => [id, await options.chatTitle(id).catch(() => '')] as const)))
    const [histories, contextWindow] = await Promise.all([
      options.history.readChats(chats),
      options.contextWindowOf(model).catch(() => null),
    ])
    const handover = buildHandover({
      task: { name: todo.text, brief: todoChatMessage(todo, (id) => titles.get(id) ?? '') },
      histories,
      forThreadId: '',
      seenUntilMs: 0,
      contextWindow,
      timeZone: options.timeZone(),
      // A chat that stopped mid-task, as one out of usage does, is answered by the new one.
      answer: true,
    })
    if (!handover) throw new Error('the task has nothing to hand over')
    return handover
  }

  /**
   * Moves a started task to a new chat on `model`, handed its conversation. Throws a
   * TaskMoveRefusal saying why when it can't, and leaves the task as it was.
   */
  const move = async (todoId: string, model: string): Promise<TaskMove> => {
    const todo = (await options.todos.list()).find((entry) => entry.id === todoId)
    if (!todo) throw new TaskMoveRefusal(404, 'No to-do has this id.')
    const from = chatOf(todo)
    // Claimed at once, so a second move of the same task is refused while this one checks.
    moving.add(from)
    try {
      await checkNow(from, model.trim())
      const handover = await handoverFor(todo, from, model.trim())
      // Jo may have written to it while its history was read.
      if (options.busy(from)) throw new TaskMoveRefusal(409, 'Its chat is replying now. Try again once the reply has finished.')
      const cwd = todo.cwd ?? await options.readThreadCwd(from).catch(() => null)
      if (!cwd) throw new TaskMoveRefusal(409, `“${todo.text}” has no folder to run in. Start it again from its page.`)
      let started: StartedChat
      try {
        started = await options.startChat({ cwd, name: taskNoteTitle(todo.text), message: handover.text, model: model.trim() })
      } catch (error) {
        throw new TaskMoveRefusal(503, `Couldn’t move it: ${errorMessage(error)}`)
      }
      options.handingOver?.({ todoId, from, to: started.threadId, turnId: started.turnId })
      const change = await options.todos.update(todoId, (current) => {
        if (current.threadId !== from || current.completedAtIso) throw new TaskMoveRefusal(409, `“${current.text}” changed while it moved. Try again.`)
        return { moveChat: started.threadId }
      }).catch(async (error: unknown) => {
        await options.deleteChat(started.threadId).catch(() => undefined)
        throw error
      })
      if (!change) {
        await options.deleteChat(started.threadId).catch(() => undefined)
        throw new TaskMoveRefusal(404, 'No to-do has this id.')
      }
      await options.release?.(from).catch((error: unknown) => {
        console.warn(`[task-moves] Chat ${from} may still go on by itself:`, errorMessage(error))
      })
      console.log(`[task-moves] "${todo.text}" moved from chat ${from} to ${started.threadId} on ${started.model}: the handover gave ${String(handover.kept)} messages${handover.condensed ? ' and a condensed version' : ''} in ${String(handover.tokens)} tokens, leaving out ${String(handover.leftOut)}.`)
      options.moved?.({ todos: change.todos, from, to: started.threadId })
      return { todo: change.todo, todos: change.todos, threadId: started.threadId }
    } finally {
      moving.delete(from)
    }
  }

  return {
    move,
    /** Whether this chat's task is moving to a new chat now: mail for it waits until it has. */
    isMoving: (threadId: string): boolean => moving.has(threadId),
  }
}
