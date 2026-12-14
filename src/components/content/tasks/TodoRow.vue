<template>
  <div ref="rowRef" class="todo-row" :class="{ 'is-swiping': offset !== 0, 'is-arriving': arriving, 'is-completed': completed && !resting }" :data-repeat="todo.repeat ? (resting ? 'resting' : 'live') : undefined">
    <!-- A left swipe opens the row on Delete, or Dismiss on an idea, as iOS Mail does: only a tap on it acts. -->
    <div class="todo-row-swipe is-left" :class="[idea ? 'is-dismiss' : 'is-delete', { 'is-shown': offset < 0 }]">
      <button
        class="todo-row-action"
        type="button"
        :inert="opened !== 'left'"
        :aria-label="`${idea ? 'Dismiss' : 'Delete'}: ${row.title}`"
        :data-todo-action="idea ? 'dismiss' : 'delete'"
        @click="act"
      >
        <X v-if="idea" aria-hidden="true" />
        <Trash2 v-else aria-hidden="true" />
        <span>{{ idea ? 'Dismiss' : 'Delete' }}</span>
      </button>
    </div>
    <div class="todo-row-swipe is-right" :class="[completed ? 'is-undone' : 'is-done', { 'is-shown': offset > 0 }]" aria-hidden="true">
      <RotateCcw v-if="completed" />
      <Check v-else />
      <span>{{ completed ? 'Not done' : 'Done' }}</span>
    </div>
    <div
      class="todo-row-face"
      :style="offset !== 0 ? { transform: `translateX(${offset}px)`, transition: dragging ? 'none' : undefined } : undefined"
      @touchstart="gestures.onTouchStart"
      @touchmove="gestures.onTouchMove"
      @touchend="gestures.onTouchEnd"
      @touchcancel="gestures.reset"
    >
      <span v-if="resting" class="todo-row-idea" aria-hidden="true">
        <Repeat />
      </span>
      <span v-else-if="notYet" class="todo-row-glyph" aria-hidden="true" data-todo-not-yet>
        <InboxGlyph state="not_yet" />
      </span>
      <span v-else-if="idea" class="todo-row-idea" aria-hidden="true" :data-todo-source="todo.source ?? undefined">
        <Mail v-if="todo.source === 'mail'" />
        <Lightbulb v-else />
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
        <!-- Resolved, as Duet: a quiet grey check circle, never a bright filled box. -->
        <svg v-if="completed" class="todo-row-resolved" viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="8.25" /><path d="M6.6 10.2l2.4 2.4 4.5-4.8" /></svg>
        <span v-else class="todo-row-box" :class="{ 'is-ready': checklistDone }" aria-hidden="true" />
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
          <span v-if="(todo.started && !completed) || (completed && time) || (resting && time) || row.unread" class="todo-row-when">
            <kbd v-if="shortcut" class="todo-row-shortcut" :aria-label="`Command ${shortcut}`">⌘{{ shortcut }}</kbd>
            <span v-if="row.unread" class="todo-row-dot" />
            <span v-if="row.unread" class="sr-only">Unread,</span>
            <Repeat v-if="todo.repeat && !resting" class="todo-row-repeat-mark" aria-hidden="true" />
            <span v-if="todo.repeat && !resting" class="sr-only">Repeats {{ todo.repeat.when }},</span>
            <span>{{ time }}</span>
          </span>
        </span>
        <!-- One line under the title, as Duet's: its state and line, then its channel at the right end. An idea's why comes first. -->
        <span v-if="idea && why" class="todo-row-why">{{ why }}</span>
        <span v-if="lineParts.length > 0 || channel" class="todo-row-line">
          <span v-if="lineParts.length > 0" class="todo-row-line-text" :class="{ 'is-fitted': fitted }" :data-todo-checklist="todo.checklist ? `${todo.checklist.done}/${todo.checklist.total}` : undefined">
            <template v-for="(part, index) in lineParts" :key="index">
              <span v-if="index > 0" class="todo-row-sep" :aria-hidden="part.joiner ? undefined : 'true'">{{ part.joiner ?? ' · ' }}</span>
              <span :class="[part.tone ? `is-${part.tone}` : undefined, { 'is-shrink': part.shrink }]"><Check v-if="part.tick" class="todo-row-line-tick" aria-hidden="true" />{{ part.text }}</span>
            </template>
          </span>
          <TaskChannelTag v-if="channel" :channel="channel" />
        </span>
      </button>
      <button
        v-if="todo.startable"
        class="todo-row-start"
        type="button"
        :aria-label="starting ? `Starting ${row.title}` : `Start ${row.title}: Claude starts on it now`"
        :disabled="saving || starting"
        data-todo-start
        @click="emit('start')"
      >
        {{ starting ? 'Starting…' : 'Start' }}
      </button>
      <!-- What it made last, as Duet's small card under the row, joined to its glyph by a thread. -->
      <template v-if="made">
        <span class="todo-row-thread" aria-hidden="true" />
        <span class="todo-row-made-place">
          <button class="todo-row-made" type="button" :aria-label="`Open ${made.label}, ${madeKind(made)}`" data-todo-made @click="emit('openMade')">
            <span class="todo-row-made-tile" aria-hidden="true"><component :is="madeIcon" /></span>
            <span class="todo-row-made-text">
              <span class="todo-row-made-title">{{ made.label }}</span>
              <span class="todo-row-made-kind">{{ madeKind(made) }}</span>
            </span>
          </button>
        </span>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, FileText, Globe, Hourglass, Image, Lightbulb, Mail, Repeat, RotateCcw, Trash2, X } from '@lucide/vue'
