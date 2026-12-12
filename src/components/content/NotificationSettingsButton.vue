<template>
  <InboxTrigger
    v-if="!hideTrigger"
    :class="{ 'is-covered': isOpen }"
    :running="runningActivity.length > 0"
    :needs-you="needsYouCount"
    :unread="counts.unread > 0"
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
    :history-error="historyError"
    :landing-voice="landing?.voice ?? null"
    :show-landing-note="showLandingNote"
    :highlighted-section="highlightedSection"
    :can-dismiss="canDismissRow"
    :shortcut-for="shortcutFor"
    :answers="answers"
    :expanded-key="expandedAnswerKey"
    :now="relativeTimeNow"
    :undo-offer="undoOffer"
    :health-problems="healthProblems"
    @open-row="openInboxRow"
    @row-actions="showRowActions"
    @dismiss-row="dismissInboxRow"
    @toggle-done="void toggleRowDone($event)"
    @toggle-answer="expandedAnswerKey = expandedAnswerKey === $event.key ? '' : $event.key"
    @respond="respond"
    @read-all="void markAllActivityRead()"
    @mark-all-done="markAllDone"
    @undo="void undoDoneBatch()"
    @expire-undo="doneBatch = null"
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
      @dismiss="dismissActionRow"
      @delete="void deleteActionRow()"
    />
  </InboxScreen>
  <ChatPip :pip="shownPip" @open="openPip" @dismiss="chatPip.dismiss" />
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import {
  dismissWebPushHistoryActivity,
  markWebPushHistoryRead,
  markWebPushHistoryUnread,
} from '../../api/webPush'
import { updateSharedThreadReadState } from '../../api/codexGateway'
import { readThreadSummaryOnce } from '../../api/threadSummaryCache'
import { useChatActivityFeed } from '../../composables/useChatActivityFeed'
import { useInboxCards } from '../../composables/useInboxCards'
import { useProviderHealth } from '../../composables/useProviderHealth'
import { useTaskPage } from '../../composables/useTaskPage'
import { useThreadDone } from '../../composables/useThreadDone'
import { useThreadOutcomes } from '../../composables/useThreadOutcomes'
import { useWebPushNotifications } from '../../composables/useWebPushNotifications'
import { useRelativeTimeClock } from '../../composables/useRelativeTimeClock'
import type { UiServerRequest, UiServerRequestReply, UiThread } from '../../types/codex'
import { isClaudeThreadId } from '../../utils/chatProvider'
import { inboxAnswerFor } from '../../utils/inboxAnswers'
import type { SetThreadPinnedIntent } from '../../utils/pinnedThreads'
import type { ThreadSourceMap } from '../../utils/threadHelpers'
import {
  buildInbox,
  inboxCounts,
  isThreadRunning,
  MAX_RECENT_ACTIVITY_ITEMS,
  searchInbox,
  selectNotificationActivity,
  selectPinnedActivity,
  shortcutTargets,
  shownInboxCards,
  type InboxRow,
  type RecentActivityItem,
} from '../../utils/notificationActivity'
import { planPanelVoiceLanding, type ActivityFocus, type ActivityLanding } from '../../utils/voiceLanding'
import type { VoiceCommandResponse } from '../../api/voice'
import ChatPip from './inbox/ChatPip.vue'
import InboxRowActions from './inbox/InboxRowActions.vue'
import InboxScreen, { type InboxRowAnswer } from './inbox/InboxScreen.vue'
import InboxSettings, { refreshNotificationSettings } from './inbox/InboxSettings.vue'
import InboxTrigger from './inbox/InboxTrigger.vue'
import { useChatPip } from './inbox/useChatPip'

type ActivityFilter = 'all' | 'unread'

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

/**
 * The bell: chat activity, the way Jo reads his chats as notifications. Needs you (chats waiting
 * on an approval or a question, or whose reply failed), Working, Ready for review, Pinned, Earlier
 * and Done, with mark done, read all, search and swipe. To-dos and the cards chats post live in
 * Tasks. It also hosts the floating card for a chat that waits on an approval or an answer.
 */
