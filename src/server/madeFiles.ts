import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import type { TodoItem, TodoMade } from '../api/chatTasks'
import type { Channel } from '../types/channels'
import type { MadeItem, MadePreviewKind } from '../types/made'
import type { SchedulesSnapshot } from '../types/schedules'
import { linkFallbackLabel } from '../utils/taskLinks'
import { todoInScope } from '../utils/tasksView'
import { LruCache } from './threadOutcomes'

/**
 * The "Made" list of a task or a channel (see src/types/made.ts): the files their chats made or
 * changed, read from their file-change items, what chats listed with todo_update made, and the
 * checks a file passes before CodexUI serves its preview.
 */

/**
 * A chat whose file changes count, the task it worked for (none for a channel's own chat or a
 * chat's own list), and the folders besides its own its files may be previewed from.
 */
export type MadeSource = { threadId: string; folders: string[]; todoId?: string }

/**
 * Something a chat listed for a task with todo_update made; the chat a change to it is asked of;
 * and the task's folders, under which (or its chats' folders) its file must sit to be previewed.
 * `folderChats` are the task's chats whose files are not read, since they hold other work too:
 * their folders count all the same.
 */
export type DeclaredSource = { todoId: string; made: TodoMade; threadId: string; folders: string[]; folderChats?: string[] }

/** What one list draws on: chats' file changes, and what chats listed as made. */
export type MadePlan = { chats: MadeSource[]; declared: DeclaredSource[] }

/** A listed file or page and the folders, resolved, its preview must come from (none for a page). */
export type MadeEntry = { item: MadeItem; roots: string[] }

const MAX_TEXT_BYTES = 1024 * 1024
const MAX_BINARY_BYTES = 15 * 1024 * 1024
const MAX_ITEMS = 300
/** The newest chats a task's repeats ran in whose files its list reads. */
const MAX_RUN_CHATS = 8
/** The most chats a channel's list reads: its own, then its tasks' as they changed most recently. */
export const MAX_CHANNEL_CHATS = 24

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
function madeEntries(source: MadeSource, chat: ChatFiles, worktreesRoot: string): MadeEntry[] {
  const roots = previewRoots([chat.cwd, ...source.folders], worktreesRoot)
  const entries: MadeEntry[] = []
  // Newest first, so files one turn wrote, which share its time, keep that order through the sort.
  for (const file of [...chat.files].reverse()) {
    const place = placeIn(file.path, roots)
    if (!isListed(file.path, place)) continue
    entries.push({
      item: {
        id: madeItemId(source.threadId, file.path),
        kind: file.kind,
        label: basename(file.path),
        path: file.path,
        threadId: source.threadId,
        todoId: source.todoId ?? null,
        atIso: file.atIso,
        preview: place.root ? previewOf(file.path)?.kind ?? null : null,
      },
      roots,
    })
  }
  return entries
}

