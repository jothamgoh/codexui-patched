<template>
  <InboxTrigger
    :class="{ 'is-covered': isOpen }"
    :running="runningActivity.length > 0"
    :needs-you="needsYouCount"
    :unread="unreadAttentionCount > 0"
    :alert="healthProblems.length > 0"
    :aria-label="triggerLabel"
    :title="`${triggerLabel} (⌘J)`"
    aria-haspopup="dialog"
    :aria-expanded="isOpen"
    @click="isOpen = true"
  />
  <InboxScreen
    ref="inboxScreenRef"
    v-model:open="isOpen"
    v-model:filter="activityFilter"
    v-model:search="searchQuery"
    :sections="shownSections"
    :unread-count="totalAttentionCount"
    :can-read-all="unreadAttentionCount > 0"
    :read-all-busy="markAllReadBusy"
    :earlier-expanded="earlierExpanded"
    :done-expanded="doneExpanded"
    :helpers-by-owner-id="threadHelpers.helpersByOwnerId"
    :waiting-thread-ids="waitingThreadIds"
    :helpers-loading="helpersLoading"
    :helpers-error="helpersError"
    :history-busy="historyBusy"
    :history-error="historyError || inboxCards.inlineError.value"
    :landing-voice="landing?.voice ?? null"
    :show-landing-note="showLandingNote"
    :highlighted-section="highlightedSection"
    :can-dismiss="canDismissRow"
    :shortcut-for="shortcutFor"
    :answers="answers"
    :expanded-key="expandedAnswerKey"
    :arrived-todo-ids="arrivedTodoIds"
    :is-saving-todo="isSavingTodo"
    :now="relativeTimeNow"
    :undo-offer="undoOffer"
    :health-problems="healthProblems"
    @open-row="openInboxRow"
    @row-actions="showRowActions"
    @dismiss-row="dismissInboxRow"
    @toggle-done="void toggleRowDone($event)"
    @view-board="viewBoardFor"
    @toggle-answer="expandedAnswerKey = expandedAnswerKey === $event.key ? '' : $event.key"
    @respond="respond"
    @toggle-todo="void toggleTodo($event)"
    @start-todo="startTodo"
    @delete-todo="void deleteTodoRow($event)"
    @todo-details="openTodoDetails"
    @todo-added="activityFilter = 'all'"
    @start-new-todo="startTodoItem"
    @read-all="void markAllActivityRead()"
    @mark-all-done="markAllDone"
    @choose-option="chooseCardOption"
    @undo="undoLatest"
    @expire-undo="expireUndo"
    @open-accounts="openAccounts"
    @open-settings="settingsOpen = true"
    @toggle-earlier="earlierExpanded = !earlierExpanded"
    @toggle-done-group="doneExpanded = !doneExpanded"
    @refresh-helpers="emit('refreshHelpers')"
    @select-thread="openThread"
    @voice-result="onPanelVoiceResult"
    @interact="stopLandingScroll"
  >
    <BottomSheet v-model:open="settingsOpen" title="Notification settings">
      <InboxSettings />
    </BottomSheet>
    <InboxRowActions
      :row="actionRow"
      :dismissable="actionRow !== null && canDismissRow(actionRow)"
      :delete-label="actionRow?.item ? deleteLabel(actionRow.item) : 'Delete chat'"
      @close="closeRowActions"
      @toggle-done="toggleActionRowDone"
      @toggle-unread="void toggleRowUnread()"
      @toggle-pin="toggleRowPin"
      @view-board="viewRowBoard"
      @dismiss="dismissActionRow"
      @delete="void deleteActionRow()"
    />
    <TodoSheet
      :todo="detailTodo"
      :now="relativeTimeNow"
      :state-label="detailRow?.stateLabel"
      :state-tone="detailRow ? INBOX_STATE_TONES[detailRow.state] : 'quiet'"
      :update="detailRow?.update"
      :error="todoError"
      @close="closeTodoDetails"
      @save="void saveTodo($event)"
      @start="detailTodo && startTodoItem(detailTodo)"
      @open-chat="detailTodo?.threadId && openThread(detailTodo.threadId)"
      @delete="void deleteTodoItem(detailTodo)"
    />
    <StartTodoSheet
      :todo="startingTodo"
      :folders="newChatFolders ?? []"
      :default-cwd="newChatCwd ?? ''"
      :home-directory="homeDirectory ?? ''"
      :start-chat="startChatForTodo"
      @close="startingTodoId = ''"
      @started="onTodoStarted"
    />
  </InboxScreen>
  <InboxCardSheet :threads="threads" @open-chat="openThread" />
  <NeedsYouPill :agent="needsYouPill?.agent ?? 'Claude'" :title="needsYouPill?.title ?? ''" @open="openNeedsYouPill" />
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { TodoItem, TodoPatch } from '../../api/chatTasks'
import {
  dismissWebPushHistoryActivity,
  getWebPushHistory,
  markWebPushHistoryRead,
  markWebPushHistoryUnread,
  type WebPushHistory,
  type WebPushHistoryItem,
  type WebPushLatestReply,
} from '../../api/webPush'
import { updateSharedThreadReadState } from '../../api/codexGateway'
import { readThreadSummaryOnce } from '../../api/threadSummaryCache'
import { subscribeInPageRpcNotifications } from '../../api/codexRpcClient'
import { useInboxCards } from '../../composables/useInboxCards'
import { useProviderHealth } from '../../composables/useProviderHealth'
import { useThreadDone } from '../../composables/useThreadDone'
import { useThreadOutcomes } from '../../composables/useThreadOutcomes'
import { useTodos } from '../../composables/useTodos'
import { useWebPushNotifications } from '../../composables/useWebPushNotifications'
import { useRelativeTimeClock } from '../../composables/useRelativeTimeClock'
import type { UiServerRequest, UiServerRequestReply, UiThread } from '../../types/codex'
import { isClaudeThreadId } from '../../utils/chatProvider'
import { inboxAnswerFor } from '../../utils/inboxAnswers'
import type { SetThreadPinnedIntent } from '../../utils/pinnedThreads'
import { openProjectBoardDeepLink, projectBoardNotificationDeepLink, type ProjectBoardNotification } from '../../utils/projectBoardNotifications'
import type { ProjectBoardActivity } from '../../utils/projectBoardActivity'
import type { ThreadSourceMap } from '../../utils/threadHelpers'
import {
  boardQuestionShortcutKey,
  buildInbox,
  INBOX_STATE_TONES,
  isCoveredByCard,
  isThreadRunning,
  MAX_RECENT_ACTIVITY_ITEMS,
  readLiveStep,
  searchInbox,
  selectNotificationActivity,
  selectPinnedActivity,
  shortcutTargets,
  shownInboxCards,
  undeliveredInboxCards,
  type InboxRow,
  type RecentActivityItem,
} from '../../utils/notificationActivity'
import { planPanelVoiceLanding, type ActivityFocus, type ActivityLanding } from '../../utils/voiceLanding'
import type { VoiceCommandResponse } from '../../api/voice'
import InboxCardSheet from './inbox/InboxCardSheet.vue'
import InboxRowActions from './inbox/InboxRowActions.vue'
import InboxScreen, { type InboxRowAnswer } from './inbox/InboxScreen.vue'
import InboxSettings, { refreshNotificationSettings } from './inbox/InboxSettings.vue'
import InboxTrigger from './inbox/InboxTrigger.vue'
import NeedsYouPill from './inbox/NeedsYouPill.vue'
import StartTodoSheet from './tasks/StartTodoSheet.vue'
import TodoSheet from './tasks/TodoSheet.vue'