import type { Channel } from '../../../types/channels'
import type { MadeItem } from '../../../types/made'
import type { InboxTone } from '../../../utils/notificationActivity'
import type { TaskChecklist, TaskRow, TaskTodo } from '../../../utils/tasksView'
import { TASK_STATE_TONES } from '../../../utils/taskStates'
import { madeKind } from '../chat/madeFiles'
import InboxGlyph from '../inbox/InboxGlyph.vue'
import { useRowGestures } from '../inbox/useRowGestures'
import TaskChannelTag from './TaskChannelTag.vue'

/**
 * A to-do in Tasks, as in Duet's list: one line for Jo about what matters now, under the title,
 * and the mark of its state (taskStates.ts).
 * - His own to-do: a square tick box, its due date and its line or note, and a Start pill when he
 *   jotted it down himself. With a checklist, how far it has got and the next item with its date,
 *   "1 of 8 · Next: Book the rental car, Sun 20 Dec", whose words give way so the date shows; once
 *   every item is ticked, "All 8 done" and the tick box stand out, for him to close it.
 * - A chat's idea: Duet's lightbulb and why it matters, two lines and no state word: only an idea
 *   that nobody started has a lightbulb.
 * - Queued: an hourglass and why it waits ("Starts once the current work is done").
 * - Started: its state's glyph, its state word and its line ("Ready for review · Your unsubscribe
 *   reply to Citibank is ready to send").
 * - Not yet: a grey clock and when it comes back ("Not yet · Back Mon 21 Dec, 9:00 AM"); back, it is
 *   as it was, with a dot until Jo opens it.
 * - Done: a quiet grey check circle and who ticked it off when it was Jo ("Done by you"), else
 *   "Done", then the line it ended with; the title stays as it was, never struck through.
 * - Repeating, between runs: a repeat glyph and one line, its latest result with when it came as
 *   the time, or "Last run failed" and why, or before any run has finished, when it runs next;
 *   while a run is live or its result waits for review, its state's row with a small repeat mark.
 * On Everything's list a row from another channel ends its line with that channel ("#holiday-plans",
 * in its icon and colour); an idea from mail has a mail glyph in place of the lightbulb; an idea and
 * Jo's own jotted to-do have a Start pill that starts it at once; and the newest thing a task made
 * shows as a small card under the row, joined to its glyph by a thread, that opens its preview.
 * Rows name no chat: who and which chat are on the task's page. A tap or a long press opens the
 * task. A swipe to the right ticks it off at once, which clears a result waiting for review. A swipe
 * to the left never acts by itself: it opens the row on Delete, or Dismiss on an idea, and only a
 * tap on that button deletes the task or resolves the idea as Dismissed, each with a few seconds to
 * undo (useTasksUndo).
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
  /** Asked to start; its chat hasn't started yet. */
  starting?: boolean
  shortcut?: number
  /** On Everything's list, the channel of a task from another channel. */
  channel?: Pick<Channel, 'name' | 'icon' | 'color'> | null
  /** The newest page, document or picture the task made, for the card under it. */
  made?: MadeItem | null
}>(), { arriving: false, saving: false, starting: false, shortcut: 0, channel: null, made: null })

