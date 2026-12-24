import type { IncomingMessage, ServerResponse } from 'node:http'
import { TODOS_UPDATED_METHOD, type TodoComment, type TodoItem } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID } from '../types/channels'
import { agentNameForThreadId } from '../utils/chatProvider'
import { stepKey, tickedSteps } from '../utils/taskSteps'
import { readReasoningEffort } from './chatMailbox'
import { unavailableWords, type ModelUnavailable } from './proactiveChats'
import { duplicateKey, parseNewTodo, parseTodoPatch, TodoInputError, type NewTodo, type TodoStore, type TodoStorePatch } from './todoStore'
import { TaskMoveRefusal, type TaskMoves } from './taskMoves'
import type { StartedTask, StartTaskInput } from './todoTool'

/**
 * What starting a task from a page needs: Tasks' composer sends Jo's words to start at once, and a
 * row's Start starts a task he has. The task's chat is a new chat, as todo_update start makes.
 */
export type PageTaskStarts = {
  /** Throws, in words the page can show, unless a task's chat can start now (proactiveChats.ready). */
  ready: () => Promise<void>
  /** Starts a task now in a new chat with its brief (todoTool.startTask). */
  start: (input: StartTaskInput) => Promise<StartedTask>
  /** Checks the folder a task's chat would run in and answers the path to use, or throws why it can't. */
  checkFolder: (cwd: string) => Promise<string>
  /** The folder a channel's tasks run in; Everything's for null. */
  channelFolder: (channelId: string | null) => Promise<string | null>
  /** Whether a model is one the agents list now: a page picks only those. */
  modelListed: (model: string) => Promise<boolean>
  /** Null when a model Jo picked can take a new chat now; else why not, and a backup that could (proactiveChats.ts). */
  unavailable: (model: string) => Promise<ModelUnavailable | null>
}

type ChatTaskRouteOptions = {
  todos: TodoStore
  emitLocalNotification: (method: string, params: unknown) => void
  /** Whether a channel has this id, for a to-do added in a channel's Tasks view. */
  channelExists?: (channelId: string) => Promise<boolean>
  /** Starting tasks from a page; without it, POST /codex-api/todos/start is refused. */
  starts?: PageTaskStarts
  /** Moving a started task to another model (taskMoves.ts); without it, POST /codex-api/todos/:id/move is refused. */
  moves?: Pick<TaskMoves, 'move'>
  /**
   * Hands Jo's comment on a task worked on in another chat (runHere) to that chat, through the chat
   * mailbox, naming the task; without it, the comment stays on the task alone.
   */
  replyToWorkingChat?: (todo: TodoItem, comment: TodoComment) => Promise<void>
}

type RouteAnswer = { status: number; payload: unknown }

const TODO_PATH = /^\/codex-api\/todos\/([^/]+)$/u
const TODO_STEP_PATH = /^\/codex-api\/todos\/([^/]+)\/steps\/(\d+)$/u
const TODO_COMMENTS_PATH = /^\/codex-api\/todos\/([^/]+)\/comments$/u
const TODO_COMMENT_PATH = /^\/codex-api\/todos\/([^/]+)\/comments\/(\d+)$/u
const TODO_MOVE_PATH = /^\/codex-api\/todos\/([^/]+)\/move$/u

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

/** A malformed escape names no to-do. */
function decodeTodoId(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return ''
  }
}

/** A new or moved to-do's channel: null for Everything, else a channel that exists. */
async function readChannelId(value: unknown, channelExists: ((channelId: string) => Promise<boolean>) | undefined): Promise<string | null> {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError('channelId must be a channel id or null.')
  const channelId = value.trim()
  if (!channelId || channelId === EVERYTHING_CHANNEL_ID) return null
  if (!channelExists || !(await channelExists(channelId))) throw new TodoInputError('This channel no longer exists.')
  return channelId
}

