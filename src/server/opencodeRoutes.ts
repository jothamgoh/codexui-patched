import type { OpenCodeBackend } from './opencodeBackend'
import { asRecord, readString } from './opencodeTranscript'

type FormAnswer = Record<string, string | number | boolean | string[]>
type RouteResult = { status: number; body: unknown }

const PREFIX = '/codex-api/providers/opencode/'

function readAnswer(value: unknown): FormAnswer | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const answer: FormAnswer = {}
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') answer[key] = entry
    else if (Array.isArray(entry)) answer[key] = entry.filter((item): item is string => typeof item === 'string')
  }
  return answer
}

/**
 * Connecting OpenCode providers from CodexUI, under /codex-api/providers/opencode/:
 *   GET    integrations                                   every provider and its connections
 *   POST   integrations/:id/key                           { key, label? }
 *   POST   integrations/:id/oauth                         { methodID, answer? } → sign-in attempt
 *   GET    integrations/:id/oauth/:attemptID              attempt status
 *   POST   integrations/:id/oauth/:attemptID/complete     { code }
 *   DELETE integrations/:id/oauth/:attemptID              cancel
 *   POST   credentials/:id/remove | credentials/:id/activate
 * Keys go to OpenCode, which stores them; nothing here keeps or returns one.
 */
export async function openCodeProviderRoute(
  backend: Pick<OpenCodeBackend, 'listIntegrations' | 'connectWithKey' | 'startOAuth' | 'oauthStatus' | 'completeOAuth' | 'cancelOAuth' | 'removeCredential' | 'activateCredential'>,
  method: string,
  pathname: string,
  readBody: () => Promise<unknown>,
): Promise<RouteResult> {
  const parts = pathname.slice(PREFIX.length).split('/').filter(Boolean).map((part) => decodeURIComponent(part))
  const ok = (data: unknown): RouteResult => ({ status: 200, body: { data } })
  try {
    const [area, id, action, attemptID, last] = parts
    if (area === 'integrations' && !id && method === 'GET') return ok(await backend.listIntegrations())
    if (area === 'integrations' && id && action === 'key' && !attemptID && method === 'POST') {
      const body = asRecord(await readBody())
      return ok(await backend.connectWithKey(id, readString(body?.key), readString(body?.label) || undefined))
    }
    if (area === 'integrations' && id && action === 'oauth' && !attemptID && method === 'POST') {
      const body = asRecord(await readBody())
      const methodID = readString(body?.methodID)
      if (!methodID) return { status: 400, body: { error: 'Choose how to sign in.' } }
      return ok(await backend.startOAuth(id, methodID, readAnswer(body?.answer)))
    }
    if (area === 'integrations' && id && action === 'oauth' && attemptID && !last) {
      if (method === 'GET') return ok(await backend.oauthStatus(id, attemptID))
      if (method === 'DELETE') {
        await backend.cancelOAuth(id, attemptID)
        return ok({})
      }
    }
    if (area === 'integrations' && id && action === 'oauth' && attemptID && last === 'complete' && method === 'POST') {
      const body = asRecord(await readBody())
      await backend.completeOAuth(id, attemptID, readString(body?.code))
      return ok({})
    }
    if (area === 'credentials' && id && !attemptID && method === 'POST') {
      if (action === 'remove') await backend.removeCredential(id)
      else if (action === 'activate') await backend.activateCredential(id)
      else return { status: 404, body: { error: 'Unknown provider action.' } }
      return ok({})
    }
    return { status: 404, body: { error: 'Unknown provider action.' } }
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : readString(asRecord(error)?.message)
    return { status: 409, body: { error: message || 'OpenCode could not do that.' } }
  }
}
