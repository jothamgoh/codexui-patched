import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CheckIns } from './checkIns'
import { ChannelRequestError } from './channelStore'
import { ScheduleRequestError } from './schedules'

const CHECK_IN_PATH = /^\/codex-api\/channels\/([^/]+)\/check-in(\/run)?$/u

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

/** A malformed escape names no channel. */
function decodeChannelId(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return ''
  }
}

/**
 * A channel's check-in (types/checkIns.ts): GET and PUT /codex-api/channels/:id/check-in read and
 * set it, and POST /codex-api/channels/:id/check-in/run runs it now. Each answers `{ data }`, and
 * the scheduler publishes the schedules' new snapshot after any change; errors answer `{ error }`
 * for the page to show as is. Resolves false for any other request.
 */
export function createCheckInRoutes(checkIns: Pick<CheckIns, 'read' | 'set' | 'runNow'>) {
  const answer = async (res: ServerResponse, run: () => Promise<unknown>): Promise<true> => {
    try {
      sendJson(res, 200, { data: await run() })
    } catch (error) {
      if (!(error instanceof ScheduleRequestError) && !(error instanceof ChannelRequestError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    const match = CHECK_IN_PATH.exec(url.pathname)
    if (!match) return false
    const channelId = decodeChannelId(match[1] ?? '')
    if (match[2]) return req.method === 'POST' ? answer(res, () => checkIns.runNow(channelId)) : false
    if (req.method === 'GET') return answer(res, () => checkIns.read(channelId))
    if (req.method === 'PUT') return answer(res, async () => checkIns.set(channelId, await readJsonBody(req)))
    return false
  }
}
