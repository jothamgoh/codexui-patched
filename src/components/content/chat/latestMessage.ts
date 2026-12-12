import { shallowRef } from 'vue'

/**
 * Asks the conversation that shows a chat to go to its newest message, as its ↓ button does: what
 * "Open chat" does for a chat that is open already, such as a started task's own chat opened from
 * its Details. Numbered, so asking twice goes there twice.
 */
export const latestMessageRequest = shallowRef<{ threadId: string; seq: number } | null>(null)
let requests = 0

export function showLatestMessage(threadId: string): void {
  if (threadId) latestMessageRequest.value = { threadId, seq: ++requests }
}