const props = defineProps<{
  threads: UiThread[]
  activeThreadId: string
  threadSources?: ThreadSourceMap
  helpersLoading?: boolean
  helpersError?: string
  pendingRequests?: UiServerRequest[]
  pinnedThreadIds?: string[]
  /** When each chat was last read: a notification read in its chat counts as read. */
  readAtByThreadId?: Record<string, string>
  /** Erase a chat for good; rejects with the reason it could not. */
  deleteThread: (threadId: string) => Promise<void>
  /** Leave the bell button out of the header (a phone's task page); the bell still opens with ⌘J and links. */
  hideTrigger?: boolean
}>()

const emit = defineEmits<{
  /** Open this chat; `fromInbox` when the inbox was open, so Back returns to it (not from the floating card). */
  (event: 'selectThread', threadId: string, fromInbox: boolean): void
  (event: 'refreshHelpers'): void
  (event: 'setThreadPinned', intent: SetThreadPinnedIntent): void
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

const feed = useChatActivityFeed()
const { history, latestByThreadId, dismissedActivityByThreadId, manualUnreadByThreadId, liveSteps, historyBusy, historyError, historyLoaded, refreshHistory, markThreadHistoryRead, applyHistoryResult, isThreadUnread } = feed
const { closeTaskPage, closeStart } = useTaskPage()
const { doneAtByThreadId, setDone, setManyDone, refresh: refreshDone } = useThreadDone()
/** Decision cards, for the floating card: an open decision needs Jo as a question does. */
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
/** The row whose Delete chat button waits for its confirming tap, or is deleting. */
const pendingDelete = ref<{ itemId: string; deleting: boolean } | null>(null)
/** Pinned chats outside the loaded sidebar pages, fetched when the inbox opens. */
const fetchedPinnedThreadById = ref<Record<string, UiThread>>({})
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
  pendingRequests: props.pendingRequests,
  history: history.value,
  dismissedActivityByThreadId: dismissedActivityByThreadId.value,
  pinnedThreadIds: props.pinnedThreadIds,
  isThreadUnread,
  readAtByThreadId: props.readAtByThreadId,
}))
const threadHelpers = computed(() => activity.value.threadHelpers)
const waitingThreadIds = computed(() => activity.value.waitingThreadIds)
const decisionCards = computed(() => shownInboxCards(inboxCards.items.value, relativeTimeNow.value, inboxCards.answeringIds.value).filter((card) => card.kind === 'decision'))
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
  pinned: pinnedActivity.value,
  liveSteps: liveSteps.value,
  earlierLimit: earlierExpanded.value || searching.value ? MAX_RECENT_ACTIVITY_ITEMS : EARLIER_LIMIT,
  now: relativeTimeNow.value,
  doneAtByThreadId: doneAtByThreadId.value,
  latestByThreadId: latestByThreadId.value,
  lookedUpOutcomes: lookedUpOutcomes.value,
}))
const shownSections = computed(() => searching.value ? searchInbox(inboxSections.value, searchQuery.value ?? '') : inboxSections.value)
/** What the bell's badge counts, from its groups before any search. */
const counts = computed(() => inboxCounts(inboxSections.value, unreadActivity.value))
/** Chats waiting on an approval or a question, or whose reply failed. */
const needsYouCount = computed(() => counts.value.needsYou)
/** The rows on screen, top to bottom: a closed Done group shows none. */
const visibleRows = computed(() => shownSections.value.flatMap((section) =>
  section.id === 'done' && !doneExpanded.value && !searching.value ? [] : section.rows))

// Finished chats on screen with no outcome of their own get their last reply looked up.
watch(() => isOpen.value && historyLoaded.value
  ? visibleRows.value.flatMap((row) => row.lookupThreadId ? [{ threadId: row.lookupThreadId, activityAt: row.at }] : [])
  : [], wantOutcomes, { immediate: true })

/** What a row's ⌘ number opens: its chat. */
function shortcutKey(row: InboxRow): string {
  return row.target.kind === 'recent' ? row.target.item.threadId : row.target.threadId
}

