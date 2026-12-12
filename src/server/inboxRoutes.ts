import type { IncomingMessage, ServerResponse } from 'node:http'
import { INBOX_VERDICTS, type InboxAnswer } from '../types/inbox'
import type { InboxService } from './inboxService'
import { InboxRequestError } from './inboxStore'

const ITEM_ACTION_PATH = /^\/codex-api\/inbox\/([^/]+)\/(answer|snooze|retry)$/u

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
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

/** A malformed escape names no card. */
function decodeItemId(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return ''
  }
}

function readAnswer(value: unknown): InboxAnswer {
  const body = asRecord(value)
  const verdict = body?.verdict
  if (typeof verdict !== 'string' || !(INBOX_VERDICTS as readonly string[]).includes(verdict)) {
    throw new InboxRequestError('Choose an answer.', 400)
  }
  return {
    verdict: verdict as InboxAnswer['verdict'],
    choice: typeof body?.choice === 'string' ? body.choice : '',
    comment: typeof body?.comment === 'string' ? body.comment : '',
  }
}

function readSnoozeUntil(value: unknown): string {
  const untilIso = asRecord(value)?.untilIso
  if (typeof untilIso !== 'string') throw new InboxRequestError('Say until when, or send an empty time to wake the card.', 400)
  return untilIso.trim()
}

/**
 * The routes behind src/api/inbox.ts. Each answers with the whole inbox; the service also
 * broadcasts it to open pages. Resolves false for any other request.
 */
export function createInboxRoutes(inbox: InboxService) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === '/codex-api/inbox' && req.method === 'GET') {
      sendJson(res, 200, { data: await inbox.read() })
      return true
    }
    const match = ITEM_ACTION_PATH.exec(url.pathname)
    if (!match || req.method !== 'POST') return false
    const id = decodeItemId(match[1])
    try {
      const data = match[2] === 'retry'
        ? await inbox.retryDelivery(id)
        : match[2] === 'answer'
          ? await inbox.answer(id, readAnswer(await readJsonBody(req)))
          : await inbox.snooze(id, readSnoozeUntil(await readJsonBody(req)))
      sendJson(res, 200, { data })
    } catch (error) {
      if (!(error instanceof InboxRequestError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }
}
