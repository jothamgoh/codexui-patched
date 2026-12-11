import type { IncomingMessage, ServerResponse } from 'node:http'
import { THREAD_DONE_UPDATED_METHOD } from '../api/chatTasks'
import type { ThreadDoneStore } from './threadDoneStore'

type ChatTaskRouteOptions = {
  threadDone: ThreadDoneStore
  emitLocalNotification: (method: string, params: unknown) => void
}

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
  const { threadDone, emitLocalNotification } = options
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === '/codex-api/thread-done' && req.method === 'GET') {
      sendJson(res, 200, { data: await threadDone.read() })
      return true
    }
    if (url.pathname === '/codex-api/thread-done' && req.method === 'PATCH') {
      const body = asRecord(await readJsonBody(req))
      const threadId = typeof body?.threadId === 'string' ? body.threadId.trim() : ''
      const done = body?.done
      if (!threadId || typeof done !== 'boolean') {
        sendJson(res, 400, { error: 'threadId and done (true or false) are required.' })
        return true
      }
      const state = await threadDone.setDone(threadId, done)
      emitLocalNotification(THREAD_DONE_UPDATED_METHOD, state)
      sendJson(res, 200, { data: state })
      return true
    }
    return false
  }
}