const emit = defineEmits<{
  (event: 'open'): void
  (event: 'details'): void
  (event: 'toggle'): void
  (event: 'start'): void
  /** Delete, tapped on a row a left swipe opened. */
  (event: 'delete'): void
  /** Dismiss, in Delete's place on an idea: it is dismissed, not deleted. */
  (event: 'dismiss'): void
  (event: 'openMade'): void
}>()

const todo = computed(() => props.todo)
const completed = computed(() => todo.value.stage === 'done')
/** A repeating task between runs: its glyph and one line, done or not (tasksView's restingRowLine). */
const resting = computed(() => todo.value.repeat?.resting === true)
/** Put off with Not yet: a grey clock and when it comes back, whatever it was. */
const notYet = computed(() => props.row.state === 'not_yet')
/** A chat's idea nobody started: Duet's lightbulb and why it matters, which is the row's line. */
const idea = computed(() => todo.value.stage === 'suggested' && !resting.value && !notYet.value)
/** Queued: the chat that queued it starts it itself, so an hourglass rather than a lightbulb or Start. */
const queued = computed(() => todo.value.stage === 'queued' && !notYet.value)
const why = computed(() => props.row.update)
/** A started task still open shows its chat's glyph: working, waiting on Jo, ready for review. */
const live = computed(() => todo.value.started && !completed.value)

/**
 * One part of the row's line: its words and tone; `joiner` in place of " · " before it; `shrink`
 * for the part that gives way, cut short, so the parts after it stay in view; `tick` for a check.
 */
type LinePart = { text: string; tone?: InboxTone | 'overdue'; joiner?: string; shrink?: boolean; tick?: boolean }

/** Every item of the row's checklist is ticked off: its "All 8 done" and tick box stand out. */
const checklistDone = computed(() => Boolean(todo.value.checklist && !todo.value.checklist.next && !completed.value))
/** The line's parts sit in a row that cuts the next item's words short, rather than fading the end. */
const fitted = computed(() => Boolean(todo.value.checklist) && !completed.value && todo.value.stage === 'todo')

/**
 * "1 of 8 · Next: Book the rental car, Sun 20 Dec", after its own date when that comes first; "All 8
 * done". The comma goes with the item's words, so an item cut short reads "Book the renta… Sun 20 Dec".
 */
function checklistParts(checklist: TaskChecklist, dueParts: LinePart[]): LinePart[] {
  const next = checklist.next
  if (!next) return [...dueParts, { text: checklist.total > 1 ? `All ${checklist.total.toString()} done` : '1 of 1 done', tone: 'ready', tick: true }]
  const ownFirst = dueParts.length > 0 && dueParts[0]?.text !== next.due?.label
  return [
    ...(ownFirst ? dueParts : []),
    { text: `${checklist.done.toString()} of ${checklist.total.toString()}` },
    { text: `Next: ${next.text}${next.due ? ',' : ''}`, shrink: true },
    ...(next.due ? [{ text: next.due.label, tone: next.due.overdue ? 'overdue' as const : undefined, joiner: ' ' }] : []),
  ]
}

