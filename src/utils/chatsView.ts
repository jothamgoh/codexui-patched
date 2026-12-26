import type { UiProjectGroup, UiThread } from '../types/codex'
import { agentNameForThreadId, type AgentName } from './chatProvider'
import {
  activityThreadTitle,
  chatStatusReader,
  INBOX_STATE_LABELS,
  isThreadInBackground,
  runningStepFor,
  type ChatActivityInput,
  type InboxTone,
} from './notificationActivity'
import { INBOX_NEED_LABELS } from './inboxCards'
import { formatTimeAgo } from './relativeTime'

/**
 * The Chats list, in the order Claude Duet's Sessions screen uses: the chats that need Jo, the
 * ones that finished and he hasn't read, the ones replying now, his pinned chats, the latest chats
 * across folders, then the rest in their folders. Each chat is listed once. The phone's Chats tab
 * and the desktop sidebar both show it.
 * Like Duet's Sessions, it holds only Jo's own chats: a channel's chat is never listed, even while
 * it replies or needs him, since its channel shows that (channelActivity.ts), and a started task's
 * own chat lives in its task, whose row and page show it. A chat that works on a task among its
 * other work (runHere) is Jo's own, and stays. Search still finds every chat.
 */

/** How many chats Recent lists before the rest go into their folders. */
export const RECENT_CHAT_LIMIT = 6

/** How many more chats each Show more under Recent lists: about a phone screen of rows. */
const RECENT_CHAT_STEP = 10

/** Show more lists the next chats under Recent; Show fewer folds it back to its first 6. */
export type RecentStep = 'more' | 'fewer'

/** Recent's limit after a Show more or a Show fewer. */
export function nextRecentLimit(limit: number, step: RecentStep): number {
  return step === 'more' ? limit + RECENT_CHAT_STEP : RECENT_CHAT_LIMIT
}

export type ChatRowState =
  | 'needs_ok'
  | 'needs_answer'
  | 'decision'
  | 'working'
  | 'background'
  | 'failed'
  | 'finished'

/** What a chat is beyond one of Jo's own: another chat's helper. */
export type ChatRowKind = 'chat' | 'helper'

export type ChatRow = {
  threadId: string
  title: string
  /** The chat; null for one known only by what it asks (a helper waiting on Jo, say). */
  thread: UiThread | null
  state: ChatRowState
  /** What it waits on or is doing: the command to approve, the question, the card, the reply's step. */
  detail: string
  /** When it last changed, or when its request came. */
  at: string
  unread: boolean
  pinned: boolean
  /** Its folder; '' for a chat the list does not know. */
  projectName: string
  kind: ChatRowKind
  /** A helper's parent chat, by its title. */
  parentTitle: string
  /** Its helpers, listed under the row. */
  helpers: UiThread[]
}

export type ChatsFolderCounts = { needsYou: number; running: number; unread: number }

export type ChatsFolder = {
  projectName: string
  /** The folder's chats that no section above lists, in the folder's order. */
  rows: ChatRow[]
  /** About every chat in the folder, wherever it is listed. */
  counts: ChatsFolderCounts
  total: number
}

export type ChatsView = {
  needsYou: ChatRow[]
  /** Finished (or failed) with news Jo hasn't read, pinned or not; opening one puts it back below. */
  unread: ChatRow[]
  running: ChatRow[]
  pinned: ChatRow[]
  recent: ChatRow[]
  /**
   * Recent's last row: `more` counts the chats past its limit, which wait in their folders until
   * Show more lists them; `fewer` is whether it lists more than 6, so Show fewer can fold it back.
   * Newest first lists every chat under Recent, so it has neither.
   */
  recentPaging: { more: number; fewer: boolean }
  folders: ChatsFolder[]
}

/** 'folders' puts the chats no section lists into their folders; 'newest' lists them all under Recent. */
export type ChatsOrganize = 'folders' | 'newest'

export type ChatsFilter = 'all' | 'running' | 'unread'

export type ChatsViewInput = {
  /** How each chat is doing, as the Tasks screen reads it too. */
  chats: ChatActivityInput
  /** The folders and their chats, in the sidebar's order. */
  groups: UiProjectGroup[]
  /** In their saved order. */
  pinnedThreadIds: string[]
  /** Pinned chats no folder lists, loaded on their own. */
  pinnedThreads?: Record<string, UiThread>
  /** Each chat's open decision card. */
  decisions?: Record<string, { title: string; at: string }>
  /** Channels' chats, by the channel's name: never listed, but a helper's parent may be one. */
  channelNames?: Record<string, string>
  /** Started tasks' own chats (taskChatIds): never listed, as they live in their task. */
  taskThreadIds?: Iterable<string>
  organize?: ChatsOrganize
  /** How many chats Recent lists while organized by folder: 6, then 10 more for each Show more. */
  recentLimit?: number
}

