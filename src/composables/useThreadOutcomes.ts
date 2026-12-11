import { getCurrentScope, onScopeDispose, ref } from 'vue'
import { getThreadOutcomes, MAX_THREAD_OUTCOME_IDS, type ThreadOutcome } from '../api/threadOutcomes'

/** A visible inbox row's chat with no outcome of its own, at the activity time the row shows. */
export type OutcomeLookup = { threadId: string; activityAt: string }

/** Rows arrive in bursts (the inbox loads, "Show more"); one request waits for them to settle. */
export const OUTCOME_LOOKUP_DELAY_MS = 150
/** After a failed request (a server without the lookup, the network) rows wait this long to ask again. */
export const OUTCOME_RETRY_MS = 60_000

/**
 * The last replies the inbox shows for finished chats it has no outcome for. Each chat is asked
 * about once per activity time, in as few requests as possible: one per batch of rows that
 * shows up, once the rows stop changing. Chats the server leaves out stay without a line.
 */
export function useThreadOutcomes() {
  const outcomes = ref<Record<string, ThreadOutcome>>({})
  /** Thread id → the activity time last asked about, answered or in flight. */
  const asked = new Map<string, string>()
  let wanted: OutcomeLookup[] = []
  let wantedKey = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  let retryAt = 0

  async function lookUp(): Promise<void> {
    timer = null
    if (Date.now() < retryAt) return
    const pending = [...new Map(wanted.map((row) => [row.threadId, row.activityAt]))]
      .filter(([threadId, activityAt]) => asked.get(threadId) !== activityAt)
    for (const [threadId, activityAt] of pending) asked.set(threadId, activityAt)
    for (let start = 0; start < pending.length; start += MAX_THREAD_OUTCOME_IDS) {
      const batch = pending.slice(start, start + MAX_THREAD_OUTCOME_IDS)
      try {
        const found = await getThreadOutcomes(batch.map(([threadId]) => threadId))
        outcomes.value = { ...outcomes.value, ...found }
      } catch {
        // The rows keep their state word alone until rows change after the wait.
        retryAt = Date.now() + OUTCOME_RETRY_MS
        for (const [threadId] of pending.slice(start)) asked.delete(threadId)
        return
      }
    }
  }

  /** The rows that could use a reply now; the same rows again change nothing. */
  function want(rows: OutcomeLookup[]): void {
    const key = rows.map((row) => `${row.threadId}@${row.activityAt}`).join('|')
    if (key === wantedKey) return
    wanted = rows
    wantedKey = key
    if (timer) clearTimeout(timer)
    timer = rows.length > 0 ? setTimeout(() => { void lookUp() }, OUTCOME_LOOKUP_DELAY_MS) : null
  }

  if (getCurrentScope()) onScopeDispose(() => { if (timer) clearTimeout(timer) })

  return { outcomes, want }
}
