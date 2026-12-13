import type { InboxAnswer, InboxSnapshot } from '../types/inbox'

/** The tool chats post cards with: a Codex dynamic tool, and a Claude tool on the in-process `codexui` MCP server. */
export const INBOX_TOOL_NAME = 'inbox_post'

/** Published with `{ snapshot: InboxSnapshot }` whenever a card is posted, answered, snoozed, replaced, closed or delivered. */
export const INBOX_UPDATED_METHOD = 'codexui/inbox/updated'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function isInboxSnapshot(value: unknown): value is InboxSnapshot {
  const record = asRecord(value)
  return Boolean(record && typeof record.version === 'number' && Array.isArray(record.items))
}

/** Errors carry the server's message, such as "Say what should change first.", for the UI to show as is. */
async function requestSnapshot(path: string, init?: RequestInit): Promise<InboxSnapshot> {
  const response = await fetch(path, init)
  const payload = await response.json().catch(() => null) as unknown
  if (!response.ok) {
    const message = asRecord(payload)?.error
    throw new Error(typeof message === 'string' ? message : `Couldn’t update the cards (error ${String(response.status)})`)
  }
  const snapshot = asRecord(payload)?.data
  if (!isInboxSnapshot(snapshot)) throw new Error('The server sent back something unexpected about the cards.')
  return snapshot
}

function postJson(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function itemPath(id: string, action: 'answer' | 'snooze' | 'retry'): string {
  return `/codex-api/inbox/${encodeURIComponent(id)}/${action}`
}

export function getInbox(): Promise<InboxSnapshot> {
  return requestSnapshot('/codex-api/inbox')
}

export function answerInboxItem(id: string, answer: InboxAnswer): Promise<InboxSnapshot> {
  return requestSnapshot(itemPath(id, 'answer'), postJson(answer))
}

/** `untilIso` '' wakes the card now. */
export function snoozeInboxItem(id: string, untilIso: string): Promise<InboxSnapshot> {
  return requestSnapshot(itemPath(id, 'snooze'), postJson({ untilIso }))
}

export function retryInboxDelivery(id: string): Promise<InboxSnapshot> {
  return requestSnapshot(itemPath(id, 'retry'), { method: 'POST' })
}
