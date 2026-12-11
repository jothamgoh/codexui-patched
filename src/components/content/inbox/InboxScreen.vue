<template>
  <DialogRoot :open="open" @update:open="open = $event">
    <DialogPortal>
      <DialogContent
        class="inbox-screen"
        v-bind="{ 'aria-describedby': undefined }"
        @open-auto-focus.prevent
      >
        <header class="inbox-header">
          <button class="inbox-round" type="button" aria-label="Close inbox" @click="open = false">
            <X />
          </button>
          <DialogTitle class="inbox-title">Inbox</DialogTitle>
          <button class="inbox-round" type="button" aria-label="Notification settings" @click="emit('openSettings')">
            <Settings />
          </button>
        </header>

        <div class="inbox-toolbar">
          <div class="inbox-tabs" role="group" aria-label="Activity filter">
            <button
              class="inbox-tab"
              :class="{ 'is-active': filter === 'all' }"
              type="button"
              :aria-pressed="filter === 'all'"
              @click="filter = 'all'"
            >
              <span class="inbox-tab-label">All</span>
            </button>
            <button
              class="inbox-tab"
              :class="{ 'is-active': filter === 'unread' }"
              type="button"
              :aria-pressed="filter === 'unread'"
              @click="filter = 'unread'"
            >
              <span class="inbox-tab-label">Unread<span v-if="unreadCount > 0" class="inbox-tab-count">{{ unreadCount > 99 ? '99+' : unreadCount }}</span></span>
            </button>
          </div>
          <button
            v-if="canReadAll"
            class="inbox-read-all"
            type="button"
            aria-label="Mark all as read"
            :disabled="readAllBusy"
            :aria-busy="readAllBusy"
            @click="emit('readAll')"
          >
            <LoaderCircle v-if="readAllBusy" class="is-spinning" />
            <CheckCheck v-else />
            <span>{{ readAllBusy ? 'Marking…' : 'Read all' }}</span>
          </button>
        </div>

        <VoiceNote
          v-if="landingVoice"
          class="inbox-voice-note"
          :lead="landingVoice.lead"
          :heard="landingVoice.heard"
          :note="showLandingNote ? landingVoice.note : ''"
          :mic="false"
        />

        <div
          ref="scrollContainer"
          class="inbox-list"
          @touchstart.passive="emit('interact')"
          @wheel.passive="emit('interact')"
          @pointerdown="emit('interact')"
        >
          <p v-if="helpersLoading" class="inbox-status" role="status">Loading helper activity…</p>
          <p v-else-if="helpersError" class="inbox-status" role="status">
            <span>{{ helpersError }}</span>
            <button type="button" class="inbox-status-action" @click="emit('refreshHelpers')">Retry</button>
          </p>
          <p v-if="historyError" class="inbox-status is-error" role="alert">{{ historyError }}</p>

          <template v-if="hasRows">
            <section
              v-for="section in shownSections"
              :key="section.id"
              class="inbox-section"
              :class="{ 'is-landing-focus': highlightedSection !== '' && highlightedSection === LANDING_MARKERS[section.id] }"
              :data-activity-section="LANDING_MARKERS[section.id]"
              :aria-label="SECTION_TITLES[section.id]"
            >
              <h2 class="inbox-section-title">
                {{ SECTION_TITLES[section.id] }}<span class="inbox-section-count"> · {{ section.total }}</span>
              </h2>
              <InboxRow
                v-for="row in section.rows"
                :key="row.key"
                :state="row.state"
                :state-label="row.stateLabel"
                :title="row.title"
                :update="row.update"
                :context="row.context"
                :time="relativeTime(row.at)"
                :unread="row.unread"
                :label="rowLabel(row)"
                :has-actions="Boolean(row.item) || row.target.kind === 'board_work'"
                :swipeable="canDismiss(row)"
                @open="emit('openRow', row)"
                @actions="emit('rowActions', row)"
                @dismiss="emit('dismissRow', row)"
              >
                <ThreadHelpers
                  v-if="(section.id === 'needs_you' || section.id === 'working') && helpersByOwnerId[row.ownerThreadId]?.length"
                  class="inbox-row-helpers"
                  :helpers="helpersByOwnerId[row.ownerThreadId] ?? []"
                  :waiting-thread-ids="waitingThreadIds"
                  @select-thread="emit('selectThread', $event)"
                />
              </InboxRow>
              <button
                v-if="section.id === 'earlier' && (section.total > section.rows.length || earlierExpanded)"
                class="inbox-more"
                type="button"
                @click="emit('toggleEarlier')"
              >
                {{ section.total > section.rows.length ? `Show ${(section.total - section.rows.length).toString()} more` : 'Show fewer' }}
              </button>
            </section>
          </template>

          <div v-else-if="historyBusy" class="inbox-empty" role="status">
            <LoaderCircle class="inbox-empty-spinner is-spinning" />
            <p class="inbox-empty-text">Checking chat activity…</p>
          </div>

          <div v-else class="inbox-empty">
            <p class="inbox-empty-title">{{ filter === 'unread' ? 'Nothing unread' : "You're all caught up" }}</p>
            <p class="inbox-empty-text">
              {{ filter === 'unread' ? 'Switch to All to see recent activity.' : 'Chat and project board activity will appear here.' }}
            </p>
          </div>
        </div>

        <div class="inbox-voice">
          <div
            v-if="micStatus.phase !== 'idle'"
            class="inbox-mic-status"
            :class="`is-${micStatus.phase}`"
            role="status"
            aria-label="Voice mic"
          >
            <LoaderCircle v-if="micStatus.phase === 'working' || micStatus.phase === 'starting'" class="inbox-mic-status-icon is-spinning" aria-hidden="true" />
            <CircleAlert v-else-if="micStatus.phase === 'error'" class="inbox-mic-status-icon" aria-hidden="true" />
            <span v-else class="inbox-mic-status-dot" aria-hidden="true" />
            <span class="inbox-mic-status-text">{{ micStatus.text }}</span>
            <button v-if="micStatus.canRetry" class="inbox-mic-status-retry" type="button" @click="micRef?.retry()">Retry</button>
          </div>
          <VoiceCommandMic
            ref="micRef"
            v-model:status="micStatus"
            class="inbox-mic"
            @result="emit('voiceResult', $event)"
          />
        </div>

        <slot />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { DialogContent, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { CheckCheck, CircleAlert, LoaderCircle, Settings, X } from '@lucide/vue'
import type { VoiceCommandResponse } from '../../../api/voice'
import { useRelativeTimeClock } from '../../../composables/useRelativeTimeClock'
import type { UiThread } from '../../../types/codex'
import type { InboxRow as InboxRowData, InboxSection, InboxSectionId } from '../../../utils/notificationActivity'
import { formatCompactRelativeTime } from '../../../utils/relativeTime'
import type { ActivityFocus, VoiceActivityNote } from '../../../utils/voiceLanding'
import { IDLE_MIC_STATUS, type VoiceMicStatus } from '../../../utils/voiceMic'
import ThreadHelpers from '../ThreadHelpers.vue'
import VoiceCommandMic from '../VoiceCommandMic.vue'
import VoiceNote from '../VoiceNote.vue'
import InboxRow from './InboxRow.vue'

/**
 * The phone notification panel: a full-screen inbox in Claude Duet's style. The panel
 * owns the data and the actions; this screen lays them out and reports taps.
 */
const props = defineProps<{
  sections: InboxSection[]
  /** The Unread tab's number: unread chats plus the ones that need you. */
  unreadCount: number
  canReadAll: boolean
  readAllBusy: boolean
  earlierExpanded: boolean
  helpersByOwnerId: Record<string, UiThread[]>
  waitingThreadIds: Set<string>
  helpersLoading?: boolean
  helpersError?: string
  historyBusy: boolean
  historyError: string
  landingVoice: VoiceActivityNote | null
  showLandingNote: boolean
  /** The section a deep link opened the inbox on, highlighted once. */
  highlightedSection: ActivityFocus | ''
  /** Whether a swipe to the left may dismiss this row. */
  canDismiss: (row: InboxRowData) => boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const filter = defineModel<'all' | 'unread'>('filter', { required: true })

const emit = defineEmits<{
  (event: 'openRow', row: InboxRowData): void
  (event: 'rowActions', row: InboxRowData): void
  (event: 'dismissRow', row: InboxRowData): void
  (event: 'readAll'): void
  (event: 'openSettings'): void
  (event: 'toggleEarlier'): void
  (event: 'refreshHelpers'): void
  (event: 'selectThread', threadId: string): void
  (event: 'voiceResult', response: VoiceCommandResponse): void
  /** The user touched the list, so a landing should stop scrolling it. */
  (event: 'interact'): void
}>()

const SECTION_TITLES: Record<InboxSectionId, string> = {
  needs_you: 'Needs you',
  working: 'Working',
  ready: 'Ready for review',
  pinned: 'Pinned',
  earlier: 'Earlier',
}

/** The `?activity=` sections a voice command or link can open the inbox on. */
const LANDING_MARKERS: Record<InboxSectionId, ActivityFocus | undefined> = {
  needs_you: 'needs_you',
  working: 'running',
  ready: 'unread',
  pinned: undefined,
  earlier: 'recent',
}

const now = useRelativeTimeClock()
const scrollContainer = ref<HTMLElement | null>(null)
const micRef = ref<{ retry: () => void } | null>(null)
const micStatus = ref<VoiceMicStatus>(IDLE_MIC_STATUS)

const shownSections = computed(() => props.sections.filter((section) => section.rows.length > 0))
const hasRows = computed(() => shownSections.value.length > 0)

function relativeTime(value: string): string {
  const formatted = formatCompactRelativeTime(value, now.value)
  return formatted === 'n/a' ? '' : formatted
}

/** Board rows open a Lead chat or a board, which their text alone does not say. */
function rowLabel(row: InboxRowData): string {
  if (row.target.kind !== 'board_work') return ''
  return `${row.target.work.threadId ? 'Open Lead chat' : 'Open feature'} for ${row.title}`
}

defineExpose({ scrollContainer })
</script>

<style scoped>
.inbox-screen {
  position: fixed;
  inset: 0;
  z-index: 55;
  display: flex;
  flex-direction: column;
  padding-top: env(safe-area-inset-top, 0px);
  background: var(--content-bg);
  color: var(--text-primary);
  outline: none;
}

/* It slides in; it closes at once, so the chat a row opens is there to use straight away. */
.inbox-screen[data-state='open'] {
  animation: inbox-screen-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes inbox-screen-in {
  from {
    opacity: 0;
    transform: translateY(14px);
  }
}

.inbox-header {
  position: relative;
  display: flex;
  flex: none;
  height: 64px;
  align-items: center;
  justify-content: space-between;
  padding: 0 16px;
}

.inbox-title {
  position: absolute;
  left: 50%;
  margin: 0;
  transform: translateX(-50%);
  font-size: 17px;
  font-weight: 600;
  line-height: 22px;
}

.inbox-round {
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
}

.inbox-round:active {
  background: var(--surface-hover);
}

.inbox-round:focus-visible,
.inbox-tab:focus-visible,
.inbox-read-all:focus-visible,
.inbox-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.inbox-round svg {
  width: 20px;
  height: 20px;
}

.inbox-toolbar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
  padding: 2px 16px 6px 16px;
}

.inbox-tabs {
  display: flex;
  align-items: center;
  gap: 18px;
}

.inbox-tab {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  padding: 0 2px;
  color: var(--text-tertiary);
  font-size: 22px;
  font-weight: 400;
  line-height: 28px;
  letter-spacing: -0.01em;
  -webkit-tap-highlight-color: transparent;
}

.inbox-tab.is-active {
  color: var(--text-primary);
  font-weight: 600;
}

.inbox-tab-label {
  position: relative;
  z-index: 0;
}

/* Duet marks the open tab with a soft bar behind the lower half of its word. */
.inbox-tab.is-active .inbox-tab-label::after {
  content: '';
  position: absolute;
  z-index: -1;
  right: -6px;
  bottom: 3px;
  left: -6px;
  height: 10px;
  border-radius: 6px;
  background: var(--surface-active);
}

.inbox-tab-count {
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}

.inbox-read-all {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 0 4px;
  color: var(--text-secondary);
  font-size: 15px;
  -webkit-tap-highlight-color: transparent;
}

.inbox-read-all:disabled {
  opacity: 0.6;
}

.inbox-read-all svg {
  width: 18px;
  height: 18px;
}

.inbox-voice-note {
  flex: none;
  margin: 4px 16px 8px;
}

.inbox-list {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 96px);
  -webkit-overflow-scrolling: touch;
}

.inbox-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 6px 16px;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.inbox-status.is-error {
  color: var(--status-danger);
}

.inbox-status-action {
  min-height: 44px;
  padding: 0 4px;
  color: var(--text-primary);
  text-decoration: underline;
}

.inbox-section {
  position: relative;
  padding-bottom: 6px;
}

.inbox-section-title {
  margin: 0;
  padding: 18px 16px 4px;
  color: var(--text-tertiary);
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
}

.inbox-section:first-of-type .inbox-section-title {
  padding-top: 8px;
}

.inbox-section-count {
  font-weight: 400;
}

/* The section a deep link opened the inbox on, tinted once over its rows. */
.inbox-section.is-landing-focus::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 30;
  pointer-events: none;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  box-shadow: inset 3px 0 0 var(--accent);
  animation: inbox-landing-focus 2400ms ease-out forwards;
}

