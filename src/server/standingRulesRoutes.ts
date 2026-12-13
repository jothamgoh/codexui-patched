import type { IncomingMessage, ServerResponse } from 'node:http'
import { STANDING_RULES_PATH } from '../types/standingRules'
import { StandingRulesRequestError, type StandingRulesStore } from './standingRulesStore'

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
 * The user's standing rules (types/standingRules.ts), as Settings › What Claude can do without
 * asking reads and saves them: GET and PUT /codex-api/standing-rules, each answering `{ data }`; a
 * save the user can fix answers `{ error }` for the page to show as is. A save reaches each channel's
 * chat at its next reply, through its instructions. Resolves false for any other request.
 */
export function createStandingRulesRoutes(store: Pick<StandingRulesStore, 'read' | 'save'>) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== STANDING_RULES_PATH) return false
    if (req.method === 'GET') {
      sendJson(res, 200, { data: await store.read() })
      return true
    }
    if (req.method !== 'PUT') return false
    try {
      sendJson(res, 200, { data: (await store.save(await readJsonBody(req))).standingRules })
    } catch (error) {
      if (!(error instanceof StandingRulesRequestError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }
}
