<template>
  <div class="chat-row" :class="{ 'is-phone': isMobile, 'is-swiping': gestures.offset.value !== 0 || leaving }">
    <template v-if="canSwipe">
      <div class="chat-row-swipe is-pin" :class="{ 'is-shown': gestures.offset.value > 0 }" aria-hidden="true">
        <IconTablerPin />
        <span>{{ row.pinned ? 'Unpin' : 'Pin' }}</span>
      </div>
      <div class="chat-row-swipe is-archive" :class="{ 'is-shown': gestures.offset.value < 0 || leaving }" aria-hidden="true">
        <IconTablerArchive />
        <span>Archive</span>
      </div>
    </template>
    <SidebarMenuRow
      v-bind="$attrs"
      class="thread-row"
      :data-thread-id="row.threadId"
      :data-active="active"
      :data-pinned="row.pinned"
      :data-state="row.state"
      :force-right-hover="false"
      :style="faceStyle"
      @mouseleave="emit('leave')"
      @touchstart="gestures.onTouchStart"
      @touchmove="gestures.onTouchMove"
      @touchend="gestures.onTouchEnd"
      @touchcancel="gestures.reset"
    >
      <template #left>
        <span class="thread-left-stack">
          <BackgroundWorkMark v-if="row.state === 'background'" class="thread-status-indicator is-background" />
          <InboxGlyph v-else class="thread-status-indicator" :class="`is-${row.state}`" :state="GLYPHS[row.state]" />
          <button v-if="actions" class="thread-pin-button" type="button" :title="row.pinned ? 'Unpin' : 'Pin'" :aria-label="row.pinned ? `Unpin ${row.title}` : `Pin ${row.title}`" @click="emit('pin')">
            <IconTablerPin class="thread-icon" />
          </button>
        </span>
      </template>
      <div v-if="renaming" class="thread-rename-input">
        <DictationField
          v-model="renameDraft"
          label="Chat name"
          :data-thread-rename-input="row.threadId"
          autocomplete="off"
          enterkeyhint="done"
          @blur="emit('rename-blur')"
          @keydown.enter.prevent="emit('rename-commit')"
          @keydown.escape.prevent="emit('rename-cancel')"
          @busy-change="emit('rename-busy', $event)"
        />
      </div>
      <button
        v-else
        class="thread-main-button"
        type="button"
        :title="tooltip"
        :aria-label="accessibleName"
        @click="onClick"
        @contextmenu="gestures.onContextMenu"
        @keydown="emit('keydown', $event)"
      >
        <span class="thread-row-title-wrap">
          <!--
            Phones: what kind of chat it is sits at the end of the title's first line, as a Tasks row's
            time does: an empty float keeps its room there, so the title's second line and the state
            line keep the row's width, and the marks are placed over that room from outside the
            line-clamped title (inside it, WebKit adds a stray ellipsis once the row is laid out again).
          -->
          <span v-if="isMobile" class="thread-row-title-box">
            <span class="thread-row-title"><span class="thread-row-title-text"><span v-if="hasMarks" class="thread-row-tags-room" :style="{ width: `${tagsWidth}px` }" />{{ row.title }}</span></span>
            <span v-if="hasMarks" ref="tagsRef" class="thread-row-tags" data-thread-row-tags><span v-if="glyph" class="thread-row-kind" :data-thread-kind="glyph" :title="GLYPHS_BY_KIND[glyph].title" role="img" :aria-label="GLYPHS_BY_KIND[glyph].word"><component :is="GLYPHS_BY_KIND[glyph].icon" aria-hidden="true" /></span><span v-if="agentTag" class="thread-row-tag" :title="`${agentTag} chat`">{{ agentTag }}</span></span>
          </span>
          <span v-else class="thread-row-title">{{ row.title }}</span>
          <!-- A pinned chat listed under Needs you, Unread or Running, or in the desktop sidebar's short list, says it is pinned. -->
          <IconTablerPin v-if="row.pinned && (pinMark || row.unread || LIVE_STATES.has(row.state))" class="thread-row-pinned-mark" aria-label="Pinned" />
          <IconTablerGitFork v-if="row.thread?.hasWorktree" class="thread-row-worktree-icon" title="Chat in a worktree" />
        </span>
        <span class="thread-row-sub">
          <span class="thread-row-line">
            <span class="thread-row-state" :data-tone="line.tone">{{ line.state }}</span>
            <template v-if="line.detail"><span class="thread-row-sep" aria-hidden="true"> · </span><span>{{ line.detail }}</span></template>
            <template v-if="where"><span class="thread-row-sep" aria-hidden="true"> · </span><span class="thread-row-where">{{ where }}</span></template>
          </span>
          <template v-if="!isMobile">
            <span v-if="glyph" class="thread-row-kind" :data-thread-kind="glyph" :title="GLYPHS_BY_KIND[glyph].title" role="img" :aria-label="GLYPHS_BY_KIND[glyph].word"><component :is="GLYPHS_BY_KIND[glyph].icon" aria-hidden="true" /></span>
            <span v-if="agentTag" class="thread-row-tag" :title="`${agentTag} chat`">{{ agentTag }}</span>
          </template>
        </span>
      </button>
      <template #right>
        <kbd v-if="shortcut" class="thread-shortcut-hint">{{ shortcut }}</kbd>
        <span v-else-if="row.unread" class="thread-unread-dot" aria-label="Unread" />
        <!-- Phones keep the dot's room on every row, so the marks after the titles line up. -->
        <span v-else-if="isMobile" class="thread-unread-dot is-room" aria-hidden="true" />
        <!-- Phones show no ⋯: a long press opens the actions. A screen reader still finds them as a button. -->
        <button v-if="isMobile && actions" type="button" class="sr-only" :aria-label="`Actions for ${row.title}`" @click.stop="emit('menu')" />
      </template>
      <template v-if="!isMobile && actions" #right-hover>
        <span class="thread-row-actions">
          <button class="thread-rename-button" type="button" title="Edit chat name" @click="emit('rename')">
            <IconTablerFilePencil class="thread-icon" />
          </button>
          <button
            class="thread-archive-button"
            :data-confirm="archiveConfirm"
            type="button"
            title="Archive"
            @click="emit('archive')"
          >
            <span v-if="archiveConfirm">confirm</span>
            <IconTablerArchive v-else class="thread-icon" />
          </button>
          <button
            class="thread-archive-button thread-delete-button"
            :data-confirm="deleteConfirm"
            type="button"
            :title="deleteConfirm ? deleteConfirmWords('click', channelName) : 'Delete chat'"
            :aria-label="deleteConfirm ? `Confirm: delete ${row.title} for good` : `Delete ${row.title}`"
            :disabled="deleting"
            @click="emit('delete')"
          >
            <span v-if="deleting">deleting…</span>
            <span v-else-if="deleteConfirm">delete</span>
            <Trash2 v-else class="thread-icon" />
          </button>
        </span>
      </template>
    </SidebarMenuRow>
    <!-- With a mouse: why the chat is still here after Delete, under it, with what Jo can do instead. -->
    <div v-if="refusal" class="chat-row-refusal" role="alert" data-delete-refusal>
      <p class="chat-row-refusal-text">{{ refusal.message }}</p>
      <div class="chat-row-refusal-actions">
        <button v-if="refusal.remedy === 'stop'" type="button" class="chat-row-refusal-action" :disabled="deleting" @click="emit('stop-and-delete')">
          {{ deleting ? 'Stopping…' : 'Stop and delete' }}
        </button>
        <button v-else-if="refusal.remedy === 'archive'" type="button" class="chat-row-refusal-action" @click="emit('archive-instead')">Archive instead</button>
        <button type="button" class="chat-row-refusal-dismiss" @click="emit('dismiss-refusal')">Dismiss</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import { Bot, Trash2 } from '@lucide/vue'
