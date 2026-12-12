<template>
  <DialogRoot :open="open" @update:open="open = $event">
    <DialogPortal>
      <DialogContent
        class="inbox-screen"
        v-bind="{ 'aria-describedby': undefined }"
        @open-auto-focus.prevent
      >
        <header class="inbox-header">
          <button class="inbox-round inbox-close" type="button" aria-label="Close inbox" title="Close (⌘J)" @click="open = false">
            <X />
          </button>
          <DialogTitle class="inbox-title">Inbox</DialogTitle>
          <div class="inbox-header-pill">
            <VoiceCommandMic
              ref="micRef"
              v-model:status="micStatus"
              class="inbox-mic"
              size="compact"
              @result="emit('voiceResult', $event)"
            />
            <button class="inbox-pill-button" type="button" aria-label="Notification settings" title="Notification settings" @click="emit('openSettings')">
              <Settings />
            </button>
          </div>
        </header>

        <div class="inbox-toolbar">
          <form v-if="searching" class="inbox-search" role="search" @submit.prevent>
            <label class="inbox-search-field">
              <Search aria-hidden="true" />
              <input
                ref="searchInput"
                v-model="query"
                type="search"
                enterkeyhint="search"
                autocomplete="off"
                placeholder="Search inbox"
                aria-label="Search inbox"
                @keydown.esc.stop.prevent="endSearch"
              >
            </label>
            <button class="inbox-search-cancel" type="button" @click="endSearch">Cancel</button>
          </form>
          <template v-else>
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
            <button class="inbox-search-open" :class="{ 'is-alone': !canReadAll }" type="button" aria-label="Search inbox" title="Search" @click="startSearch">
              <Search />
            </button>
          </template>
        </div>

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

        <VoiceNote
          v-if="landingVoice"
          class="inbox-voice-note"
          :lead="landingVoice.lead"
          :heard="landingVoice.heard"
          :note="showLandingNote ? landingVoice.note : ''"
          :mic="false"
        />

        <AddTodoField v-if="!searching && !isMobile" class="inbox-add is-top" placement="top" :now="now" @added="emit('todoAdded')" @start="emit('startNewTodo', $event)" />

        <div
          ref="scrollContainer"
          class="inbox-list"
          :class="{ 'is-searching': searching }"
          @touchstart.passive="emit('interact')"
          @wheel.passive="emit('interact')"
          @pointerdown="emit('interact')"
        >
          <div v-if="!searching && healthProblems.length > 0" class="inbox-health-list">
            <InboxHealthCard v-for="problem in healthProblems" :key="problem.provider" :problem="problem" @open="emit('openAccounts')" />
          </div>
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
              <div class="inbox-section-head">
                <h2 v-if="section.id !== 'done'" class="inbox-section-title">
                  {{ SECTION_TITLES[section.id] }}<span class="inbox-section-count"> · {{ section.total }}</span>
                </h2>
                <h2 v-else class="inbox-section-title">
                  <button class="inbox-section-toggle" type="button" :aria-expanded="doneOpen" @click="emit('toggleDoneGroup')">
                    {{ SECTION_TITLES[section.id] }}<span class="inbox-section-count"> · {{ section.total }}</span>
                    <ChevronDown v-if="doneOpen" aria-hidden="true" />
                    <ChevronRight v-else aria-hidden="true" />
                  </button>
                </h2>
                <button
                  v-if="section.id === 'ready' && doneableCount(section) > 1"
                  class="inbox-section-action"
                  type="button"
                  :aria-label="`Mark all done: ${doneableCount(section).toString()} chats in Ready for review`"
                  @click="emit('markAllDone', section.rows)"
                >
                  Mark all done
                </button>
              </div>
              <template v-if="section.id !== 'done' || doneOpen">
                <template v-for="row in section.rows" :key="row.key">
                  <TodoRow
                    v-if="row.todo"
                    :row="row"
                    :todo="row.todo"
                    :time="relativeTime(row.at)"
                    :arriving="arrivedTodoIds.includes(row.todo.item.id)"
                    :saving="isSavingTodo(row.todo.item.id)"
                    :shortcut="shortcutFor(row)"
                    @open="emit('openRow', row)"
                    @details="emit('todoDetails', row)"
                    @toggle="emit('toggleTodo', row)"
                    @start="emit('startTodo', row)"
                    @delete="emit('deleteTodo', row)"
                  />
                  <InboxRow
                    v-else
                    :state="row.state"
                    :state-label="row.stateLabel"
                    :title="row.title"
                    :update="row.update"
                    :context="row.context"
                    :time="relativeTime(row.at)"
                    :unread="row.unread"
                    :label="rowLabel(row)"
                    :has-actions="Boolean(row.item) || row.target.kind === 'board_work'"
                    :can-dismiss="canDismiss(row)"
                    :done-action="row.doneAction"
                    :board-action="hasBoard(row)"
                    :shortcut="shortcutFor(row)"
                    :expandable="answerFor(row)?.answer.kind === 'approval'"
                    :expanded="expandedKey === row.key"
                    @open="openRow(row)"
                    @actions="emit('rowActions', row)"
                    @dismiss="emit('dismissRow', row)"
                    @toggle-done="emit('toggleDone', row)"
                    @view-board="emit('viewBoard', row)"
                  >
                    <InboxCardOptions
                      v-if="row.card && row.card.item.status === 'open' && row.card.options.length > 0"
                      :title="row.title"
                      :options="row.card.options"
                      @choose="emit('chooseOption', row, $event)"
                    />
                    <InboxCardThumb
                      v-else-if="row.card?.thumbnail"
                      :src="row.card.thumbnail.src"
                      :label="row.card.thumbnail.label"
                      :title="row.title"
                      @open="emit('openRow', row)"
                    />
                    <InboxAnswer
                      v-if="section.id === 'needs_you' && answerFor(row) && (answerFor(row)!.answer.kind === 'choice' || expandedKey === row.key)"
                      :answer="answerFor(row)!.answer"
                      :sending="answerFor(row)!.sending"
                      :error="answerFor(row)!.error"
                      @respond="emit('respond', $event)"
                      @open-chat="emit('openRow', row)"
                    />
                    <ThreadHelpers
                      v-if="(section.id === 'needs_you' || section.id === 'working') && helpersByOwnerId[row.ownerThreadId]?.length"
                      class="inbox-row-helpers"
                      :helpers="helpersByOwnerId[row.ownerThreadId] ?? []"
                      :waiting-thread-ids="waitingThreadIds"
                      @select-thread="emit('selectThread', $event)"
                    />
                  </InboxRow>
                </template>
              </template>
              <button
                v-if="section.id === 'earlier' && !searching && (section.total > section.rows.length || earlierExpanded)"
                class="inbox-more"
                type="button"
                @click="emit('toggleEarlier')"
              >
                {{ section.total > section.rows.length ? `Show ${(section.total - section.rows.length).toString()} more` : 'Show fewer' }}
              </button>
            </section>
          </template>

          <div v-else-if="searching" class="inbox-empty">
            <p class="inbox-empty-title">No matches</p>
            <p class="inbox-empty-text">Nothing in the inbox mentions “{{ query.trim() }}”.</p>
          </div>

          <div v-else-if="historyBusy" class="inbox-empty" role="status">
            <LoaderCircle class="inbox-empty-spinner is-spinning" />
            <p class="inbox-empty-text">Checking chat activity…</p>
          </div>

          <div v-else class="inbox-empty">
            <p class="inbox-empty-title">{{ filter === 'unread' ? 'Nothing unread' : "You're all caught up" }}</p>
            <p class="inbox-empty-text">
              {{ filter === 'unread' ? 'Switch to All to see recent activity.' : 'Chat and project board activity will appear here, with your to-dos.' }}
            </p>
          </div>
        </div>

        <div class="inbox-bottom" :class="{ 'has-add': showBottomAdd }">
          <InboxUndoToast class="inbox-bottom-undo" :offer="undoOffer" @undo="emit('undo')" @expire="emit('expireUndo')" />
          <div v-if="showBottomAdd" class="inbox-bottom-add">
            <AddTodoField class="inbox-add is-bottom" placement="bottom" :now="now" @added="emit('todoAdded')" @start="emit('startNewTodo', $event)" />
          </div>
        </div>

        <slot />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { DialogContent, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { CheckCheck, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, Search, Settings, X } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import type { VoiceCommandResponse } from '../../../api/voice'
import { useMobile } from '../../../composables/useMobile'
import type { UiServerRequestReply, UiThread } from '../../../types/codex'
import type { InboxAnswer as InboxAnswerData } from '../../../utils/inboxAnswers'
import type { InboxRow as InboxRowData, InboxSection, InboxSectionId } from '../../../utils/notificationActivity'
import type { ProviderHealthProblem } from '../../../utils/providerHealth'
import { formatCompactRelativeTime } from '../../../utils/relativeTime'
import type { ActivityFocus, VoiceActivityNote } from '../../../utils/voiceLanding'
import { IDLE_MIC_STATUS, type VoiceMicStatus } from '../../../utils/voiceMic'
import ThreadHelpers from '../ThreadHelpers.vue'
import VoiceCommandMic from '../VoiceCommandMic.vue'
import VoiceNote from '../VoiceNote.vue'
import AddTodoField from '../tasks/AddTodoField.vue'
import TodoRow from '../tasks/TodoRow.vue'
import InboxAnswer from './InboxAnswer.vue'
import InboxCardOptions from './InboxCardOptions.vue'
import InboxCardThumb from './InboxCardThumb.vue'
import InboxHealthCard from './InboxHealthCard.vue'
import InboxRow from './InboxRow.vue'
import InboxUndoToast from './InboxUndoToast.vue'

export type InboxRowAnswer = { answer: InboxAnswerData; sending: boolean; error: string }

/**
 * The inbox in Claude Duet's style: full screen on a phone, a panel on the right on a wider
 * screen. The panel component owns the data and the actions; this screen lays them out and
 * reports taps.
 */
const props = defineProps<{
  sections: InboxSection[]
  /** The Unread tab's number: unread chats plus the ones that need you. */
  unreadCount: number
  canReadAll: boolean
  readAllBusy: boolean
  earlierExpanded: boolean
  /** Whether the Done group shows its rows; a search always does. */
  doneExpanded: boolean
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
  /** The row's ⌘ number, or 0. */
  shortcutFor: (row: InboxRowData) => number
  /** What a Needs-you row can answer in place, by row key. */
  answers: Record<string, InboxRowAnswer>
  /** The approval row whose answer is open. */
  expandedKey: string
  arrivedTodoIds: string[]
  isSavingTodo: (id: string) => boolean
  /** The time now, in ms. */
  now: number
  /** What the last change did (a decision answered from its row, many rows marked done), while it can still be undone. */
  undoOffer: { id: number | string; message: string } | null
  /** What stops Codex or Claude from running chats; empty when all is well. */
  healthProblems: ProviderHealthProblem[]
}>()

const open = defineModel<boolean>('open', { required: true })
const filter = defineModel<'all' | 'unread'>('filter', { required: true })
/** The search text; the search field shows while it is not null. */
const search = defineModel<string | null>('search', { required: true })

const emit = defineEmits<{
  (event: 'openRow', row: InboxRowData): void
  (event: 'rowActions', row: InboxRowData): void
  (event: 'dismissRow', row: InboxRowData): void
  (event: 'toggleDone', row: InboxRowData): void
  (event: 'viewBoard', row: InboxRowData): void
  (event: 'toggleAnswer', row: InboxRowData): void
  (event: 'respond', reply: UiServerRequestReply): void
  /** A decision card's option, tapped under its row. */
  (event: 'chooseOption', row: InboxRowData, option: string): void
  (event: 'toggleTodo', row: InboxRowData): void
  (event: 'startTodo', row: InboxRowData): void
  (event: 'deleteTodo', row: InboxRowData): void
  (event: 'todoDetails', row: InboxRowData): void
  (event: 'todoAdded'): void
  /** "Start now" on a to-do just added. */
  (event: 'startNewTodo', todo: TodoItem): void
  (event: 'readAll'): void
  /** "Mark all done" on Ready for review: the rows it shows, under any search or filter. */
  (event: 'markAllDone', rows: InboxRowData[]): void
  (event: 'undo'): void
  (event: 'expireUndo'): void
  /** A health card: the Accounts card in the sidebar. */
  (event: 'openAccounts'): void
  (event: 'openSettings'): void
  (event: 'toggleEarlier'): void
  (event: 'toggleDoneGroup'): void
  (event: 'refreshHelpers'): void
  (event: 'selectThread', threadId: string): void
  (event: 'voiceResult', response: VoiceCommandResponse): void
  /** The user touched the list, so a landing should stop scrolling it. */
  (event: 'interact'): void
}>()

const SECTION_TITLES: Record<InboxSectionId, string> = {
  todo: 'To do',
  needs_you: 'Needs you',
  working: 'Working',
  ready: 'Ready for review',
  pinned: 'Pinned',
  earlier: 'Earlier',
  done: 'Done',
}

/** The `?activity=` sections a voice command or link can open the inbox on. */
const LANDING_MARKERS: Record<InboxSectionId, ActivityFocus | undefined> = {
  todo: 'todos',
  needs_you: 'needs_you',
  working: 'running',
  ready: 'unread',
  pinned: undefined,
  earlier: 'recent',
  done: undefined,
}

/** The add field sits at the bottom of a phone, within thumb reach, and at the top of a panel. */
const { isMobile } = useMobile()
const scrollContainer = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const micRef = ref<{ retry: () => void } | null>(null)
const micStatus = ref<VoiceMicStatus>(IDLE_MIC_STATUS)

const searching = computed(() => search.value !== null)
const query = computed({
  get: () => search.value ?? '',
  set: (value: string) => { search.value = value },
})
const doneOpen = computed(() => props.doneExpanded || (searching.value && query.value.trim() !== ''))
const shownSections = computed(() => props.sections.filter((section) => section.rows.length > 0))
const hasRows = computed(() => shownSections.value.length > 0)
const showBottomAdd = computed(() => !searching.value && isMobile.value)

/** The group's rows that can be marked done; a project board's notification cannot. */
function doneableCount(section: InboxSection): number {
  return section.rows.filter((row) => row.doneAction === 'mark_done').length
}

watch(open, (value) => {
  if (!value) search.value = null
})

function startSearch(): void {
  search.value = ''
  void nextTick(() => searchInput.value?.focus())
}

function endSearch(): void {
  search.value = null
}

function relativeTime(value: string): string {
  const formatted = formatCompactRelativeTime(value, props.now)
  return formatted === 'n/a' ? '' : formatted
}

function answerFor(row: InboxRowData): InboxRowAnswer | undefined {
  return props.answers[row.key]
}

/** An approval opens under its row; any other row opens its chat. */
function openRow(row: InboxRowData): void {
  if (answerFor(row)?.answer.kind === 'approval') emit('toggleAnswer', row)
  else emit('openRow', row)
}

function hasBoard(row: InboxRowData): boolean {
  return row.target.kind === 'board_work' || Boolean(row.item?.projectBoard)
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
  --inbox-bg: var(--content-bg);
  position: fixed;
  inset: 0;
  z-index: 55;
  display: flex;
  flex-direction: column;
  padding-top: env(safe-area-inset-top, 0px);
  background: var(--inbox-bg);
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

.inbox-round,
.inbox-header-pill {
  display: inline-flex;
  height: 44px;
  align-items: center;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
}

.inbox-round {
  width: 44px;
  justify-content: center;
  -webkit-tap-highlight-color: transparent;
}

.inbox-round:active,
.inbox-pill-button:active {
  background: var(--surface-hover);
}

.inbox-round svg,
.inbox-pill-button svg {
  width: 20px;
  height: 20px;
}

/* Duet's two-button pill: the voice mic and the settings gear, each a full 44 px target. */
.inbox-pill-button,
.inbox-mic.voice-command-mic {
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
}

.inbox-mic.voice-command-mic :deep(svg) {
  width: 20px;
  height: 20px;
}

.inbox-mic.voice-command-mic.is-recording {
  background: color-mix(in srgb, var(--status-danger) 18%, transparent);
  color: var(--status-danger);
}

.inbox-round:focus-visible,
.inbox-pill-button:focus-visible,
.inbox-tab:focus-visible,
.inbox-read-all:focus-visible,
.inbox-search-open:focus-visible,
.inbox-search-cancel:focus-visible,
.inbox-section-toggle:focus-visible,
.inbox-section-action:focus-visible,
.inbox-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.inbox-toolbar {
  display: flex;
  flex: none;
  min-height: 52px;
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
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}

.inbox-read-all:disabled {
  opacity: 0.6;
}

.inbox-read-all svg {
  width: 18px;
  height: 18px;
}

.inbox-search-open {
  display: inline-flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  margin-right: -10px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  -webkit-tap-highlight-color: transparent;
}

.inbox-search-open.is-alone {
  margin-left: auto;
}

.inbox-search-open svg {
  width: 21px;
  height: 21px;
}

.inbox-search {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
}

.inbox-search-field {
  display: flex;
  min-width: 0;
  height: 46px;
  flex: 1;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-tertiary);
}

.inbox-search-field:focus-within {
  box-shadow: inset 0 0 0 1.5px var(--text-tertiary);
}

.inbox-search-field svg {
  width: 19px;
  height: 19px;
  flex: none;
}

.inbox-search-field input {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-size: 16px;
  outline: none;
}

.inbox-search-field input::placeholder {
  color: var(--text-tertiary);
}

.inbox-search-field input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.inbox-search-cancel {
  min-height: 46px;
  flex: none;
  padding: 0 16px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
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
  padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 104px);
  -webkit-overflow-scrolling: touch;
}