type ManualThreadUnreadOverride = {
  unread: boolean
  activityAt: string
}

type ActivityFilter = 'all' | 'unread'

type FolderOption = { value: string; label: string }

/** What one "Mark all done" changed, while its undo is on offer. */
type DoneBatch = {
  id: number
  message: string
  threadIds: string[]
  /** The rows it read, as marking done reads a chat: undo makes them unread again. */
  readItems: RecentActivityItem[]
  /** Settles once the marks (and reads) are saved: true, or false when saving failed. */
  saving: Promise<boolean>
}

/** Earlier rows the inbox shows before "Show more". */
const EARLIER_LIMIT = 10
const LANDING_HIGHLIGHT_MS = 2400
const LANDING_SCROLL_WAIT_MS = 6000
const relativeTimeNow = useRelativeTimeClock()

const props = defineProps<{
  threads: UiThread[]
  activeThreadId: string
  boardThreadIds?: string[]
  boardActivityTitles?: Record<string, string>
  boardActivity?: ProjectBoardActivity[]
  threadSources?: ThreadSourceMap
  helpersLoading?: boolean
  helpersError?: string
  pendingRequests?: UiServerRequest[]
  pinnedThreadIds?: string[]
  /** When each chat was last read: a notification read in its chat counts as read. */
  readAtByThreadId?: Record<string, string>
  /** Erase a chat for good; rejects with the reason it could not. */
  deleteThread: (threadId: string) => Promise<void>
  boardAttention: Array<{
    questionId: string
    boardId: string
    featureId: string
    title: string
    prompt: string
    createdAtIso: string
  }>
  /** The new-chat screen's folders, for starting a to-do as a chat. */
  newChatFolders?: FolderOption[]
  /** The folder a new chat starts in: the last one used. */
  newChatCwd?: string
  homeDirectory?: string
  /**
   * Starts a chat with this first message in this folder the way the new-chat screen does,
   * opens it, and answers with its id.
   */
  startChat?: (text: string, cwd: string) => Promise<string>
}>()

const emit = defineEmits<{
  (event: 'selectThread', threadId: string): void
  (event: 'refreshHelpers'): void
  (event: 'setThreadPinned', intent: SetThreadPinnedIntent): void
  (event: 'selectBoardQuestion', payload: { boardId: string; featureId: string; questionId: string }): void
  /** The in-app link of a voice command said into the panel's mic. */
  (event: 'openVoiceResult', url: string): void
  /** An approval or answer given from the inbox, sent as the chat's own card sends it. */
  (event: 'respondServerRequest', reply: UiServerRequestReply): void
  /** A health card: show the sidebar's Accounts card. */
  (event: 'openAccounts'): void
}>()

const isOpen = ref(false)
const route = useRoute()
/** Which providers Jo has chats with; only those can have a health problem worth a card. */
const providersInUse = computed(() => ({
  claude: props.threads.some((thread) => isClaudeThreadId(thread.id)),
  codex: props.threads.some((thread) => !isClaudeThreadId(thread.id)),
}))
const { problems: healthProblems } = useProviderHealth({ open: isOpen, inUse: providersInUse })
const settingsOpen = ref(false)
/** The row whose actions sheet is open. */
const actionRow = ref<InboxRow | null>(null)
const earlierExpanded = ref(false)
const doneExpanded = ref(false)
/** The search text while the search field shows, else null. */
const searchQuery = ref<string | null>(null)
/** The approval row whose answer is open under it. */
const expandedAnswerKey = ref('')
/** The to-do whose details sheet is open, and the one whose "Start as a chat" sheet is. */
const detailTodoId = ref('')
const startingTodoId = ref('')
const todoError = ref('')
/** What each running reply is doing now, from live notifications. */
const liveSteps = ref<Record<string, string>>({})

const { todos, arrivedIds: arrivedTodoIds, isSaving: isSavingTodo, updateTodo, removeTodo, refresh: refreshTodos } = useTodos()
const { doneAtByThreadId, setDone, setManyDone, refresh: refreshDone } = useThreadDone()
/** Cards chats posted to the inbox: decisions, reviews, ideas and FYIs. */
const inboxCards = useInboxCards()
/** The last "Mark all done", while it can be undone. */
const doneBatch = ref<DoneBatch | null>(null)
let doneBatchCount = 0