import { useMobile } from '../../composables/useMobile'
import { deleteConfirmWords, type DeleteRefusal } from '../../utils/chatDelete'
import { chatRowMarks, type ChatRow, type ChatRowGlyph, type ChatRowLine, type ChatRowState } from '../../utils/chatsView'
import type { TaskState } from '../../utils/taskStates'
import BackgroundWorkMark from '../content/BackgroundWorkMark.vue'
import DictationField from '../content/DictationField.vue'
import InboxGlyph from '../content/inbox/InboxGlyph.vue'
import { useRowGestures } from '../content/inbox/useRowGestures'
import IconTablerArchive from '../icons/IconTablerArchive.vue'
import IconTablerFilePencil from '../icons/IconTablerFilePencil.vue'
import IconTablerGitFork from '../icons/IconTablerGitFork.vue'
import IconTablerPin from '../icons/IconTablerPin.vue'
import SidebarMenuRow from './SidebarMenuRow.vue'

/**
 * One chat in the Chats list: its state's mark, its title with what kind of chat it is, and a line
 * in Duet's words ("Needs input · Run the tests", "Running a command", "Finished 2 h ago · web-app").
 * What sets a chat apart is a small quiet glyph after its title, which a screen reader reads as a
 * word: a helper has the robot helpers have under their chat. A started task's chat is not listed:
 * it lives in its task. A Codex chat says Codex, since chats are Claude's unless they say otherwise.
 * With a mouse, rename, archive and pin show on hover. On a phone, a long press opens its actions
 * (rename, pin, archive, delete), a swipe to the right pins it, and a swipe to the left archives it
 * at once: the row slides away, and the list offers Undo (SidebarThreadTree).
 */
