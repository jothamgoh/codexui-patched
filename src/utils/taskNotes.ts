import { SILENT_REPLY } from './silentReplies'

/**
 * [Task] notes: what a chat hears about the tasks it suggested and follows. The server sends one
 * when a task's chat finishes a reply that changed the task or stops with an error, and when
 * another chat marks the task done or deletes it (see taskFollower.ts). The chat shows them as
 * task updates rather than plain text (see parseChatMail).
 */

export const TASK_NOTE_EVENTS = ['finished', 'failed', 'done', 'deleted'] as const
export type TaskNoteEvent = (typeof TASK_NOTE_EVENTS)[number]

export type TaskNote = {
  event: TaskNoteEvent
  todoId: string
  /** The task's text on one line, cut short (taskNoteTitle). */
  title: string
  /** The task's chat; '' when the note names none, as done and deleted notes do. */
  chatId: string
  /** The start of the chat's last reply, or the error it stopped with (taskNoteExcerpt); '' for none. */
  excerpt: string
}

/** How much of a reply a note carries. */
export const TASK_NOTE_EXCERPT_LENGTH = 600
const TITLE_LENGTH = 120

const PHRASES: Record<TaskNoteEvent, string> = {
  finished: 'finished a reply',
  failed: 'stopped with an error',
  done: 'was marked done',
  deleted: 'was deleted',
}

const EVENT_BY_PHRASE = new Map(TASK_NOTE_EVENTS.map((event) => [PHRASES[event], event]))

/** `[Task] “<title>” <phrase> (task <id>[, chat <id>])` and `:` when an excerpt follows, `.` when not. */
const HEAD = /^\[Task\] “(.+)” (finished a reply|stopped with an error|was marked done|was deleted) \(task ([^\s,()]+)(?:, chat ([^\s,()]+))?\)[:.]$/u

/**
 * The line every note ends with, for the chat alone: the rule for a note that brings the user
 * nothing, right where the chat reads it (silentReplies.ts). parseTaskNote drops it, and
 * withoutTaskNoteReminders takes it out of anything else that shows a note's text, so no screen
 * shows it. Notes already sent keep these words: a new wording must still drop this one.
 */
export const TASK_NOTE_REMINDER = `(The user sees this note as a card. If you have nothing to add, reply with only ${SILENT_REPLY}.)`

/** Text that may hold notes, such as a search snippet, without their reminders. */
export function withoutTaskNoteReminders(text: string): string {
  return text.includes(TASK_NOTE_REMINDER) ? text.split(TASK_NOTE_REMINDER).join('') : text
}

/** A task's text as a note names it: one line, at most 120 characters. */
export function taskNoteTitle(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line
}

/**
 * The start of a reply as a note carries it: about 600 characters, cut at a word, without blank
 * lines, since a blank line separates the parts of one message.
 */
export function taskNoteExcerpt(text: string): string {
  const compact = text
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+$/gmu, '')
    .replace(/\n{2,}/gu, '\n')
    .trim()
  if (compact.length <= TASK_NOTE_EXCERPT_LENGTH) return compact
  const cut = compact.slice(0, TASK_NOTE_EXCERPT_LENGTH - 1)
  const wordEnd = cut.search(/\s+\S*$/u)
  return `${(wordEnd > TASK_NOTE_EXCERPT_LENGTH * 0.8 ? cut.slice(0, wordEnd) : cut).trimEnd()}…`
}

/** The message part that tells a chat about one of its tasks, its reminder last. parseTaskNote reads it back. */
export function taskNoteText(note: TaskNote): string {
  const where = note.chatId ? `task ${note.todoId}, chat ${note.chatId}` : `task ${note.todoId}`
  const head = `[Task] “${note.title}” ${PHRASES[note.event]} (${where})`
  return `${note.excerpt ? `${head}:\n${note.excerpt}` : `${head}.`}\n${TASK_NOTE_REMINDER}`
}

/** Reads one part taskNoteText wrote, with its reminder or from before notes had one; null for anything else. */
export function parseTaskNote(part: string): TaskNote | null {
  const [first = '', ...rest] = part.split('\n')
  const match = HEAD.exec(first)
  const event = EVENT_BY_PHRASE.get(match?.[2] ?? '')
  if (!match || !event) return null
  if (rest.at(-1)?.trim() === TASK_NOTE_REMINDER) rest.pop()
  return {
    event,
    todoId: match[3] ?? '',
    title: match[1] ?? '',
    chatId: match[4] ?? '',
    excerpt: rest.join('\n').trim(),
  }
}