// A chat opened another way (a push notification, a link) must not stay hidden behind the inbox.
// Links that open the inbox on purpose carry ?activity= and are left alone.
watch(() => route.fullPath, (next, previous) => {
  if (!isOpen.value || next === previous || route.query.activity !== undefined) return
  isOpen.value = false
})
const inboxScreenRef = ref<{ scrollContainer: HTMLElement | null } | null>(null)
const activityFilter = ref<ActivityFilter>('all')
const history = ref<WebPushHistoryItem[]>([])
/** Each chat's newest reply, from servers that send it with the history. */
const latestByThreadId = ref<Record<string, WebPushLatestReply>>({})
const dismissedActivityByThreadId = ref<Record<string, string>>({})
/** The row whose Delete chat button waits for its confirming tap, or is deleting. */
const pendingDelete = ref<{ itemId: string; deleting: boolean } | null>(null)
const manualUnreadByThreadId = ref<Record<string, ManualThreadUnreadOverride>>({})
/** Pinned chats outside the loaded sidebar pages, fetched when the inbox opens. */
const fetchedPinnedThreadById = ref<Record<string, UiThread>>({})
const historyBusy = ref(false)
const historyError = ref('')
/** Set once the first history load has settled, so its outcomes are known before any lookup. */
const historyLoaded = ref(false)
/** The last replies looked up for finished chats with no outcome of their own. */
const { outcomes: lookedUpOutcomes, want: wantOutcomes } = useThreadOutcomes()
const markAllReadBusy = ref(false)
let refreshTimer: ReturnType<typeof setTimeout> | null = null
/** Set while the inbox is open from a deep link (`?activity=`), such as a voice command. */
const landing = ref<ActivityLanding | null>(null)
/** The section to scroll to once it has rows; the inbox may still be loading. */
const pendingLandingFocus = ref<ActivityFocus | null>(null)
const highlightedSection = ref<ActivityFocus | ''>('')
const listElement = computed(() => inboxScreenRef.value?.scrollContainer ?? null)
let landingHighlightTimer: ReturnType<typeof setTimeout> | null = null
let landingScrollTimer: ReturnType<typeof setTimeout> | null = null

const { initializeWebPushNotifications } = useWebPushNotifications()

const activity = computed(() => selectNotificationActivity({
  threads: props.threads,
  threadSources: props.threadSources,
  boardThreadIds: props.boardThreadIds,
  boardActivity: props.boardActivity,
  boardActivityTitles: props.boardActivityTitles,
  boardAttention: props.boardAttention,
  pendingRequests: props.pendingRequests,
  history: history.value,
  dismissedActivityByThreadId: dismissedActivityByThreadId.value,
  pinnedThreadIds: props.pinnedThreadIds,
  isThreadUnread,
  readAtByThreadId: props.readAtByThreadId,
}))
const threadHelpers = computed(() => activity.value.threadHelpers)
const requestAttention = computed(() => activity.value.requestAttention)
const waitingThreadIds = computed(() => activity.value.waitingThreadIds)
/** Cards on show now: not snoozed, and not being answered. */
const shownCards = computed(() => shownInboxCards(inboxCards.items.value, relativeTimeNow.value, inboxCards.answeringIds.value))
const decisionCards = computed(() => shownCards.value.filter((card) => card.kind === 'decision'))
/** Answers that could not reach their chat; they wait for a Retry under Needs you. */
const undeliveredCards = computed(() => undeliveredInboxCards(inboxCards.items.value, inboxCards.answeringIds.value))
/** Reviews, ideas and FYIs not opened yet, which count as unread news. */
const unreadCards = computed(() => shownCards.value.filter((card) => card.kind !== 'decision' && !inboxCards.openedIds.value.has(card.id)))
const needsYouCount = computed(() => props.boardAttention.length + requestAttention.value.length + decisionCards.value.length + undeliveredCards.value.length)
const boardWorkActivity = computed(() => activity.value.boardWorkActivity)
const runningActivity = computed(() => activity.value.runningActivity)
const allRecentHistory = computed(() => activity.value.allRecentHistory)
const unreadActivity = computed(() => activity.value.unreadActivity)
const pinnedThreads = computed(() => (props.pinnedThreadIds ?? []).flatMap((threadId) => {
  const thread = props.threads.find((candidate) => candidate.id === threadId) ?? fetchedPinnedThreadById.value[threadId]
  return thread ? [thread] : []
}))
const pinnedActivity = computed(() => selectPinnedActivity(activity.value, pinnedThreads.value, isThreadUnread))
const searching = computed(() => (searchQuery.value ?? '').trim() !== '')
const inboxSections = computed(() => buildInbox({
  activity: activity.value,
  // The search field stands in for the tabs and looks through everything.
  filter: searchQuery.value === null ? activityFilter.value : 'all',
  threads: props.threads,
  boardActivity: props.boardActivity,
  boardAttention: props.boardAttention,
  pinned: pinnedActivity.value,
  liveSteps: liveSteps.value,
  earlierLimit: earlierExpanded.value || searching.value ? MAX_RECENT_ACTIVITY_ITEMS : EARLIER_LIMIT,
  now: relativeTimeNow.value,
  doneAtByThreadId: doneAtByThreadId.value,
  todos: todos.value,
  latestByThreadId: latestByThreadId.value,
  lookedUpOutcomes: lookedUpOutcomes.value,
  cards: inboxCards.items.value,
  openedCardIds: inboxCards.openedIds.value,
  answeringCardIds: inboxCards.answeringIds.value,
}))
const shownSections = computed(() => searching.value ? searchInbox(inboxSections.value, searchQuery.value ?? '') : inboxSections.value)
/** The rows on screen, top to bottom: a closed Done group shows none. */
const visibleRows = computed(() => shownSections.value.flatMap((section) =>
  section.id === 'done' && !doneExpanded.value && !searching.value ? [] : section.rows))

