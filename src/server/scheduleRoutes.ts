import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Scheduler } from './scheduler'
import { ScheduleRequestError } from './schedules'
import type { TaskRepeatPage } from './taskSchedules'

const TASK_REPEAT_PATH = /^\/codex-api\/todos\/([^/]+)\/repeat(\/run)?$/u

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

/** The parsed body: `null` is a body too (it stops a repeat); undefined when it is empty or not JSON. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Uint8Array[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return undefined
  }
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
 * The schedules for pages (types/schedules.ts): GET /codex-api/schedules, the schedules' settings
 * (GET and PUT /codex-api/schedules/settings), and each task's repeat (GET and PUT
 * /codex-api/todos/:id/repeat, POST /codex-api/todos/:id/repeat/run), which PUT sets as todo_update
 * repeat does. Each answers `{ data }`, and the scheduler publishes the schedules' new snapshot after
 * any change; errors answer `{ error }` for the page to show as is. Resolves false for any other request.
 */
export function createScheduleRoutes(options: {
  scheduler: Pick<Scheduler, 'read' | 'updateSettings'>
  repeats: TaskRepeatPage
}) {
  const { scheduler, repeats } = options

  const answer = async (res: ServerResponse, run: () => Promise<unknown>): Promise<true> => {
    try {
      sendJson(res, 200, { data: await run() })
    } catch (error) {
      if (!(error instanceof ScheduleRequestError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === '/codex-api/schedules') return req.method === 'GET' ? answer(res, () => scheduler.read()) : false
    if (url.pathname === '/codex-api/schedules/settings') {
      if (req.method === 'GET') return answer(res, async () => (await scheduler.read()).settings)
      if (req.method === 'PUT') return answer(res, async () => (await scheduler.updateSettings(await readJsonBody(req))).settings)
      return false
    }
    const match = TASK_REPEAT_PATH.exec(url.pathname)
    if (!match) return false
    const todoId = decodeTodoId(match[1] ?? '')
    if (match[2]) return req.method === 'POST' ? answer(res, () => repeats.runNow(todoId)) : false
    if (req.method === 'GET') return answer(res, () => repeats.read(todoId))
    if (req.method === 'PUT') return answer(res, async () => repeats.set(todoId, await readJsonBody(req)))
    return false
  }
}
