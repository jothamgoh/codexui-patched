<template>
  <template v-if="isMobile">
    <InboxTrigger
      :running="runningActivity.length > 0"
      :needs-you="needsYouCount"
      :unread="unreadAttentionCount > 0"
      :aria-label="triggerLabel"
      aria-haspopup="dialog"
      :aria-expanded="isOpen"
      @click="isOpen = true"
    />
    <InboxScreen
      ref="inboxScreenRef"
      v-model:open="isOpen"
      v-model:filter="activityFilter"
      :sections="inboxSections"
      :unread-count="totalAttentionCount"
      :can-read-all="unreadAttentionCount > 0"
      :read-all-busy="markAllReadBusy"
      :earlier-expanded="earlierExpanded"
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
      @open-row="openInboxRow"
      @row-actions="showRowActions"
      @dismiss-row="dismissInboxRow"
      @read-all="void markAllActivityRead()"
      @open-settings="settingsOpen = true"
      @toggle-earlier="earlierExpanded = !earlierExpanded"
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
        @toggle-unread="void toggleRowUnread()"
        @toggle-pin="toggleRowPin"
        @view-board="viewRowBoard"
        @dismiss="dismissActionRow"
        @delete="void deleteActionRow()"
      />
    </InboxScreen>
    <NeedsYouPill :agent="needsYouPill?.agent ?? 'Claude'" :title="needsYouPill?.title ?? ''" @open="needsYouPill && openThread(needsYouPill.threadId)" />
  </template>
  <Popover v-else v-model:open="isOpen">
    <PopoverTrigger as-child>
      <button
        class="notification-trigger"
        :data-has-activity="runningActivity.length > 0 || totalAttentionCount > 0"
        type="button"
        :aria-label="triggerLabel"
        :title="`${triggerLabel} (⌘J)`"
      >
        <Bell class="notification-trigger-icon" />
        <span v-if="runningActivity.length > 0 || totalAttentionCount > 0" class="notification-trigger-statuses" aria-hidden="true">
          <span v-if="runningActivity.length > 0" class="notification-trigger-count is-running">
            <LoaderCircle />
            {{ compactCount(runningActivity.length) }}
          </span>
          <span v-if="needsYouCount > 0" class="notification-trigger-count is-needs-you">
            <MessageCircleQuestion />
            {{ compactCount(needsYouCount) }}
          </span>
          <span v-if="unreadAttentionCount > 0" class="notification-trigger-count is-unread">
            <Circle />
            {{ compactCount(unreadAttentionCount) }}
          </span>
        </span>
      </button>
    </PopoverTrigger>

    <PopoverContent
      align="end"
      :side-offset="8"
      class="notification-popover"
      @open-auto-focus.prevent
    >
      <header class="notification-header">
        <div>
          <p class="notification-title">Notifications</p>
          <p class="notification-subtitle">
            <template v-for="(part, index) in activitySummary.split(' · ')" :key="index">
              <span v-if="index > 0" aria-hidden="true"> · </span><span class="notification-subtitle-part">{{ part }}</span>
            </template>
          </p>
        </div>
        <button
          v-if="activeView === 'activity' && unreadAttentionCount > 0"
          class="notification-mark-all"
          type="button"
          aria-label="Mark all as read"
          :disabled="markAllReadBusy"
          :aria-busy="markAllReadBusy"
          @click="void markAllActivityRead()"
        >
          <LoaderCircle v-if="markAllReadBusy" class="notification-mark-all-icon is-spinning" />
          <MailOpen v-else class="notification-mark-all-icon" />
          <span>{{ markAllReadBusy ? 'Marking…' : 'Mark all as read' }}</span>
        </button>
        <VoiceCommandMic
          ref="voiceMicRef"
          v-model:status="voiceMicStatus"
          class="notification-voice-mic"
          size="compact"
          @result="onPanelVoiceResult"
        />
      </header>

      <div
        v-if="voiceMicStatus.phase !== 'idle'"
        class="notification-mic-status"
        :class="`is-${voiceMicStatus.phase}`"
        role="status"
        aria-label="Voice mic"
      >
        <LoaderCircle v-if="voiceMicStatus.phase === 'working' || voiceMicStatus.phase === 'starting'" class="notification-mic-status-icon is-spinning" aria-hidden="true" />
        <CircleAlert v-else-if="voiceMicStatus.phase === 'error'" class="notification-mic-status-icon" aria-hidden="true" />
        <span v-else class="notification-mic-status-dot" aria-hidden="true" />
        <span class="notification-mic-status-text">{{ voiceMicStatus.text }}</span>
        <button v-if="voiceMicStatus.canRetry" class="notification-mic-status-retry" type="button" @click="voiceMicRef?.retry()">Retry</button>
      </div>

      <VoiceNote
        v-if="landing?.voice"
        class="notification-voice"
        :lead="landing.voice.lead"
        :heard="landing.voice.heard"
        :note="showLandingNote ? landing.voice.note : ''"
        :mic="false"
      />

      <div class="notification-tabs" role="tablist" aria-label="Notification views">
        <button
          class="notification-tab"
          :class="{ 'is-active': activeView === 'activity' }"
          type="button"
          role="tab"
          :aria-selected="activeView === 'activity'"
          @click="activeView = 'activity'"
        >
          Activity
        </button>
        <button
          class="notification-tab"
          :class="{ 'is-active': activeView === 'settings' }"
          type="button"
          role="tab"
          :aria-selected="activeView === 'settings'"
          @click="activeView = 'settings'"
        >
          <Settings2 class="notification-tab-icon" />
          Settings
        </button>
      </div>

      <div v-if="activeView === 'activity'" class="notification-activity-toolbar">
        <div class="notification-filter" role="group" aria-label="Activity filter">
          <button
            class="notification-filter-button"
            :class="{ 'is-active': activityFilter === 'all' }"
            type="button"
            :aria-pressed="activityFilter === 'all'"
            @click="activityFilter = 'all'"
          >
            All
          </button>
          <button
            class="notification-filter-button"
            :class="{ 'is-active': activityFilter === 'unread' }"
            type="button"
            :aria-pressed="activityFilter === 'unread'"
            @click="activityFilter = 'unread'"
          >
            Unread
            <span class="notification-filter-count">{{ compactCount(totalAttentionCount) }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="activeView === 'activity'"
        ref="activityScrollRef"
        class="notification-activity"
        role="tabpanel"
        @touchstart.passive="stopLandingScroll"
        @wheel.passive="stopLandingScroll"
        @pointerdown="stopLandingScroll"
      >
        <p v-if="helpersLoading" class="px-3 py-2 text-xs text-muted-foreground" role="status">Loading helper activity…</p>
        <div v-else-if="helpersError" class="flex items-center gap-2 px-3 text-xs" role="status">
          <span class="min-w-0 flex-1">{{ helpersError }}</span>
          <button type="button" class="min-h-11 px-2 underline" @click="emit('refreshHelpers')">Retry</button>
        </div>
        <div v-if="hasVisibleActivity" class="notification-sections">
          <section v-if="needsYouCount > 0" class="notification-section" v-bind="sectionMarker('needs_you')">
            <div class="notification-section-header">
              <span>Needs you</span>
              <span class="notification-section-count">{{ needsYouCount }}</span>
            </div>
            <div v-for="item in boardAttention" :key="`board:${item.questionId}`">
            <NotificationRow
              tone="failed"
              :title="item.title"
              pill="Needs you"
              pill-tone="attention"
              :preview="item.prompt"
              @click="openBoardQuestion(item)"
            >
              <template #meta>
                <span class="notification-board-label"><SquareKanban />{{ boardNameFor(item.boardId) }}</span>
                <span aria-hidden="true">·</span><span>{{ formatRelative(item.createdAtIso) }}</span>
                <kbd v-if="shortcutNumber(boardQuestionShortcutKey(item.questionId))" class="notification-shortcut">⌘{{ shortcutNumber(boardQuestionShortcutKey(item.questionId)) }}</kbd>
              </template>
            </NotificationRow>
            <ThreadHelpers :helpers="threadHelpers.helpersByOwnerId[boardActivity?.find((work) => work.boardId === item.boardId && work.featureId === item.featureId)?.threadId || ''] || []" :waiting-thread-ids="waitingThreadIds" @select-thread="openThread" />
            </div>
            <div v-for="item in requestAttention" :key="`request:${item.threadId}`">
            <NotificationRow
              tone="failed"
              :title="item.title"
              :pill="item.label"
              pill-tone="attention"
              :preview="item.detail || `Open the chat to ${item.label === 'Approval needed' ? 'review and approve or decline.' : 'answer and continue.'}`"
              @click="openThread(item.threadId)"
            >
              <template #meta>
                <span v-if="item.board" class="notification-board-label"><SquareKanban />{{ item.board.boardName }}</span>
                <span v-else>Chat</span><span aria-hidden="true">·</span><span>{{ formatRelative(item.receivedAtIso) }}</span>
                <kbd v-if="shortcutNumber(item.threadId)" class="notification-shortcut">⌘{{ shortcutNumber(item.threadId) }}</kbd>
              </template>
            </NotificationRow>
            <ThreadHelpers :helpers="threadHelpers.helpersByOwnerId[item.threadId] || []" :waiting-thread-ids="waitingThreadIds" @select-thread="openThread" />
            </div>
          </section>

          <template v-if="activityFilter === 'all'">
            <section v-if="pinnedRows.length > 0" class="notification-section" aria-label="Pinned chats">
              <div class="notification-section-header">
                <Pin class="notification-section-icon" />
                <span>Pinned</span>
                <span class="notification-section-count">{{ pinnedRows.length }}</span>
              </div>
              <div
                v-for="row in pinnedRows"
                :key="`pinned:${row.threadId}`"
                class="notification-recent-row"
              >
                <NotificationRow
                  class="notification-recent-main"
                  :tone="row.tone"
                  :title="row.title"
                  :pill="row.pill"
                  :pill-tone="row.tone === 'failed' ? 'attention' : 'unread'"
                  @click="openThread(row.threadId)"
                >
                  <template #meta>
                    <span>{{ row.statusLabel }}</span>
                    <span aria-hidden="true">·</span>
                    <span>{{ formatRelative(row.activityAt) }}</span>
                    <kbd v-if="shortcutNumber(row.threadId)" class="notification-shortcut">
                      ⌘{{ shortcutNumber(row.threadId) }}
                    </kbd>
                  </template>
                </NotificationRow>
                <button
                  class="notification-more-button"
                  type="button"
                  :aria-label="`Unpin ${row.title}`"
                  title="Unpin"
                  @click.stop="setPinned(row.threadId, false)"
                >
                  <PinOff />
                </button>
              </div>
            </section>

            <section v-if="boardWorkActivity.length > 0" class="notification-section notification-board-work" aria-label="Board work">
              <div class="notification-section-header">
                <SquareKanban class="notification-section-icon" />
                <span>Board work</span>
                <span class="notification-section-count">{{ boardWorkActivity.length }}</span>
              </div>
              <div v-for="item in boardWorkActivity" :key="`board-work:${item.boardId}:${item.featureId}`">
                <div class="notification-board-work-row">
                <NotificationRow
                  class="notification-board-main"
                  :tone="item.status === 'running' ? 'running' : 'board'"
                  :title="item.title"
                  wrap-meta
                  :aria-label="`${item.threadId ? 'Open Lead chat' : 'Open feature'} for ${item.title}`"
                  @click="item.threadId ? openThread(item.threadId) : openActivityBoard(item)"
                >
                  <template #meta>
                    <span class="notification-board-status" :data-status="item.status">{{ boardWorkStatusLabel(item) }}</span>
                    <span aria-hidden="true">·</span><span>{{ item.threadId ? 'Lead chat' : 'Starting Lead' }}</span>
                    <kbd v-if="shortcutNumber(`board:${item.boardId}:${item.featureId}`)" class="notification-shortcut">⌘{{ shortcutNumber(`board:${item.boardId}:${item.featureId}`) }}</kbd>
                  </template>
                  <span class="notification-board-name">{{ item.boardName }}</span>
                </NotificationRow>
                <button class="notification-board-open" type="button" :aria-label="`View board for ${item.title}`" @click="openActivityBoard(item)">
                  <SquareKanban /><span>Board</span>
                </button>
                </div>
                <ThreadHelpers :helpers="threadHelpers.helpersByOwnerId[item.threadId] || []" :waiting-thread-ids="waitingThreadIds" @select-thread="openThread" />
              </div>
            </section>

            <section v-if="listedRunningThreads.length > 0" class="notification-section" aria-label="Chats running" v-bind="sectionMarker('running')">
              <div class="notification-section-header">
                <span>Chats running</span>
                <span class="notification-section-count">{{ listedRunningThreads.length }}</span>
              </div>
              <div v-for="thread in listedRunningThreads" :key="`running:${thread.id}`">
              <NotificationRow :tone="runningTone(thread)" :title="threadTitle(thread)" @click="openThread(thread.id)">
                <template #meta>
                  <span>{{ runningTone(thread) === 'background' ? 'Reply finished · background task running' : 'In progress' }}</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ formatRelative(thread.updatedAtIso) }}</span>
                  <kbd v-if="shortcutNumber(thread.id)" class="notification-shortcut">
                    ⌘{{ shortcutNumber(thread.id) }}
                  </kbd>
                </template>
              </NotificationRow>
              <ThreadHelpers :helpers="threadHelpers.helpersByOwnerId[thread.id] || []" :waiting-thread-ids="waitingThreadIds" @select-thread="openThread" />
              </div>
            </section>

            <section v-if="listedUnreadThreads.length > 0" class="notification-section" v-bind="sectionMarker('unread')">
              <div class="notification-section-header">
                <span>Unread</span>
                <span class="notification-section-count">{{ listedUnreadThreads.length }}</span>
              </div>
              <NotificationRow
                v-for="thread in listedUnreadThreads"
                :key="`unread:${thread.id}`"
                tone="unread"
                :title="threadTitle(thread)"
                pill="Unread"
                @click="openThread(thread.id)"
              >
                <template #meta>
                  <span>Completed — not opened</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ formatRelative(thread.updatedAtIso) }}</span>
                  <kbd v-if="shortcutNumber(thread.id)" class="notification-shortcut">
                    ⌘{{ shortcutNumber(thread.id) }}
                  </kbd>
                </template>
              </NotificationRow>
            </section>
          </template>

          <section v-if="visibleRecentHistory.length > 0" class="notification-section" v-bind="sectionMarker(activityFilter === 'unread' ? 'unread' : 'recent')">
            <div class="notification-section-header">
              <span>{{ activityFilter === 'unread' ? 'Unread' : 'Recent activity' }}</span>
              <span v-if="activityFilter === 'unread'" class="notification-section-count">
                {{ unreadAttentionCount }}
              </span>
            </div>
            <div
              v-for="item in visibleRecentHistory"
              :key="item.id"
              class="notification-recent-row"
            >
              <NotificationRow
                class="notification-recent-main"
                :tone="isAttentionStatus(item.status) ? 'failed' : 'completed'"
                :title="item.title"
                :pill="item.isUnread ? 'Unread' : ''"
                :pill-tone="isAttentionStatus(item.status) ? 'attention' : 'unread'"
                :preview="item.body"
                :style="recentRowStyle(item)"
                @click="openRecentItem(item)"
                @touchstart="onRecentTouchStart(item, $event)"
                @touchmove="onRecentTouchMove(item, $event)"
                @touchend="onRecentTouchEnd(item)"
                @touchcancel="resetRecentSwipe"
              >
                <template #meta>
                  <span>{{ activityStatusLabel(item) }}</span>
                  <span aria-hidden="true">·</span>
                  <span>{{ formatRelative(item.completedAt) }}</span>
                  <kbd v-if="shortcutNumber(item.threadId)" class="notification-shortcut">
                    ⌘{{ shortcutNumber(item.threadId) }}
                  </kbd>
                </template>
              </NotificationRow>
              <button
                class="notification-more-button"
                type="button"
                :aria-label="`More actions for ${item.title}`"
                :aria-expanded="expandedActionItemId === item.id"
                title="More actions"
                @click.stop="toggleRecentActions(item)"
              >
                <MoreHorizontal />
              </button>
              <div
                v-if="expandedActionItemId === item.id"
                class="notification-row-actions"
                role="group"
                :aria-label="`Actions for ${item.title}`"
              >
                <button
                  type="button"
                  @click.stop="void setRecentActivityUnread(item, !item.isUnread)"
                >
                  <MailOpen v-if="item.isUnread" />
                  <Mail v-else />
                  {{ item.isUnread ? 'Mark read' : 'Mark unread' }}
                </button>
                <button
                  v-if="!item.projectBoard"
                  type="button"
                  @click.stop="setPinned(item.threadId, !pinnedThreadIdSet.has(item.threadId))"
                >
                  <PinOff v-if="pinnedThreadIdSet.has(item.threadId)" />
                  <Pin v-else />
                  {{ pinnedThreadIdSet.has(item.threadId) ? 'Unpin' : 'Pin' }}
                </button>
                <button
                  v-if="item.projectBoard"
                  type="button"
                  @click.stop="openActivityBoard(item.projectBoard)"
                >
                  <SquareKanban />
                  View board
                </button>
                <button
                  v-if="activityFilter === 'all' || item.source === 'history'"
                  class="is-destructive"
                  type="button"
                  @click.stop="void dismissRecentActivity(item)"
                >
                  <X />
                  Dismiss
                </button>
                <button
                  v-if="!item.projectBoard"
                  class="is-destructive notification-delete-action"
                  :class="{ 'is-confirming': pendingDelete?.itemId === item.id }"
                  type="button"
                  :disabled="pendingDelete?.itemId === item.id && pendingDelete.deleting"
                  @click.stop="void deleteRecentChat(item)"
                >
                  <Trash2 />
                  {{ deleteLabel(item) }}
                </button>
              </div>
            </div>
            <button
              v-if="activityFilter === 'all' && canToggleRecentLimit"
              class="notification-show-more"
              type="button"
              @click="toggleRecentLimit"
            >
              {{ recentLimit > DEFAULT_RECENT_LIMIT ? 'Show fewer' : `Show ${hiddenRecentCount.toString()} more` }}
            </button>
          </section>
        </div>

        <div v-else-if="historyBusy" class="notification-empty">
          <LoaderCircle class="notification-empty-icon is-spinning" />
          <p>Checking chat activity…</p>
        </div>

        <div v-else class="notification-empty">
          <CheckCircle2 class="notification-empty-icon" />
          <p class="notification-empty-title">
            {{ activityFilter === 'unread' ? 'No unread notifications' : "You're all caught up" }}
          </p>
          <p>
            {{ activityFilter === 'unread'
              ? 'Switch to All to see recent activity.'
              : 'Chat and project board activity will appear here.' }}
          </p>
        </div>

        <p v-if="historyError" class="notification-error" role="alert">{{ historyError }}</p>
      </div>

      <div v-else class="notification-settings" role="tabpanel">
        <InboxSettings />
      </div>
    </PopoverContent>
  </Popover>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  Bell,
  CheckCircle2,
  CircleAlert,
  Circle,
  LoaderCircle,
  Mail,
  MailOpen,
  MessageCircleQuestion,
  MoreHorizontal,
  Pin,
  PinOff,
  Settings2,
  SquareKanban,
  Trash2,
  X,
} from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import {
  dismissWebPushHistoryActivity,
  getWebPushHistory,
  markWebPushHistoryRead,
  markWebPushHistoryUnread,
  type WebPushHistory,
  type WebPushHistoryItem,
} from '../../api/webPush'
import { getThreadSummary, updateSharedThreadReadState } from '../../api/codexGateway'
import { subscribeInPageRpcNotifications } from '../../api/codexRpcClient'
import { useWebPushNotifications } from '../../composables/useWebPushNotifications'
import { useMobile } from '../../composables/useMobile'
import { useRelativeTimeClock } from '../../composables/useRelativeTimeClock'
import type { UiServerRequest, UiThread } from '../../types/codex'
import { isClaudeThreadId } from '../../utils/chatProvider'
import type { SetThreadPinnedIntent } from '../../utils/pinnedThreads'
import { formatCompactRelativeTime } from '../../utils/relativeTime'
import { openProjectBoardDeepLink, projectBoardNotificationDeepLink, type ProjectBoardNotification } from '../../utils/projectBoardNotifications'
import type { ProjectBoardActivity } from '../../utils/projectBoardActivity'
import type { ThreadSourceMap } from '../../utils/threadHelpers'
import {
  activityThreadTitle,
  boardQuestionShortcutKey,
  buildInbox,
  isAttentionStatus,
  isThreadInBackground,
  isThreadRunning,
  MAX_RECENT_ACTIVITY_ITEMS,
  readLiveStep,
  selectNotificationActivity,
  selectPinnedActivity,
  shortcutTargets,
  type InboxRow,
  type RecentActivityItem,
  type RunningActivityItem,
} from '../../utils/notificationActivity'
import { planPanelVoiceLanding, type ActivityFocus, type ActivityLanding } from '../../utils/voiceLanding'
import { IDLE_MIC_STATUS, type VoiceMicStatus } from '../../utils/voiceMic'
import type { VoiceCommandResponse } from '../../api/voice'
import NotificationRow from './NotificationRow.vue'
import VoiceCommandMic from './VoiceCommandMic.vue'
import VoiceNote from './VoiceNote.vue'
import ThreadHelpers from './ThreadHelpers.vue'
import InboxRowActions from './inbox/InboxRowActions.vue'
import InboxScreen from './inbox/InboxScreen.vue'
import InboxSettings, { refreshNotificationSettings } from './inbox/InboxSettings.vue'
import InboxTrigger from './inbox/InboxTrigger.vue'
import NeedsYouPill from './inbox/NeedsYouPill.vue'