.inbox-list.is-searching {
  padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 24px);
}

.inbox-health-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 16px 10px;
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

.inbox-section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
}

.inbox-section-title {
  min-width: 0;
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

/* A quiet action for the whole group at the end of its heading, centred on the heading's text. */
.inbox-section-action {
  position: relative;
  z-index: 1;
  display: inline-flex;
  min-height: 44px;
  flex: none;
  align-items: center;
  margin: 0 4px -8px 0;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}

.inbox-section-action:active {
  background: var(--surface-hover);
}

.inbox-section-count {
  font-weight: 400;
}

/* Duet's "Resolved · 1 ›": the Done group opens on a tap. */
.inbox-section-toggle {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  gap: 4px;
  margin: -8px 0;
  color: inherit;
  font: inherit;
  -webkit-tap-highlight-color: transparent;
}

.inbox-section-toggle svg {
  width: 17px;
  height: 17px;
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
  padding: 14vh 32px 32px;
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
  overflow-wrap: anywhere;
}

.inbox-empty-spinner {
  width: 22px;
  height: 22px;
  color: var(--text-tertiary);
}

/*
 * The foot of the inbox: an undo note, and on a phone the "Add a to-do…" bar under it, which
 * floats over the end of the list as Duet's "Add a task…" does.
 */
/* Above everything the list paints, its headings' actions and a landing's tint included. */
.inbox-bottom {
  position: absolute;
  z-index: 40;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  pointer-events: none;
}

.inbox-bottom-undo {
  padding: 0 16px;
}

.inbox-bottom:not(.has-add) .inbox-bottom-undo {
  padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 16px);
}

