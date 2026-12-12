import type { MadeAskResult, MadeItem, MadeList } from '../types/made'

/** The list a Made item is in: a task's, a channel's, or one chat's own (its replies' file cards). */
export type MadeScope = { todoId: string } | { channelId: string } | { threadId: string }
/** A task's or a channel's list, whose items Jo can ask a change to. */
export type MadeAskScope = Exclude<MadeScope, { threadId: string }>

function scopeQuery(scope: MadeScope): string {
  if ('todoId' in scope) return `todo=${encodeURIComponent(scope.todoId)}`
  if ('channelId' in scope) return `channel=${encodeURIComponent(scope.channelId)}`
  return `thread=${encodeURIComponent(scope.threadId)}`
}

/** GET /codex-api/made?todo=|channel=|thread= → { data: MadeList }: what the list's chats made. */
export async function fetchMade(scope: MadeScope): Promise<MadeItem[]> {
  const response = await fetch(`/codex-api/made?${scopeQuery(scope)}`)
  if (!response.ok) throw new Error(`Couldn’t load the files (error ${String(response.status)}).`)
  const payload = (await response.json()) as { data?: MadeList }
  return payload.data?.items ?? []
}

/** The files a chat made or changed, for the cards under its replies. */
export function fetchChatMade(threadId: string): Promise<MadeItem[]> {
  return fetchMade({ threadId })
}

/** Where a file of a list is served from, by id only (GET /codex-api/made/preview). */
export function madePreviewUrl(scope: MadeScope, itemId: string): string {
  return `/codex-api/made/preview?${scopeQuery(scope)}&item=${encodeURIComponent(itemId)}`
}

/**
 * POST /codex-api/made/ask → { data: MadeAskResult }: sends the chat that made an item Jo's
 * change, by ids only. Throws with the server's own words when it refuses.
 */
export async function askMadeChange(scope: MadeAskScope, itemId: string, text: string): Promise<MadeAskResult> {
  const response = await fetch('/codex-api/made/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...scope, itemId, text }),
  })
  const payload = (await response.json().catch(() => null)) as { data?: MadeAskResult; error?: string } | null
  if (!response.ok || !payload?.data) throw new Error(payload?.error || `Couldn’t send your change (error ${String(response.status)}).`)
  return payload.data
}