function timestampOrZero(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

function newestFirst(left: Pick<ChatRow, 'at'>, right: Pick<ChatRow, 'at'>): number {
  return timestampOrZero(right.at) - timestampOrZero(left.at)
}

export function buildChatsView(input: ChatsViewInput): ChatsView {
  const { chats } = input
  const { activity } = chats
  const { childIds, ownerByChildId, helpersByOwnerId } = activity.threadHelpers
  const status = chatStatusReader(chats)
  const channelNames = input.channelNames ?? {}
  const taskIds = new Set(input.taskThreadIds ?? [])
  const pinnedIds = new Set(input.pinnedThreadIds)
  const organize = input.organize ?? 'folders'

  const threadById = new Map<string, UiThread>()
  for (const group of input.groups) for (const thread of group.threads) threadById.set(thread.id, thread)
  for (const thread of chats.threads) threadById.set(thread.id, thread)
  for (const [threadId, thread] of Object.entries(input.pinnedThreads ?? {})) if (!threadById.has(threadId)) threadById.set(threadId, thread)

  // A channel's chat is never listed, whatever it is doing: its channel shows that. Nor is a started
  // task's own chat: it lives in its task.
  const isChannel = (threadId: string) => channelNames[threadId] !== undefined || taskIds.has(threadId)
  const titleOf = (threadId: string, fallback: string) => {
    const thread = threadById.get(threadId)
    return channelNames[threadId] || (thread ? activityThreadTitle(thread) : fallback)
  }
  const kindOf = (threadId: string): ChatRowKind => childIds.has(threadId) ? 'helper' : 'chat'
  const row = (threadId: string, fields: Pick<ChatRow, 'state' | 'detail' | 'at'> & { unread?: boolean; fallbackTitle?: string }): ChatRow => {
    const thread = threadById.get(threadId) ?? null
    const parentId = ownerByChildId[threadId]
    return {
      threadId,
      title: titleOf(threadId, fields.fallbackTitle || `Chat ${threadId.slice(0, 8)}`),
      thread,
      state: fields.state,
      detail: fields.detail,
      at: fields.at,
      unread: fields.unread ?? false,
      pinned: pinnedIds.has(threadId),
      projectName: thread?.projectName ?? '',
      kind: kindOf(threadId),
      parentTitle: parentId ? titleOf(parentId, '') : '',
      helpers: helpersByOwnerId[threadId] ?? [],
    }
  }
  /** A chat that is not waiting on Jo or replying: its last reply finished or failed. */
  const restingRows = new Map<string, ChatRow>()
  const restingRow = (thread: UiThread): ChatRow => {
    const known = restingRows.get(thread.id)
    if (known) return known
    const chatStatus = status(thread.id, titleOf(thread.id, ''))
    const state: ChatRowState = chatStatus.state === 'failed' ? 'failed' : 'finished'
    const resting = row(thread.id, { state, detail: '', at: thread.updatedAtIso || thread.createdAtIso, unread: chatStatus.unread })
    restingRows.set(thread.id, resting)
    return resting
  }

  // Needs you: a request (approval or question), else an open decision from a chat that has finished replying.
  const needsYou: ChatRow[] = activity.requestAttention.filter((item) => !isChannel(item.threadId)).map((item) => row(item.threadId, {
    state: item.label === 'Approval needed' ? 'needs_ok' : 'needs_answer',
    detail: item.detail,
    at: item.receivedAtIso,
    fallbackTitle: item.title,
  }))
  const waitingIds = new Set(needsYou.map((entry) => entry.threadId))
  for (const [threadId, card] of Object.entries(input.decisions ?? {})) {
    if (isChannel(threadId) || waitingIds.has(threadId) || threadById.get(threadId)?.inProgress) continue
    needsYou.push(row(threadId, { state: 'decision', detail: card.title, at: card.at }))
    waitingIds.add(threadId)
  }
  needsYou.sort(newestFirst)

  const running = activity.runningThreads
    .filter((thread) => !isChannel(thread.id) && !waitingIds.has(thread.id))
    .map((thread) => row(thread.id, {
      state: isThreadInBackground(thread) && !activity.hasWorkingHelpers(thread.id) ? 'background' : 'working',
      detail: runningStepFor(activity, chats.liveSteps ?? {}, thread),
      at: thread.updatedAtIso,
    }))
    .sort(newestFirst)
  const runningIds = new Set(running.map((entry) => entry.threadId))
  const listed = new Set([...waitingIds, ...runningIds])

  // Helpers show under their parent, so no section below lists them.
  const listable = (thread: UiThread) => !childIds.has(thread.id) && !isChannel(thread.id)
  const pinnedThreads = input.pinnedThreadIds.flatMap((threadId) => threadById.get(threadId) ?? [])
  const unread: ChatRow[] = []
  for (const thread of [...pinnedThreads, ...input.groups.flatMap((group) => group.threads)]) {
    if (!listable(thread) || listed.has(thread.id)) continue
    const resting = restingRow(thread)
    if (!resting.unread) continue
    unread.push(resting)
    listed.add(thread.id)
  }
  unread.sort(newestFirst)

  const pinned: ChatRow[] = []
  for (const thread of pinnedThreads) {
    if (!listable(thread) || listed.has(thread.id)) continue
    pinned.push(restingRow(thread))
    listed.add(thread.id)
  }

  const seen = new Set<string>()
  const rest = input.groups.flatMap((group) => group.threads).filter((thread) => {
    if (!listable(thread) || listed.has(thread.id) || seen.has(thread.id)) return false
    seen.add(thread.id)
    return true
  }).sort((left, right) => timestampOrZero(right.updatedAtIso || right.createdAtIso) - timestampOrZero(left.updatedAtIso || left.createdAtIso))
  const recent = (organize === 'newest' ? rest : rest.slice(0, input.recentLimit ?? RECENT_CHAT_LIMIT)).map(restingRow)
  for (const entry of recent) listed.add(entry.threadId)
  const recentPaging = organize === 'newest'
    ? { more: 0, fewer: false }
    : { more: rest.length - recent.length, fewer: recent.length > RECENT_CHAT_LIMIT }

  const folders: ChatsFolder[] = organize === 'newest' ? [] : input.groups.map((group) => {
    const threads = group.threads.filter(listable)
    const counts: ChatsFolderCounts = { needsYou: 0, running: 0, unread: 0 }
    const rows: ChatRow[] = []
    for (const thread of threads) {
      if (waitingIds.has(thread.id)) counts.needsYou += 1
      else if (runningIds.has(thread.id)) counts.running += 1
      else {
        const resting = restingRow(thread)
        if (resting.unread) counts.unread += 1
        if (!listed.has(thread.id)) rows.push(resting)
      }
    }
    return { projectName: group.projectName, rows, counts, total: threads.length }
  })

  return { needsYou, unread, running, pinned, recent, recentPaging, folders }
}

/** A row of the desktop sidebar's Sessions list; `pinnedIndex` is its place among the pinned chats, for dragging. */
export type SessionRow = { row: ChatRow; pinnedIndex: number | null }

/**
 * The desktop sidebar's Sessions, as Claude Duet's sidebar lists them: one short list, without
 * section headers, of the chats that need Jo, the unread ones, the ones replying now, his pinned
 * chats and his 6 latest, each saying its own state. Show all opens the full list (buildChatsView's sections).
 */
export function sessionRows(view: Pick<ChatsView, 'needsYou' | 'unread' | 'running' | 'pinned' | 'recent'>): SessionRow[] {
  return [
    ...view.needsYou.map((row) => ({ row, pinnedIndex: null })),
    ...view.unread.map((row) => ({ row, pinnedIndex: null })),
    ...view.running.map((row) => ({ row, pinnedIndex: null })),
    ...view.pinned.map((row, index) => ({ row, pinnedIndex: index })),
    ...view.recent.slice(0, RECENT_CHAT_LIMIT).map((row) => ({ row, pinnedIndex: null })),
  ]
}

/**
 * The rows a filter keeps, newest first: the chats replying now, or the ones with news. `keepIds`
 * holds chats read while the unread filter was on, so they don't vanish as they are read.
 */
export function filterChatRows(view: ChatsView, filter: Exclude<ChatsFilter, 'all'>, keepIds: ReadonlySet<string> = new Set()): ChatRow[] {
  if (filter === 'running') return view.running
  return [...view.unread, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)]
    .filter((entry) => entry.unread || keepIds.has(entry.threadId))
    .sort(newestFirst)
}

