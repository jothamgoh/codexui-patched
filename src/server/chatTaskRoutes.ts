import type { IncomingMessage, ServerResponse } from 'node:http'
import { TODOS_UPDATED_METHOD } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID } from '../types/channels'
import { parseNewTodo, parseTodoPatch, TodoInputError, type TodoStore } from './todoStore'

type ChatTaskRouteOptions = {
  todos: TodoStore
  emitLocalNotification: (method: string, params: unknown) => void
  /** Whether a channel has this id, for a to-do added in a channel's Tasks view. */
  channelExists?: (channelId: string) => Promise<boolean>
}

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

/** A new to-do's channel: null for Everything, else a channel that exists. */
async function readChannelId(value: unknown, channelExists: ((channelId: string) => Promise<boolean>) | undefined): Promise<string | null> {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError('channelId must be a channel id or null.')
  const channelId = value.trim()
  if (!channelId || channelId === EVERYTHING_CHANNEL_ID) return null
  if (!channelExists || !(await channelExists(channelId))) throw new TodoInputError('This channel no longer exists.')
  return channelId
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
  const { todos, emitLocalNotification, channelExists } = options

  const handleTodoRoute = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === '/codex-api/todos' && req.method === 'GET') {
      sendJson(res, 200, { data: { todos: await todos.list() } })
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
    try {
      return await handleTodoRoute(req, res, url)
    } catch (error) {
      if (!(error instanceof TodoInputError)) throw error
      sendJson(res, 400, { error: error.message })
      return true
    }
  }
}