// Finished chats on screen with no outcome of their own get their last reply looked up.
watch(() => isOpen.value && historyLoaded.value
  ? visibleRows.value.flatMap((row) => row.lookupThreadId ? [{ threadId: row.lookupThreadId, activityAt: row.at }] : [])
  : [], wantOutcomes, { immediate: true })

/** What a row's ⌘ number opens: its chat, board question or board feature. A to-do not started has none. */
function shortcutKey(row: InboxRow): string {
  const { target } = row
  if (target.kind === 'board_question') return boardQuestionShortcutKey(target.question.questionId)
  if (target.kind === 'board_work') return `board:${target.work.boardId}:${target.work.featureId}`
  if (target.kind === 'todo') return target.todo.threadId ?? ''
  if (target.kind === 'recent') return target.item.threadId
  if (target.kind === 'card') return `card:${target.card.id}`
  return target.threadId
}

const shortcutIds = computed(() => {
  const needsYou = shownSections.value.find((section) => section.id === 'needs_you')?.rows ?? []
  return shortcutTargets({
    boardQuestionIds: needsYou.flatMap((row) => row.target.kind === 'board_question' ? [row.target.question.questionId] : []),
    waitingThreadIds: needsYou.flatMap((row) => row.target.kind === 'thread' || row.target.kind === 'card' ? [shortcutKey(row)] : []),
    sections: [visibleRows.value.map(shortcutKey).filter(Boolean)],
  })
})

function shortcutFor(row: InboxRow): number {
  const key = shortcutKey(row)
  const index = key ? shortcutIds.value.indexOf(key) : -1
  return index >= 0 ? index + 1 : 0
}

/** What each Needs-you row can answer without opening its chat. */
const answers = computed(() => {
  const requests = new Map((props.pendingRequests ?? []).map((request) => [request.id, request]))
  const result: Record<string, InboxRowAnswer> = {}
  for (const row of shownSections.value.find((section) => section.id === 'needs_you')?.rows ?? []) {
    const request = row.requestId === undefined ? undefined : requests.get(row.requestId)
    const answer = request ? inboxAnswerFor(request) : null
    if (request && answer) result[row.key] = { answer, sending: request.replyState === 'sending', error: request.replyError ?? '' }
  }
  return result
})

const allRows = computed(() => inboxSections.value.flatMap((section) => section.rows))
const detailTodo = computed(() => todos.value.find((todo) => todo.id === detailTodoId.value) ?? null)
const detailRow = computed(() => allRows.value.find((row) => row.todo?.item.id === detailTodoId.value && row.todo.started) ?? null)
const startingTodo = computed(() => todos.value.find((todo) => todo.id === startingTodoId.value) ?? null)

/** In a chat, the newest other chat waiting for an approval, an answer, or a decision on its card. */
const needsYouPill = computed(() => {
  if (isOpen.value || route.name !== 'thread') return null
  const waiting = [
    ...requestAttention.value.map((item) => ({ threadId: item.threadId, title: item.title, at: item.receivedAtIso, cardId: '' })),
    ...decisionCards.value.map((card) => ({ threadId: card.threadId, title: card.title, at: card.createdAtIso, cardId: card.id })),
  ]
    .filter((item) => item.threadId !== props.activeThreadId)
    .reduce<{ threadId: string; title: string; at: string; cardId: string } | undefined>((newest, item) =>
      !newest || Date.parse(item.at) > Date.parse(newest.at) ? item : newest, undefined)
  if (!waiting) return null
  return { ...waiting, agent: isClaudeThreadId(waiting.threadId) ? 'Claude' as const : 'Codex' as const }
})

/** A card's own decision opens on its sheet; a chat's request opens the chat. */
function openNeedsYouPill(): void {
  const pill = needsYouPill.value
  if (!pill) return
  if (pill.cardId) inboxCards.openCard(pill.cardId)
  else openThread(pill.threadId)
}

/** A chat whose card stands for it is not counted again as unread. */
const unreadChats = computed(() => unreadActivity.value.filter((item) => {
  if (item.projectBoard) return true
  const updatedAt = props.threads.find((thread) => thread.id === item.threadId)?.updatedAtIso ?? ''
  return !isCoveredByCard(inboxCards.items.value, item.threadId, Date.parse(updatedAt) > Date.parse(item.completedAt) ? updatedAt : item.completedAt)
}))
const unreadAttentionCount = computed(() => unreadChats.value.length + unreadCards.value.length)
const totalAttentionCount = computed(() => unreadAttentionCount.value + needsYouCount.value)
const activitySummary = computed(() => {
  const parts: string[] = []
  if (runningActivity.value.length > 0) {
    parts.push(`${runningActivity.value.length.toString()} running`)
  }
  const waitingBoardWork = boardWorkActivity.value.filter((item) => item.status !== 'running').length
  if (waitingBoardWork > 0) parts.push(`${waitingBoardWork.toString()} board ${waitingBoardWork === 1 ? 'item' : 'items'} waiting`)
  if (needsYouCount.value > 0) parts.push(`${needsYouCount.value.toString()} need you`)
  if (unreadAttentionCount.value > 0) parts.push(`${unreadAttentionCount.value.toString()} unread`)
  return parts.length > 0 ? parts.join(' · ') : 'No work needs attention'
})
/** The voice result's "nothing here" note, until live activity shows that section has rows. */
const showLandingNote = computed(() => {
  const value = landing.value
  if (!value?.voice?.note) return false
  const liveCount: Record<ActivityFocus, number> = {
    all: 0,
    todos: todos.value.filter((todo) => !todo.completedAtIso).length,
    needs_you: needsYouCount.value,
    running: runningActivity.value.length,
    unread: unreadAttentionCount.value,
    recent: allRecentHistory.value.length,
  }
  return liveCount[value.focus] === 0
})
const triggerLabel = computed(() => `Notifications: ${[...healthProblems.value.map((problem) => problem.title), activitySummary.value].join(' · ')}`)