/** A tick's body: { done, text? }, where text is the item's words as the page shows them. */
function readTick(body: unknown): { done: boolean; text: string | null } {
  const record = asRecord(body)
  if (typeof record?.done !== 'boolean') throw new TodoInputError('done must be true or false.')
  if (record.text !== undefined && typeof record.text !== 'string') throw new TodoInputError('text must be the item’s words.')
  return { done: record.done, text: typeof record.text === 'string' ? record.text : null }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A string field the page may leave out; null when it did. Anything else but words is refused. */
function optionalWords(body: unknown, field: string, what: string): string | null {
  const value = asRecord(body)?.[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError(`${field} must be ${what}.`)
  return value.trim() || null
}


/**
 * The user's words as a task's title: its first letter a capital when the first word is all lower
 * case ("make me a packing list" is "Make me a packing list"); a word such as "iPhone" stays.
 */
export function titleFromWords(text: string): string {
  return /^\p{Ll}[\p{Ll}\p{M}'’-]*(?![\p{L}\p{N}])/u.test(text) ? `${text.charAt(0).toLocaleUpperCase()}${text.slice(1)}` : text
}

/** An open task in the channel with the same words that has a chat at work on it already. */
function runningDuplicate(todos: readonly TodoItem[], text: string, channelId: string | null): TodoItem | null {
  const key = duplicateKey(text)
  return todos.find((todo) => !todo.completedAtIso && todo.threadId && (todo.channelId ?? null) === channelId && duplicateKey(todo.text) === key) ?? null
}

/** The parsed body, or undefined when it is empty or not JSON. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Uint8Array[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return undefined
  }
}

/**
 * The routes behind src/api/chatTasks.ts. Every change answers with the whole new state and
 * broadcasts it to open pages. Resolves false for any other request.
 */
export function createChatTaskRoutes(options: ChatTaskRouteOptions) {
  const { todos, emitLocalNotification, channelExists, starts, moves, replyToWorkingChat } = options

  /**
   * POST /codex-api/todos/:id/move { model }: the started task moves to a new chat on `model`, a
   * model the agents list, handed its conversation (taskMoves.ts). Answers `{ data: { todo, todos,
   * threadId } }`, or `{ error }` in words the page shows, with `unavailable: { model, backup }`
   * when the model can't run now.
   */
  const moveTask = async (id: string, body: unknown): Promise<RouteAnswer> => {
    if (!moves) return { status: 501, payload: { error: 'Tasks can’t move from here.' } }
    const model = optionalWords(body, 'model', 'a model’s name')
    if (!model) return { status: 400, payload: { error: 'Pick the model to move it to.' } }
    try {
      const moved = await moves.move(id, model)
      return { status: 200, payload: { data: moved } }
    } catch (error) {
      if (!(error instanceof TaskMoveRefusal)) return { status: 502, payload: { error: `Couldn’t move it: ${errorText(error)}` } }
      return { status: error.status, payload: { error: error.message, ...(error.unavailable ? { unavailable: error.unavailable } : {}) } }
    }
  }

  /**
   * POST /codex-api/todos/start: `{ todoId }` starts a task the user has, or `{ text, note?,
   * dueAtIso?, channelId? }` adds one in their words and starts it, as Duet's Tasks composer does.
   * Its chat runs in the task's folder, else its channel's, and no chat follows it. The Start sheet
   * adds what Jo set there: `message`, the first message as he edited it; `cwd`, the folder; and
   * `model`, one the agents list, which must be able to run now: it is never switched for a backup;
   * and `effort`, in place of the one tasks start at.
   * Answers `{ data: { todo, todos, threadId } }`, or `{ error }` in words the page shows, with
   * `unavailable: { model, backup }` when the model picked can't run now.
   */
  const startFromPage = async (body: unknown): Promise<RouteAnswer> => {
    if (!starts) return { status: 501, payload: { error: 'Tasks can’t start from here.' } }
    const model = optionalWords(body, 'model', 'a model’s name')
    const message = optionalWords(body, 'message', 'the first message’s words')
    const pickedFolder = optionalWords(body, 'cwd', 'a folder’s full path')
    const askedEffort = optionalWords(body, 'effort', 'an effort, such as "high"')
    const effort = askedEffort ? readReasoningEffort(askedEffort) : null
    if (askedEffort && !effort) return { status: 400, payload: { error: 'effort must be an effort, such as "high".' } }
    if (model && !(await starts.modelListed(model))) return { status: 400, payload: { error: 'That model isn’t in the model list now. Pick another.' } }
    const todoId = typeof asRecord(body)?.todoId === 'string' ? (asRecord(body)?.todoId as string).trim() : ''
    const current = await todos.list()
    let target: { todoId: string } | { create: NewTodo }
    let channelId: string | null
    let folder: string | null = null
    if (todoId) {
      const todo = current.find((entry) => entry.id === todoId)
      if (!todo) return { status: 404, payload: { error: 'No to-do has this id.' } }
      if (todo.completedAtIso) return { status: 409, payload: { error: `“${todo.text}” is done. Bring it back before starting it again.` } }
      if (todo.threadId) return { status: 409, payload: { error: `“${todo.text}” has started already.` } }
      target = { todoId }
      channelId = todo.channelId ?? null
      folder = todo.cwd
    } else {
      const parsed = parseNewTodo(body)
      const input = { ...parsed, text: titleFromWords(parsed.text) }
      channelId = await readChannelId(asRecord(body)?.channelId, channelExists)
      const running = runningDuplicate(current, input.text, channelId)
      if (running) return { status: 409, payload: { error: `“${running.text}” is on your list already, and ${agentNameForThreadId(running.threadId)} is on it.` } }
      target = { create: { ...input, channelId } }
    }
    folder = pickedFolder ?? folder ?? await starts.channelFolder(channelId)
    if (!folder) return { status: 400, payload: { error: 'Couldn’t start it: its channel has no folder to run in. Pick one in the channel’s settings.' } }
    let cwd: string
    try {
      cwd = await starts.checkFolder(folder)
    } catch (error) {
      return { status: 400, payload: { error: `Couldn’t start it: its folder, ${folder}, can’t be used. ${errorText(error)}` } }
    }
    // Asked first, so the agent's own reason reaches the page and nothing is added.
    try {
      const unavailable = model ? await starts.unavailable(model) : null
      if (unavailable) return { status: 503, payload: { error: unavailableWords(unavailable, 'start'), unavailable: { model, backup: unavailable.backup } } }
      if (!model) await starts.ready()
    } catch (error) {
      return { status: 503, payload: { error: errorText(error) } }
    }
    try {
      // Words typed in the composer are the task's title until its chat gives it a short one.
      const started = await starts.start({
        ...target,
        threadId: null,
        cwd,
        ...('create' in target ? { retitle: true } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(message ? { message } : {}),
      })
      const list = await todos.list()
      emitLocalNotification(TODOS_UPDATED_METHOD, { todos: list })
      return { status: 200, payload: { data: { todo: started.todo, todos: list, threadId: started.threadId } } }
    } catch (error) {
      return { status: 502, payload: { error: `Couldn’t start it: ${errorText(error)}` } }
    }
  }

  /** A page's changes to a to-do; `channelId` moves it, to a channel that exists or to Everything (null). */
  const readPagePatch = async (body: unknown): Promise<TodoStorePatch> => {
    const patch = parseTodoPatch(body)
    const record = asRecord(body)
    return record && 'channelId' in record ? { ...patch, channelId: await readChannelId(record.channelId, channelExists) } : patch
  }

  /**
   * PATCH /codex-api/todos/:id/steps/:index { done, text? }: ticks one item of a to-do's checklist
   * (done), or unticks it, and tells open pages. With `text`, the item there must have those words,
   * so a list a chat changed meanwhile is never ticked in the wrong place. Ticking the last item
   * leaves the to-do open: the user closes it. Answers [status, payload].
   */
  const tickStep = async (id: string, index: number, body: unknown): Promise<[number, unknown]> => {
    const { done, text } = readTick(body)
    const change = await todos.update(id, (current) => {
      const step = current.steps[index]
      if (!step || (text !== null && stepKey(step.text) !== stepKey(text))) {
        throw new TodoInputError('This list changed while it was showing. Look at it again and tick the item once more.')
      }
      return { steps: tickedSteps(current.steps, index, done) }
    })
    if (!change) return [404, { error: 'No to-do has this id.' }]
    emitLocalNotification(TODOS_UPDATED_METHOD, { todos: change.todos })
    return [200, { data: change }]
  }

  /**
   * POST /codex-api/todos/:id/comments { text }: Jo's comment on a task, stamped now; DELETE
   * /codex-api/todos/:id/comments/:index { text } deletes one, whose words must be `text`. Only a
   * page writes them, never a chat. Answers [status, payload] and tells open pages.
   */
  const changeComment = async (id: string, change: () => ReturnType<TodoStore['addComment']>): Promise<[number, unknown]> => {
    const done = await change()
    if (!done) return [404, { error: 'No to-do has this id.' }]
    emitLocalNotification(TODOS_UPDATED_METHOD, { todos: done.todos })
    return [200, { data: done }]
  }

  const handleTodoRoute = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === '/codex-api/todos' && req.method === 'GET') {
      sendJson(res, 200, { data: { todos: await todos.list() } })
      return true
    }
    if (url.pathname === '/codex-api/todos/start' && req.method === 'POST') {
      const { status, payload } = await startFromPage(await readJsonBody(req))
      sendJson(res, status, payload)
      return true
    }
    if (url.pathname === '/codex-api/todos' && req.method === 'POST') {
      const body = await readJsonBody(req)
      const input = parseNewTodo(body)
      const change = await todos.create({ ...input, text: titleFromWords(input.text), channelId: await readChannelId(asRecord(body)?.channelId, channelExists) })
      emitLocalNotification(TODOS_UPDATED_METHOD, { todos: change.todos })
      sendJson(res, 200, { data: change })
      return true
    }
    const tick = TODO_STEP_PATH.exec(url.pathname)
    if (tick && req.method === 'PATCH') {
      sendJson(res, ...await tickStep(decodeTodoId(tick[1] ?? ''), Number(tick[2]), await readJsonBody(req)))
      return true
    }
    const move = TODO_MOVE_PATH.exec(url.pathname)
    if (move && req.method === 'POST') {
      const { status, payload } = await moveTask(decodeTodoId(move[1] ?? ''), await readJsonBody(req))
      sendJson(res, status, payload)
      return true
    }
    const comments = TODO_COMMENTS_PATH.exec(url.pathname)
    if (comments && req.method === 'POST') {
      const text = asRecord(await readJsonBody(req))?.text
      const id = decodeTodoId(comments[1] ?? '')
      sendJson(res, ...await changeComment(id, async () => {
        const done = await todos.addComment(id, typeof text === 'string' ? text : '')
        // Worked on in another chat: what Jo wrote is a reply to that chat, which goes out once it isn't replying.
        const comment = done?.todo.comments?.at(-1)
        if (done && comment && done.todo.runHere && done.todo.threadId && !done.todo.completedAtIso) await replyToWorkingChat?.(done.todo, comment)
        return done
      }))
      return true
    }
    const comment = TODO_COMMENT_PATH.exec(url.pathname)
    if (comment && req.method === 'DELETE') {
      const text = asRecord(await readJsonBody(req))?.text
      if (typeof text !== 'string') throw new TodoInputError('text must be the comment’s words, as the page shows them.')
      sendJson(res, ...await changeComment(decodeTodoId(comment[1] ?? ''), () => todos.deleteComment(decodeTodoId(comment[1] ?? ''), Number(comment[2]), text)))
      return true
    }
    const segment = TODO_PATH.exec(url.pathname)?.[1]
    if (segment === undefined || (req.method !== 'PATCH' && req.method !== 'DELETE')) return false
    const id = decodeTodoId(segment)
    const change = req.method === 'PATCH'
      ? await todos.update(id, await readPagePatch(await readJsonBody(req)))
      : await todos.delete(id)
    if (!change) {
      sendJson(res, 404, { error: 'No to-do has this id.' })
      return true
    }
    emitLocalNotification(TODOS_UPDATED_METHOD, { todos: change.todos })
    sendJson(res, 200, { data: req.method === 'PATCH' ? change : { todos: change.todos } })
    return true
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    try {
      return await handleTodoRoute(req, res, url)
    } catch (error) {
      if (!(error instanceof TodoInputError)) throw error
      sendJson(res, 400, { error: error.message })
      return true
    }
  }
}
