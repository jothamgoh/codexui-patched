/**
 * "Made": what a task's chats made, listed on the task so Jo can preview it. Files come from each
 * chat's own file changes: a file the chat created is Made, an existing file it edited is Changed.
 * Chats also list what their file changes don't show (renders, screenshots, pages put online) with
 * todo_update made. A task worked on in a chat that does other work too (worked on here, or a chat
 * another task or a channel has) shows only what was listed for it, never that chat's files.
 * GET /codex-api/made?todo=<id> (or ?channel=<id> for a channel's chat and its tasks, or
 * ?thread=<id> for one chat, whose replies show what it made) lists them; a preview is fetched with
 * GET /codex-api/made/preview?todo=<id>&item=<item id>, by id only: the server finds the file again
 * and checks it before serving it. POST /codex-api/made/ask sends the chat that made an item Jo's
 * change to it.
 */

/** How a preview shows a file. Markdown, code, HTML and text arrive as text/plain, never as a page. */
export const MADE_PREVIEW_KINDS = ['markdown', 'code', 'html', 'text', 'image', 'svg', 'pdf'] as const
export type MadePreviewKind = (typeof MADE_PREVIEW_KINDS)[number]

export type MadeItem = {
  /** The same for the same file from the same chat (or listed for the same task), so a preview can ask for it. */
  id: string
  /** made: a file a chat created, or something a chat listed; changed: an existing file a chat edited. */
  kind: 'made' | 'changed'
  /** The file's name, or the name the chat that listed it gave it. */
  label: string
  /** Where the file is on the host; '' for a page online. */
  path: string
  /** A page online a chat listed, such as a site it deployed; left out for a file. */
  url?: string
  /** A second line the chat that listed it gave it, such as "PDF, 3 pages". */
  detail?: string
  /**
   * The chat that made it (for a changed file, the chat that changed it last; for a listed one,
   * the task's chat that listed it), whom a change to it is asked of; '' when no chat is known.
   */
  threadId: string
  /** The task it was made for; null for a channel's own chat's files and in a chat's own list. */
  todoId: string | null
  /** When that chat last wrote it (the end of its turn) or listed it; null when the chat did not say. */
  atIso: string | null
  /**
   * How a preview shows it; null when there is none: a page online, a type CodexUI does not
   * preview, or a file outside the task's folders.
   */
  preview: MadePreviewKind | null
}

/** Answer of GET /codex-api/made: made files first, then changed ones, each newest first. */
export type MadeList = { items: MadeItem[] }

/** Most characters Ask for a change sends; a longer change is refused rather than cut. */
export const MAX_MADE_ASK_LENGTH = 8000

/**
 * Body of POST /codex-api/made/ask: the list the item is in (a task's or a channel's), the item's
 * id, and the change Jo wants, in his words. Never a path: the server finds the item again.
 */
export type MadeAskRequest = ({ todoId: string } | { channelId: string }) & { itemId: string; text: string }

/** Its answer: the chat the change went to, by id and name, and the task it opened again, if one was done. */
export type MadeAskResult = { threadId: string; chatTitle: string; todoId: string | null; reopened: boolean }
