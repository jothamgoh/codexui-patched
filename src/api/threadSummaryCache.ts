import type { UiThread } from '../types/codex'
import { getThreadSummary } from './codexGateway'

/** How long a chat that could not be read (archived, deleted, failing) is left alone. */
const FAILURE_TTL_MS = 5 * 60_000

/**
 * Reads a chat's summary at most once at a time, shared by every caller, and leaves a chat that
 * could not be read alone for a few minutes. The sidebar and the inbox both look up pinned chats
 * missing from the loaded list, and they used to ask again on every list update; with a dozen such
 * chats that queued dozens of slow reads in front of the chat being opened.
 */
export function createThreadSummaryCache(read: (threadId: string) => Promise<UiThread>, now: () => number = Date.now) {
  const inFlight = new Map<string, Promise<UiThread | null>>()
  const failedAt = new Map<string, number>()
  return (threadId: string): Promise<UiThread | null> => {
    const failed = failedAt.get(threadId)
    if (failed !== undefined && now() - failed < FAILURE_TTL_MS) return Promise.resolve(null)
    const pending = inFlight.get(threadId)
    if (pending) return pending
    const request = read(threadId)
      .then((thread) => {
        failedAt.delete(threadId)
        return thread
      })
      .catch(() => {
        failedAt.set(threadId, now())
        return null
      })
      .finally(() => {
        inFlight.delete(threadId)
      })
    inFlight.set(threadId, request)
    return request
  }
}

export const readThreadSummaryOnce = createThreadSummaryCache((threadId) => getThreadSummary(threadId))
