import { RUN_PART_HEADS } from '../types/schedules'
import { parseCheckIn, type CheckInPart } from './checkIns'
import { parseInboxReply, type InboxReply } from './inbox'
import { parseRepeatPart, type RepeatNote } from './scheduleParts'
import { parseTaskMessage, type TaskMessage } from './taskMessages'
import { parseTaskNote, withoutTaskNoteReminders, type TaskNote } from './taskNotes'

/**
 * Messages CodexUI writes to a chat: the user's inbox answers ([Inbox] parts), notes about the
 * tasks the chat follows ([Task] parts), a task's scheduled runs ([Repeat] parts), for a task's
 * chat, messages other chats send it ([From …] parts; [From task …] for the user's comment on a
 * task this chat works on here), and for a channel's chat, its check-ins
 * ([Check-in] parts). Whatever waits for one chat goes out as one message, its parts joined by a
 * blank line.
 */
export const CHAT_MAIL_SEPARATOR = '\n\n'

export type ChatMailPart =
  | { kind: 'inbox'; reply: InboxReply }
  | { kind: 'task'; note: TaskNote }
  | { kind: 'message'; message: TaskMessage }
  | { kind: 'repeat'; repeat: RepeatNote }
  | { kind: 'checkIn'; checkIn: CheckInPart }

const MAIL_START = /^(?:\[(?:Inbox|Task|Repeat|Check-in)\] |\[From (?:channel|chat|task) “)/u
const PART_START = /\n\n(?=\[(?:Inbox|Task|Repeat|Check-in)\] |\[From (?:channel|chat|task) “)/u

/**
 * Every part of a message the mailbox sent, in order. [] for any other message, and for one with
 * a [Task], [Repeat] or [Check-in] part whose head line isn't the one CodexUI writes, so it shows
 * as the user wrote it.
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
    if (part.startsWith('[Check-in] ')) {
      const checkIn = parseCheckIn(part)
      if (!checkIn) return []
      parts.push({ kind: 'checkIn', checkIn })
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

/** Whether a message is made only of [Task] notes: CodexUI sent it, and nobody asked the chat anything. */
export function isTaskNotesOnly(text: string): boolean {
  const parts = parseChatMail(text)
  return parts.length > 0 && parts.every((part) => part.kind === 'task')
}

/** A [Repeat] head at the start of a preview whose lines were run together: its title and run. */
const REPEAT_PREVIEW = /^\[Repeat\] “(.+?)” repeats .+?; this is run ([1-9]\d*) \(task [^\s,()]+\):/u
/** A [Check-in] head at the start of a preview whose lines were run together: its day and time. */
const CHECK_IN_PREVIEW = /^\[Check-in\] ([A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [AP]M)(?:\s|$)/u
/** A [Task] note's head at the start of a preview whose lines were run together: the task's title. */
const TASK_NOTE_PREVIEW = /^\[Task\] “(.+?)” (?:finished a reply|stopped with an error|was marked done|was deleted) \(task /u

/**
 * A chat's first message as its row says it, in the sidebar and the Chats tab: a run
 * CodexUI started as "Repeat run 3 · Check the job boards" or "Check-in · Mon 14 Dec, 8:00 AM",
 * and a task's note as "Task update · Book the car", rather than the head of what it sent the
 * chat; any other message as it is, without a note's reminder. Previews and search snippets come
 * cut short, and some with their lines run together, so only the head has to be there.
 */
export function chatPreviewText(preview: string): string {
  const text = preview.trimStart()
  const [first = ''] = text.split('\n')
  const noteTitle = parseTaskNote(first)?.title ?? TASK_NOTE_PREVIEW.exec(text)?.[1]
  if (noteTitle) return `Task update · ${noteTitle}`
  if (text.startsWith(`${RUN_PART_HEADS.task} `)) {
    const repeat = parseRepeatPart(first)
    if (repeat) return `Repeat run ${repeat.run.toString()} · ${repeat.title}`
    const head = REPEAT_PREVIEW.exec(text)
    if (head) return `Repeat run ${head[2] ?? ''} · ${head[1] ?? ''}`
  }
  if (text.startsWith(`${RUN_PART_HEADS.checkIn} `)) {
    const when = parseCheckIn(first)?.when ?? CHECK_IN_PREVIEW.exec(text)?.[1]
    if (when) return `Check-in · ${when}`
  }
  return withoutTaskNoteReminders(preview)
}

