<template>
  <div class="todo-row" :class="{ 'is-swiping': offset !== 0, 'is-arriving': arriving, 'is-completed': completed && !resting }" :data-repeat="todo.repeat ? (resting ? 'resting' : 'live') : undefined">
    <div class="todo-row-swipe is-left" :class="{ 'is-shown': offset < 0 }" aria-hidden="true">
      <X v-if="idea" />
      <Trash2 v-else />
      <span>{{ idea ? 'Dismiss' : 'Delete' }}</span>
    </div>
    <div class="todo-row-swipe is-right" :class="[completed ? 'is-undone' : 'is-done', { 'is-shown': offset > 0 }]" aria-hidden="true">
      <RotateCcw v-if="completed" />
      <Check v-else />
      <span>{{ completed ? 'Not done' : 'Done' }}</span>
    </div>
    <div
      class="todo-row-face"
      :style="offset !== 0 ? { transform: `translateX(${offset}px)`, transition: 'none' } : undefined"
      @touchstart="gestures.onTouchStart"
      @touchmove="gestures.onTouchMove"
      @touchend="gestures.onTouchEnd"
      @touchcancel="gestures.reset"
    >
      <span v-if="resting" class="todo-row-idea" aria-hidden="true">
        <Repeat />
      </span>
      <span v-else-if="idea" class="todo-row-idea" aria-hidden="true">
        <Lightbulb />
      </span>
      <span v-else-if="queued" class="todo-row-idea" aria-hidden="true">
        <Hourglass />
      </span>
      <span v-else-if="live" class="todo-row-glyph" aria-hidden="true">
        <InboxGlyph :state="row.state" />
      </span>
      <button
        v-else
        class="todo-row-check"
        type="button"
        role="checkbox"
        :aria-checked="completed"
        :aria-label="completed ? `Mark not done: ${row.title}` : `Mark done: ${row.title}`"
        :disabled="saving"
        @click="emit('toggle')"
      >
        <span class="todo-row-box" aria-hidden="true">
          <svg v-if="completed" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10.4l3.2 3.1L15 6.8" /></svg>
        </span>
      </button>
      <button
        class="todo-row-main"
        type="button"
        :aria-label="mainLabel"
        @click="onClick"
        @contextmenu="gestures.onContextMenu"
      >
        <span class="todo-row-top">
          <span class="todo-row-title">{{ row.title }}</span>
          <span v-if="(todo.started && !completed) || (completed && time) || (resting && time)" class="todo-row-when">
            <kbd v-if="shortcut" class="todo-row-shortcut" :aria-label="`Command ${shortcut}`">⌘{{ shortcut }}</kbd>
            <span v-if="row.unread" class="todo-row-dot" />
            <span v-if="row.unread" class="sr-only">Unread,</span>
            <Repeat v-if="todo.repeat && !resting" class="todo-row-repeat-mark" aria-hidden="true" />
            <span v-if="todo.repeat && !resting" class="sr-only">Repeats {{ todo.repeat.when }},</span>
            <span>{{ time }}</span>
          </span>
        </span>
        <span v-if="lineParts.length > 0" class="todo-row-line">
          <template v-for="(part, index) in lineParts" :key="index">
            <span v-if="index > 0" class="todo-row-sep" aria-hidden="true"> · </span>
            <span :class="part.tone ? `is-${part.tone}` : undefined">{{ part.text }}</span>
          </template>
        </span>
        <span v-if="idea && why && !resting" class="todo-row-why">{{ why }}</span>
      </button>
      <button
        v-if="todo.startable"
        class="todo-row-start"
        type="button"
        :aria-label="`Start ${row.title} as a chat`"
        :disabled="saving"
        @click="emit('start')"
      >
        Start
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Check, Hourglass, Lightbulb, Repeat, RotateCcw, Trash2, X } from '@lucide/vue'
import { INBOX_STATE_TONES, type InboxTone } from '../../../utils/notificationActivity'
import type { TaskRow, TaskTodo } from '../../../utils/tasksView'
import InboxGlyph from '../inbox/InboxGlyph.vue'
import { useRowGestures } from '../inbox/useRowGestures'

/**
 * A to-do in Tasks, as in Duet's list: a square tick box, the text, then its due date and note
 * on one line, and a Start pill. A task a chat suggested shows a lightbulb, "Suggested · waiting
 * for you to start" and why it matters instead; one a chat queued, an hourglass and which chat
 * starts it. Once started, it leads with its chat's status glyph and the line is its chat's state
 * ("Working · in Everything" for a task a chat works on itself); once done, who ticked it off and
 * when. A task that repeats shows a repeat glyph between runs, and when it runs next ("Repeats
 * daily at 8:45 AM · next tomorrow"); while a run is live, its chat's line with a small
 * repeat mark. Only Jo's own to-dos offer Start. A tap or a long press opens the task; a swipe to the
 * left deletes it (dismisses a suggestion), a swipe to the right ticks it off.
 */
