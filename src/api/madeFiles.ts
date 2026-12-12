import type { MadeItem, MadeList } from '../types/made'

/** GET /codex-api/made?thread=<id> → { data: MadeList }: the files a chat made or changed. */
export async function fetchChatMade(threadId: string): Promise<MadeItem[]> {
  const response = await fetch(`/codex-api/made?thread=${encodeURIComponent(threadId)}`)
  if (!response.ok) throw new Error(`Couldn’t load the chat's files (error ${String(response.status)})`)
  const payload = (await response.json()) as { data?: MadeList }
  return payload.data?.items ?? []
}

/** Where a file of a chat's list is served from, by id only (GET /codex-api/made/preview). */
export function madePreviewUrl(threadId: string, itemId: string): string {
  return `/codex-api/made/preview?thread=${encodeURIComponent(threadId)}&item=${encodeURIComponent(itemId)}`
}