const lineParts = computed<LinePart[]>(() => {
  // Its latest result, or "Last run failed · Claude isn't signed in…", or when it runs next.
  if (resting.value) {
    const failed: LinePart[] = props.row.stateLabel ? [{ text: props.row.stateLabel, tone: 'danger' }] : []
    return [...failed, ...(props.row.update ? [{ text: props.row.update }] : [])]
  }
  // "Done by you · Your unsubscribe reply to Citibank is ready to send", or "Done", quiet.
  if (completed.value) return [{ text: props.row.stateLabel }, ...(props.row.update ? [{ text: props.row.update }] : [])].filter((part) => part.text)
  // "Not yet · Back Mon 21 Dec, 9:00 AM", quiet: when it comes back says it all.
  if (notYet.value) return [{ text: props.row.stateLabel }, ...(props.row.update ? [{ text: props.row.update }] : [])]
  const due = todo.value.due
  const dueParts: LinePart[] = due ? [{ text: due.label, tone: due.overdue ? 'overdue' : undefined }] : []
  // An idea's why takes two lines of its own; its due date follows on the line under it.
  if (idea.value) return dueParts
  // "Working · Comparing winter cars for 23 to 30 Jan", "Queued · Starts once the current work is done".
  if (todo.value.stage !== 'todo') {
    const tone = TASK_STATE_TONES[props.row.state]
    const state: LinePart[] = props.row.stateLabel ? [{ text: props.row.stateLabel, tone: tone === 'quiet' ? undefined : tone }] : []
    return [...state, ...(props.row.update ? [{ text: props.row.update }] : []), ...(todo.value.started ? [] : dueParts)]
  }
  // Jo's checklist: how far it has got and what's next, which say more than its note.
  if (todo.value.checklist) return checklistParts(todo.value.checklist, dueParts)
  // Jo's own: its due date, then its line, else its note.
  const said = props.row.update || todo.value.item.note?.trim()
  return [...dueParts, ...(said ? [{ text: said }] : [])]
})

const mainLabel = computed(() => `${resting.value ? 'Repeating task' : notYet.value ? 'Put off' : idea.value ? 'Idea' : queued.value ? 'Queued task' : 'Task'}: ${props.row.title}`)

const madeIcon = computed(() => {
  const preview = props.made?.preview
  if (props.made?.url || preview === 'html') return Globe
  return preview === 'image' || preview === 'svg' ? Image : FileText
})

const rowRef = ref<HTMLElement | null>(null)
const gestures = useRowGestures({
  canLongPress: () => !props.saving,
  // Between runs a repeating task has nothing to tick off: its runs reopen it and its chat finishes it.
  canSwipe: (direction) => !props.saving && !(resting.value && direction === 'right'),
  onLongPress: () => emit('details'),
  // Done or Not done at once: frequent, and as easily undone.
  onSwipe: (direction) => { if (direction === 'right') emit('toggle') },
  // A slip of the thumb must never delete a task, and with it stop its chat: the left swipe only opens the row.
  holdOpen: { ways: ['left'], row: rowRef },
})
const { offset, dragging, opened } = gestures

/** The button a left swipe shows: Delete, or Dismiss on an idea. */
function act(): void {
  gestures.reset()
  if (idea.value) emit('dismiss')
  else emit('delete')
}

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

/* Both ways' backgrounds fill the row, so neither takes a touch: only the Delete button does. */
.todo-row-swipe {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  font-weight: 600;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}

.todo-row-swipe.is-shown {
  opacity: 1;
}

/* Behind the row as a left swipe opens it: Delete in red, or Dismiss in grey, at the edge it opens from. */
.todo-row-swipe.is-left {
  justify-content: flex-end;
}