/** The small glyph after a chat's title for what sets it apart: another chat's helper. */
export type ChatRowGlyph = Exclude<ChatRowKind, 'chat'>

/**
 * What a Chats row says of the kind of chat it is. Only what sets a chat apart is marked, as Duet's
 * rows carry no tags: a helper has a small glyph (`glyph`), and a Codex or OpenCode chat says so in
 * a word (`agent`), since chats are Claude's unless they say otherwise.
 */
export function chatRowMarks(row: Pick<ChatRow, 'threadId' | 'kind'>): { glyph: ChatRowGlyph | null; agent: Exclude<AgentName, 'Claude'> | null } {
  const agent = agentNameForThreadId(row.threadId)
  return { glyph: row.kind === 'chat' ? null : row.kind, agent: agent === 'Claude' ? null : agent }
}

export type ChatRowLine = { state: string; tone: InboxTone; detail: string }

/** The words under a chat's title, Duet's way: "Needs input · npm test", "Running wc -l", "Finished 2 h ago". */
export function chatRowLine(row: Pick<ChatRow, 'state' | 'detail' | 'at'>, now: number): ChatRowLine {
  const ago = (word: string) => [word, formatTimeAgo(row.at, now)].filter(Boolean).join(' ')
  switch (row.state) {
    case 'needs_ok':
    case 'needs_answer':
      return { state: INBOX_STATE_LABELS[row.state], tone: 'attention', detail: row.detail }
    case 'decision':
      return { state: INBOX_NEED_LABELS.decision, tone: 'attention', detail: row.detail }
    case 'working':
      return { state: row.detail || 'Working', tone: 'working', detail: '' }
    case 'background':
      return { state: row.detail || 'Background task running', tone: 'working', detail: '' }
    case 'failed':
      return { state: ago('Failed'), tone: 'danger', detail: '' }
    case 'finished':
      return { state: ago('Finished'), tone: 'quiet', detail: '' }
  }
}