const props = withDefaults(defineProps<{
  row: Pick<TaskRow, 'title' | 'state' | 'stateLabel' | 'update' | 'unread'>
  /** The row's to-do: its item, due date and whether it was started. */
  todo: TaskTodo
  time: string
  /** Just arrived from a chat or another device. */
  arriving?: boolean
  /** Not saved yet, so it cannot change. */
  saving?: boolean
  shortcut?: number
}>(), { arriving: false, saving: false, shortcut: 0 })

const emit = defineEmits<{
  (event: 'open'): void
  (event: 'details'): void
  (event: 'toggle'): void
  (event: 'start'): void
  (event: 'delete'): void
}>()

const todo = computed(() => props.todo)
const completed = computed(() => todo.value.stage === 'done')
/** A suggested task not started yet: Duet's lightbulb, the words saying it waits for Jo, and why it matters. */
const idea = computed(() => todo.value.stage === 'suggested')
/** Queued: the chat that queued it starts it itself, so an hourglass rather than a lightbulb or Start. */
const queued = computed(() => todo.value.stage === 'queued')
const why = computed(() => todo.value.item.note?.replace(/\s+/gu, ' ').trim() ?? '')
/** A repeating task between runs: its glyph and line say when it runs next, done or not. */
const resting = computed(() => todo.value.repeat?.resting === true)
/** A started task still open shows its chat's glyph: working, waiting on Jo, ready for review. */
const live = computed(() => todo.value.started && !completed.value)

type LinePart = { text: string; tone?: InboxTone | 'overdue' }
const lineParts = computed<LinePart[]>(() => {
  // "Repeats daily at 8:45 AM · next tomorrow", or "… · last run failed: …" in red.
  if (resting.value) return [{ text: props.row.stateLabel }, { text: props.row.update, tone: todo.value.repeat?.failed ? 'danger' : undefined }]
  // Who ticked it off: "Done by the task's chat".
  if (completed.value) return props.row.update ? [{ text: props.row.update }] : []
  const due = todo.value.due
  const dueParts: LinePart[] = due ? [{ text: due.label, tone: due.overdue ? 'overdue' : undefined }] : []
  // "Working · in Everything", "Suggested · waiting for you to start", "Queued · Everything starts it".
  if (todo.value.stage !== 'todo') {
    const tone = INBOX_STATE_TONES[props.row.state]
    return [{ text: props.row.stateLabel, tone: tone === 'quiet' ? undefined : tone }, ...(props.row.update ? [{ text: props.row.update }] : []), ...(todo.value.started ? [] : dueParts)]
  }
  const note = todo.value.item.note?.trim()
  return [...dueParts, ...(note ? [{ text: note }] : [])]
})

const mainLabel = computed(() => `${resting.value ? 'Repeating task' : idea.value ? 'Suggested task' : queued.value ? 'Queued task' : 'Task'}: ${props.row.title}`)

const gestures = useRowGestures({
  canLongPress: () => !props.saving,
  // Between runs a repeating task has nothing to tick off: its runs reopen it and its chat finishes it.
  canSwipe: (direction) => !props.saving && !(resting.value && direction === 'right'),
  onLongPress: () => emit('details'),
  onSwipe: (direction) => direction === 'left' ? emit('delete') : emit('toggle'),
})
const offset = gestures.offset

function onClick(): void {
  if (gestures.swallowsClick()) return
  emit('open')
}
</script>

<style scoped>
.todo-row {
  position: relative;
  overflow: hidden;
  -webkit-touch-callout: none;
  user-select: none;
}

/* A to-do that a chat or another device just added: it eases in and glows for a moment. */
.todo-row.is-arriving .todo-row-face {
  animation: todo-arrive 2600ms ease-out;
}

@keyframes todo-arrive {
  0% {
    opacity: 0;
    transform: translateY(-6px);
    background: color-mix(in srgb, var(--brand) 14%, var(--inbox-bg, var(--content-bg)));
  }

  12% {
    opacity: 1;
    transform: none;
  }

  45% {
    background: color-mix(in srgb, var(--brand) 12%, var(--inbox-bg, var(--content-bg)));
  }
}

