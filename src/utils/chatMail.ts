import { parseInboxReply, type InboxReply } from './inbox'
import { parseRepeatPart, type RepeatNote } from './scheduleParts'
import { parseTaskMessage, type TaskMessage } from './taskMessages'
import { parseTaskNote, type TaskNote } from './taskNotes'

/**
 * Messages CodexUI writes to a chat: the user's inbox answers ([Inbox] parts), notes about the
 * tasks the chat follows ([Task] parts), a task's scheduled runs ([Repeat] parts), and, for a
 * task's chat, messages other chats send it ([From …] parts). Whatever waits for one chat goes out
 * as one message, its parts joined by a blank line.
 */
export const CHAT_MAIL_SEPARATOR = '\n\n'

export type ChatMailPart =
  | { kind: 'inbox'; reply: InboxReply }
  | { kind: 'task'; note: TaskNote }
  | { kind: 'message'; message: TaskMessage }
  | { kind: 'repeat'; repeat: RepeatNote }

const MAIL_START = /^(?:\[(?:Inbox|Task|Repeat)\] |\[From (?:channel|chat) “)/u
const PART_START = /\n\n(?=\[(?:Inbox|Task|Repeat)\] |\[From (?:channel|chat) “)/u

/**
 * Every part of a message the mailbox sent, in order. [] for any other message, and for one with
 * a [Task] or [Repeat] part that does not read as one, so it shows as the user wrote it.
 */
export function parseChatMail(text: string): ChatMailPart[] {
  if (!MAIL_START.test(text)) return []
  const parts: ChatMailPart[] = []
  for (const part of text.split(PART_START)) {
    if (part.startsWith('[Inbox] ')) {
      parts.push({ kind: 'inbox', reply: parseInboxReply(part) })
      continue
    }
    if (part.startsWith('[Repeat] ')) {
      const repeat = parseRepeatPart(part)
      if (!repeat) return []
      parts.push({ kind: 'repeat', repeat })
      continue
    }
    const message = parseTaskMessage(part)
    if (message) {
      parts.push({ kind: 'message', message })
      continue
    }
    const note = parseTaskNote(part)
    if (!note) return []
    parts.push({ kind: 'task', note })
  }
  return parts
}