const threadActivitySignature = computed(() =>
  props.threads
    .map((thread) => `${thread.id}:${isThreadRunning(thread) ? '1' : '0'}:${thread.unread ? '1' : '0'}`)
    .join('|'),
)

watch(isOpen, (open) => {
  settingsOpen.value = false
  actionRow.value = null
  detailTodoId.value = ''
  startingTodoId.value = ''
  expandedAnswerKey.value = ''
  searchQuery.value = null
  doneBatch.value = null
  if (!open) {
    clearLanding()
    return
  }
  emit('refreshHelpers')
  activityFilter.value = 'all'
  earlierExpanded.value = false
  doneExpanded.value = false
  todoError.value = ''
  if (landing.value) applyLandingFocus(landing.value.focus)
  void refreshHistory()
  void fetchMissingPinnedThreads()
  void initializeWebPushNotifications(true)
  void refreshTodos()
  void refreshDone()
  void inboxCards.refresh()
  refreshNotificationSettings()
})

watch(() => props.pinnedThreadIds, () => {
  if (isOpen.value) void fetchMissingPinnedThreads()
})

watch(threadActivitySignature, () => {
  if (!isOpen.value) return
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refreshHistory()
  }, 350)
})

watch(
  () => props.activeThreadId,
  (threadId) => {
    if (threadId) void markThreadHistoryRead(threadId)
  },
  { immediate: true },
)

// Keep the landing section at the top while the inbox's data arrives (sections above it can
// appear later), until the user touches the list. Highlight it once, when it first shows.
watch(
  () => [
    pendingLandingFocus.value,
    listElement.value,
    activityFilter.value,
    shownSections.value.map((section) => section.rows.length).join(),
    props.helpersLoading,
    props.helpersError,
  ] as const,
  async ([focus]) => {
    if (!focus) return
    await nextTick()
    const container = listElement.value
    const section = container?.querySelector<HTMLElement>(`[data-activity-section="${focus}"]`)
    if (!container || !section || pendingLandingFocus.value !== focus) return
    container.scrollTop += section.getBoundingClientRect().top - container.getBoundingClientRect().top
    if (landingHighlightTimer) return
    highlightedSection.value = focus
    landingHighlightTimer = setTimeout(() => { highlightedSection.value = '' }, LANDING_HIGHLIGHT_MS)
  },
  { flush: 'post' },
)

function stopLandingScroll(): void {
  pendingLandingFocus.value = null
}

onBeforeUnmount(() => {
  clearLanding()
  unsubscribeBoardNotifications()
  if (refreshTimer) clearTimeout(refreshTimer)
})

const unsubscribeBoardNotifications = subscribeInPageRpcNotifications((notification) => {
  if (notification.method === 'codexui/projectBoards/notification' || notification.method === 'codexui/projectBoards/historyUpdated') void refreshHistory()
  const live = readLiveStep(notification)
  if (!live || (liveSteps.value[live.threadId] ?? '') === live.step) return
  const next = { ...liveSteps.value }
  if (live.step) next[live.threadId] = live.step
  else delete next[live.threadId]
  liveSteps.value = next
})

void refreshHistory()
void initializeWebPushNotifications()

async function refreshHistory(): Promise<void> {
  historyBusy.value = true
  historyError.value = ''
  try {
    const result = await getWebPushHistory()
    applyHistoryResult(result)
  } catch (error) {
    historyError.value = error instanceof Error ? error.message : 'Could not load recent notifications'
  } finally {
    historyBusy.value = false
    historyLoaded.value = true
  }
}

async function markThreadHistoryRead(threadId: string): Promise<void> {
  try {
    const result = await markWebPushHistoryRead({ threadId })
    applyHistoryResult(result)
  } catch {
    // Navigation should still work if the activity read marker cannot be saved.
  }
}

async function markAllActivityRead(): Promise<void> {
  if (markAllReadBusy.value || unreadAttentionCount.value === 0) return
  inboxCards.markOpened(unreadCards.value.map((card) => card.id))
  if (unreadActivity.value.length === 0) return

  const threadsToMark = props.threads.filter((thread) =>
    !isThreadRunning(thread) && (
      isThreadUnread(thread) ||
      history.value.some((item) => item.threadId === thread.id && item.readAt === null)
    ),
  )
  const previousOverrides = { ...manualUnreadByThreadId.value }
  const nextOverrides = { ...previousOverrides }
  for (const thread of threadsToMark) {
    nextOverrides[thread.id] = {
      unread: false,
      activityAt: thread.updatedAtIso,
    }
  }

  markAllReadBusy.value = true
  historyError.value = ''
  manualUnreadByThreadId.value = nextOverrides

  try {
    const [historyResult] = await Promise.all([
      markWebPushHistoryRead({ all: true }),
      ...threadsToMark.map((thread) => updateSharedThreadReadState(thread.id, {
        unread: false,
        readAtIso: thread.updatedAtIso,
      })),
    ])
    applyHistoryResult(historyResult)
  } catch (error) {
    manualUnreadByThreadId.value = previousOverrides
    historyError.value = error instanceof Error ? error.message : 'Could not mark all notifications as read'
    void refreshHistory()
  } finally {
    markAllReadBusy.value = false
  }
}

function openThread(threadId: string): void {
  if (!threadId) return
  const thread = props.threads.find((candidate) => candidate.id === threadId)
  if (thread) {
    manualUnreadByThreadId.value = {
      ...manualUnreadByThreadId.value,
      [threadId]: {
        unread: false,
        activityAt: thread.updatedAtIso,
      },
    }
    void updateSharedThreadReadState(threadId, {
      unread: false,
      readAtIso: thread.updatedAtIso,
    }).catch(() => {
      // The normal thread selection flow retries; keep navigation responsive.
    })
  }
  void markThreadHistoryRead(threadId)
  emit('selectThread', threadId)
  isOpen.value = false
}

