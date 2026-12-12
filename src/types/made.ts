/**
 * "Made": what a task's chats made, listed on the task so Jo can preview it. Files come from each
 * chat's own file changes: a file the chat created is Made, an existing file it edited is Changed.
 * GET /codex-api/made?todo=<id> (or ?channel=<id>, or ?thread=<id> for one chat, whose replies
 * show what it made) lists them; a preview is fetched with
 * GET /codex-api/made/preview?todo=<id>&item=<item id>, by id only: the server finds the file again
 * and checks it before serving it.
 */

/** How a preview shows a file. Markdown, code, HTML and text arrive as text/plain, never as a page. */
export const MADE_PREVIEW_KINDS = ['markdown', 'code', 'html', 'text', 'image', 'svg', 'pdf'] as const
export type MadePreviewKind = (typeof MADE_PREVIEW_KINDS)[number]

export type MadeItem = {
  /** The same for the same file from the same chat, so a preview can ask for it. */
  id: string
  /** made: a file a chat created; changed: an existing file a chat edited. */
  kind: 'made' | 'changed'
  /** The file's name. */
  label: string
  /** Where it is on the host. */
  path: string
  /** The chat that made it, or for a changed file the chat that changed it last. */
  threadId: string
  /** When that chat last wrote it (the end of its turn); null when the chat did not say. */
  atIso: string | null
  /** How a preview shows it; null when there is none: a type CodexUI does not preview, or a file outside the task's folders. */
  preview: MadePreviewKind | null
}

/** Answer of GET /codex-api/made: made files first, then changed ones, each newest first. */
export type MadeList = { items: MadeItem[] }
