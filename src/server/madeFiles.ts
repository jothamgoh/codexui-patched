import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, isAbsolute, resolve, sep } from 'node:path'
import type { TodoItem } from '../api/chatTasks'
import type { MadeItem, MadePreviewKind } from '../types/made'
import { LruCache } from './threadOutcomes'

/**
 * The "Made" list of a task (see src/types/made.ts): the files its chats made or changed, read
 * from their file-change items, and the checks a file passes before CodexUI serves its preview.
 */

/** A chat whose file changes count, and the folders besides its own its files may be previewed from. */
export type MadeSource = { threadId: string; folders: string[] }

/** A listed file and the folders, resolved, its preview must come from. */
export type MadeEntry = { item: MadeItem; roots: string[] }

const MAX_TEXT_BYTES = 1024 * 1024
const MAX_BINARY_BYTES = 15 * 1024 * 1024
const MAX_ITEMS = 300

const TEXT_PREVIEWS = new Set<MadePreviewKind>(['markdown', 'code', 'html', 'text'])

function extensions(kind: MadePreviewKind, list: string): Array<[string, MadePreviewKind]> {
  return list.split(' ').map((extension) => [`.${extension}`, kind])
}

const PREVIEW_BY_EXTENSION = new Map<string, MadePreviewKind>([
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
const PREVIEW_BY_NAME = new Map<string, MadePreviewKind>([
  ...['dockerfile', 'makefile', 'procfile', 'gemfile', 'rakefile', 'justfile', 'brewfile', 'vagrantfile', 'jenkinsfile']
    .map((name): [string, MadePreviewKind] => [name, 'code']),
  ...['readme', 'license', 'licence', 'changelog', 'notice', 'authors', 'contributing']
    .map((name): [string, MadePreviewKind] => [name, 'text']),
])

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

/** Folders whose contents are credentials; a task folder inside one is never a preview root. */
const SECRET_FOLDERS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.codex', '.claude', '.password-store'])
/** Key, keystore and credential files that need not be hidden to be secret. */
const SECRET_NAME = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|(?:auth|credentials?|secrets?|tokens?|service[-_]account)\.json|\.?(?:netrc|pgpass|npmrc|pypirc|git-credentials)|\.env(?:\..*)?|.+\.(?:pem|key|p8|p12|pfx|jks|keystore|kdbx|gpg|ovpn))$/iu
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__'])
/** Lockfiles not named *.lock. */
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'bun.lockb', 'go.sum', 'package.resolved'])
const SCRATCH_NAME = /(?:\.(?:tmp|temp|swp|swo|bak|orig)|~)$/iu

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter((entry) => entry !== null) : []
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** How a file previews and the type it is served as; null for a type CodexUI does not preview. */
export function previewOf(path: string): { kind: MadePreviewKind; contentType: string } | null {
  const name = basename(path).toLowerCase()
  const extension = extname(name)
  const kind = PREVIEW_BY_EXTENSION.get(extension) ?? (extension ? undefined : PREVIEW_BY_NAME.get(name))
  if (!kind) return null
  if (TEXT_PREVIEWS.has(kind)) return { kind, contentType: 'text/plain; charset=utf-8' }
  if (kind === 'pdf') return { kind, contentType: 'application/pdf' }
  return { kind, contentType: IMAGE_CONTENT_TYPES[extension] ?? 'application/octet-stream' }
}

/** A path as an absolute, resolved one; relative paths are read from `cwd`. '' when it cannot be. */
function absolutePath(value: string, cwd: string): string {
  if (!value || /[\0\r\n]/u.test(value)) return ''
  if (isAbsolute(value)) return resolve(value)
  return cwd ? resolve(cwd, value) : ''
}

function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)
}

/**
 * Where a path sits: the deepest root holding it, and its folders and name below that root.
 * Outside every root, below the home folder, or else from the top.
 */
function placeIn(path: string, roots: readonly string[]): { root: string | null; segments: string[] } {
  let root: string | null = null
  for (const candidate of roots) {
    if (isInside(path, candidate) && (!root || candidate.length > root.length)) root = candidate
  }
  const home = resolve(homedir())
  const base = root ?? (isInside(path, home) ? home : sep)
  return { root, segments: path.slice(base.length).split(sep).filter(Boolean) }
}

function isTemporary(path: string): boolean {
  return [tmpdir(), '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders']
    .some((folder) => isInside(path, resolve(folder)))
}

/**
 * The folders a chat's files may be previewed from: its own folder and its task's, unless they
 * sit in a credentials folder such as ~/.ssh or ~/.codex, and always CodexUI's worktrees.
 */
function previewRoots(folders: readonly string[], worktreesRoot: string): string[] {
  const roots = folders
    .map((folder) => absolutePath(folder, ''))
    .filter((folder) => folder && !placeIn(folder, []).segments.some((segment) => SECRET_FOLDERS.has(segment.toLowerCase())))
  return [...new Set([...roots, resolve(worktreesRoot)])]
}

