/**
 * Messages a chat sends a started task's chat with `todo_update` `message`: the user's follow-up,
 * routed to the task it belongs to. Each names its sender first, a channel's chat by the channel's
 * name and any other chat by its title, so the task's chat knows where it came from and the page
 * shows it apart from what the user typed there (see parseChatMail). The user's comment on the page
 * of a task worked on in another chat reaches that chat the same way, from the task by its title.
 */

export type TaskMessageSender = { kind: 'channel' | 'chat' | 'task'; name: string }

export type TaskMessage = { from: TaskMessageSender; text: string }

const NAME_LENGTH = 80
const HEAD = /^\[From (channel|chat|task) “([^“”\n]*)”\] /u

/**
 * A sender's name as the head carries it: one line, without curly quotes, at most 80 characters.
 * The page finds the sender again by comparing names in this form.
 */
export function headName(name: string): string {
  const line = name.replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim()
  return line.length > NAME_LENGTH ? `${line.slice(0, NAME_LENGTH - 1).trimEnd()}…` : line
}

/** `[From channel “Everything”] …`, `[From chat “<title>”] …` or `[From task “<title>”] …`. parseTaskMessage reads it back. */
export function taskMessageText(message: TaskMessage): string {
  return `[From ${message.from.kind} “${headName(message.from.name)}”] ${message.text.trim()}`
}

/** Reads one part taskMessageText wrote; null for anything else. */
export function parseTaskMessage(part: string): TaskMessage | null {
  const match = HEAD.exec(part)
  if (!match) return null
  const kind = match[1] === 'channel' || match[1] === 'task' ? match[1] : 'chat'
  return { from: { kind, name: match[2] ?? '' }, text: part.slice(match[0].length).trim() }
}
