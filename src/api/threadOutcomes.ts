/**
 * The last reply of chats the inbox shows without an outcome of their own: chats CodexUI never
 * saw finish, such as older chats or Claude Code sessions started in a terminal.
 */

/** The most chats one request may ask about. */
export const MAX_THREAD_OUTCOME_IDS = 40

/** A chat's last reply: its first sentence or two as plain text, and when that turn finished. */
export type ThreadOutcome = {
  body: string
  completedAt: string
}

function readOutcomes(value: unknown): Record<string, ThreadOutcome> {
  const outcomes: Record<string, ThreadOutcome> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return outcomes
  for (const [threadId, entry] of Object.entries(value as Record<string, unknown>)) {
    const { body, completedAt } = (entry ?? {}) as Partial<Record<keyof ThreadOutcome, unknown>>
    if (typeof body === 'string' && body.trim()) outcomes[threadId] = { body, completedAt: typeof completedAt === 'string' ? completedAt : '' }
  }
  return outcomes
}

/**
 * GET /codex-api/thread-outcomes?ids=a,b → { data: { outcomes: { [threadId]: ThreadOutcome } } }
 * for at most MAX_THREAD_OUTCOME_IDS chats. Chats the server cannot read are left out.
 */
export async function getThreadOutcomes(threadIds: string[]): Promise<Record<string, ThreadOutcome>> {
  const response = await fetch(`/codex-api/thread-outcomes?ids=${threadIds.map(encodeURIComponent).join(',')}`)
  if (!response.ok) throw new Error(`Couldn’t look up the chats' last replies (error ${String(response.status)})`)
  const payload = (await response.json()) as { data?: { outcomes?: unknown } }
  return readOutcomes(payload.data?.outcomes)
}