/** The inbox makes way for the sidebar's Accounts card, where Jo signs in again. */
function openAccounts(): void {
  isOpen.value = false
  emit('openAccounts')
}

function setPinned(threadId: string, pinned: boolean): void {
  emit('setThreadPinned', { threadId, pinned, beforeThreadId: pinned ? props.pinnedThreadIds?.[0] : undefined })
}

async function fetchMissingPinnedThreads(): Promise<void> {
  const missing = (props.pinnedThreadIds ?? []).filter((threadId) =>
    !props.threads.some((thread) => thread.id === threadId) && !fetchedPinnedThreadById.value[threadId])
  if (missing.length === 0) return
  const summaries = await Promise.all(missing.map((threadId) => readThreadSummaryOnce(threadId)))
  const next = { ...fetchedPinnedThreadById.value }
  for (const summary of summaries) if (summary) next[summary.id] = summary
  fetchedPinnedThreadById.value = next
}

function openBoardQuestion(item: { boardId: string; featureId: string; questionId: string }): void {
  void markWebPushHistoryRead({ ids: [`project-board-question:${item.questionId}`] }).then(applyHistoryResult).catch(() => {})
  isOpen.value = false
  emit('selectBoardQuestion', item)
}

function openActivityBoard(item: { boardId: string; featureId: string }): void {
  isOpen.value = false
  openProjectBoardDeepLink(projectBoardNotificationDeepLink({ boardId: item.boardId, featureId: item.featureId }))
}

function openRecentItem(item: RecentActivityItem): void {
  if (item.projectBoard) {
    void markThreadHistoryRead(item.threadId)
    isOpen.value = false
    const activity = boardItemForEvent(item.projectBoard)
    const threadId = item.projectBoard.threadId || activity?.threadId
    if ((item.projectBoard.kind === 'completed' || item.projectBoard.kind === 'native_request') && threadId) openThread(threadId)
    else openProjectBoardDeepLink(projectBoardNotificationDeepLink(item.projectBoard))
    return
  }
  openThread(item.threadId)
}

function boardItemForEvent(event: ProjectBoardNotification): ProjectBoardActivity | undefined {
  return props.boardActivity?.find((item) => item.boardId === event.boardId && item.featureId === event.featureId)
}

/** Opens the inbox on a section, for links such as a voice command's notification. */
function openActivityCenter(next: ActivityLanding): void {
  landing.value = next
  if (isOpen.value) applyLandingFocus(next.focus)
  else isOpen.value = true
  if (next.card) inboxCards.openCard(next.card)
}

function applyLandingFocus(focus: ActivityFocus): void {
  searchQuery.value = null
  // The Unread filter is the inbox's own view of exactly the unread chats.
  activityFilter.value = focus === 'unread' ? 'unread' : 'all'
  highlightedSection.value = ''
  if (landingHighlightTimer) clearTimeout(landingHighlightTimer)
  landingHighlightTimer = null
  if (listElement.value) listElement.value.scrollTop = 0
  pendingLandingFocus.value = focus === 'all' ? null : focus
  if (landingScrollTimer) clearTimeout(landingScrollTimer)
  // Stop following after a few seconds, so a later update cannot yank the list.
  landingScrollTimer = setTimeout(stopLandingScroll, LANDING_SCROLL_WAIT_MS)
}

function openVoiceResult(url: string): void {
  isOpen.value = false
  emit('openVoiceResult', url)
}

/** A command said into the inbox's mic: lists and "didn't catch that" stay here; the rest opens its page. */
function onPanelVoiceResult(response: VoiceCommandResponse): void {
  const plan = planPanelVoiceLanding(response.result, response.url)
  if (plan.kind === 'panel') openActivityCenter(plan.landing)
  else openVoiceResult(plan.url)
}

function clearLanding(): void {
  landing.value = null
  pendingLandingFocus.value = null
  highlightedSection.value = ''
  if (landingHighlightTimer) clearTimeout(landingHighlightTimer)
  if (landingScrollTimer) clearTimeout(landingScrollTimer)
  landingHighlightTimer = null
  landingScrollTimer = null
}

function toggleActivityCenter(): boolean {
  isOpen.value = !isOpen.value
  return isOpen.value
}

function isActivityCenterOpen(): boolean {
  return isOpen.value
}

/** ⌘1–9 while the inbox is open: the row with that number, in the order the numbers show. */
function selectActivityShortcut(index: number): boolean {
  if (!isOpen.value) return false
  const key = shortcutIds.value[index]
  const row = key ? visibleRows.value.find((candidate) => shortcutKey(candidate) === key) : undefined
  if (!row) return false
  openInboxRow(row)
  return true
}

function openInboxRow(row: InboxRow): void {
  const { target } = row
  if (target.kind === 'card') inboxCards.openCard(target.card.id)
  else if (target.kind === 'board_question') openBoardQuestion(target.question)
  else if (target.kind === 'board_work') {
    if (target.work.threadId) openThread(target.work.threadId)
    else openActivityBoard(target.work)
  } else if (target.kind === 'recent') openRecentItem(target.item)
  else if (target.kind === 'todo') {
    if (target.todo.threadId) openThread(target.todo.threadId)
    else openTodoDetails(row)
  } else openThread(target.threadId)
}

/** Finished rows can be dismissed; under Unread only a notification can, not a chat row. */
function canDismissRow(row: InboxRow): boolean {
  return row.target.kind === 'recent' && (activityFilter.value === 'all' || row.target.item.source === 'history')
}

function dismissInboxRow(row: InboxRow): void {
  if (row.target.kind === 'recent') void dismissRecentActivity(row.target.item)
}

function showRowActions(row: InboxRow): void {
  pendingDelete.value = null
  actionRow.value = row
}