type ManualThreadUnreadOverride = {
  unread: boolean
  activityAt: string
}

type ActivityFilter = 'all' | 'unread'

type PinnedRow = {
  threadId: string
  title: string
  activityAt: string
  tone: 'failed' | 'running' | 'background' | 'unread' | 'pinned'
  statusLabel: string
  pill: string
}

const DEFAULT_RECENT_LIMIT = 6
/** Earlier rows the phone inbox shows before "Show more"; it has the whole screen. */
const PHONE_EARLIER_LIMIT = 10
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
}>()

const emit = defineEmits<{
  (event: 'selectThread', threadId: string): void
  (event: 'refreshHelpers'): void
  (event: 'setThreadPinned', intent: SetThreadPinnedIntent): void
  (event: 'selectBoardQuestion', payload: { boardId: string; featureId: string; questionId: string }): void
  /** The in-app link of a voice command said into the panel's mic. */
  (event: 'openVoiceResult', url: string): void
}>()

const isOpen = ref(false)
/** Phones get a full-screen inbox instead of the popover. */
const { isMobile } = useMobile()
const route = useRoute()
const settingsOpen = ref(false)
/** The phone inbox row whose actions sheet is open. */
const actionRow = ref<InboxRow | null>(null)
const earlierExpanded = ref(false)
/** What each running reply is doing now, from live notifications. */
const liveSteps = ref<Record<string, string>>({})