.todo-row-swipe {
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

.todo-row-swipe.is-shown {
  opacity: 1;
}

.todo-row-swipe.is-left {
  justify-content: flex-end;
  padding-right: 20px;
  background: color-mix(in srgb, var(--status-danger) 22%, var(--inbox-bg, var(--content-bg)));
  color: var(--status-danger);
}

.todo-row-swipe.is-right {
  justify-content: flex-start;
  padding-left: 20px;
}

.todo-row-swipe.is-done {
  background: color-mix(in srgb, var(--status-ready) 22%, var(--inbox-bg, var(--content-bg)));
  color: var(--status-ready);
}

.todo-row-swipe.is-undone {
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.todo-row-swipe svg {
  width: 18px;
  height: 18px;
}

.todo-row-face {
  position: relative;
  display: flex;
  align-items: flex-start;
  background: var(--inbox-bg, var(--content-bg));
  touch-action: pan-y;
  transition: transform 180ms ease;
}

/* Duet's lightbulb, where a plain to-do has its tick box. */
.todo-row-idea {
  display: inline-flex;
  width: 50px;
  height: 46px;
  flex: none;
  align-items: flex-start;
  justify-content: flex-end;
  padding: 12px 13px 0 0;
  color: var(--text-secondary);
}

.todo-row-idea svg {
  width: 21px;
  height: 21px;
  stroke-width: 1.6;
}

/* A started task's status glyph, where a to-do has its tick box. */
.todo-row-glyph {
  display: inline-flex;
  width: 50px;
  height: 46px;
  flex: none;
  align-items: flex-start;
  justify-content: flex-end;
  padding: 13px 13px 0 0;
}

/* A 44 px target around Duet's 22 px rounded square. */
.todo-row-check {
  display: inline-flex;
  width: 50px;
  height: 46px;
  flex: none;
  align-items: flex-start;
  justify-content: flex-end;
  padding: 12px 12px 0 0;
  -webkit-tap-highlight-color: transparent;
}

.todo-row-box {
  display: inline-flex;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  box-shadow: inset 0 0 0 2px var(--text-faint);
  color: #fff;
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

.todo-row.is-completed .todo-row-box {
  background: var(--status-ready);
  box-shadow: none;
}

.todo-row-check:focus-visible {
  outline: none;
}

.todo-row-check:focus-visible .todo-row-box {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-row-main {
  display: block;
  min-width: 0;
  flex: 1;
  padding: 12px 16px 12px 2px;
  text-align: left;
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
}

.todo-row-main:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.todo-row-top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.todo-row-title {
  display: -webkit-box;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: var(--inbox-title-size, 17px);
  font-weight: 600;
  line-height: 22px;
  letter-spacing: -0.005em;
  overflow-wrap: anywhere;
}

.todo-row.is-completed .todo-row-title {
  color: var(--text-tertiary);
  font-weight: 500;
  text-decoration: line-through;
  text-decoration-color: var(--text-faint);
}

.todo-row-when {
  display: inline-flex;
  height: 22px;
  flex: none;
  align-items: center;
  gap: 8px;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  font-variant-numeric: tabular-nums;
}

.todo-row-repeat-mark {
  width: 14px;
  height: 14px;
  stroke-width: 2;
}

.todo-row-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--status-unread);
}

.todo-row-shortcut {
  display: none;
  min-width: 26px;
  height: 18px;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: 6px;
  background: var(--surface-hover);
  color: var(--text-tertiary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}

.todo-row-line {
  display: block;
  margin-top: 3px;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  line-height: 20px;
  white-space: nowrap;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
}

.todo-row-why {
  display: -webkit-box;
  margin-top: 3px;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.is-working {
  color: var(--status-working, #6da7ec);
}

.is-ready {
  color: var(--status-ready);
}

.is-attention,
.is-overdue {
  color: var(--status-attention);
}

.is-danger {
  color: var(--status-danger);
}

.todo-row-start {
  position: relative;
  display: inline-flex;
  min-height: 36px;
  flex: none;
  align-items: center;
  margin: 8px 16px 0 0;
  padding: 0 16px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.todo-row-start::before {
  content: '';
  position: absolute;
  inset: -4px -2px;
}

.todo-row-start:active {
  background: var(--surface-hover);
}

.todo-row-start:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-row-start:disabled {
  opacity: 0.5;
}

@media (hover: hover) and (pointer: fine) {
  .todo-row-face:hover {
    background: var(--surface-hover);
  }

  .todo-row-start:hover {
    background: var(--surface-inverse);
    box-shadow: none;
    color: var(--content-bg);
  }

  .todo-row-check:hover .todo-row-box {
    box-shadow: inset 0 0 0 2px var(--text-tertiary);
  }

  .todo-row-shortcut {
    display: inline-flex;
  }
}

@media (prefers-reduced-motion: reduce) {
  .todo-row.is-arriving .todo-row-face {
    animation: none;
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
