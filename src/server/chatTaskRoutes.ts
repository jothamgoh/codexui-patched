import type { IncomingMessage, ServerResponse } from 'node:http'
import { MAX_THREAD_DONE_BATCH, THREAD_DONE_UPDATED_METHOD, TODOS_UPDATED_METHOD, type TodoItem } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID } from '../types/channels'
import type { ThreadDoneStore } from './threadDoneStore'
import { duplicateKey, parseNewTodo, parseTodoPatch, TodoInputError, type NewTodo, type TodoStore } from './todoStore'
import type { StartedTask, StartTaskInput } from './todoTool'

/**
 * What starting a task from a page needs: Tasks' composer sends Jo's words to start at once, and a
 * row's Start starts a task he has. The task's chat is a new Claude chat, as todo_update start makes.
 */
export type PageTaskStarts = {
  /** Throws, in words the page can show, unless Claude can run a task's chat now (claudeChats.ready). */
  ready: () => Promise<void>
  /** Starts a task now in a new Claude chat with its brief (todoTool.startTask). */
  start: (input: StartTaskInput) => Promise<StartedTask>
  /** Checks the folder a task's chat would run in and answers the path to use, or throws why it can't. */
  checkFolder: (cwd: string) => Promise<string>
  /** The folder a channel's tasks run in; Everything's for null. */
  channelFolder: (channelId: string | null) => Promise<string | null>
}

type ChatTaskRouteOptions = {
  threadDone: ThreadDoneStore
  todos: TodoStore
  emitLocalNotification: (method: string, params: unknown) => void
  /** Whether a channel has this id, for a to-do added in a channel's Tasks view. */
  channelExists?: (channelId: string) => Promise<boolean>
  /** Starting tasks from a page; without it, POST /codex-api/todos/start is refused. */
  starts?: PageTaskStarts
}

type RouteAnswer = { status: number; payload: unknown }

const TODO_PATH = /^\/codex-api\/todos\/([^/]+)$/u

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

/**
 * A thread-done PATCH: `{ threadId, done }` for one chat or `{ threadIds, done }` for up to
 * MAX_THREAD_DONE_BATCH, as trimmed, distinct ids; or what is wrong with it.
 */
function readThreadDonePatch(value: unknown): { threadIds: string[]; done: boolean } | { error: string } {
  const body = asRecord(value)
  const done = body?.done
  if (body?.threadIds === undefined) {
    const threadId = typeof body?.threadId === 'string' ? body.threadId.trim() : ''
    if (!threadId || typeof done !== 'boolean') return { error: 'threadId and done (true or false) are required, or threadIds for several chats.' }
    return { threadIds: [threadId], done }
  }
  if (body.threadId !== undefined) return { error: 'Send threadId or threadIds, not both.' }
  const list = body.threadIds
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_THREAD_DONE_BATCH) {
    return { error: `threadIds must list 1 to ${MAX_THREAD_DONE_BATCH.toString()} chat ids.` }
  }
  const threadIds = list.map((entry: unknown) => typeof entry === 'string' ? entry.trim() : '')
  if (threadIds.includes('')) return { error: 'Every entry of threadIds must be a chat id.' }
  if (typeof done !== 'boolean') return { error: 'done must be true or false.' }
  return { threadIds: [...new Set(threadIds)], done }
}

/** A new to-do's channel: null for Everything, else a channel that exists. */
async function readChannelId(value: unknown, channelExists: ((channelId: string) => Promise<boolean>) | undefined): Promise<string | null> {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError('channelId must be a channel id or null.')
  const channelId = value.trim()
  if (!channelId || channelId === EVERYTHING_CHANNEL_ID) return null
  if (!channelExists || !(await channelExists(channelId))) throw new TodoInputError('This channel no longer exists.')
  return channelId
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
  const { threadDone, todos, emitLocalNotification, channelExists, starts } = options

  /**
   * POST /codex-api/todos/start: `{ todoId }` starts a task the user has, or `{ text, note?,
   * dueAtIso?, channelId? }` adds one in their words and starts it, as Duet's Tasks composer does.
   * Its chat runs in the task's folder, else its channel's, and no chat follows it. Answers
   * `{ data: { todo, todos, threadId } }`, or `{ error }` in words the page shows.
   */
  const startFromPage = async (body: unknown): Promise<RouteAnswer> => {
    if (!starts) return { status: 501, payload: { error: 'Tasks can’t start from here.' } }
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
      const input = parseNewTodo(body)
      channelId = await readChannelId(asRecord(body)?.channelId, channelExists)
      const running = runningDuplicate(current, input.text, channelId)
      if (running) return { status: 409, payload: { error: `“${running.text}” is on your list already, and Claude is on it.` } }
      target = { create: { ...input, channelId } }
    }
    folder ??= await starts.channelFolder(channelId)
    if (!folder) return { status: 400, payload: { error: 'Couldn’t start it: its channel has no folder to run in. Pick one in the channel’s settings.' } }
    let cwd: string
    try {
      cwd = await starts.checkFolder(folder)
    } catch (error) {
      return { status: 400, payload: { error: `Couldn’t start it: its folder, ${folder}, can’t be used. ${errorText(error)}` } }
    }
    // Asked first, so Claude's own reason reaches the page and nothing is added.
    try {
      await starts.ready()
    } catch (error) {
      return { status: 503, payload: { error: errorText(error) } }
    }
    try {
      const started = await starts.start({ ...target, threadId: null, cwd })
      const list = await todos.list()
      emitLocalNotification(TODOS_UPDATED_METHOD, { todos: list })
      return { status: 200, payload: { data: { todo: started.todo, todos: list, threadId: started.threadId } } }
    } catch (error) {
      return { status: 502, payload: { error: `Couldn’t start it: ${errorText(error)}` } }
    }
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
      const change = await todos.create({ ...input, channelId: await readChannelId(asRecord(body)?.channelId, channelExists) })
      emitLocalNotification(TODOS_UPDATED_METHOD, { todos: change.todos })
      sendJson(res, 200, { data: change })
      return true
    }
    const segment = TODO_PATH.exec(url.pathname)?.[1]
    if (segment === undefined || (req.method !== 'PATCH' && req.method !== 'DELETE')) return false
    const id = decodeTodoId(segment)
    const change = req.method === 'PATCH'
      ? await todos.update(id, parseTodoPatch(await readJsonBody(req)))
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
    if (url.pathname === '/codex-api/thread-done' && req.method === 'GET') {
      sendJson(res, 200, { data: await threadDone.read() })
      return true
    }
    if (url.pathname === '/codex-api/thread-done' && req.method === 'PATCH') {
      const patch = readThreadDonePatch(await readJsonBody(req))
      if ('error' in patch) {
        sendJson(res, 400, { error: patch.error })
        return true
      }
      const state = await threadDone.setDone(patch.threadIds, patch.done)
      emitLocalNotification(THREAD_DONE_UPDATED_METHOD, state)
      sendJson(res, 200, { data: state })
      return true
    }
    try {
      return await handleTodoRoute(req, res, url)
    } catch (error) {
      if (!(error instanceof TodoInputError)) throw error
      sendJson(res, 400, { error: error.message })
      return true
    }
  }
}
