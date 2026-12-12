/**
 * Messages one chat sends another, as a task hears from the channel or chat that follows it:
 * `[From channel “Everything”] Check the ski rack too.` or `[From chat “Weekly report”] …`. The
 * receiving chat shows them as a small bubble attributed to the sender, not as Jo's own words.
 */

export type RelayedSender = { kind: 'channel' | 'chat'; name: string }

export type RelayedMessage = { from: RelayedSender; text: string }

const HEAD = /^\[From (channel|chat) “([^”\n]{1,200})”\][ \t]*(?:\r?\n)?/u

/** The sender and the words of a relayed message; null for any other message. */
export function parseRelayedMessage(text: string): RelayedMessage | null {
  const match = HEAD.exec(text)
  const name = match?.[2]?.trim()
  if (!match || !name) return null
  return { from: { kind: match[1] === 'channel' ? 'channel' : 'chat', name }, text: text.slice(match[0].length).trim() }
}