/** Whether a file belongs in the list: not hidden, a dependency, a lockfile, scratch, a secret, or temporary. */
function isListed(path: string, place: { root: string | null; segments: string[] }): boolean {
  const name = basename(path).toLowerCase()
  if (place.segments.some((segment) => segment.startsWith('.') || SKIPPED_FOLDERS.has(segment.toLowerCase()))) return false
  if (LOCKFILES.has(name) || name.endsWith('.lock') || SCRATCH_NAME.test(name) || SECRET_NAME.test(name)) return false
  // A chat's own folder may be a temporary one; anything else there is scratch.
  return place.root !== null || !isTemporary(path)
}

/** The same for the same file from the same chat. */
function madeItemId(threadId: string, path: string): string {
  return createHash('sha256').update(`${threadId}\n${path}`).digest('hex').slice(0, 24)
}

/** One file a chat's changes left behind. */
type ChatFile = { path: string; kind: MadeItem['kind']; atIso: string | null }
/** A chat's folder and the files its changes left, oldest write first. */
type ChatFiles = { cwd: string; files: ChatFile[] }

/** Unix seconds, as Codex and Claude turns carry their times, as ISO. */
function isoFromSeconds(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? new Date(value * 1000).toISOString() : null
}

/**
 * The files a chat made or changed, from the completed file-change items of a `thread/read` with
 * turns, in order: a Claude Write of a new file or a Codex `add` makes a file; an edit to a file
 * the chat did not make changes it; a move carries a file to its new path; a delete forgets it.
 */
function chatFiles(thread: unknown): ChatFiles {
  const record = asRecord(thread)
  const cwd = absolutePath(readString(record?.cwd), '')
  /** By path, oldest write first: a write moves its file to the end. */
  const files = new Map<string, Omit<ChatFile, 'path'>>()
  for (const turn of records(record?.turns)) {
    const atIso = isoFromSeconds(turn.completedAt) ?? isoFromSeconds(turn.startedAt)
    for (const item of records(turn.items)) {
      if (item.type !== 'fileChange' || item.status !== 'completed') continue
      for (const change of records(item.changes)) {
        const path = absolutePath(readString(change.path), cwd)
        const kind = asRecord(change.kind)
        if (!path || !kind) continue
        const previous = files.get(path)
        files.delete(path)
        if (kind.type === 'add') {
          files.set(path, { kind: 'made', atIso })
        } else if (kind.type === 'update') {
          const target = absolutePath(readString(kind.move_path), cwd) || path
          files.delete(target)
          files.set(target, { kind: previous?.kind ?? 'changed', atIso })
        }
      }
    }
  }
  return { cwd, files: [...files].map(([path, file]) => ({ path, ...file })) }
}

/** The listed files of one chat, newest write first, with the roots their previews must come from. */
function madeEntries(threadId: string, chat: ChatFiles, folders: readonly string[], worktreesRoot: string): MadeEntry[] {
  const roots = previewRoots([chat.cwd, ...folders], worktreesRoot)
  const entries: MadeEntry[] = []
  // Newest first, so files one turn wrote, which share its time, keep that order through the sort.
  for (const file of [...chat.files].reverse()) {
    const place = placeIn(file.path, roots)
    if (!isListed(file.path, place)) continue
    entries.push({
      item: {
        id: madeItemId(threadId, file.path),
        kind: file.kind,
        label: basename(file.path),
        path: file.path,
        threadId,
        atIso: file.atIso,
        preview: place.root ? previewOf(file.path)?.kind ?? null : null,
      },
      roots,
    })
  }
  return entries
}

const isNewer = (left: MadeItem, right: MadeItem): boolean => (left.atIso ?? '') > (right.atIso ?? '')

/**
 * Several chats' entries as one list: a file several chats wrote is listed once, as made by the
 * chat that made it, else as changed by the last to change it. Made files come first, then
 * changed ones, each newest first.
 */
function mergeMadeEntries(lists: readonly MadeEntry[][]): MadeEntry[] {
  const byPath = new Map<string, MadeEntry>()
  for (const entry of lists.flat()) {
    const current = byPath.get(entry.item.path)
    const wins = !current
      || (entry.item.kind === 'made' && current.item.kind === 'changed')
      || (entry.item.kind === current.item.kind && isNewer(entry.item, current.item))
    if (wins) byPath.set(entry.item.path, entry)
  }
  return [...byPath.values()]
    .sort((left, right) => (left.item.kind === right.item.kind
      ? (right.item.atIso ?? '').localeCompare(left.item.atIso ?? '')
      : left.item.kind === 'made' ? -1 : 1))
    .slice(0, MAX_ITEMS)
}

/** A task's list draws on its chat; chats a repeat starts and declared items join it later. */
export function madeSourcesOfTodo(todo: Pick<TodoItem, 'threadId' | 'cwd'>): MadeSource[] {
  return todo.threadId ? [{ threadId: todo.threadId, folders: todo.cwd ? [todo.cwd] : [] }] : []
}

export type MadeReaderOptions = {
  /** `thread/read`, for Codex and Claude chats alike. */
  readThread: (threadId: string, includeTurns: boolean) => Promise<unknown>
  /** $CODEX_HOME/worktrees, where chats' worktrees live: always a preview root. */
  worktreesRoot: string
  /** Chats whose files are remembered. */
  cacheSize?: number
  /** How long one chat may take before it is left out. */
  timeoutMs?: number
}