function closeRowActions(): void {
  if (!pendingDelete.value?.deleting) pendingDelete.value = null
  actionRow.value = null
}

/** The chat a row's Mark done acts on. */
function rowThreadId(row: InboxRow): string {
  return row.item?.threadId || row.ownerThreadId
}

/**
 * Marks a finished chat done, or brings it back. Done also reads it: what is handled no
 * longer counts as unread.
 */
async function toggleRowDone(row: InboxRow): Promise<void> {
  const threadId = rowThreadId(row)
  if (!row.doneAction || !threadId) return
  const done = row.doneAction === 'mark_done'
  historyError.value = ''
  try {
    await setDone(threadId, done)
    if (done && row.unread && row.item) await setRecentActivityUnread(row.item, false)
  } catch (error) {
    historyError.value = error instanceof Error ? error.message : 'Could not mark the chat done'
  }
}

/**
 * "Mark all done" on Ready for review: every chat its rows show, in one request, read as one
 * chat's Mark done reads it. The rows leave at once and an undo is offered for a few seconds.
 */
function markAllDone(rows: InboxRow[]): void {
  const marked = rows.filter((row) => row.doneAction === 'mark_done' && rowThreadId(row))
  const threadIds = [...new Set(marked.map(rowThreadId))]
  if (threadIds.length === 0) return
  const readItems = marked.flatMap((row) => row.unread && row.item ? [row.item] : [])
  inboxCards.sendWaitingAnswer()
  const id = ++doneBatchCount
  historyError.value = ''
  const saving = setManyDone(threadIds, true).then(
    async () => {
      await setActivityUnread(readItems, false)
      return true
    },
    (error: unknown) => {
      if (doneBatch.value?.id === id) doneBatch.value = null
      historyError.value = error instanceof Error ? error.message : 'Could not mark the chats done'
      return false
    },
  )
  const count = threadIds.length
  doneBatch.value = { id, message: `Marked ${count.toString()} ${count === 1 ? 'chat' : 'chats'} done`, threadIds, readItems, saving }
}

/** Brings back exactly the chats the last "Mark all done" marked, unread again where they were. */
async function undoDoneBatch(): Promise<void> {
  const batch = doneBatch.value
  if (!batch) return
  doneBatch.value = null
  // Only once the marks are saved, so the undo cannot reach the server first.
  if (!await batch.saving) return
  historyError.value = ''
  try {
    await setManyDone(batch.threadIds, false)
    await setActivityUnread(batch.readItems, true)
  } catch (error) {
    historyError.value = error instanceof Error ? error.message : 'Could not bring the chats back'
  }
}

/** A decision's option tapped in its row: sent after a few seconds unless undone. */
function chooseCardOption(row: InboxRow, option: string): void {
  if (row.target.kind !== 'card') return
  // One offer at a time: the last "Mark all done" is saved already and stops offering its undo.
  doneBatch.value = null
  inboxCards.chooseLater(row.target.card, option)
}

/** The undo note at the foot of the inbox: a card's answer on its way, else the last "Mark all done". */
const undoOffer = computed(() => {
  const waiting = inboxCards.waitingAnswer.value
  if (waiting) return { id: `card:${waiting.id.toString()}`, message: waiting.message }
  return doneBatch.value ? { id: `done:${doneBatch.value.id.toString()}`, message: doneBatch.value.message } : null
})

function undoLatest(): void {
  const waiting = inboxCards.waitingAnswer.value
  if (waiting) inboxCards.undoWaitingAnswer(waiting.id)
  else void undoDoneBatch()
}

function expireUndo(): void {
  if (inboxCards.waitingAnswer.value) inboxCards.sendWaitingAnswer()
  else doneBatch.value = null
}

/** One after the other: each reply carries the whole history and replaces it. */
async function setActivityUnread(items: RecentActivityItem[], unread: boolean): Promise<void> {
  for (const item of items) await setRecentActivityUnread(item, unread)
}

function toggleActionRowDone(): void {
  const row = actionRow.value
  closeRowActions()
  if (row) void toggleRowDone(row)
}

async function toggleRowUnread(): Promise<void> {
  const row = actionRow.value
  closeRowActions()
  if (row?.item) await setRecentActivityUnread(row.item, !row.unread)
}

function toggleRowPin(): void {
  const row = actionRow.value
  closeRowActions()
  if (row?.item) setPinned(row.item.threadId, !row.pinned)
}

function viewBoardFor(row: InboxRow): void {
  if (row.target.kind === 'board_work') openActivityBoard(row.target.work)
  else if (row.item?.projectBoard) openActivityBoard(row.item.projectBoard)
}

function viewRowBoard(): void {
  const row = actionRow.value
  closeRowActions()
  if (row) viewBoardFor(row)
}

function dismissActionRow(): void {
  const row = actionRow.value
  closeRowActions()
  if (row) dismissInboxRow(row)
}

/** The first tap asks to confirm; the second deletes, then the sheet closes. */
async function deleteActionRow(): Promise<void> {
  const row = actionRow.value
  if (!row?.item) return
  await deleteRecentChat(row.item)
  if (!pendingDelete.value) actionRow.value = null
}

/** An answer given in the inbox goes out as the chat's own card would send it. */
function respond(reply: UiServerRequestReply): void {
  expandedAnswerKey.value = ''
  emit('respondServerRequest', reply)
}

// --- To-dos ----------------------------------------------------------------------

function todoFailed(error: unknown, fallback: string): void {
  todoError.value = error instanceof Error ? error.message : fallback
  historyError.value = todoError.value
}

/** Ticking a to-do off marks its chat done too, and unticking brings the chat back. */
async function toggleTodo(row: InboxRow): Promise<void> {
  const todo = row.todo?.item
  if (!todo) return
  const completing = !todo.completedAtIso
  historyError.value = ''
  try {
    await updateTodo(todo.id, { completed: completing })
    if (!todo.threadId) return
    if (completing) await setDone(todo.threadId, true)
    else if (doneAtByThreadId.value[todo.threadId]) await setDone(todo.threadId, false)
  } catch (error) {
    todoFailed(error, completing ? 'Could not tick off the to-do' : 'Could not bring the to-do back')
  }
}