defineOptions({ inheritAttrs: false })

const props = defineProps<{
  row: ChatRow
  line: ChatRowLine
  /** Where the chat lives, after its line: its folder, or a helper's parent chat. '' in its own folder. */
  where: string
  active: boolean
  /** "⌘3" while ⌘ is held; "Ctrl+3" while Ctrl is, off a Mac. */
  shortcut: string
  /** Rename, pin and archive; a helper has none here. */
  actions: boolean
  renaming: boolean
  /** With a mouse, Archive waits for a second click. */
  archiveConfirm: boolean
  /** Marks a pinned chat whatever its state: the desktop sidebar's short list has no Pinned header. */
  pinMark?: boolean
  /** With a mouse, Delete waits for a second click. */
  deleteConfirm?: boolean
  /** The channel whose conversation this chat holds part of, so Delete warns first. */
  channelName?: string
  /** Deleting it, or stopping it to delete it. */
  deleting?: boolean
  /** Why it couldn't be deleted, said under the row with mouse. */
  refusal?: DeleteRefusal | null
}>()

const renameDraft = defineModel<string>('renameDraft', { default: '' })

const emit = defineEmits<{
  open: []
  pin: []
  rename: []
  'rename-commit': []
  'rename-cancel': []
  'rename-blur': []
  'rename-busy': [busy: boolean]
  archive: []
  delete: []
  'stop-and-delete': []
  'archive-instead': []
  'dismiss-refusal': []
  menu: []
  leave: []
  keydown: [event: KeyboardEvent]
}>()

const { isMobile } = useMobile()

/**
 * Tasks' marks, as a task's row draws the same state: amber half filled when the chat needs Jo, a
 * turning ring while it replies, red when it failed, and the plain grey ring a note has once it rests.
 */
const GLYPHS: Record<ChatRowState, TaskState> = {
  needs_ok: 'needs_input',
  needs_answer: 'needs_input',
  decision: 'needs_input',
  working: 'working',
  background: 'working',
  failed: 'failed',
  finished: 'note',
}

const LIVE_STATES: ReadonlySet<ChatRowState> = new Set(['needs_ok', 'needs_answer', 'decision', 'working', 'background'])

/** Each kind's glyph, the word a screen reader says for it, and its tooltip. */
const GLYPHS_BY_KIND: Record<ChatRowGlyph, { icon: Component; word: string; title: string }> = {
  helper: { icon: Bot, word: 'Helper', title: 'A helper of another chat' },
}

const marks = computed(() => chatRowMarks(props.row))
const glyph = computed(() => marks.value.glyph)
const agentTag = computed(() => marks.value.agent)
const hasMarks = computed(() => glyph.value !== null || agentTag.value !== null)

/** Read aloud as "Ship the payments cache, Needs input: Run the tests, payments-api". */
const accessibleName = computed(() => [
  props.row.title,
  props.row.unread ? 'unread' : '',
  props.row.pinned ? 'pinned' : '',
  [props.line.state, props.line.detail].filter(Boolean).join(': '),
  props.where,
  glyph.value ? GLYPHS_BY_KIND[glyph.value].word : '',
  agentTag.value ?? '',
].filter(Boolean).join(', '))

const tooltip = computed(() => {
  const preview = (props.row.thread?.preview ?? '').replace(/\s+/g, ' ').trim()
  return preview && preview !== props.row.title ? `${props.row.title}\n${preview}` : props.row.title
})