// A chat opened another way (a push notification, a link) must not stay hidden behind the phone inbox.
// Links that open the inbox on purpose carry ?activity= and are left alone.
watch(() => route.fullPath, (next, previous) => {
  if (!isMobile.value || !isOpen.value || next === previous || route.query.activity !== undefined) return
  isOpen.value = false
})
const inboxScreenRef = ref<{ scrollContainer: HTMLElement | null } | null>(null)
const activeView = ref<'activity' | 'settings'>('activity')
const activityFilter = ref<ActivityFilter>('all')
const history = ref<WebPushHistoryItem[]>([])
const dismissedActivityByThreadId = ref<Record<string, string>>({})
const recentLimit = ref(DEFAULT_RECENT_LIMIT)
const swipingRecentItemId = ref('')
const swipeOffsetX = ref(0)
const expandedActionItemId = ref('')
/** The row whose Delete chat button waits for its confirming tap, or is deleting. */
const pendingDelete = ref<{ itemId: string; deleting: boolean } | null>(null)
watch(expandedActionItemId, () => {
  if (!pendingDelete.value?.deleting) pendingDelete.value = null
})
const manualUnreadByThreadId = ref<Record<string, ManualThreadUnreadOverride>>({})
/** Pinned chats outside the loaded sidebar pages, fetched when the popover opens. */
const fetchedPinnedThreadById = ref<Record<string, UiThread>>({})
const historyBusy = ref(false)
const historyError = ref('')
const markAllReadBusy = ref(false)
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let swipeStartX = 0
let swipeStartY = 0
let suppressRecentClickUntil = 0
let recentLongPressTimer: ReturnType<typeof setTimeout> | null = null
let recentLongPressTriggered = false
/** Set while the panel is open from a deep link (`?activity=`), such as a voice command. */
const landing = ref<ActivityLanding | null>(null)
const voiceMicRef = ref<{ retry: () => void } | null>(null)
const voiceMicStatus = ref<VoiceMicStatus>(IDLE_MIC_STATUS)
/** The section to scroll to once it has rows; the panel may still be loading. */
const pendingLandingFocus = ref<ActivityFocus | null>(null)
const highlightedSection = ref<ActivityFocus | ''>('')
const activityScrollRef = ref<HTMLElement | null>(null)
/** The scrolling list: the popover's on desktop, the inbox's on a phone. */
const listElement = computed(() => isMobile.value ? inboxScreenRef.value?.scrollContainer ?? null : activityScrollRef.value)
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
const hasWorkingHelpers = (threadId: string) => activity.value.hasWorkingHelpers(threadId)
/** A chat whose reply has finished while Claude background work runs on looks calmer than a live reply. */
const runningTone = (thread: UiThread): 'running' | 'background' =>
  isThreadInBackground(thread) && !hasWorkingHelpers(thread.id) ? 'background' : 'running'
