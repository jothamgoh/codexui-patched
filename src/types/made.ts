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

function extensions(kind: MadePreviewKind, list: string): Array<[string, MadePreviewKind]> {
  return list.split(' ').map((extension) => [`.${extension}`, kind])
}

const KIND_BY_EXTENSION = new Map<string, MadePreviewKind>([
  ...extensions('markdown', 'md markdown mdown mkd mdx'),
  ...extensions('html', 'html htm xhtml'),
  ...extensions('text', 'txt text log csv tsv rst adoc org tex diff patch'),
  ...extensions('code', [
    'js mjs cjs jsx ts mts cts tsx json jsonc json5 ipynb css scss sass less vue svelte astro',
    'py pyi rb go rs java kt kts scala swift m mm c h cc cpp cxx hpp hh cs fs php pl lua r jl dart',
    'ex exs erl hrl hs clj cljs elm sh bash zsh fish ps1 bat cmd sql graphql gql proto yaml yml toml',
    'ini cfg conf properties xml gradle cmake tf hcl nix zig vim el mk sol glsl wgsl',
  ].join(' ')),
  ...extensions('image', 'png jpg jpeg gif webp avif bmp ico'),
  ['.svg', 'svg'],
  ['.pdf', 'pdf'],
])

/** Files whose names alone say what they are. */
const KIND_BY_NAME = new Map<string, MadePreviewKind>([
  ...['dockerfile', 'makefile', 'procfile', 'gemfile', 'rakefile', 'justfile', 'brewfile', 'vagrantfile', 'jenkinsfile']
    .map((name): [string, MadePreviewKind] => [name, 'code']),
  ...['readme', 'license', 'licence', 'changelog', 'notice', 'authors', 'contributing']
    .map((name): [string, MadePreviewKind] => [name, 'text']),
])

/** A file name's extension, lower case, with its dot; '' for none, as for ".env", whose dot starts the name. */
export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * What a file is from its name (not its path), in the kinds CodexUI previews: by its extension,
 * or for a name without one, by the name itself ("Makefile"); null for any other file. The server
 * previews by it, and the page names a file's kind by it whether or not the file can be previewed.
 */
export function madeFileKind(name: string): MadePreviewKind | null {
  const extension = fileExtension(name)
  return KIND_BY_EXTENSION.get(extension) ?? (extension ? null : KIND_BY_NAME.get(name.toLowerCase()) ?? null)
}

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
