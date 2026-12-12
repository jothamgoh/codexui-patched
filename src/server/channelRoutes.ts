import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChannelService } from './channelService'
import { ChannelRequestError } from './channelStore'

const CHANNEL_PATH = /^\/codex-api\/channels\/([^/]+)(\/chat)?$/u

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
 * The routes behind src/api/channels.ts. Each change answers with the new snapshot, which the
 * service also publishes to open pages; errors answer `{ error }` for the page to show as is.
 * Resolves false for any other request.
 */
export function createChannelRoutes(channels: ChannelService) {
  const answer = async (res: ServerResponse, run: () => Promise<unknown>): Promise<true> => {
    try {
      sendJson(res, 200, { data: await run() })
    } catch (error) {
      if (!(error instanceof ChannelRequestError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === '/codex-api/channels') {
      if (req.method === 'GET') return answer(res, () => channels.read())
      if (req.method === 'POST') return answer(res, async () => channels.create(await readJsonBody(req)))
      return false
    }
    const match = CHANNEL_PATH.exec(url.pathname)
    if (!match) return false
    const id = decodeChannelId(match[1] ?? '')
    if (match[2]) return req.method === 'POST' ? answer(res, () => channels.ensureChat(id)) : false
    if (req.method === 'PATCH') return answer(res, async () => channels.update(id, await readJsonBody(req)))
    if (req.method === 'DELETE') return answer(res, () => channels.remove(id))
    return false
  }
}