const needsYouCount = computed(() => props.boardAttention.length + requestAttention.value.length)
const boardWorkActivity = computed(() => activity.value.boardWorkActivity)
const runningThreads = computed(() => activity.value.runningThreads)
const runningActivity = computed(() => activity.value.runningActivity)
const unreadThreads = computed(() => activity.value.unreadThreads)
const allRecentHistory = computed(() => activity.value.allRecentHistory)
const unreadActivity = computed(() => activity.value.unreadActivity)
const pinnedThreadIdSet = computed(() => new Set(props.pinnedThreadIds ?? []))
const pinnedThreads = computed(() => (props.pinnedThreadIds ?? []).flatMap((threadId) => {
  const thread = props.threads.find((candidate) => candidate.id === threadId) ?? fetchedPinnedThreadById.value[threadId]
  return thread ? [thread] : []
}))
const listedRunningThreads = computed(() => runningThreads.value.filter((thread) => !pinnedThreadIdSet.value.has(thread.id)))
const listedUnreadThreads = computed(() => unreadThreads.value.filter((thread) => !pinnedThreadIdSet.value.has(thread.id)))
const pinnedActivity = computed(() => selectPinnedActivity(activity.value, pinnedThreads.value, isThreadUnread))
const pinnedRows = computed<PinnedRow[]>(() => pinnedActivity.value.map(({ thread, kind, isUnread, activityAt, latest }) => {
  const row = { threadId: thread.id, title: threadTitle(thread), activityAt, pill: isUnread ? 'Unread' : '' }
  if (kind === 'waiting') return { ...row, tone: 'failed', statusLabel: 'Waiting for you', pill: 'Needs you' }
  if (kind === 'background') return { ...row, tone: 'background', statusLabel: 'Reply finished · background task running', pill: '' }
  if (kind === 'running') return { ...row, tone: 'running', statusLabel: 'In progress', pill: '' }
  if (kind === 'attention' && latest) return { ...row, tone: 'failed', statusLabel: activityStatusLabel({ status: latest.status, projectBoard: latest.projectBoard }) }
  return { ...row, tone: isUnread ? 'unread' : 'pinned', statusLabel: isUnread ? 'Completed — not opened' : 'Pinned' }
}))
const inboxSections = computed(() => buildInbox({
  activity: activity.value,
  filter: activityFilter.value,
  threads: props.threads,
  boardActivity: props.boardActivity,
  boardAttention: props.boardAttention,
  pinned: pinnedActivity.value,
  liveSteps: liveSteps.value,
  earlierLimit: earlierExpanded.value ? MAX_RECENT_ACTIVITY_ITEMS : PHONE_EARLIER_LIMIT,
}))
/** In a chat, the newest other chat waiting for an approval or an answer. */
const needsYouPill = computed(() => {
  if (!isMobile.value || isOpen.value || route.name !== 'thread') return null
  const waiting = requestAttention.value
    .filter((item) => item.threadId !== props.activeThreadId)
    .reduce<typeof requestAttention.value[number] | undefined>((newest, item) =>
      !newest || Date.parse(item.receivedAtIso) > Date.parse(newest.receivedAtIso) ? item : newest, undefined)
  if (!waiting) return null
  return { threadId: waiting.threadId, title: waiting.title, agent: isClaudeThreadId(waiting.threadId) ? 'Claude' as const : 'Codex' as const }
})
const recentHistory = computed(() => allRecentHistory.value.slice(0, recentLimit.value))
const visibleRecentHistory = computed(() =>
  activityFilter.value === 'unread' ? unreadActivity.value : recentHistory.value,
)
const shortcutThreadIds = computed(() => shortcutTargets({
  boardQuestionIds: props.boardAttention.map((item) => item.questionId),
  waitingThreadIds: requestAttention.value.map((item) => item.threadId),
  sections: activityFilter.value === 'unread'
    ? [unreadActivity.value.map((item) => item.threadId)]
    : [
      pinnedRows.value.map((row) => row.threadId),
      runningActivity.value.map((item) => item.id),
      unreadThreads.value.map((thread) => thread.id),
      recentHistory.value.map((item) => item.threadId),
    ],
}))
const hiddenRecentCount = computed(() =>
  Math.max(0, allRecentHistory.value.length - DEFAULT_RECENT_LIMIT),
)
const canToggleRecentLimit = computed(() =>
  activityFilter.value === 'all' && allRecentHistory.value.length > DEFAULT_RECENT_LIMIT,
)
const unreadAttentionCount = computed(() => unreadActivity.value.length)
const totalAttentionCount = computed(() => unreadAttentionCount.value + needsYouCount.value)
const hasUnreadActivity = computed(() => unreadActivity.value.length > 0)
const hasActivity = computed(() =>
  pinnedRows.value.length > 0 ||
  boardWorkActivity.value.length > 0 ||
  runningActivity.value.length > 0 ||
  unreadThreads.value.length > 0 ||
  recentHistory.value.length > 0,
)
const hasVisibleActivity = computed(() =>
  needsYouCount.value > 0 || (activityFilter.value === 'unread' ? hasUnreadActivity.value : hasActivity.value),
)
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
    needs_you: needsYouCount.value,
    running: runningActivity.value.length,
    unread: unreadAttentionCount.value,
    recent: allRecentHistory.value.length,
  }
  return liveCount[value.focus] === 0
})
const triggerLabel = computed(() => `Notifications: ${activitySummary.value}`)