export type MadeReader = {
  /** The merged list for these chats; a chat that cannot be read adds nothing. */
  entries: (sources: readonly MadeSource[]) => Promise<MadeEntry[]>
}

const CONCURRENCY = 4

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${String(ms)} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * Reads chats' file changes. A chat's files are kept until it changes: the summary read (no turns)
 * says when it was last updated, and only then are its turns read again. A chat mid-reply is
 * read every time.
 */
export function createMadeReader(options: MadeReaderOptions): MadeReader {
  const cache = new LruCache<string, { version: string; chat: ChatFiles }>(options.cacheSize ?? 200)
  const timeoutMs = options.timeoutMs ?? 15_000

  const readChat = async (threadId: string): Promise<ChatFiles> => {
    const summary = asRecord(asRecord(await options.readThread(threadId, false))?.thread)
    const status = readString(asRecord(summary?.status)?.type)
    const updatedAt = summary?.updatedAt
    const version = `${String(updatedAt)}:${status}`
    const cached = cache.get(threadId)
    if (cached?.version === version) return cached.chat
    const chat = chatFiles(asRecord(await options.readThread(threadId, true))?.thread)
    if (status !== 'active' && typeof updatedAt === 'number') cache.set(threadId, { version, chat })
    return chat
  }

  return {
    async entries(sources) {
      // In the sources' order, whichever chat is read first, so ties come out the same each time.
      const lists: MadeEntry[][] = sources.map(() => [])
      let next = 0
      const worker = async () => {
        while (next < sources.length) {
          const index = next++
          const source = sources[index]
          try {
            lists[index] = madeEntries(source.threadId, await withTimeout(readChat(source.threadId), timeoutMs), source.folders, options.worktreesRoot)
          } catch (error) {
            console.warn(`[made] Could not read the files of chat ${source.threadId}:`, error instanceof Error ? error.message : error)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, sources.length) }, worker))
      return mergeMadeEntries(lists)
    },
  }
}

// ── Opening files ───────────────────────────────────────────────────────

/** A preview CodexUI will not serve; status is the HTTP status that says why. */
export class MadePreviewError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export type OpenedFile = { handle: FileHandle; size: number }

/**
 * Opens a regular file to read, or returns null: it is missing or is a folder, device or pipe.
 * With `followLinks` false, a link in its last step is refused. A pipe never blocks the open.
 */
export async function openRegularFile(path: string, followLinks: boolean): Promise<OpenedFile | null> {
  const before = await stat(path).catch(() => null)
  if (!before?.isFile()) return null
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (followLinks ? 0 : constants.O_NOFOLLOW)
  const handle = await open(path, flags).catch(() => null)
  if (!handle) return null
  const opened = await handle.stat().catch(() => null)
  // Still the file that was checked, not one swapped in since.
  if (!opened?.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) {
    await handle.close()
    return null
  }
  return { handle, size: opened.size }
}

export type OpenedPreview = OpenedFile & { kind: MadePreviewKind; contentType: string; name: string }

/** Whether a preview of this kind is served as text, read whole, rather than streamed. */
export function isTextPreview(kind: MadePreviewKind): boolean {
  return TEXT_PREVIEWS.has(kind)
}

/**
 * Opens a listed file for its preview, or throws MadePreviewError. Its real path, every link
 * followed, must sit under one of the entry's roots, also resolved, which stops `..` and links
 * out; below that root it may not be hidden or look like a secret. Only regular files of a type
 * CodexUI previews are opened: text up to 1 MB, images and PDFs up to 15 MB.
 */
export async function openMadePreview(entry: MadeEntry): Promise<OpenedPreview> {
  const realPath = await realpath(entry.item.path).catch(() => null)
  if (!realPath) throw new MadePreviewError('The file is not there any more.', 404)
  const realRoots = (await Promise.all(entry.roots.map((root) => realpath(root).catch(() => null))))
    .filter((root) => root !== null)
  const place = placeIn(realPath, realRoots)
  if (!place.root) throw new MadePreviewError('The file is outside the folders this task works in.', 403)
  if (place.segments.some((segment) => segment.startsWith('.')) || SECRET_NAME.test(basename(realPath))) {
    throw new MadePreviewError('Hidden and secret-looking files are not previewed.', 403)
  }
  const preview = previewOf(realPath)
  if (!preview) throw new MadePreviewError('CodexUI does not preview this type of file.', 415)
  const opened = await openRegularFile(realPath, false)
  if (!opened) throw new MadePreviewError('Only regular files are previewed.', 403)
  const limit = isTextPreview(preview.kind) ? MAX_TEXT_BYTES : MAX_BINARY_BYTES
  if (opened.size > limit) {
    await opened.handle.close()
    throw new MadePreviewError(`The file is over ${String(limit / (1024 * 1024))} MB, too big to preview.`, 413)
  }
  return { ...opened, ...preview, name: basename(realPath) }
}
