import type { IncomingMessage, ServerResponse } from 'node:http'
import { PROACTIVE_SETTINGS_PATH } from '../types/proactive'
import { ProactiveSettingsRequestError, type ProactiveSettingsStore } from './proactiveSettingsStore'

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
 * Proactive work's settings (types/proactive.ts), as Settings › Proactive work reads and saves them:
 * GET and PUT /codex-api/proactive-settings, each answering `{ data }`. A PUT changes only the
 * fields it sends; a save the user can fix answers `{ error }` with status 400, for the page to show
 * as is. Resolves false for any other request.
 */
export function createProactiveSettingsRoutes(store: Pick<ProactiveSettingsStore, 'read' | 'save'>, saved?: () => void) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== PROACTIVE_SETTINGS_PATH) return false
    if (req.method === 'GET') {
      sendJson(res, 200, { data: await store.read() })
      return true
    }
    if (req.method !== 'PUT') return false
    try {
      const result = await store.save(await readJsonBody(req))
      sendJson(res, 200, { data: result.settings })
      // Such as covering switched off: a backup covering now hands back at once, not at the next check.
      if (result.changed) saved?.()
    } catch (error) {
      if (!(error instanceof ProactiveSettingsRequestError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }
}
