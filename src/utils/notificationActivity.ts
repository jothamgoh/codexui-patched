import type { TodoItem } from '../api/chatTasks'
import type { UiServerRequest, UiThread } from '../types/codex'
import type { InboxItem, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'
import { waitingInboxItems } from './inbox'
import { inboxCardLine, inboxCardThumbnail, inboxDeliveryView, inboxRowKindLabel, isPressingInboxItem, orderedInboxOptions, type InboxOptionView } from './inboxCards'
import { finishedChatState, isMarkedDone, matchesSearch, REVIEW_WINDOW_MS, searchText, sortOpenTodos, todoDue, type TodoDue } from './inboxTasks'
import { inputRequestSummary, readInputRequestDetail } from './inputRequestNotifications'
import { compactNotificationText } from './notificationText'
import { collectThreadHelpers, type ThreadSourceMap } from './threadHelpers'

/**
 * Which chats the notification panel shows, and in which section. The panel and
 * the voice command route both call this, so a spoken "what's unread" lists
 * exactly the chats the panel lists.
 */

export const MAX_RECENT_ACTIVITY_ITEMS = 30

/** A push history entry (api/webPush ActivityHistoryItem, webPushTurnNotifier history). */
export type ActivityHistoryItem = {
  id: string
  threadId: string
  turnId: string
  status: string
  title: string
  body: string
  completedAt: string
  readAt: string | null
}

export type NotificationActivityInput = {
  threads: UiThread[]
  threadSources?: ThreadSourceMap
  pendingRequests?: Array<Pick<UiServerRequest, 'id' | 'method' | 'threadId' | 'receivedAtIso'> & { params?: unknown }>
  history: ActivityHistoryItem[]
  /** Thread id -> the activity time the user dismissed. */
  dismissedActivityByThreadId: Record<string, string>
  /** Pinned chats have their own panel section, so Recent leaves them out. */
  pinnedThreadIds?: string[]
  /** Defaults to `thread.unread`; the panel layers its manual overrides on top. */
  isThreadUnread?: (thread: UiThread) => boolean
  /**
   * When each chat was last read. A notification whose reply finished by then
   * counts as read: reading the chat read it, even where its own read marker
   * was never set (the chat was already open when it finished).
   */
  readAtByThreadId?: Record<string, string>
}

export type RequestAttentionItem = {
  threadId: string
  /** The pending request the row answers: the chat's first one. */
  requestId: number
  title: string
  label: 'Approval needed' | 'Answer needed'
  /** The question, or what the approval is for; empty when the request does not say. */
  detail: string
  receivedAtIso: string
}

export type RunningActivityItem = {
  id: string
  threadId: string
  title: string
  updatedAtIso: string
}

export type RecentActivityItem = {
  id: string
  threadId: string
  source: 'history' | 'thread'
  status: string
  title: string
  body: string
  completedAt: string
  isUnread: boolean
}

export type NotificationActivity = {
  threadHelpers: ReturnType<typeof collectThreadHelpers>
  /** Chats the panel may list: no helper sub-chats. */
  activityThreads: UiThread[]
  requestAttention: RequestAttentionItem[]
  waitingThreadIds: Set<string>
  runningThreadIds: Set<string>
  runningThreads: UiThread[]
  runningActivity: RunningActivityItem[]
  unreadThreads: UiThread[]
  visibleHistory: ActivityHistoryItem[]
  /** Newest first, one row per chat, at most MAX_RECENT_ACTIVITY_ITEMS. */
  allRecentHistory: RecentActivityItem[]
  unreadActivity: RecentActivityItem[]
  hasWorkingHelpers: (threadId: string) => boolean
}

export function normalizeActivityLabel(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

export function activityThreadTitle(thread: UiThread): string {
  return normalizeActivityLabel(thread.title) || normalizeActivityLabel(thread.preview) || `Chat ${thread.id.slice(0, 8)}`
}

/** A reply in progress, or Claude background work that outlived its reply. */
export function isThreadRunning(thread: UiThread): boolean {
  return thread.inProgress || thread.hasBackgroundTasks === true
}

/** The reply has finished; only Claude background work is still running. */
export function isThreadInBackground(thread: UiThread): boolean {
  return !thread.inProgress && thread.hasBackgroundTasks === true
}

function requestSummary(request: { method: string; params?: unknown }): string {
  const asked = readInputRequestDetail(request.method, request.params)
  return asked ? inputRequestSummary(asked) : ''
}

function timestampOrZero(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

function newestFirst(left: RecentActivityItem, right: RecentActivityItem): number {
  return timestampOrZero(right.completedAt) - timestampOrZero(left.completedAt)
}

export function selectNotificationActivity(input: NotificationActivityInput): NotificationActivity {
  const {
    threads,
    history,
    dismissedActivityByThreadId,
  } = input
  const pendingRequests = input.pendingRequests ?? []
  const isThreadUnread = input.isThreadUnread ?? ((thread: UiThread) => thread.unread)
  const readAtByThreadId = input.readAtByThreadId ?? {}
  // Whole seconds: a chat's read time is its last activity, which Claude chats keep to the second.
  const readInChat = (item: ActivityHistoryItem): boolean => {
    // A chat marked unread, or with news since its read, keeps its notification unread.
    const thread = threads.find((candidate) => candidate.id === item.threadId)
    if (thread && isThreadUnread(thread)) return false
    const readAt = Date.parse(readAtByThreadId[item.threadId] ?? '')
    const completedAt = Date.parse(item.completedAt)
    return Number.isFinite(readAt) && Number.isFinite(completedAt) && Math.floor(readAt / 1000) >= Math.floor(completedAt / 1000)
  }

  const threadHelpers = collectThreadHelpers(threads, input.threadSources ?? {})
  const activityThreads = threads.filter((thread) => !threadHelpers.childIds.has(thread.id))

  const historyItemTitle = (item: ActivityHistoryItem, thread?: UiThread): string =>
    thread ? activityThreadTitle(thread) : (normalizeActivityLabel(item.title) || `Chat ${item.threadId.slice(0, 8)}`)

  const seenRequestThreads = new Set<string>()
  const requestAttention: RequestAttentionItem[] = pendingRequests.filter((request) => {
    if (!request.threadId || seenRequestThreads.has(request.threadId)) return false
    seenRequestThreads.add(request.threadId)
    return true
  }).map((request) => {
    const thread = threads.find((item) => item.id === request.threadId)
    return {
      threadId: request.threadId,
      requestId: request.id,
      title: thread ? activityThreadTitle(thread) : threadHelpers.childIds.has(request.threadId) ? 'Helper needs your input' : 'Chat needs your input',
      label: request.method.endsWith('/requestApproval') ? 'Approval needed' : 'Answer needed',
      detail: requestSummary(request),
      receivedAtIso: request.receivedAtIso,
    }
  })
  const waitingThreadIds = new Set(requestAttention.map((item) => item.threadId))
  const hasWorkingHelpers = (threadId: string) =>
    threadHelpers.helpersByOwnerId[threadId]?.some((helper) => helper.inProgress && !waitingThreadIds.has(helper.id)) ?? false

  const runningThreadIds = new Set(threads.filter(isThreadRunning).map((thread) => thread.id))
  const runningThreads = activityThreads.filter((thread) => (isThreadRunning(thread) || hasWorkingHelpers(thread.id)) && !waitingThreadIds.has(thread.id))
  const runningActivity: RunningActivityItem[] = runningThreads.map((thread) => ({
    id: thread.id,
    threadId: thread.id,
    title: activityThreadTitle(thread),
    updatedAtIso: thread.updatedAtIso,
  })).sort((left, right) => Date.parse(right.updatedAtIso) - Date.parse(left.updatedAtIso))

  const unreadThreads = activityThreads.filter((thread) =>
    isThreadUnread(thread) && !isThreadRunning(thread) && !hasWorkingHelpers(thread.id) && !waitingThreadIds.has(thread.id))

  const visibleHistory = history.filter((item) => !threadHelpers.childIds.has(item.threadId))
  const currentActivityThreadIds = new Set([
    ...runningThreads.map((thread) => thread.id),
    ...unreadThreads.map((thread) => thread.id),
    ...waitingThreadIds,
  ])

  const recentCandidates: RecentActivityItem[] = []
  for (const item of visibleHistory) {
    if (currentActivityThreadIds.has(item.threadId)) continue
    const thread = threads.find((candidate) => candidate.id === item.threadId)
    recentCandidates.push({
      id: item.id,
      threadId: item.threadId,
      source: 'history',
      status: item.status,
      title: historyItemTitle(item, thread),
      body: compactNotificationText(item.body, '', 220),
      completedAt: item.completedAt,
      isUnread: item.readAt === null || Boolean(thread && isThreadUnread(thread)),
    })
  }
  for (const thread of activityThreads) {
    if (currentActivityThreadIds.has(thread.id)) continue
    recentCandidates.push({
      id: `thread:${thread.id}`,
      threadId: thread.id,
      source: 'thread',
      status: 'completed',
      title: activityThreadTitle(thread),
      body: normalizeActivityLabel(thread.preview),
      completedAt: thread.updatedAtIso || thread.createdAtIso,
      isUnread: isThreadUnread(thread),
    })
  }
  recentCandidates.sort(newestFirst)
  const seenRecent = new Set<string>(input.pinnedThreadIds ?? [])
  const allRecentHistory = recentCandidates.filter((item) => {
    if (seenRecent.has(item.threadId)) return false
    seenRecent.add(item.threadId)
    return dismissedActivityByThreadId[item.threadId] !== item.completedAt
  }).slice(0, MAX_RECENT_ACTIVITY_ITEMS)

  const unreadCandidates: RecentActivityItem[] = []
  for (const item of visibleHistory) {
    if (item.readAt !== null || readInChat(item)) continue
    if (waitingThreadIds.has(item.threadId) || runningThreadIds.has(item.threadId)) continue
    if (dismissedActivityByThreadId[item.threadId] === item.completedAt) continue
    const thread = threads.find((candidate) => candidate.id === item.threadId)
    unreadCandidates.push({
      id: item.id,
      threadId: item.threadId,
      source: 'history',
      status: item.status,
      title: historyItemTitle(item, thread),
      body: compactNotificationText(item.body, '', 220),
      completedAt: item.completedAt,
      isUnread: true,
    })
  }
  for (const thread of activityThreads) {
    if (!isThreadUnread(thread) || isThreadRunning(thread) || hasWorkingHelpers(thread.id) || waitingThreadIds.has(thread.id)) continue
    unreadCandidates.push({
      id: `thread:${thread.id}`,
      threadId: thread.id,
      source: 'thread',
      status: 'completed',
      title: activityThreadTitle(thread),
      body: normalizeActivityLabel(thread.preview),
      completedAt: thread.updatedAtIso || thread.createdAtIso,
      isUnread: true,
    })
  }
  unreadCandidates.sort(newestFirst)
  const seenUnread = new Set<string>()
  const unreadActivity = unreadCandidates.filter((item) => {
    if (seenUnread.has(item.threadId)) return false
    seenUnread.add(item.threadId)
    return true
  })

  return {
    threadHelpers,
    activityThreads,
    requestAttention,
    waitingThreadIds,
    runningThreadIds,
    runningThreads,
    runningActivity,
    unreadThreads,
    visibleHistory,
    allRecentHistory,
    unreadActivity,
    hasWorkingHelpers,
  }
}

/** A notification that still asks something of the user: a failed reply. */
export function isAttentionStatus(status: string): boolean {
  return status === 'failed'
}

/** Each chat's newest notification; on a tie the first listed wins. */
function newestHistoryByThread(history: ActivityHistoryItem[]): Map<string, ActivityHistoryItem> {
  const newest = new Map<string, ActivityHistoryItem>()
  for (const item of history) {
    const best = newest.get(item.threadId)
    if (!best || Date.parse(item.completedAt) > Date.parse(best.completedAt)) newest.set(item.threadId, item)
  }
  return newest
}

/** What a pinned chat is doing, in the order the checks run: the first that holds wins. */
export type PinnedActivityKind = 'waiting' | 'running' | 'background' | 'attention' | 'unread' | 'idle'

export type PinnedActivity = {
  thread: UiThread
  kind: PinnedActivityKind
  isUnread: boolean
  /** The chat's last activity, or for `attention` the notification that needs it. */
  activityAt: string
  latest?: ActivityHistoryItem
}

/** The Pinned section's rows, shared by the desktop panel and the phone inbox. */
export function selectPinnedActivity(
  activity: NotificationActivity,
  pinnedThreads: UiThread[],
  isThreadUnread: (thread: UiThread) => boolean = (thread) => thread.unread,
): PinnedActivity[] {
  const unreadIds = new Set(activity.unreadActivity.map((item) => item.threadId))
  const latestByThread = newestHistoryByThread(activity.visibleHistory)
  return pinnedThreads.map((thread): PinnedActivity => {
    const latest = latestByThread.get(thread.id)
    const row = { thread, latest, isUnread: unreadIds.has(thread.id) || isThreadUnread(thread), activityAt: thread.updatedAtIso || thread.createdAtIso }
    if (activity.waitingThreadIds.has(thread.id)) return { ...row, kind: 'waiting' }
    if (isThreadRunning(thread) || activity.hasWorkingHelpers(thread.id)) {
      return { ...row, kind: isThreadInBackground(thread) && !activity.hasWorkingHelpers(thread.id) ? 'background' : 'running' }
    }
    if (latest && isAttentionStatus(latest.status)) return { ...row, kind: 'attention', activityAt: latest.completedAt }
    return { ...row, kind: row.isUnread ? 'unread' : 'idle' }
  })
}

// --- Inbox -----------------------------------------------------------------------

/** The coloured word on an inbox row; it also picks the row's leading glyph. */
export type InboxState =
  | 'needs_ok'
  | 'needs_answer'
  | 'working'
  | 'ready'
  | 'failed'
  | 'done'
  | 'finished'
  | 'paused'
  | 'todo'
  | 'started'

export const INBOX_STATE_LABELS: Record<InboxState, string> = {
  needs_ok: 'Needs your OK',
  needs_answer: 'Answer needed',
  working: 'Working',
  ready: 'Ready for review',
  failed: 'Failed',
  done: 'Done',
  finished: 'Finished',
  paused: 'Paused',
  todo: 'To do',
  started: 'Started',
}

/** Each state's colour, as Duet's: blue while working, green when ready, amber when it needs you, red when it failed. */
export type InboxTone = 'working' | 'ready' | 'attention' | 'danger' | 'quiet'

export const INBOX_STATE_TONES: Record<InboxState, InboxTone> = {
  needs_ok: 'attention',
  needs_answer: 'attention',
  working: 'working',
  ready: 'ready',
  failed: 'danger',
  done: 'quiet',
  finished: 'quiet',
  paused: 'quiet',
  todo: 'quiet',
  started: 'quiet',
}

/** The inbox groups, top to bottom. */
export type InboxSectionId = 'todo' | 'needs_you' | 'working' | 'ready' | 'pinned' | 'earlier' | 'done'

export type InboxRowTarget =
  | { kind: 'thread'; threadId: string }
  | { kind: 'recent'; item: RecentActivityItem }
  | { kind: 'todo'; todo: TodoItem }
  /** A card a chat posted: an open one, or an answer that could not be delivered. */
  | { kind: 'card'; card: InboxItem }

/** What a card's row shows besides its text. */
export type InboxCardRow = {
  item: InboxItem
  /** A decision's options, the recommended one first, to answer from the row; empty otherwise. */
  options: InboxOptionView[]
  /** The picture a review shows under its row. */
  thumbnail: { src: string; label: string } | null
}

/** What a to-do row shows besides its text. */
export type InboxTodo = {
  item: TodoItem
  /** When it is due; none once it is ticked off. */
  due: TodoDue | null
  /** Started as a chat: the row shows that chat's state and opens it. */
  started: boolean
}

export type InboxRow = {
  key: string
  title: string
  state: InboxState
  stateLabel: string
  /** One line of what happened last; see inboxLatestUpdate. */
  update: string
  /** What the row belongs to, named before its update; '' when nothing. */
  context: string
  /** When it happened, for the relative time on the right; '' for a to-do not started yet. */
  at: string
  unread: boolean
  target: InboxRowTarget
  /** The chat whose helpers are listed under the row; '' when there is none. */
  ownerThreadId: string
  /** What the row's actions (Mark unread, Pin, Dismiss, Delete) act on. Live rows have none. */
  item?: RecentActivityItem
  /**
   * A finished chat whose line has no outcome of its own (no notification or latest reply): the
   * inbox looks its last reply up and passes it back as `lookedUpOutcomes`.
   */
  lookupThreadId?: string
  pinned: boolean
  /** A finished chat can be marked done; a done one can be brought back. */
  doneAction?: 'mark_done' | 'mark_not_done'
  /** The waiting request a Needs-you row may answer in place. */
  requestId?: number
  todo?: InboxTodo
  card?: InboxCardRow
}

export type InboxSection = {
  id: InboxSectionId
  rows: InboxRow[]
  /** Rows in the group before Earlier's limit; more than `rows.length` when some are hidden. */
  total: number
}

/** A chat's newest reply as the server summarises it (`latestByThreadId` in the push history). */
export type LatestReply = { body: string; completedAt: string }

export type InboxInput = {
  activity: NotificationActivity
  filter: 'all' | 'unread'
  threads: UiThread[]
  pinned: PinnedActivity[]
  /** What each running reply is doing now, from readLiveStep. */
  liveSteps?: Record<string, string>
  /** How many Earlier rows to show. */
  earlierLimit: number
  /** The time now, in ms: what counts as finished lately, and which to-dos are overdue. */
  now: number
  /** When each chat was marked done. */
  doneAtByThreadId?: Record<string, string>
  todos?: TodoItem[]
  /** Each chat's newest reply, from servers that send it; the push history stands in otherwise. */
  latestByThreadId?: Record<string, LatestReply>
  /** The last reply of finished chats with no outcome of their own, looked up for rows' `lookupThreadId`. */
  lookedUpOutcomes?: Record<string, LatestReply>
  /** The cards chats posted: the inbox snapshot's items. */
  cards?: readonly InboxItem[]
  /** Cards Jo has opened or answered on this device; the rest show an unread dot. */
  openedCardIds?: ReadonlySet<string>
  /** Cards whose answer is on its way (waiting out its Undo, or being sent); they leave the list at once. */
  answeringCardIds?: ReadonlySet<string>
}

function wholeSecondsOf(iso: string): number {
  const time = Date.parse(iso)
  return Number.isFinite(time) ? Math.floor(time / 1000) : Number.NaN
}

/**
 * Whether a chat's own finished row should stay out of the inbox because a card stands for it:
 * the chat has an open card (snoozed ones too), or Jo answered one of its cards after the chat's
 * last activity. Once the chat has replied again, its row is news again.
 */
export function isCoveredByCard(cards: readonly InboxItem[], threadId: string, activityAtIso: string): boolean {
  const activityAt = wholeSecondsOf(activityAtIso)
  return cards.some((card) => {
    if (card.threadId !== threadId) return false
    if (card.status === 'open') return true
    if (card.status !== 'resolved') return false
    return !Number.isFinite(activityAt) || wholeSecondsOf(card.resolution.resolvedAtIso) >= activityAt
  })
}

/** Open cards on show now (not snoozed, not being answered), most pressing first. */
export function shownInboxCards(cards: readonly InboxItem[], now: number, answering: ReadonlySet<string> = new Set()): OpenInboxItem[] {
  return waitingInboxItems(cards, now).filter((card) => !answering.has(card.id))
}

/** Answers that could not reach their chat: they need Jo to retry. */
export function undeliveredInboxCards(cards: readonly InboxItem[], answering: ReadonlySet<string> = new Set()): ResolvedInboxItem[] {
  return cards.filter((card): card is ResolvedInboxItem => card.status === 'resolved' && card.delivery.state === 'failed' && !answering.has(card.id))
}

/** The server's stand-ins when a reply had no text; they say nothing the state word does not. */
const PLACEHOLDER_OUTCOMES = new Set(['Codex finished responding', 'Turn failed'])

/**
 * The line under an inbox row's title: the first of these that exists. Live state
 * (the question a chat waits on, the step a reply is on) is newer than any finished
 * reply, so it leads; then the outcome (the last reply or its push text); then the
 * last reply looked up for a chat with no outcome; then the chat's own preview, which
 * is usually the first prompt. A line that only repeats the title (an untitled chat is
 * named after its preview) says nothing.
 */
export function inboxLatestUpdate(parts: { live?: string; outcome?: string; lookup?: string; preview?: string; title?: string }): string {
  const title = normalizeActivityLabel(parts.title ?? '')
  for (const part of [parts.live, parts.outcome, parts.lookup, parts.preview]) {
    const text = normalizeActivityLabel(part ?? '')
    if (text && text !== title && !PLACEHOLDER_OUTCOMES.has(text)) return text
  }
  return ''
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function fileName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? ''
}

/** "npm test" from "/bin/zsh -lc 'cd app && npm test | tail'": the command itself, not its wrapper. */
function commandSummary(command: string): string {
  const unwrapped = (command.split('\n')[0] ?? '').trim().replace(/^(?:\/bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])(.*)\1$/u, '$2')
  const head = unwrapped.replace(/^cd\s+\S+\s*(?:&&|;)\s*/u, '').split(/\s*(?:&&|\|\||;|\|)\s*/u)[0]?.trim() ?? ''
  return head.length > 40 ? `${head.slice(0, 39).trimEnd()}…` : head
}

/** Claude's built-in tools arrive as `mcpToolCall` items whose tool is a label and whose server is the detail. */
const CLAUDE_TOOL_STEPS: Record<string, (detail: string) => string> = {
  'Read file': (detail) => fileName(detail) ? `Reading ${fileName(detail)}` : 'Reading a file',
  'Find files': () => 'Finding files',
  'Search files': () => 'Searching files',
  'List files': () => 'Listing files',
  'Update plan': () => 'Updating the plan',
  'Use skill': (detail) => detail ? `Using the ${detail} skill` : 'Using a skill',
}

function itemStep(item: Record<string, unknown> | null): string | null {
  switch (readString(item?.type)) {
    case 'reasoning':
      return 'Thinking'
    case 'agentMessage':
      return 'Writing a reply'
    case 'commandExecution': {
      const command = commandSummary(readString(item?.command))
      return command ? `Running ${command}` : 'Running a command'
    }
    case 'fileChange': {
      const changes = Array.isArray(item?.changes) ? item.changes : []
      const path = readString(asRecord(changes[0])?.path)
      return path ? `Editing ${fileName(path)}` : 'Editing files'
    }
    case 'webSearch':
      return readString(asRecord(item?.action)?.type) === 'openPage' ? 'Reading a page' : 'Searching the web'
    case 'mcpToolCall': {
      const tool = readString(item?.tool)
      const server = readString(item?.server)
      const claudeStep = CLAUDE_TOOL_STEPS[tool]
      if (claudeStep) return claudeStep(server)
      return server || tool ? `Using ${server || tool}` : null
    }
    case 'subAgentActivity':
    case 'collabAgentToolCall':
      return 'Working with helpers'
    case 'plan':
      return 'Planning'
    default:
      return null
  }
}

/**
 * The step a running reply is on, from one live notification: a short label, '' once
 * the turn ends, or null when the notification says nothing about the step.
 */
export function readLiveStep(notification: { method: string; params: unknown }): { threadId: string; step: string } | null {
  const params = asRecord(notification.params)
  const threadId = readString(params?.threadId) || readString(params?.conversationId) || readString(asRecord(params?.turn)?.threadId)
  if (!threadId) return null
  if (notification.method === 'turn/started') return { threadId, step: 'Thinking' }
  if (notification.method === 'turn/completed') return { threadId, step: '' }
  if (notification.method !== 'item/started') return null
  const step = itemStep(asRecord(params?.item))
  return step === null ? null : { threadId, step }
}

/** How many of a chat's helpers are at work; one waiting on Jo counts under Needs you instead. */
export function workingHelperCount(activity: Pick<NotificationActivity, 'threadHelpers' | 'waitingThreadIds'>, threadId: string): number {
  return activity.threadHelpers.helpersByOwnerId[threadId]?.filter((helper) => helper.inProgress && !activity.waitingThreadIds.has(helper.id)).length ?? 0
}

/** "2 helpers working" beside a reply in progress, "Waiting on 2 helpers" once it has ended; '' for none. */
export function helpersStepLabel(count: number, replying: boolean): string {
  if (count === 0) return ''
  const helpers = `${count.toString()} ${count === 1 ? 'helper' : 'helpers'}`
  return replying ? `${helpers} working` : `Waiting on ${helpers}`
}

/**
 * What a running chat is doing when no live step says so: its helpers at work, or Claude's
 * background work that outlived the reply. The inbox's Working rows and the floating card share it.
 */
export function quietRunningStep(activity: Pick<NotificationActivity, 'threadHelpers' | 'waitingThreadIds'>, thread: UiThread): string {
  return helpersStepLabel(workingHelperCount(activity, thread.id), thread.inProgress)
    || (isThreadInBackground(thread) ? 'Background task running' : '')
}

/** A finished notification's state: failed, else ready for review or not. */
function recentState(item: Pick<RecentActivityItem, 'status'>, ready: boolean): InboxState {
  if (item.status === 'failed') return 'failed'
  return ready ? 'ready' : 'finished'
}

/**
 * The inbox: To do, Needs you, Working, Ready for review, Pinned, Earlier and Done.
 * Membership comes from selectNotificationActivity, as in the voice route.
 *
 * - A finished chat stays in Ready for review until it is marked done, even once read, for
 *   REVIEW_WINDOW_MS; after that it is Earlier. Unread news is ready for review at any age.
 * - Done holds chats marked done with no activity since, and ticked-off to-dos, newest first.
 * - A to-do started as a chat stands for that chat: the chat leaves Working, Ready, Earlier and
 *   Done, and shows its state on the to-do. Like a pinned chat, it still shows in Needs you.
 * - Otherwise a chat shows in one group, except a pinned chat that needs you, which also stays
 *   in Pinned.
 */
export function buildInbox(input: InboxInput): InboxSection[] {
  const { activity, filter, now } = input
  const steps = input.liveSteps ?? {}
  const doneAtByThreadId = input.doneAtByThreadId ?? {}
  const threadById = new Map(input.threads.map((thread) => [thread.id, thread]))
  const pinnedIds = new Set(input.pinned.map((row) => row.thread.id))
  const newestHistory = newestHistoryByThread(activity.visibleHistory)
  const unreadIds = new Set(activity.unreadActivity.map((item) => item.threadId))

  // Each chat's newest outcome: the server's latest reply when it is at least as new as the push history.
  const outcomeByThread = new Map([...newestHistory].map(([threadId, item]) => [threadId, { text: compactNotificationText(item.body, '', 220), at: item.completedAt }]))
  for (const [threadId, latest] of Object.entries(input.latestByThreadId ?? {})) {
    const known = outcomeByThread.get(threadId)
    if (known && timestampOrZero(known.at) > timestampOrZero(latest.completedAt)) continue
    outcomeByThread.set(threadId, { text: compactNotificationText(latest.body, '', 220), at: latest.completedAt })
  }
  const outcome = (threadId: string) => outcomeByThread.get(threadId)?.text ?? ''
  /**
   * A finished chat's line: its own outcome, else its last reply as looked up. A row with no
   * outcome of its own (or only the server's no-text stand-in) asks for that lookup.
   */
  const finishedLine = (threadId: string, title: string, known = outcome(threadId)): Pick<InboxRow, 'update' | 'lookupThreadId'> => ({
    update: inboxLatestUpdate({ outcome: known, lookup: compactNotificationText(input.lookedUpOutcomes?.[threadId]?.body ?? '', '', 220), title }),
    ...(inboxLatestUpdate({ outcome: known, title }) ? {} : { lookupThreadId: threadId }),
  })
  const preview = (threadId: string) => threadById.get(threadId)?.preview ?? ''
  // A chat's last activity: a newer reply than its notification counts.
  const activityAt = (threadId: string, at: string) => {
    const updatedAt = threadById.get(threadId)?.updatedAtIso ?? ''
    return timestampOrZero(updatedAt) > timestampOrZero(at) ? updatedAt : at
  }
  const isDone = (threadId: string, at: string) => isMarkedDone(doneAtByThreadId[threadId], activityAt(threadId, at))

  const workingHelpers = (threadId: string) => workingHelperCount(activity, threadId)
  const helpersStep = (threadId: string, replying: boolean): string => helpersStepLabel(workingHelpers(threadId), replying)
  const runningStep = (thread: UiThread): string => (thread.inProgress && steps[thread.id]) || quietRunningStep(activity, thread)
  const requestByThread = new Map(activity.requestAttention.map((item) => [item.threadId, item]))
  const requestState = (item: RequestAttentionItem): InboxState => item.label === 'Approval needed' ? 'needs_ok' : 'needs_answer'
  const row = (fields: Omit<InboxRow, 'stateLabel' | 'pinned' | 'unread' | 'ownerThreadId' | 'context'> & Partial<Pick<InboxRow, 'stateLabel' | 'unread' | 'ownerThreadId' | 'context'>>, threadId: string): InboxRow => ({
    stateLabel: INBOX_STATE_LABELS[fields.state],
    context: '',
    unread: false,
    ownerThreadId: threadId,
    pinned: pinnedIds.has(threadId),
    ...fields,
  })

  const cards = input.cards ?? []
  const openedCards = input.openedCardIds ?? new Set<string>()
  const shownCards = shownInboxCards(cards, now, input.answeringCardIds)
  const cardChatTitle = (card: InboxItem) => {
    const thread = threadById.get(card.threadId)
    return thread ? activityThreadTitle(thread) : normalizeActivityLabel(card.threadTitle) || 'A chat'
  }
  /** A card's row: decisions need an answer (amber), reviews wait for review (green), an FYI is quiet. */
  const cardRow = (card: OpenInboxItem): InboxRow => row({
    key: `card:${card.id}`,
    title: normalizeActivityLabel(card.title) || 'Untitled card',
    state: card.kind === 'decision' ? 'needs_answer' : card.kind === 'fyi' ? 'finished' : 'ready',
    stateLabel: inboxRowKindLabel(card),
    update: inboxCardLine(card),
    context: cardChatTitle(card),
    at: card.createdAtIso,
    unread: !openedCards.has(card.id),
    target: { kind: 'card', card },
    ownerThreadId: '',
    card: {
      item: card,
      options: card.kind === 'decision' ? orderedInboxOptions(card.options, card.recommendation) : [],
      thumbnail: inboxCardThumbnail(card),
    },
  }, '')
  const undeliveredRow = (card: ResolvedInboxItem): InboxRow => row({
    key: `card:${card.id}`,
    title: normalizeActivityLabel(card.title) || 'Untitled card',
    state: 'failed',
    stateLabel: inboxDeliveryView(card.delivery).text,
    update: compactNotificationText(card.delivery.state === 'failed' ? card.delivery.lastError : '', '', 220),
    context: cardChatTitle(card),
    at: card.resolution.resolvedAtIso,
    target: { kind: 'card', card },
    ownerThreadId: '',
    card: { item: card, options: [], thumbnail: null },
  }, '')
  const decisionCards = shownCards.filter((card) => card.kind === 'decision')
  const reviewCards = shownCards.filter((card) => card.kind !== 'decision')
  /** Rows newest first, pressing cards ahead of everything. */
  const withCards = (rows: InboxRow[], cardsToAdd: OpenInboxItem[]): InboxRow[] => [
    ...cardsToAdd.filter(isPressingInboxItem).map(cardRow),
    ...[...rows, ...cardsToAdd.filter((card) => !isPressingInboxItem(card)).map(cardRow)]
      .sort((left, right) => timestampOrZero(right.at) - timestampOrZero(left.at)),
  ]
  const coveredByCard = (threadId: string, at: string) => isCoveredByCard(cards, threadId, activityAt(threadId, at))

  const todos = input.todos ?? []
  const openTodos = sortOpenTodos(todos.filter((todo) => !todo.completedAtIso))
  const completedTodos = todos.filter((todo) => todo.completedAtIso)
  const openTodoThreadIds = new Set(openTodos.flatMap((todo) => todo.threadId ? [todo.threadId] : []))
  const completedTodoThreadIds = new Set(completedTodos.flatMap((todo) => todo.threadId ? [todo.threadId] : []))
  const nowDate = new Date(now)

  /** The state a started to-do borrows from its chat; `title` keeps the line from repeating the to-do. */
  const chatStatus = (threadId: string, title: string): Pick<InboxRow, 'state' | 'update' | 'lookupThreadId' | 'unread' | 'at' | 'requestId'> => {
    const request = requestByThread.get(threadId)
    if (request) return { state: requestState(request), update: inboxLatestUpdate({ live: request.detail, title }), unread: false, at: request.receivedAtIso, requestId: request.requestId }
    const thread = threadById.get(threadId)
    if (!thread) return { state: 'started', ...finishedLine(threadId, title), unread: false, at: outcomeByThread.get(threadId)?.at ?? '' }
    if (isThreadRunning(thread) || workingHelpers(threadId) > 0) {
      return { state: 'working', update: inboxLatestUpdate({ live: runningStep(thread), outcome: outcome(threadId), title }), unread: false, at: thread.updatedAtIso }
    }
    const state: InboxState = isDone(threadId, thread.updatedAtIso) ? 'done' : newestHistory.get(threadId)?.status === 'failed' ? 'failed' : 'ready'
    return { state, ...finishedLine(threadId, title), unread: state !== 'done' && unreadIds.has(threadId), at: thread.updatedAtIso }
  }

  const todoRow = (todo: TodoItem): InboxRow => {
    const title = normalizeActivityLabel(todo.text) || 'Untitled to-do'
    const completed = Boolean(todo.completedAtIso)
    const chat = !completed && todo.threadId ? chatStatus(todo.threadId, title) : null
    return row({
      key: `todo:${todo.id}`,
      title,
      state: completed ? 'done' : chat?.state ?? 'todo',
      update: chat?.update ?? '',
      lookupThreadId: chat?.lookupThreadId,
      at: completed ? todo.completedAtIso ?? '' : chat?.at ?? '',
      unread: chat?.unread ?? false,
      target: { kind: 'todo', todo },
      requestId: chat?.requestId,
      todo: { item: todo, due: completed ? null : todoDue(todo.dueAtIso, nowDate), started: Boolean(todo.threadId) },
    }, todo.threadId ?? '')
  }

  const needsYou: InboxRow[] = [
    ...decisionCards.filter(isPressingInboxItem).map(cardRow),
    ...activity.requestAttention.map((item) => row({
      key: `request:${item.threadId}`,
      title: item.title,
      state: requestState(item),
      update: inboxLatestUpdate({ live: item.detail, outcome: outcome(item.threadId), preview: preview(item.threadId), title: item.title }),
      at: item.receivedAtIso,
      target: { kind: 'thread', threadId: item.threadId },
      requestId: item.requestId,
    }, item.threadId)),
    ...decisionCards.filter((card) => !isPressingInboxItem(card)).map(cardRow),
    ...undeliveredInboxCards(cards, input.answeringCardIds).map(undeliveredRow),
  ]

  /** A finished chat's row in Ready for review, Earlier or Done. */
  const recentRow = (item: RecentActivityItem, unread: boolean, group: 'ready' | 'earlier' | 'done'): InboxRow => row({
    key: `${group}:${item.id}`,
    title: item.title,
    state: group === 'done' ? 'done' : recentState(item, group === 'ready'),
    // A chat says its newest reply, else the notification's text, else its last reply looked up.
    // Its first prompt is not news: a chat that finished where CodexUI did not see it (another
    // app's session) shows no line until a reply is known.
    ...finishedLine(item.threadId, item.title, outcome(item.threadId) || (item.source === 'history' ? item.body : '')),
    at: item.completedAt,
    unread,
    target: { kind: 'recent', item },
    item,
    doneAction: group === 'done' ? 'mark_not_done' : 'mark_done',
  }, item.threadId)

  const unreadReady = activity.unreadActivity.filter((item) => !isDone(item.threadId, item.completedAt))
  if (filter === 'unread') {
    const ready = withCards(
      unreadReady.filter((item) => !coveredByCard(item.threadId, item.completedAt)).map((item) => recentRow(item, true, 'ready')),
      reviewCards.filter((card) => !openedCards.has(card.id)),
    )
    return [
      { id: 'needs_you', rows: needsYou, total: needsYou.length },
      { id: 'ready', rows: ready, total: ready.length },
    ]
  }

  const working: InboxRow[] = activity.runningThreads.filter((thread) => !pinnedIds.has(thread.id) && !openTodoThreadIds.has(thread.id)).map((thread) => row({
    key: `working:${thread.id}`,
    title: activityThreadTitle(thread),
    state: 'working',
    update: inboxLatestUpdate({ live: runningStep(thread), outcome: outcome(thread.id), preview: thread.preview, title: activityThreadTitle(thread) }),
    at: thread.updatedAtIso,
    target: { kind: 'thread', threadId: thread.id },
  }, thread.id))

  const listed = new Set([...[...needsYou, ...working].map((entry) => entry.ownerThreadId), ...openTodoThreadIds].filter(Boolean))
  // Unread news first, so a chat's unread notification wins over its read one.
  const finished = new Map<string, { item: RecentActivityItem; unread: boolean }>()
  for (const item of unreadReady) if (!finished.has(item.threadId)) finished.set(item.threadId, { item, unread: true })
  for (const item of activity.allRecentHistory) if (!finished.has(item.threadId)) finished.set(item.threadId, { item, unread: false })

  const ready: InboxRow[] = []
  const earlierItems: RecentActivityItem[] = []
  const doneEntries: Array<{ row: InboxRow; doneAt: string }> = []
  for (const { item, unread } of [...finished.values()].sort((left, right) => newestFirst(left.item, right.item))) {
    if (pinnedIds.has(item.threadId) || listed.has(item.threadId)) continue
    if (isDone(item.threadId, item.completedAt)) {
      // A ticked-off to-do stands for its chat in Done.
      if (!completedTodoThreadIds.has(item.threadId)) doneEntries.push({ row: recentRow(item, false, 'done'), doneAt: doneAtByThreadId[item.threadId] ?? '' })
      continue
    }
    // A card the chat posted stands for it, so the same thing is not listed twice.
    if (coveredByCard(item.threadId, item.completedAt)) continue
    const lately = now - timestampOrZero(activityAt(item.threadId, item.completedAt)) <= REVIEW_WINDOW_MS
    if (unread || lately) ready.push(recentRow(item, unread, 'ready'))
    else earlierItems.push(item)
  }

  const pinned = input.pinned.map(({ thread, kind, isUnread, activityAt: pinnedAt, latest }) => {
    const request = requestByThread.get(thread.id)
    const done = kind !== 'waiting' && kind !== 'running' && kind !== 'background' && isDone(thread.id, pinnedAt)
    const state: InboxState = kind === 'waiting' && request ? requestState(request)
      : kind === 'running' || kind === 'background' ? 'working'
        : done ? 'done'
          : kind === 'attention' && latest ? recentState(latest, true)
            : finishedChatState({ unread: isUnread, activityAt: activityAt(thread.id, pinnedAt), now })
    const title = activityThreadTitle(thread)
    const live = kind === 'waiting' || kind === 'running' || kind === 'background'
    const finishedRow = state === 'ready' || state === 'failed' || state === 'finished' || state === 'done'
    // As in Ready for review: once a chat has finished, its first prompt is not news.
    const line = finishedRow && !live ? finishedLine(thread.id, title) : {
      update: inboxLatestUpdate({
        live: kind === 'waiting' ? request?.detail : live ? runningStep(thread) : '',
        outcome: outcome(thread.id),
        preview: live ? thread.preview : '',
        title,
      }),
    }
    return row({
      key: `pinned:${thread.id}`,
      title,
      state,
      ...line,
      at: pinnedAt,
      unread: isUnread,
      target: { kind: 'thread', threadId: thread.id },
      item: { id: `pinned:${thread.id}`, threadId: thread.id, source: 'thread', status: latest?.status ?? 'completed', title, body: line.update, completedAt: pinnedAt, isUnread },
      requestId: kind === 'waiting' ? request?.requestId : undefined,
      doneAction: !finishedRow ? undefined : state === 'done' ? 'mark_not_done' : 'mark_done',
    }, thread.id)
  })

  const done = [
    ...doneEntries,
    ...completedTodos.map((todo) => ({ row: todoRow(todo), doneAt: todo.completedAtIso ?? '' })),
  ].sort((left, right) => timestampOrZero(right.doneAt) - timestampOrZero(left.doneAt)).map((entry) => entry.row)

  return [
    { id: 'todo', rows: openTodos.map(todoRow), total: openTodos.length },
    { id: 'needs_you', rows: needsYou, total: needsYou.length },
    { id: 'working', rows: working, total: working.length },
    { id: 'ready', rows: withCards(ready, reviewCards), total: ready.length + reviewCards.length },
    { id: 'pinned', rows: pinned, total: pinned.length },
    { id: 'earlier', rows: earlierItems.slice(0, input.earlierLimit).map((item) => recentRow(item, false, 'earlier')), total: earlierItems.length },
    { id: 'done', rows: done, total: done.length },
  ]
}

/**
 * The rows that match a search, group by group; every group lists all its matches. A chat's
 * notification text counts too, which for a chat with none is its first prompt.
 */
export function searchInbox(sections: InboxSection[], query: string): InboxSection[] {
  if (!searchText(query)) return sections
  return sections.map((section) => {
    const rows = section.rows.filter((entry) => matchesSearch(query, [entry.title, entry.update, entry.context, entry.item?.body, entry.todo?.item.note, entry.todo?.item.text, entry.card?.item.summary]))
    return { ...section, rows, total: rows.length }
  })
}

/**
 * ⌘1–9 targets in display order. "Needs you" rows (chats waiting on a reply) lead, then the
 * visible sections. A chat listed in several places keeps one number.
 */
export function shortcutTargets(input: { waitingThreadIds: string[]; sections: string[][] }): string[] {
  return [...new Set([
    ...input.waitingThreadIds,
    ...input.sections.flat(),
  ])].slice(0, 9)
}