.inbox-bottom-add {
  padding: 24px 16px calc(env(safe-area-inset-bottom, 0px) + 14px);
  background: linear-gradient(to bottom, transparent, var(--inbox-bg) 22px);
}

.inbox-bottom-add > * {
  pointer-events: auto;
}

.inbox-add.is-bottom {
  --add-todo-shadow: var(--shadow-float);
}

.inbox-mic-status {
  display: flex;
  flex: none;
  min-width: 0;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  margin: 0 16px 6px;
  padding: 6px 8px 6px 16px;
  border-radius: 22px;
  background: var(--surface-card);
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

.is-spinning {
  animation: inbox-spin 800ms linear infinite;
}

@keyframes inbox-spin {
  to {
    transform: rotate(360deg);
  }
}

/* A wider screen: the same inbox as a panel on the right, under the header's corner. */
@media (min-width: 768px) {
  .inbox-screen {
    --inbox-bg: var(--surface-sheet);
    --inbox-title-size: 16px;
    --inbox-line-size: 14px;
    inset: 10px 10px 10px auto;
    width: min(448px, calc(100vw - 20px));
    padding-top: 0;
    overflow: hidden;
    border-radius: var(--radius-card);
    box-shadow: 0 24px 60px rgba(20, 20, 19, 0.18), 0 0 0 1px var(--border-soft);
  }

  :global(html[data-theme='dark']) .inbox-screen {
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), 0 0 0 1px var(--border-soft);
  }

  .inbox-screen[data-state='open'] {
    animation: inbox-panel-in 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  @keyframes inbox-panel-in {
    from {
      opacity: 0;
      transform: translateX(18px);
    }
  }

  .inbox-header {
    height: 60px;
    gap: 6px;
    padding: 0 12px 0 20px;
  }

  .inbox-title {
    position: static;
    margin-right: auto;
    transform: none;
    font-size: 19px;
    letter-spacing: -0.01em;
  }

  .inbox-close {
    order: 3;
  }

  .inbox-round,
  .inbox-header-pill {
    height: 36px;
    background: transparent;
    box-shadow: none;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }

  .inbox-round,
  .inbox-pill-button,
  .inbox-mic.voice-command-mic {
    width: 36px;
    height: 36px;
    color: var(--text-secondary);
  }

  .inbox-round svg,
  .inbox-pill-button svg,
  .inbox-mic.voice-command-mic :deep(svg) {
    width: 18px;
    height: 18px;
  }

  .inbox-round:hover,
  .inbox-pill-button:hover,
  .inbox-mic.voice-command-mic:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }

  .inbox-toolbar {
    min-height: 44px;
    padding: 0 12px 4px 20px;
  }

  .inbox-tab {
    min-height: 36px;
    font-size: 19px;
    line-height: 24px;
  }

  .inbox-read-all,
  .inbox-search-open {
    min-height: 36px;
    font-size: 14px;
  }

  .inbox-search-open {
    width: 36px;
    height: 36px;
    margin-right: 0;
  }

  .inbox-read-all:hover,
  .inbox-search-open:hover {
    color: var(--text-primary);
  }

  .inbox-search-open:hover {
    background: var(--surface-hover);
  }

  .inbox-search-field,
  .inbox-search-cancel {
    height: 40px;
    min-height: 40px;
  }

  .inbox-search-field input {
    font-size: 15px;
  }

  .inbox-add.is-top {
    flex: none;
    padding: 6px 16px 8px;
  }

  .inbox-add.is-top :deep([data-dictation-target]) {
    height: 46px;
    font-size: 15px;
  }

  .inbox-add.is-top :deep(.dictation-field-mic) {
    top: 5px;
    right: 5px;
    width: 36px;
    height: 36px;
  }

  .inbox-list {
    padding-bottom: 16px;
  }

  .inbox-section-title {
    padding: 16px 20px 4px;
    font-size: 14px;
  }

  .inbox-section-action {
    min-height: 32px;
    margin: 0 10px -2px 0;
    padding: 0 10px;
    font-size: 14px;
  }

  .inbox-section-toggle:hover,
  .inbox-section-action:hover {
    color: var(--text-primary);
  }

  .inbox-section-action:hover {
    background: var(--surface-hover);
  }

  .inbox-more {
    font-size: 14px;
  }

  .inbox-more:hover {
    color: var(--text-primary);
  }

  .inbox-empty {
    padding-top: 10vh;
  }

  .inbox-empty-title {
    font-size: 24px;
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