/** The marks' width on a phone, for the room the title's first line keeps for them; measured, as fonts differ. */
const tagsRef = ref<HTMLElement | null>(null)
const tagsWidth = ref(0)
function measureTags(): void {
  tagsWidth.value = tagsRef.value?.offsetWidth ?? 0
}
watch([tagsRef, glyph, agentTag], () => void nextTick(measureTags), { flush: 'post' })
onMounted(() => { void document.fonts?.ready.then(measureTags) })

const canSwipe = computed(() => isMobile.value && props.actions && !props.renaming)
/** How long the row takes to slide away once a swipe archives it. */
const LEAVE_MS = 200
/** The row is sliding away after a swipe that archived it. */
const leaving = ref(false)
let leaveTimer: ReturnType<typeof setTimeout> | null = null

const gestures = useRowGestures({
  canLongPress: () => canSwipe.value && !leaving.value,
  canSwipe: () => canSwipe.value && !leaving.value,
  onLongPress: () => emit('menu'),
  onSwipe: (direction) => direction === 'left' ? archiveBySwipe() : emit('pin'),
})

/** A swipe to the left archives at once: the row slides off, then the list archives it, with Undo. */
function archiveBySwipe(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    emit('archive')
    return
  }
  leaving.value = true
  leaveTimer = setTimeout(() => {
    leaveTimer = null
    leaving.value = false
    emit('archive')
  }, LEAVE_MS)
}

onBeforeUnmount(() => {
  if (leaveTimer) clearTimeout(leaveTimer)
})

const faceStyle = computed(() => {
  if (leaving.value) return { transform: 'translateX(-100%)', transition: `transform ${LEAVE_MS.toString()}ms cubic-bezier(0.4, 0, 1, 1)` }
  const offset = gestures.offset.value
  if (offset !== 0) return { transform: `translateX(${offset.toString()}px)`, transition: 'none' }
  return undefined
})

function onClick(): void {
  if (gestures.swallowsClick() || leaving.value) return
  emit('open')
}
</script>

<style scoped>
@reference "tailwindcss";

.chat-row {
  position: relative;
}

.chat-row.is-phone {
  -webkit-touch-callout: none;
}

.chat-row.is-swiping {
  overflow: hidden;
}

.thread-row {
  position: relative;
  min-height: 2.75rem;
  border-radius: 12px;
  transition: transform 180ms ease, background-color 150ms ease, box-shadow 150ms ease;
}

.chat-row.is-phone .thread-row {
  touch-action: pan-y;
}

.thread-row:hover {
  background: var(--sidebar-row-hover);
}

.thread-row[draggable='true'] {
  @apply cursor-grab;
}

.thread-row[data-thread-dragging='true'] {
  @apply opacity-50;
}

.thread-row[data-thread-drop-position='before'] {
  box-shadow: inset 0 2px 0 var(--accent);
}

.thread-row[data-thread-drop-position='after'] {
  box-shadow: inset 0 -2px 0 var(--accent);
}

.thread-row[data-active='true'] {
  background: var(--sidebar-row-active);
  box-shadow: var(--sidebar-row-active-shadow);
}

.thread-row[data-active='true'] .thread-row-title {
  @apply font-medium;
}

.thread-left-stack {
  @apply relative flex h-4 w-4 items-center justify-center;
}

.thread-status-indicator {
  @apply shrink-0;
}

span.thread-status-indicator,
span.thread-status-indicator :deep(svg) {
  width: 16px;
  height: 16px;
}

span.thread-status-indicator.is-background {
  width: 10px;
  height: 10px;
  color: var(--status-working);
}

/* In the sidebar a resting chat needs no mark; the pin takes its place on hover. */
.chat-row:not(.is-phone) .thread-row[data-state='finished'] .thread-status-indicator {
  visibility: hidden;
}

.thread-pin-button {
  @apply pointer-events-none absolute inset-0 flex h-4 w-4 items-center justify-center rounded opacity-0 transition;
  color: var(--text-tertiary);
}

.thread-pin-button:hover {
  color: var(--text-primary);
}

.thread-row[data-pinned='true'] .thread-pin-button {
  color: var(--accent);
}

.thread-row:hover .thread-pin-button,
.thread-row:focus-within .thread-pin-button {
  @apply pointer-events-auto opacity-100;
}

.thread-row:hover .thread-status-indicator,
.thread-row:focus-within .thread-status-indicator {
  @apply opacity-0;
}

.chat-row.is-phone .thread-pin-button {
  display: none;
}