const threadActivitySignature = computed(() =>
  props.threads
    .map((thread) => `${thread.id}:${isThreadRunning(thread) ? '1' : '0'}:${thread.unread ? '1' : '0'}`)
    .join('|'),
)

watch(isOpen, (open) => {
  settingsOpen.value = false
  actionRow.value = null
  if (!open) {
    clearLanding()
    return
  }
  emit('refreshHelpers')
  activeView.value = 'activity'
  activityFilter.value = 'all'
  recentLimit.value = DEFAULT_RECENT_LIMIT
  earlierExpanded.value = false
  resetRecentSwipe()
  expandedActionItemId.value = ''
  if (landing.value) applyLandingFocus(landing.value.focus)
  void refreshHistory()
  void fetchMissingPinnedThreads()
  void initializeWebPushNotifications(true)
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

// Keep the landing section at the top while the panel's data arrives (sections above it can
// appear later), until the user touches the list. Highlight it once, when it first shows.
watch(
  () => [
    pendingLandingFocus.value,
    listElement.value,
    activityFilter.value,
    needsYouCount.value,
    pinnedRows.value.length,
    boardWorkActivity.value.length,
    listedRunningThreads.value.length,
    listedUnreadThreads.value.length,
    visibleRecentHistory.value.length,
    isMobile.value ? inboxSections.value.map((section) => section.rows.length).join() : '',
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
  clearRecentLongPress()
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
  expandedActionItemId.value = ''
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

function setPinned(threadId: string, pinned: boolean): void {
  expandedActionItemId.value = ''
  emit('setThreadPinned', { threadId, pinned, beforeThreadId: pinned ? props.pinnedThreadIds?.[0] : undefined })
}

async function fetchMissingPinnedThreads(): Promise<void> {
  const missing = (props.pinnedThreadIds ?? []).filter((threadId) =>
    !props.threads.some((thread) => thread.id === threadId) && !fetchedPinnedThreadById.value[threadId])
  if (missing.length === 0) return
  const summaries = await Promise.all(missing.map((threadId) => getThreadSummary(threadId).catch(() => null)))
  const next = { ...fetchedPinnedThreadById.value }
  for (const summary of summaries) if (summary) next[summary.id] = summary
  fetchedPinnedThreadById.value = next
}

function openBoardQuestion(item: { boardId: string; featureId: string; questionId: string }): void {
  void markWebPushHistoryRead({ ids: [`project-board-question:${item.questionId}`] }).then(applyHistoryResult).catch(() => {})
  isOpen.value = false
  emit('selectBoardQuestion', item)
}

function openRunningItem(item: RunningActivityItem): void {
  if (item.threadId) openThread(item.threadId)
  else if (item.board) openActivityBoard(item.board)
}

function boardNameFor(boardId: string): string {
  return props.boardActivity?.find((item) => item.boardId === boardId)?.boardName || 'Project board'
}

function boardWorkStatusLabel(item: ProjectBoardActivity): string {
  if (item.status !== 'running' && hasWorkingHelpers(item.threadId)) return 'Helpers working'
  if (item.status === 'running' && item.runKind === 'follow_up') return 'Conversation'
  return ({ running: 'Working', paused: 'Paused', blocked: 'Blocked', review: 'Needs review', needs_input: 'Waiting for you', done: 'Complete', backlog: 'Not started' })[item.status]
}

function openActivityBoard(item: { boardId: string; featureId: string }): void {
  isOpen.value = false
  openProjectBoardDeepLink(projectBoardNotificationDeepLink({ boardId: item.boardId, featureId: item.featureId }))
}

function openRecentItem(item: RecentActivityItem): void {
  if (Date.now() < suppressRecentClickUntil) return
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

function activityStatusLabel(item: Pick<RecentActivityItem, 'status' | 'projectBoard'>): string {
  if (item.status === 'failed') return 'Needs attention'
  if (item.status === 'question') return 'Question'
  if (item.status === 'answered') return 'Answered'
  if (item.status === 'plan_ready') return 'Plan ready'
  if (item.status === 'batch_completed') return 'Selected features complete'
  if (item.status === 'resolved') return 'Resolved'
  if (item.status === 'native_request') return item.projectBoard?.requestKind === 'approval' ? 'Approval needed' : 'Answer needed'
  return item.projectBoard ? 'Feature complete' : 'Completed'
}

function boardItemForEvent(event: ProjectBoardNotification): ProjectBoardActivity | undefined {
  return props.boardActivity?.find((item) => item.boardId === event.boardId && item.featureId === event.featureId)
}

function shortcutNumber(threadId: string): number {
  const index = shortcutThreadIds.value.indexOf(threadId)
  return index >= 0 ? index + 1 : 0
}

function sectionMarker(section: ActivityFocus): Record<string, unknown> {
  return { 'data-activity-section': section, class: { 'is-landing-focus': highlightedSection.value === section } }
}

/** Opens the panel on a section, for links such as a voice command's notification. */
function openActivityCenter(next: ActivityLanding): void {
  landing.value = next
  if (isOpen.value) applyLandingFocus(next.focus)
  else isOpen.value = true
}

function applyLandingFocus(focus: ActivityFocus): void {
  activeView.value = 'activity'
  // The Unread filter is the panel's own view of exactly the unread chats.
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

/** A command said into the panel's mic: lists and "didn't catch that" stay here; the rest opens its page. */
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
  if (!isOpen.value) activeView.value = 'activity'
  isOpen.value = !isOpen.value
  return isOpen.value
}

function isActivityCenterOpen(): boolean {
  return isOpen.value
}

function selectActivityShortcut(index: number): boolean {
  if (!isOpen.value) return false
  const threadId = shortcutThreadIds.value[index]
  if (!threadId) return false
  const boardQuestion = props.boardAttention.find((item) => boardQuestionShortcutKey(item.questionId) === threadId)
  if (boardQuestion) {
    openBoardQuestion(boardQuestion)
    return true
  }
  const runningItem = runningActivity.value.find((candidate) => candidate.id === threadId)
  if (runningItem) {
    openRunningItem(runningItem)
    return true
  }
  const item = visibleRecentHistory.value.find((candidate) => candidate.threadId === threadId)
  if (item) openRecentItem(item)
  else openThread(threadId)
  return true
}

function openInboxRow(row: InboxRow): void {
  const { target } = row
  if (target.kind === 'board_question') openBoardQuestion(target.question)
  else if (target.kind === 'board_work') {
    if (target.work.threadId) openThread(target.work.threadId)
    else openActivityBoard(target.work)
  } else if (target.kind === 'recent') openRecentItem(target.item)
  else openThread(target.threadId)
}

/** Finished rows can be dismissed, as on desktop; under Unread only a notification can, not a chat row. */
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

function viewRowBoard(): void {
  const row = actionRow.value
  closeRowActions()
  if (row?.target.kind === 'board_work') openActivityBoard(row.target.work)
  else if (row?.item?.projectBoard) openActivityBoard(row.item.projectBoard)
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
  resetRecentSwipe()
  expandedActionItemId.value = ''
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
  expandedActionItemId.value = ''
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
}

function toggleRecentLimit(): void {
  recentLimit.value = recentLimit.value > DEFAULT_RECENT_LIMIT
    ? DEFAULT_RECENT_LIMIT
    : MAX_RECENT_ACTIVITY_ITEMS
}

function recentRowStyle(item: RecentActivityItem): Record<string, string> | undefined {
  if (swipingRecentItemId.value !== item.id) return undefined
  return {
    transform: `translateX(${swipeOffsetX.value.toString()}px)`,
    transition: 'none',
  }
}

function toggleRecentActions(item: RecentActivityItem): void {
  resetRecentSwipe()
  expandedActionItemId.value = expandedActionItemId.value === item.id ? '' : item.id
}

function onRecentTouchStart(item: RecentActivityItem, event: TouchEvent): void {
  const touch = event.touches[0]
  if (!touch) return
  clearRecentLongPress()
  recentLongPressTriggered = false
  swipingRecentItemId.value = item.id
  swipeOffsetX.value = 0
  swipeStartX = touch.clientX
  swipeStartY = touch.clientY
  recentLongPressTimer = setTimeout(() => {
    recentLongPressTimer = null
    recentLongPressTriggered = true
    suppressRecentClickUntil = Date.now() + 650
    swipingRecentItemId.value = ''
    swipeOffsetX.value = 0
    expandedActionItemId.value = item.id
  }, 550)
}

function onRecentTouchMove(item: RecentActivityItem, event: TouchEvent): void {
  if (swipingRecentItemId.value !== item.id) return
  const touch = event.touches[0]
  if (!touch) return
  const deltaX = touch.clientX - swipeStartX
  const deltaY = touch.clientY - swipeStartY
  if (Math.abs(deltaX) > 8 || Math.abs(deltaY) > 8) clearRecentLongPress()
  if (Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 8) {
    resetRecentSwipe()
    return
  }
  if (deltaX >= 0) {
    swipeOffsetX.value = 0
    return
  }
  if (Math.abs(deltaX) > 8) {
    suppressRecentClickUntil = Date.now() + 450
    if (event.cancelable) event.preventDefault()
  }
  swipeOffsetX.value = Math.max(-88, deltaX)
}

function onRecentTouchEnd(item: RecentActivityItem): void {
  clearRecentLongPress()
  if (recentLongPressTriggered) {
    recentLongPressTriggered = false
    resetRecentSwipe()
    return
  }
  if (swipingRecentItemId.value !== item.id) return
  if (swipeOffsetX.value <= -52) {
    void dismissRecentActivity(item)
    return
  }
  resetRecentSwipe()
}

function resetRecentSwipe(): void {
  clearRecentLongPress()
  swipingRecentItemId.value = ''
  swipeOffsetX.value = 0
}

function clearRecentLongPress(): void {
  if (!recentLongPressTimer) return
  clearTimeout(recentLongPressTimer)
  recentLongPressTimer = null
}

function isThreadUnread(thread: UiThread): boolean {
  const override = manualUnreadByThreadId.value[thread.id]
  if (override && override.activityAt === thread.updatedAtIso) return override.unread
  return thread.unread
}

function threadTitle(thread: UiThread): string {
  return activityThreadTitle(thread)
}

function formatRelative(value: string): string {
  const formatted = formatCompactRelativeTime(value, relativeTimeNow.value)
  return formatted === 'n/a' ? 'recently' : formatted
}

function compactCount(value: number): string {
  return value > 99 ? '99+' : value.toString()
}

</script>

<style scoped>
@reference "tailwindcss";

.notification-trigger {
  @apply relative inline-flex h-8 min-w-8 items-center justify-center rounded-full border px-1.5 transition;
  border-color: var(--border-soft);
  background: var(--surface-elevated);
  color: var(--text-secondary);
}

.notification-trigger[data-has-activity='true'] {
  @apply gap-1.5;
}

.notification-trigger:hover {
  border-color: var(--border-strong);
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-trigger-icon {
  @apply h-4.5 w-4.5;
}

.notification-trigger-statuses {
  @apply inline-flex items-center gap-1;
}

.notification-trigger-count {
  @apply inline-flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-full px-1 text-[10px] font-bold tabular-nums leading-none;
  color: #ffffff;
}

.notification-trigger-count svg {
  @apply h-2.5 w-2.5 shrink-0;
}

.notification-trigger-count.is-running {
  background: #3b82f6;
}

.notification-trigger-count.is-running svg {
  animation: notification-spin 900ms linear infinite;
}

.notification-trigger-count.is-unread {
  background: #22c55e;
  color: #052e16;
}

/* A chat waiting for an answer or approval, apart from chats that are merely unread. */
.notification-trigger-count.is-needs-you {
  background: #d97706;
}

.notification-trigger-count.is-unread svg {
  @apply h-2 w-2;
  fill: currentColor;
}

:global(.notification-popover) {
  width: min(30rem, calc(100vw - 1rem));
  max-height: min(42rem, calc(100dvh - 5rem));
  gap: 0;
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--border-soft);
  background: var(--surface-elevated);
  color: var(--text-primary);
}

.notification-header {
  @apply flex items-start justify-between gap-3 px-4 pb-3 pt-4;
}

.notification-mark-all {
  @apply inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.notification-mark-all:hover:not(:disabled) {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.notification-mark-all:disabled {
  cursor: wait;
  opacity: 0.65;
}

.notification-mark-all-icon {
  @apply h-3.5 w-3.5 shrink-0;
}

.notification-header > div:first-child {
  @apply min-w-0 flex-1;
}

.notification-voice {
  @apply mx-4 mb-2;
}

.notification-voice-mic {
  @apply -mt-1;
}

/* The summary wraps between its parts, never inside one. */
.notification-subtitle-part {
  white-space: nowrap;
}

.notification-mic-status {
  @apply mx-4 mb-2 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium leading-5;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.notification-mic-status.is-recording {
  border-color: color-mix(in srgb, #e5484d 45%, transparent);
  background: color-mix(in srgb, #e5484d 10%, var(--surface-elevated));
  color: var(--text-primary);
}

.notification-mic-status.is-error {
  border-color: color-mix(in srgb, #e5484d 45%, transparent);
  color: var(--text-primary);
}

.notification-mic-status-text {
  @apply min-w-0 flex-1;
  overflow-wrap: anywhere;
}

.notification-mic-status-icon {
  @apply h-3.5 w-3.5 shrink-0;
}

.notification-mic-status.is-error .notification-mic-status-icon {
  color: #e5484d;
}

.notification-mic-status-dot {
  @apply h-2 w-2 shrink-0 rounded-full;
  background: #e5484d;
  animation: notification-mic-blink 1200ms ease-in-out infinite;
}

.notification-mic-status-retry {
  @apply -my-1 inline-flex min-h-8 shrink-0 items-center rounded-md px-2 text-xs font-semibold;
  color: var(--accent);
}

.notification-mic-status-retry:hover {
  background: var(--surface-elevated);
}

@keyframes notification-mic-blink {
  50% { opacity: 0.35; }
}

@media (prefers-reduced-motion: reduce) {
  .notification-mic-status-dot {
    animation: none;
  }
}

.notification-title {
  @apply text-sm font-semibold;
  color: var(--text-primary);
}

.notification-subtitle {
  @apply mt-0.5 text-xs;
  color: var(--text-muted);
}

.notification-tabs {
  @apply mx-4 mb-2 grid grid-cols-2 rounded-lg p-1;
  background: var(--surface-muted);
}

.notification-tab {
  @apply inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition;
  color: var(--text-muted);
}

.notification-tab:hover {
  color: var(--text-primary);
}

.notification-tab.is-active {
  background: var(--surface-elevated);
  color: var(--text-primary);
  box-shadow: 0 1px 3px color-mix(in srgb, var(--text-primary) 12%, transparent);
}

.notification-activity-toolbar {
  @apply mx-4 mb-2;
}

.notification-filter {
  @apply grid grid-cols-2 rounded-lg p-1;
  background: var(--surface-muted);
}

.notification-filter-button {
  @apply inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition;
  color: var(--text-muted);
}

.notification-filter-button:hover {
  color: var(--text-primary);
}

.notification-filter-button.is-active {
  background: var(--surface-elevated);
  color: var(--text-primary);
  box-shadow: 0 1px 3px color-mix(in srgb, var(--text-primary) 12%, transparent);
}

.notification-filter-count {
  @apply inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] tabular-nums;
  background: color-mix(in srgb, #22c55e 14%, transparent);
  color: #16a34a;
}

.notification-tab-icon {
  @apply h-3.5 w-3.5;
}

.notification-activity,
.notification-settings {
  max-height: min(34rem, calc(100dvh - 13rem));
  overflow-y: auto;
  overscroll-behavior: contain;
}

.notification-sections {
  @apply pb-2;
}

.notification-section {
  @apply border-t py-2;
  border-color: var(--border-soft);
}

/* The section a deep link opened the panel on. Drawn over the rows, which paint their own backgrounds. */
.notification-section.is-landing-focus {
  position: relative;
}

.notification-section.is-landing-focus::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 30;
  pointer-events: none;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  box-shadow: inset 3px 0 0 var(--accent);
  animation: notification-landing-focus 2400ms ease-out forwards;
}

@keyframes notification-landing-focus {
  0%,
  45% {
    opacity: 1;
  }

  100% {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .notification-section.is-landing-focus::after {
    animation: none;
  }
}

.notification-section-header {
  @apply flex items-center gap-1.5 px-4 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide;
  color: var(--text-muted);
}

.notification-section-count {
  @apply inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px];
  background: var(--surface-muted);
  color: var(--text-secondary);
}

.notification-section-icon {
  @apply h-3.5 w-3.5;
}

.notification-board-work-row {
  @apply flex min-w-0 items-center pr-3;
}

.notification-row.notification-board-main {
  @apply min-w-0 flex-1 pr-2;
}

.notification-board-status {
  @apply font-medium;
  color: var(--text-secondary);
}

.notification-board-status[data-status='running'] {
  color: var(--accent-blue);
}

.notification-board-name {
  @apply mt-1 block truncate text-[11px];
  color: var(--text-muted);
}

.notification-board-label {
  @apply inline-flex min-w-0 items-center gap-1 truncate;
}

.notification-board-label svg {
  @apply h-3 w-3 shrink-0;
}

.notification-board-open {
  @apply inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition;
  color: var(--text-secondary);
}

.notification-board-open svg {
  @apply h-3.5 w-3.5;
}

.notification-board-open:hover {
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-board-open:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.notification-recent-row {
  @apply relative overflow-hidden;
  background: color-mix(in srgb, var(--destructive) 12%, var(--surface-muted));
}

.notification-row.notification-recent-main {
  @apply relative z-10 pr-12;
  background: var(--surface-elevated);
  touch-action: pan-y;
  transition: transform 160ms ease, background-color 180ms ease;
}

.notification-row.notification-recent-main:hover {
  background: var(--surface-muted);
}

.notification-more-button {
  @apply absolute right-2 top-2 z-20 inline-flex h-8 w-8 items-center justify-center rounded-full transition;
  color: var(--text-muted);
}

.notification-more-button:hover,
.notification-more-button[aria-expanded='true'] {
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-more-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.notification-more-button svg {
  @apply h-4 w-4;
}

.notification-row-actions {
  @apply relative z-20 flex flex-wrap items-center gap-1 border-t px-3 py-2;
  border-color: var(--border-soft);
  background: var(--surface-elevated);
}

.notification-row-actions button {
  @apply inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition;
  color: var(--text-secondary);
}

.notification-row-actions button:hover {
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-row-actions button.is-destructive {
  color: var(--destructive);
}

.notification-row-actions button.is-confirming {
  background: color-mix(in srgb, var(--destructive) 12%, transparent);
}

.notification-row-actions button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.notification-row-actions svg {
  @apply h-3.5 w-3.5;
}

.notification-show-more {
  @apply mx-4 mt-1 flex min-h-8 items-center rounded-md px-2 text-xs font-medium transition;
  color: var(--text-secondary);
}

.notification-show-more:hover {
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-shortcut {
  @apply hidden h-4 min-w-6 shrink-0 items-center justify-center rounded border px-1 text-[9px] font-medium leading-none;
  border-color: var(--border-soft);
  background: var(--surface-muted);
  color: var(--text-muted);
  font-family: inherit;
}

@media (min-width: 641px) {
  .notification-shortcut {
    @apply inline-flex;
  }
}

.notification-empty {
  @apply flex min-h-44 flex-col items-center justify-center px-6 py-8 text-center text-xs leading-5;
  color: var(--text-muted);
}

.notification-empty-icon {
  @apply mb-2 h-6 w-6;
  color: #22c55e;
}

.notification-empty-title {
  @apply text-sm font-medium;
  color: var(--text-primary);
}

.notification-settings {
  @apply border-t;
  border-color: var(--border-soft);
}

.notification-error {
  @apply mt-3 px-4 pb-3 text-xs leading-4;
  color: var(--destructive);
}

.is-spinning {
  animation: notification-spin 800ms linear infinite;
}

@keyframes notification-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
