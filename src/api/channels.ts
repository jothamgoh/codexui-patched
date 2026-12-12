import type { Channel, ChannelDraft, ChannelPatch, ChannelsSnapshot } from '../types/channels'

/** Published with `{ snapshot: ChannelsSnapshot }` whenever a channel is made, changed, removed or gets its chat. */
export const CHANNELS_UPDATED_METHOD = 'codexui/channels/updated'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Errors carry the server's message, such as "Give the channel a name.", for the UI to show as is. */
async function request<T>(path: string, init: RequestInit | undefined, read: (data: Record<string, unknown>) => T | null): Promise<T> {
  const response = await fetch(path, init)
  const payload = asRecord(await response.json().catch(() => null))
  if (!response.ok) {
    const message = payload?.error
    throw new Error(typeof message === 'string' ? message : `Channels request failed (${String(response.status)})`)
  }
  const data = asRecord(payload?.data)
  const value = data ? read(data) : null
  if (value === null) throw new Error('Channels response was invalid.')
  return value
}

function readSnapshot(data: Record<string, unknown>): ChannelsSnapshot | null {
  return typeof data.version === 'number' && Array.isArray(data.channels) ? data as unknown as ChannelsSnapshot : null
}

function json(method: string, body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function channelPath(id: string): string {
  return `/codex-api/channels/${encodeURIComponent(id)}`
}

/** GET /codex-api/channels → `{ data: ChannelsSnapshot }`. "Everything" is always in it. */
export function listChannels(): Promise<ChannelsSnapshot> {
  return request('/codex-api/channels', undefined, readSnapshot)
}

/** POST /codex-api/channels `ChannelDraft` → `{ data: { snapshot, channel } }`. */
export function createChannel(draft: ChannelDraft): Promise<{ snapshot: ChannelsSnapshot; channel: Channel }> {
  return request('/codex-api/channels', json('POST', draft), (data) => {
    const snapshot = readSnapshot(asRecord(data.snapshot) ?? {})
    const channel = asRecord(data.channel)
    return snapshot && channel ? { snapshot, channel: channel as unknown as Channel } : null
  })
}

/** PATCH /codex-api/channels/<id> `ChannelPatch` → `{ data: ChannelsSnapshot }`. */
export function updateChannel(id: string, patch: ChannelPatch): Promise<ChannelsSnapshot> {
  return request(channelPath(id), json('PATCH', patch), readSnapshot)
}

/**
 * DELETE /codex-api/channels/<id> → `{ data: ChannelsSnapshot }`. "Everything" cannot be removed.
 * The channel's chat and tasks stay: its tasks move to Everything.
 */
export function deleteChannel(id: string): Promise<ChannelsSnapshot> {
  return request(channelPath(id), json('DELETE'), readSnapshot)
}

/**
 * POST /codex-api/channels/<id>/chat → `{ data: { threadId, snapshot } }`. Makes the channel's
 * Claude chat if it has none (or its chat is gone), so opening a channel always has a chat.
 */
export function ensureChannelChat(id: string): Promise<{ threadId: string; snapshot: ChannelsSnapshot }> {
  return request(`${channelPath(id)}/chat`, json('POST'), (data) => {
    const snapshot = readSnapshot(asRecord(data.snapshot) ?? {})
    return typeof data.threadId === 'string' && data.threadId && snapshot ? { threadId: data.threadId, snapshot } : null
  })
}
