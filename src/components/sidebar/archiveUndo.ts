import type { SetThreadPinnedIntent } from '../../utils/pinnedThreads'

/**
 * Archive with Undo in the phone's Chats list: a swipe to the left archives a chat at once, and a
 * note at the foot offers Undo for a few seconds (InboxUndoToast), which brings the chat back, pinned
 * where it was if it was pinned. A newer archive takes the note over. Kept free of Vue for the tests.
 */

/** A chat just archived, while its Undo is on offer. */
export type ArchivedChat = {
  /** Counts archives, so a second one starts its own offer. */
  seq: number
  threadId: string
  title: string
  /** Whether it was pinned, and the pinned chats that came after it, in order (none: it was last). */
  pinned: { before: string[] } | null
}

export function archivedChat(seq: number, threadId: string, title: string, pinnedThreadIds: readonly string[]): ArchivedChat {
  const index = pinnedThreadIds.indexOf(threadId)
  return { seq, threadId, title, pinned: index < 0 ? null : { before: pinnedThreadIds.slice(index + 1) } }
}

/** The note's offer: "Archived “Draft the December budget” · Undo". */
export function archiveUndoOffer(archived: ArchivedChat | null): { id: string; message: string } | null {
  if (!archived) return null
  const title = archived.title.replace(/\s+/gu, ' ').trim()
  return { id: `archive:${archived.seq.toString()}`, message: title ? `Archived “${title}”` : 'Chat archived' }
}

/**
 * How Undo pins a chat that was pinned again: before the first chat that came after it and is still
 * pinned; else last. Pinning (PATCH) puts a chat first when no chat is named, and only it may add a
 * pin, so a chat that goes last is pinned first and then moved there (`order`, the whole pinned
 * list, which may only reorder). Null for a chat that wasn't pinned.
 */
export function undoArchivePins(archived: ArchivedChat, pinnedThreadIds: readonly string[]): { pin: SetThreadPinnedIntent; order: string[] | null } | null {
  if (!archived.pinned) return null
  const others = pinnedThreadIds.filter((threadId) => threadId !== archived.threadId)
  const before = archived.pinned.before.find((threadId) => others.includes(threadId)) ?? null
  if (before) return { pin: { threadId: archived.threadId, pinned: true, beforeThreadId: before }, order: null }
  return { pin: { threadId: archived.threadId, pinned: true }, order: others.length > 0 ? [...others, archived.threadId] : null }
}
