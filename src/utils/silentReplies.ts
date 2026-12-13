/**
 * NO_REPLY: what a chat replies with when a message CodexUI sent it brings the user nothing, such as
 * a [Task] note whose card already shows the task's reply. Models follow a crisp "reply with only
 * NO_REPLY" far more reliably than "write nothing", so the note's own reminder (taskNotes.ts), the
 * channel instructions and todo_update all ask for it. A silent reply never shows: not in the feed,
 * not as a chat's latest reply, not in an alert, and it marks no chat unread. Everything that reads
 * replies asks here, so none of them drifts.
 */

export const SILENT_REPLY = 'NO_REPLY'

/** Whitespace, and the backticks, asterisks, underscores and quotes a model wraps a word in. */
const WRAPPING = /^[\s`*_"'“”‘’]+|[\s`*_"'“”‘’]+$/gu
const LEADING_WRAPPING = /^[\s`*_"'“”‘’]+/u

/** The word a reply comes down to: unwrapped, without a full stop, with escaped underscores plain, in capitals. */
function bareWord(text: string): string {
  let word = text.replace(WRAPPING, '')
  if (word.endsWith('.')) word = word.slice(0, -1).replace(WRAPPING, '')
  return word.replace(/\\_/gu, '_').toUpperCase()
}

/**
 * Whether a reply says nothing to the user: it is empty, or only NO_REPLY in any case, wrapped in
 * backticks, asterisks or quotes, with or without a full stop.
 */
export function isSilentReply(text: string): boolean {
  const word = bareWord(text)
  return word === '' || word === SILENT_REPLY
}

/**
 * Whether a reply still streaming in may yet turn out to be only NO_REPLY ("NO", "`NO_RE"), so it
 * shows nothing until it can't. A real reply that starts the same way shows a word later.
 */
export function mayBeSilentReply(text: string): boolean {
  return isSilentReply(text) || SILENT_REPLY.startsWith(text.replace(LEADING_WRAPPING, '').replace(/\\_/gu, '_').toUpperCase())
}

/**
 * Whether a finished reply was silent, from its last words (`reply`, '' when it wrote none): only
 * NO_REPLY, or, when it answered [Task] notes alone, nothing at all. Any other reply that wrote
 * nothing still did work the user asked for, which shows.
 */
export function isSilentTurn(reply: string, notesOnly: boolean): boolean {
  return isSilentReply(reply) && (notesOnly || reply.trim() !== '')
}