/** A folder's counts, Duet's way, each in its state's colour: "1 needs you", "2 running", "3 unread". */
export function folderCountParts(counts: ChatsFolderCounts): Array<{ text: string; tone: InboxTone }> {
  const parts: Array<{ text: string; tone: InboxTone }> = []
  if (counts.needsYou) parts.push({ text: `${counts.needsYou.toString()} ${counts.needsYou === 1 ? 'needs' : 'need'} you`, tone: 'attention' })
  if (counts.running) parts.push({ text: `${counts.running.toString()} running`, tone: 'working' })
  if (counts.unread) parts.push({ text: `${counts.unread.toString()} unread`, tone: 'quiet' })
  return parts
}

/** "1 needs you · 2 running · 3 unread"; '' when the folder has none. */
export function folderCountsLine(counts: ChatsFolderCounts): string {
  return folderCountParts(counts).map((part) => part.text).join(' · ')
}

/** `full` with the ids in `subset` put into `subset`'s order, in the places they held. */
export function mergeSubsetOrder(full: readonly string[], subset: readonly string[]): string[] {
  const moved = new Set(subset)
  const queue = [...subset]
  return full.map((threadId) => moved.has(threadId) ? queue.shift() ?? threadId : threadId)
}

export type ChatsTabDot = 'attention' | 'unread'

/**
 * The Chats tab's dot, Duet's way: amber while one of Jo's chats waits on him or the Mac can't run
 * chats, orange while one of his chats has news; none otherwise. A channel's chat and a started
 * task's own chat are not chats Chats lists, so they never mark this tab: a channel's marks the Chat
 * tab (chatTabDot), a task's the Tasks tab, through its row (`channelThreadIds` holds both).
 */
export function chatsTabDot(input: {
  /** Chats waiting on Jo's OK, answer or decision. */
  needsYou: readonly string[]
  /** Chats with news since Jo last read them. */
  unread: readonly string[]
  channelThreadIds: ReadonlySet<string>
  /** What stops Codex or Claude from running chats on the Mac. */
  healthProblems: number
}): ChatsTabDot | null {
  const listed = (threadId: string) => !input.channelThreadIds.has(threadId)
  if (input.needsYou.some(listed) || input.healthProblems > 0) return 'attention'
  return input.unread.some(listed) ? 'unread' : null
}
