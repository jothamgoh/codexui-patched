import { parseInboxReply, type InboxReply } from './inbox'
import { parseTaskNote, type TaskNote } from './taskNotes'

/**
 * Messages CodexUI writes to a chat for the user: their inbox answers ([Inbox] parts) and notes
 * about the tasks the chat follows ([Task] parts). Whatever waits for one chat goes out as one
 * message, its parts joined by a blank line.
 */
export const CHAT_MAIL_SEPARATOR = '\n\n'

export type ChatMailPart =
  | { kind: 'inbox'; reply: InboxReply }
  | { kind: 'task'; note: TaskNote }

const PART_START = /\n\n(?=\[(?:Inbox|Task)\] )/u

/**
 * Every part of a message the mailbox sent, in order. [] for any other message, and for one with
 * a [Task] part that does not read as a note, so it shows as the user wrote it.
 */
export function parseChatMail(text: string): ChatMailPart[] {
  if (!text.startsWith('[Inbox] ') && !text.startsWith('[Task] ')) return []
  const parts: ChatMailPart[] = []
  for (const part of text.split(PART_START)) {
    if (part.startsWith('[Inbox] ')) {
      parts.push({ kind: 'inbox', reply: parseInboxReply(part) })
      continue
    }
    const note = parseTaskNote(part)
    if (!note) return []
    parts.push({ kind: 'task', note })
  }
  return parts
}