function openTodoDetails(row: InboxRow): void {
  const todo = row.todo?.item
  if (!todo || isSavingTodo(todo.id)) return
  todoError.value = ''
  detailTodoId.value = todo.id
}

function closeTodoDetails(): void {
  detailTodoId.value = ''
  todoError.value = ''
}

async function saveTodo(patch: TodoPatch): Promise<void> {
  const id = detailTodoId.value
  if (!id) return
  todoError.value = ''
  try {
    await updateTodo(id, patch)
  } catch (error) {
    todoFailed(error, 'Could not save the to-do')
  }
}

async function deleteTodoItem(todo: TodoItem | null): Promise<void> {
  if (!todo) return
  detailTodoId.value = ''
  historyError.value = ''
  try {
    await removeTodo(todo.id)
  } catch (error) {
    todoFailed(error, 'Could not delete the to-do')
  }
}

function deleteTodoRow(row: InboxRow): Promise<void> {
  return deleteTodoItem(row.todo?.item ?? null)
}

function startTodo(row: InboxRow): void {
  if (row.todo) startTodoItem(row.todo.item)
}

function startTodoItem(todo: TodoItem): void {
  detailTodoId.value = ''
  startingTodoId.value = todo.id
}

function startChatForTodo(text: string, cwd: string): Promise<string> {
  if (!props.startChat) return Promise.reject(new Error('Chats cannot start from the inbox here.'))
  return props.startChat(text, cwd)
}

/** The chat is open; the to-do remembers it, and where it started. */
function onTodoStarted(payload: { todo: TodoItem; threadId: string; cwd: string }): void {
  startingTodoId.value = ''
  isOpen.value = false
  void updateTodo(payload.todo.id, { threadId: payload.threadId, cwd: payload.cwd || null })
    .catch((error: unknown) => todoFailed(error, 'The chat started, but the to-do could not be linked to it'))
}

defineExpose({
  openActivityCenter,
  toggleActivityCenter,
  isActivityCenterOpen,
  selectActivityShortcut,
})

async function dismissRecentActivity(item: RecentActivityItem): Promise<void> {
  const previous = dismissedActivityByThreadId.value[item.threadId]
  dismissedActivityByThreadId.value = {
    ...dismissedActivityByThreadId.value,
    [item.threadId]: item.completedAt,
  }
  try {
    const result = await dismissWebPushHistoryActivity(item.threadId, item.completedAt)
    applyHistoryResult(result)
  } catch (error) {
    const next = { ...dismissedActivityByThreadId.value }
    if (previous) next[item.threadId] = previous
    else delete next[item.threadId]
    dismissedActivityByThreadId.value = next
    historyError.value = error instanceof Error ? error.message : 'Could not dismiss this notification'
  }
}

/**
 * Delete the row's chat for good on the second tap. Its notifications go
 * too, so a deleted chat does not linger as unread.
 */
async function deleteRecentChat(item: RecentActivityItem): Promise<void> {
  if (pendingDelete.value?.itemId !== item.id) {
    pendingDelete.value = { itemId: item.id, deleting: false }
    return
  }
  if (pendingDelete.value.deleting) return
  pendingDelete.value = { itemId: item.id, deleting: true }
  historyError.value = ''
  try {
    await props.deleteThread(item.threadId)
  } catch (error) {
    historyError.value = error instanceof Error ? error.message : 'Could not delete this chat'
    return
  } finally {
    pendingDelete.value = null
  }
  // One after the other: each reply carries the whole history and replaces it.
  await dismissRecentActivity(item)
  await markThreadHistoryRead(item.threadId)
}

function deleteLabel(item: RecentActivityItem): string {
  if (pendingDelete.value?.itemId !== item.id) return 'Delete chat'
  return pendingDelete.value.deleting ? 'Deleting…' : 'Confirm delete'
}

async function setRecentActivityUnread(
  item: RecentActivityItem,
  unread: boolean,
): Promise<void> {
  const thread = props.threads.find((candidate) => candidate.id === item.threadId)
  const activityAt = thread?.updatedAtIso || item.completedAt
  const previous = manualUnreadByThreadId.value[item.threadId]
  manualUnreadByThreadId.value = {
    ...manualUnreadByThreadId.value,
    [item.threadId]: { unread, activityAt },
  }
  historyError.value = ''

  try {
    const [historyResult] = await Promise.all([
      unread
        ? markWebPushHistoryUnread(item.threadId, item.completedAt)
        : markWebPushHistoryRead({ threadId: item.threadId }),
      !item.projectBoard ? updateSharedThreadReadState(
        item.threadId,
        unread
          ? { unread: true }
          : { unread: false, readAtIso: activityAt },
      ) : Promise.resolve(),
    ])
    applyHistoryResult(historyResult)
  } catch (error) {
    const next = { ...manualUnreadByThreadId.value }
    if (previous) next[item.threadId] = previous
    else delete next[item.threadId]
    manualUnreadByThreadId.value = next
    historyError.value = error instanceof Error ? error.message : 'Could not update this notification'
    void refreshHistory()
  }
}

function applyHistoryResult(result: WebPushHistory): void {
  history.value = result.items
  dismissedActivityByThreadId.value = Object.fromEntries(
    (result.dismissals ?? []).map((item) => [item.threadId, item.activityAt]),
  )
  // Older servers send no latest replies; keep the last ones known rather than lose the lines.
  if (result.latestByThreadId) latestByThreadId.value = result.latestByThreadId
}

function isThreadUnread(thread: UiThread): boolean {
  const override = manualUnreadByThreadId.value[thread.id]
  if (override && override.activityAt === thread.updatedAtIso) return override.unread
  return thread.unread
}
</script>