.chat-row.is-phone .thread-row:is(:hover, :focus-within) .thread-status-indicator {
  opacity: 1;
}

.thread-main-button {
  @apply flex min-h-5 w-full min-w-0 flex-col items-stretch rounded px-0 py-1 text-left;
}

/* The desktop sidebar's rows keep to Duet's 48 px. */
.chat-row:not(.is-phone) .thread-row {
  min-height: 0;
  padding-top: 2px;
  padding-bottom: 2px;
}

.chat-row:not(.is-phone) .thread-main-button {
  padding-top: 3px;
  padding-bottom: 3px;
}

.thread-row-title-wrap {
  @apply inline-flex min-w-0 items-center gap-1.5;
}

.thread-row-title {
  @apply block truncate whitespace-nowrap text-sm font-normal leading-5;
  color: var(--text-primary);
}

.thread-row[data-state='needs_ok'] .thread-row-title,
.thread-row[data-state='needs_answer'] .thread-row-title,
.thread-row[data-state='decision'] .thread-row-title {
  @apply font-semibold;
}

.thread-row-worktree-icon,
.thread-row-pinned-mark {
  @apply h-3 w-3 shrink-0;
  color: var(--text-tertiary);
}

/* The state line, then what kind of chat it is (a task's checklist, a helper's robot) and Codex for a Codex chat. */
.thread-row-sub {
  @apply flex min-w-0 items-center gap-1.5;
}

/* One line, faded out at the end like Duet's rather than cut with an ellipsis. */
.thread-row-line {
  @apply block min-w-0 flex-1 overflow-hidden whitespace-nowrap text-xs leading-[18px];
  color: var(--text-tertiary);
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent);
}

.thread-row-tag {
  @apply shrink-0 text-[9px] font-medium uppercase leading-[14px] tracking-wide;
  color: var(--text-faint);
}

/* What kind of chat it is: a small quiet glyph. */
.thread-row-kind {
  @apply inline-flex shrink-0 items-center;
  color: var(--text-faint);
}

.thread-row-kind svg {
  width: 12px;
  height: 12px;
}

.thread-row-state[data-tone='attention'] {
  color: var(--status-attention);
  font-weight: 600;
}

.thread-row-state[data-tone='working'] {
  color: var(--status-working);
}

.thread-row-state[data-tone='danger'] {
  color: var(--status-danger);
}

.thread-shortcut-hint {
  @apply inline-flex h-5 min-w-8 shrink-0 items-center justify-center rounded-md border-0 px-1 font-sans text-[10.5px] font-medium leading-none;
  background: var(--surface-hover);
  color: var(--text-tertiary);
}

.thread-unread-dot {
  @apply inline-block size-2 shrink-0 rounded-full;
  background: var(--status-unread);
}

.thread-unread-dot.is-room {
  visibility: hidden;
}

.thread-row-actions {
  @apply flex items-center gap-0.5;
}

.thread-rename-button,
.thread-archive-button {
  @apply flex h-6 w-6 items-center justify-center rounded-full p-0 text-xs;
  color: var(--text-tertiary);
}

.thread-rename-button:hover,
.thread-archive-button:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-rename-button .thread-icon,
.thread-archive-button .thread-icon {
  @apply h-3.5 w-3.5;
}

.thread-archive-button[data-confirm='true'] {
  @apply h-6 w-auto px-2 font-medium;
  background: color-mix(in srgb, var(--status-danger) 12%, transparent);
  color: var(--status-danger);
}

.thread-delete-button:disabled {
  opacity: 0.7;
}

/* Why a delete didn't happen, under the row, in the danger colour's softest tint. */
.chat-row-refusal {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 2px 4px 6px 36px;
  padding: 10px 12px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--status-danger) 10%, var(--surface-card));
  color: var(--text-primary);
  font-size: 12.5px;
  line-height: 17px;
}

.chat-row-refusal-text {
  margin: 0;
}

.chat-row-refusal-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.chat-row-refusal-action,
.chat-row-refusal-dismiss {
  min-height: 28px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  font-size: 12.5px;
  font-weight: 600;
}

.chat-row-refusal-action {
  background: var(--text-primary);
  color: var(--content-bg);
}

.chat-row-refusal-action:disabled {
  opacity: 0.6;
}

.chat-row-refusal-dismiss {
  color: var(--text-secondary);
}

.chat-row-refusal-dismiss:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.thread-rename-input {
  @apply w-full min-w-0 py-1;
}