const shortcutIds = computed(() => {
  const needsYou = shownSections.value.find((section) => section.id === 'needs_you')?.rows ?? []
  return shortcutTargets({
    waitingThreadIds: needsYou.map(shortcutKey),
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

/** The floating card for a chat that needs Jo, on the chat screens. */
const chatPip = useChatPip({
  activity,
  activeThreadId: computed(() => props.activeThreadId),
  decisionCards,
})
const PIP_ROUTES = new Set(['new-chat', 'thread', 'channel', 'task'])
const shownPip = computed(() => !isOpen.value && PIP_ROUTES.has(String(route.name)) ? chatPip.card.value : null)

/** The floating card opens its chat, or the inbox card it stands for. */
function openPip(threadId: string): void {
  const cardId = shownPip.value?.threadId === threadId ? shownPip.value.cardId : ''
  if (cardId) inboxCards.openCard(cardId)
  else openThread(threadId)
}

/** Every unread chat, a failed one under Needs you too: what Read all reads. */
const unreadAttentionCount = computed(() => unreadActivity.value.length)
const totalAttentionCount = computed(() => counts.value.needsYou + counts.value.unread)
const activitySummary = computed(() => {
  const parts: string[] = []
  if (runningActivity.value.length > 0) {
    parts.push(`${runningActivity.value.length.toString()} running`)
  }
  if (needsYouCount.value > 0) parts.push(`${needsYouCount.value.toString()} need you`)
  if (counts.value.unread > 0) parts.push(`${counts.value.unread.toString()} unread`)
  return parts.length > 0 ? parts.join(' · ') : 'Nothing needs you'
})
/** The voice result's "nothing here" note, until live activity shows that section has rows. */
const showLandingNote = computed(() => {
  const value = landing.value
  if (!value?.voice?.note) return false
  const liveCount: Record<ActivityFocus, number> = {
    all: 0,
    todos: 0,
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
  // The inbox coming up (⌘J, a link) covers whatever task page or Start sheet showed.
  if (open) {
    closeStart()
    closeTaskPage()
  }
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
  if (landing.value) applyLandingFocus(landing.value.focus)
  void refreshHistory()
  void fetchMissingPinnedThreads()
  void initializeWebPushNotifications(true)
  void refreshDone()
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
  if (refreshTimer) clearTimeout(refreshTimer)
})

void initializeWebPushNotifications()

async function markAllActivityRead(): Promise<void> {
  if (markAllReadBusy.value || unreadAttentionCount.value === 0) return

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
    historyError.value = error instanceof Error ? error.message : 'Couldn’t mark all notifications as read'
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
  emit('selectThread', threadId, isOpen.value)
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

/** Opens the inbox on a section, for links such as a voice command's notification. */
function openActivityCenter(next: ActivityLanding): void {
  landing.value = next
  if (isOpen.value) applyLandingFocus(next.focus)
  else isOpen.value = true
}

function applyLandingFocus(focus: ActivityFocus): void {
  searchQuery.value = null
  // The Unread filter is the inbox's own view of exactly the unread chats.
  activityFilter.value = focus === 'unread' ? 'unread' : 'all'
  highlightedSection.value = ''
  if (landingHighlightTimer) clearTimeout(landingHighlightTimer)
  landingHighlightTimer = null
  if (listElement.value) listElement.value.scrollTop = 0
  pendingLandingFocus.value = focus === 'all' || focus === 'todos' ? null : focus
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
  openThread(shortcutKey(row))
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
    historyError.value = error instanceof Error ? error.message : 'Couldn’t mark the chat done'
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
  const id = ++doneBatchCount
  historyError.value = ''
  const saving = setManyDone(threadIds, true).then(
    async () => {
      await setActivityUnread(readItems, false)
      return true
    },
    (error: unknown) => {
      if (doneBatch.value?.id === id) doneBatch.value = null
      historyError.value = error instanceof Error ? error.message : 'Couldn’t mark the chats done'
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
    historyError.value = error instanceof Error ? error.message : 'Couldn’t bring the chats back'
  }
}

/** The undo note at the foot of the bell: the last "Mark all done". */
const undoOffer = computed(() => doneBatch.value ? { id: `done:${doneBatch.value.id.toString()}`, message: doneBatch.value.message } : null)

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
    historyError.value = error instanceof Error ? error.message : 'Couldn’t dismiss this notification'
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
    historyError.value = error instanceof Error ? error.message : 'Couldn’t delete this chat'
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
      updateSharedThreadReadState(
        item.threadId,
        unread
          ? { unread: true }
          : { unread: false, readAtIso: activityAt },
      ),
    ])
    applyHistoryResult(historyResult)
  } catch (error) {
    const next = { ...manualUnreadByThreadId.value }
    if (previous) next[item.threadId] = previous
    else delete next[item.threadId]
    manualUnreadByThreadId.value = next
    historyError.value = error instanceof Error ? error.message : 'Couldn’t update this notification'
    void refreshHistory()
  }
}
</script>