/** A path a chat wrote from its home folder (`~/…`) as an absolute one. */
function expandHome(path: string): string {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

/**
 * What a chat listed as made, as an entry: a page online, which has no preview, or a file, listed
 * unless it is hidden or looks like a secret, and previewed only under the task's folders and its
 * chats'. Null for a link that names neither.
 */
function declaredEntry(source: DeclaredSource, folders: readonly string[], worktreesRoot: string): MadeEntry | null {
  const { made } = source
  const listed = {
    id: madeItemId(`todo:${source.todoId}`, `${made.link.kind}:${made.link.target}`),
    kind: 'made' as const,
    ...(made.detail ? { detail: made.detail } : {}),
    threadId: source.threadId,
    todoId: source.todoId,
    atIso: made.atIso,
  }
  if (made.link.kind === 'url') {
    return { item: { ...listed, label: made.label ?? linkFallbackLabel(made.link), path: '', url: made.link.target, preview: null }, roots: [] }
  }
  const path = made.link.kind === 'file' ? absolutePath(expandHome(made.link.target), '') : ''
  if (!path) return null
  const roots = previewRoots(folders, worktreesRoot)
  const place = placeIn(path, roots)
  if (place.segments.some((segment) => segment.startsWith('.')) || SECRET_NAME.test(basename(path))) return null
  return { item: { ...listed, label: made.label ?? basename(path), path, preview: place.root ? previewOf(path)?.kind ?? null : null }, roots }
}

const isNewer = (left: MadeItem, right: MadeItem): boolean => (left.atIso ?? '') > (right.atIso ?? '')

/** What makes two items the same: a file's path, or a page's address. */
const keyOf = (item: MadeItem): string => (item.url ? `url:${item.url}` : item.path)

/**
 * Several chats' entries and what chats listed as one list: a file several chats wrote is listed
 * once, as made by the chat that made it, else as changed by the last to change it; a file or page
 * a chat listed is listed as it was listed, last listed first. Made files come first, then changed
 * ones, each newest first.
 */
function mergeMadeEntries(lists: readonly MadeEntry[][], declared: readonly MadeEntry[]): MadeEntry[] {
  const byKey = new Map<string, MadeEntry>()
  for (const entry of lists.flat()) {
    const current = byKey.get(keyOf(entry.item))
    const wins = !current
      || (entry.item.kind === 'made' && current.item.kind === 'changed')
      || (entry.item.kind === current.item.kind && isNewer(entry.item, current.item))
    if (wins) byKey.set(keyOf(entry.item), entry)
  }
  // A chat's own name for a file beats the file's: what it listed replaces what its changes show.
  const listed = new Map<string, MadeEntry>()
  for (const entry of declared) {
    const current = listed.get(keyOf(entry.item))
    if (!current || isNewer(entry.item, current.item)) listed.set(keyOf(entry.item), entry)
  }
  for (const [key, entry] of listed) byKey.set(key, entry)
  return [...byKey.values()]
    .sort((left, right) => (left.item.kind === right.item.kind
      ? (right.item.atIso ?? '').localeCompare(left.item.atIso ?? '')
      : left.item.kind === 'made' ? -1 : 1))
    .slice(0, MAX_ITEMS)
}

/**
 * The chats that hold other work besides a task's, so their files are no one task's: a chat that
 * took a task on itself (worked on here), which goes on with whatever else it does, and a chat that
 * two tasks, or a task and a channel, have.
 */
export function sharedChats(
  todos: readonly Pick<TodoItem, 'threadId' | 'runHere'>[],
  channels: readonly Pick<Channel, 'threadId'>[] = [],
): Set<string> {
  const shared = new Set<string>()
  const taken = new Set(channels.flatMap((channel) => (channel.threadId ? [channel.threadId] : [])))
  for (const { threadId, runHere } of todos) {
    if (!threadId) continue
    if (runHere || taken.has(threadId)) shared.add(threadId)
    taken.add(threadId)
  }
  return shared
}

/**
 * A task's list: its chat's files, the files of the chats its repeats ran in (`runChats`, newest
 * first), and what chats listed as made for it. A chat that holds other work too (worked on here,
 * or one of `shared`) adds only what it listed: the task's turns in it can't be told from the
 * rest, since its files carry only their reply's time. A change to a listed item is asked of the
 * task's chat that listed it; one another chat listed (a follower recording a result) goes to the
 * task's chat now.
 */
export function madePlanOfTodo(
  todo: Pick<TodoItem, 'id' | 'threadId' | 'cwd' | 'made' | 'runHere'>,
  runChats: readonly string[] = [],
  shared: ReadonlySet<string> = new Set(),
): MadePlan {
  const folders = todo.cwd ? [todo.cwd] : []
  const threadIds = [...new Set([todo.threadId ?? '', ...runChats.slice(0, MAX_RUN_CHATS)].filter(Boolean))]
  const taskChats = new Set(threadIds)
  const isShared = (threadId: string): boolean => shared.has(threadId) || (todo.runHere === true && threadId === todo.threadId)
  const folderChats = threadIds.filter(isShared)
  const askOf = (byThreadId: string | null): string => (byThreadId && taskChats.has(byThreadId) ? byThreadId : todo.threadId || byThreadId || '')
  return {
    chats: threadIds.filter((threadId) => !isShared(threadId)).map((threadId) => ({ threadId, folders, todoId: todo.id })),
    declared: (todo.made ?? []).map((made) => ({
      todoId: todo.id,
      made,
      threadId: askOf(made.byThreadId),
      folders,
      ...(folderChats.length > 0 ? { folderChats } : {}),
    })),
  }
}

/**
 * A channel's list: its own chat's files, then its tasks' lists (Everything's: every task's), the
 * tasks changed most recently first. At most MAX_CHANNEL_CHATS chats are read; what chats listed
 * costs no reading and is always in.
 */
export function madePlanOfChannel(
  channel: Pick<Channel, 'id' | 'threadId' | 'cwd'>,
  todos: readonly TodoItem[],
  runChats: ReadonlyMap<string, readonly string[]> = new Map(),
  shared: ReadonlySet<string> = new Set(),
): MadePlan {
  const scope = { channelId: channel.id, channelThreadId: channel.threadId }
  const plans = todos
    .filter((todo) => todoInScope(todo, scope))
    .sort((left, right) => right.updatedAtIso.localeCompare(left.updatedAtIso))
    .map((todo) => madePlanOfTodo(todo, runChats.get(todo.id), shared))
  const own: MadeSource[] = channel.threadId ? [{ threadId: channel.threadId, folders: channel.cwd ? [channel.cwd] : [] }] : []
  const seen = new Set<string>()
  const chats = [...own, ...plans.flatMap((plan) => plan.chats)].filter((source) => {
    if (seen.has(source.threadId)) return false
    seen.add(source.threadId)
    return true
  })
  return { chats: chats.slice(0, MAX_CHANNEL_CHATS), declared: plans.flatMap((plan) => plan.declared) }
}

/** The chats each task's repeats ran in, newest first, by task: a fresh repeat makes a new chat each run. */
export function repeatRunChats(snapshot: Pick<SchedulesSnapshot, 'schedules' | 'runs'> | null): Map<string, string[]> {
  const chats = new Map<string, string[]>()
  if (!snapshot) return chats
  const taskOf = new Map(snapshot.schedules.flatMap((schedule) => (schedule.owner.kind === 'task' ? [[schedule.id, schedule.owner.todoId] as const] : [])))
  // The run log is oldest first.
  for (const run of [...snapshot.runs].reverse()) {
    const todoId = taskOf.get(run.scheduleId)
    if (!todoId || !run.threadId) continue
    const list = chats.get(todoId) ?? []
    if (!list.includes(run.threadId) && list.length < MAX_RUN_CHATS) list.push(run.threadId)
    chats.set(todoId, list)
  }
  return chats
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
  /** The merged list a plan draws on; a chat that cannot be read adds nothing. */
  entries: (plan: MadePlan) => Promise<MadeEntry[]>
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

  /** A chat's folder alone, from its summary, for a chat whose files are not read. */
  const readFolder = async (threadId: string): Promise<string> =>
    absolutePath(readString(asRecord(asRecord(await options.readThread(threadId, false))?.thread)?.cwd), '')

  /** Runs `work` on each of `items`, at most CONCURRENCY at a time. */
  const eachLimited = async <T>(items: readonly T[], work: (item: T, index: number) => Promise<void>): Promise<void> => {
    let next = 0
    const worker = async () => {
      while (next < items.length) {
        const index = next++
        await work(items[index], index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker))
  }

  return {
    async entries({ chats: sources, declared }) {
      // In the sources' order, whichever chat is read first, so ties come out the same each time.
      const lists: MadeEntry[][] = sources.map(() => [])
      /** Each task's chats' folders, where what chats listed for it may also be previewed from. */
      const taskFolders = new Map<string, string[]>()
      /** Each chat's folder, by id, once read. */
      const chatFolders = new Map<string, string>()
      await eachLimited(sources, async (source, index) => {
        try {
          const chat = await withTimeout(readChat(source.threadId), timeoutMs)
          lists[index] = madeEntries(source, chat, options.worktreesRoot)
          if (chat.cwd) chatFolders.set(source.threadId, chat.cwd)
          if (source.todoId && chat.cwd) taskFolders.set(source.todoId, [...(taskFolders.get(source.todoId) ?? []), chat.cwd])
        } catch (error) {
          console.warn(`[made] Could not read the files of chat ${source.threadId}:`, error instanceof Error ? error.message : error)
        }
      })
      // A chat that holds other work too lends the task its folder, read alone, never its files.
      const unread = [...new Set(declared.flatMap((source) => source.folderChats ?? []))].filter((threadId) => !chatFolders.has(threadId))
      await eachLimited(unread, async (threadId) => {
        const folder = await withTimeout(readFolder(threadId), timeoutMs).catch((error: unknown) => {
          console.warn(`[made] Could not read the folder of chat ${threadId}:`, error instanceof Error ? error.message : error)
          return ''
        })
        if (folder) chatFolders.set(threadId, folder)
      })
      const listed = declared.flatMap((source) => {
        const lent = (source.folderChats ?? []).map((threadId) => chatFolders.get(threadId) ?? '')
        const folders = [...source.folders, ...(taskFolders.get(source.todoId) ?? []), ...lent].filter(Boolean)
        return declaredEntry(source, folders, options.worktreesRoot) ?? []
      })
      return mergeMadeEntries(lists, listed)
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
  if (!entry.item.path) throw new MadePreviewError('This is a page online: open it instead.', 415)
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