.thread-rename-input :deep([data-dictation-target]) {
  @apply h-auto w-full min-w-0 rounded-lg border py-0.5 pl-2 pr-8 text-sm leading-5 outline-none;
  background: var(--surface-card);
  border-color: var(--accent);
  color: var(--text-primary);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

/* The mic sits at the field's right, centred on its one line. */
.thread-rename-input :deep(.dictation-field-mic) {
  top: 50%;
  right: 2px;
  width: 26px;
  height: 26px;
  transform: translateY(-50%);
}

@media (pointer: coarse) {
  .thread-rename-input :deep([data-dictation-target]) {
    @apply pr-12;
  }

  .thread-rename-input :deep(.dictation-field-mic) {
    width: 44px;
    height: 44px;
  }
}

.thread-row :deep(.sidebar-menu-row-right-default) {
  display: flex;
  align-items: center;
  gap: 2px;
}

.thread-icon {
  @apply h-4 w-4;
}

/* Phones: Duet's rows, larger, inside the section's card (SidebarThreadTree draws the card). */
.chat-row.is-phone .thread-row {
  min-height: 64px;
  gap: 14px;
  padding: 10px 8px 10px 16px;
  border-radius: 0;
  background: var(--surface-card);
}

.chat-row.is-phone .thread-row:hover {
  background: var(--surface-card);
}

.chat-row.is-phone .thread-row:active,
.chat-row.is-phone .thread-row[data-active='true'] {
  background: var(--surface-hover);
  box-shadow: none;
}

.chat-row.is-phone .thread-left-stack,
.chat-row.is-phone span.thread-status-indicator,
.chat-row.is-phone span.thread-status-indicator :deep(svg) {
  width: 20px;
  height: 20px;
}

.chat-row.is-phone span.thread-status-indicator.is-background {
  width: 12px;
  height: 12px;
}

.chat-row.is-phone .thread-row-title-wrap {
  @apply w-full items-start;
}

.chat-row.is-phone .thread-row-title {
  display: -webkit-box;
  overflow: hidden;
  white-space: normal;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  overflow-wrap: anywhere;
}

/*
 * The tags sit at the right of the title's first line: the first line wraps beside the room kept
 * for them, the second runs the row's full width, and so does the state line under the title.
 */
.thread-row-title-box {
  position: relative;
  min-width: 0;
  flex: 1 1 auto;
}

.thread-row-title-text {
  display: block;
}

/* Exactly one title line tall, so the second line runs the full width. */
.thread-row-tags-room {
  float: right;
  height: 22px;
}

/* Over the room, nudged down onto the title's baseline. */
.thread-row-tags {
  position: absolute;
  top: 2px;
  right: 0;
  padding-left: 10px;
  font-size: 10px;
  line-height: 22px;
  white-space: nowrap;
}

.thread-row-tags .thread-row-kind + .thread-row-tag {
  margin-left: 8px;
}

/* Over the room, on the title's first line, as the Codex tag sits. */
.thread-row-tags .thread-row-kind {
  vertical-align: top;
  height: 22px;
}

.chat-row.is-phone .thread-row-kind svg {
  width: 14px;
  height: 14px;
}

.chat-row.is-phone .thread-row-tag {
  font-size: 10px;
  font-weight: 500;
  line-height: 22px;
}

.chat-row.is-phone .thread-row-worktree-icon,
.chat-row.is-phone .thread-row-pinned-mark {
  @apply mt-1.5;
}

.chat-row.is-phone .thread-row-sub {
  margin-top: 2px;
  gap: 8px;
}

.chat-row.is-phone .thread-row-line {
  font-size: 14px;
  line-height: 19px;
}

.chat-row-swipe {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  font-weight: 600;
  opacity: 0;
  transition: opacity 120ms ease;
}

.chat-row-swipe.is-shown {
  opacity: 1;
}

.chat-row-swipe svg {
  width: 18px;
  height: 18px;
}

.chat-row-swipe.is-pin {
  justify-content: flex-start;
  padding-left: 20px;
  background: color-mix(in srgb, var(--accent) 22%, var(--surface-card));
  color: var(--accent-strong);
}

/* Under the row as it is swiped off: red, with Archive at the edge the row leaves from. */
.chat-row-swipe.is-archive {
  justify-content: flex-end;
  padding-right: 20px;
  background: var(--danger-fill);
  color: #fff;
}
</style>