@keyframes inbox-landing-focus {
  0%,
  45% {
    opacity: 1;
  }

  100% {
    opacity: 0;
  }
}

.inbox-row-helpers {
  margin: -4px 16px 6px 50px;
}

.inbox-more {
  display: flex;
  min-height: 44px;
  align-items: center;
  padding: 0 16px 0 50px;
  color: var(--text-tertiary);
  font-size: 15px;
  -webkit-tap-highlight-color: transparent;
}

.inbox-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18vh 32px 32px;
  text-align: center;
}

.inbox-empty-title {
  margin: 0;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 28px;
  line-height: 1.2;
}

.inbox-empty-text {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 1.45;
}

.inbox-empty-spinner {
  width: 22px;
  height: 22px;
  color: var(--text-tertiary);
}

.inbox-voice {
  position: absolute;
  right: 16px;
  bottom: calc(env(safe-area-inset-bottom, 0px) + 16px);
  left: 16px;
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  gap: 10px;
  pointer-events: none;
}

.inbox-voice > * {
  pointer-events: auto;
}

.inbox-mic-status {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  padding: 8px 8px 8px 16px;
  border-radius: 26px;
  background: var(--float-bg);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 20px;
}

.inbox-mic-status-text {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}

.inbox-mic-status.is-error .inbox-mic-status-icon {
  color: var(--status-danger);
}

.inbox-mic-status-icon {
  width: 16px;
  height: 16px;
  flex: none;
}

.inbox-mic-status-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: var(--radius-pill);
  background: #e5484d;
  animation: inbox-mic-blink 1200ms ease-in-out infinite;
}

.inbox-mic-status-retry {
  min-height: 44px;
  flex: none;
  padding: 0 10px;
  color: var(--text-primary);
  font-weight: 600;
}

@keyframes inbox-mic-blink {
  50% {
    opacity: 0.35;
  }
}

/* Duet's voice button: a solid circle, white on dark and near-black on light. */
.inbox-mic.voice-command-mic {
  width: 52px;
  height: 52px;
  box-shadow: var(--shadow-float);
}

.inbox-mic.voice-command-mic:not(.is-recording):not(.is-error) {
  border-color: transparent;
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.inbox-mic.voice-command-mic :deep(svg) {
  width: 22px;
  height: 22px;
}

.is-spinning {
  animation: inbox-spin 800ms linear infinite;
}

@keyframes inbox-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .inbox-screen[data-state='open'],
  .inbox-section.is-landing-focus::after,
  .inbox-mic-status-dot {
    animation: none;
  }
}
</style>