.todo-row-swipe.is-delete {
  background: var(--status-danger);
  color: #fff;
}

.todo-row-swipe.is-dismiss {
  background: var(--surface-active);
  color: var(--text-primary);
}

/* Full height, as wide as the row opens (OPEN_WIDTH in rowGesture.ts). */
.todo-row-action {
  display: inline-flex;
  width: 88px;
  flex: none;
  flex-direction: column;
  align-items: center;
  align-self: stretch;
  justify-content: center;
  gap: 4px;
  color: inherit;
  font-size: 13px;
  font-weight: 600;
  pointer-events: auto;
  -webkit-tap-highlight-color: transparent;
}

.todo-row-action:active {
  background: rgba(0, 0, 0, 0.12);
}

.todo-row-action:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -5px;
}

.todo-row-swipe .todo-row-action svg {
  width: 20px;
  height: 20px;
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
  flex-wrap: wrap;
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

.todo-row-resolved {
  flex: none;
  margin-top: -1px;
  color: var(--text-tertiary);
}

.todo-row-check:focus-visible {
  outline: none;
}

.todo-row-check:focus-visible .todo-row-box,
.todo-row-check:focus-visible .todo-row-resolved {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-row-check:focus-visible .todo-row-resolved {
  border-radius: var(--radius-pill);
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
  color: var(--text-secondary);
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
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 3px;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  line-height: 20px;
}

/* On a line of its own, as under an idea's why, the tag may take the line. */
.todo-row-line > .task-channel-tag:only-child {
  max-width: 100%;
}

.todo-row-line-text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
}

/* A checklist's line: the next item's words give way, cut with "…", so its date stays in view. */
.todo-row-line-text.is-fitted {
  display: flex;
  align-items: baseline;
  -webkit-mask-image: none;
  mask-image: none;
}

.todo-row-line-text.is-fitted > * {
  flex: none;
  white-space: pre;
}

.todo-row-line-text.is-fitted > .is-shrink {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.todo-row-line-tick {
  display: inline-block;
  width: 15px;
  height: 15px;
  margin: 0 4px -2px 0;
  stroke-width: 2.4;
}

/* Every item ticked: the box rings in the ready colour, for Jo to close the to-do. */
.todo-row-box.is-ready {
  box-shadow: inset 0 0 0 2px var(--status-ready);
}

/* The thread from the row's glyph down and across to the card of what it made. */
.todo-row-thread {
  position: absolute;
  top: 38px;
  bottom: 35px;
  left: 27px;
  width: 21px;
  border-bottom: 1.5px solid var(--border-strong);
  border-left: 1.5px solid var(--border-strong);
  border-bottom-left-radius: 10px;
  pointer-events: none;
}

.todo-row-made-place {
  display: flex;
  flex-basis: 100%;
  padding: 0 16px 12px 52px;
}

.todo-row-made {
  display: inline-flex;
  min-width: 0;
  max-width: min(100%, 300px);
  height: 46px;
  align-items: center;
  gap: 10px;
  padding: 0 14px 0 8px;
  border-radius: 13px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.todo-row-made-tile {
  display: inline-flex;
  width: 30px;
  height: 30px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.todo-row-made-tile svg {
  width: 16px;
  height: 16px;
}

.todo-row-made-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.todo-row-made-title,
.todo-row-made-kind {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.todo-row-made-title {
  font-size: 14px;
  font-weight: 500;
  line-height: 18px;
}

.todo-row-made-kind {
  color: var(--text-tertiary);
  font-size: 12.5px;
  line-height: 16px;
}

.todo-row-made:active {
  background: var(--surface-hover);
}

.todo-row-made:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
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

  .todo-row-start:hover:not(:disabled) {
    background: var(--surface-inverse);
    box-shadow: none;
    color: var(--content-bg);
  }

  .todo-row-made:hover {
    background: var(--surface-hover);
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
