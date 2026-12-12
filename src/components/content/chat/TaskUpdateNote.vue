<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { todoPageHref } from '../../../api/chatTasks'
import { chatPageHref } from '../../../utils/taskLinks'
import type { TaskNote, TaskNoteEvent } from '../../../utils/taskNotes'

/**
 * A [Task] note in the chat that follows the task, shown as Duet shows a session it follows: a
 * status glyph, the task as a link to its page, what happened in a coloured word, "Open chat",
 * and the start of the chat's reply, a few lines until expanded.
 */
const props = defineProps<{
  note: TaskNote
  /** The task's chat when the note does not name it, as done and deleted notes do not. */
  chatId?: string
}>()

const WORDS: Record<TaskNoteEvent, string> = {
  finished: 'Finished',
  failed: 'Stopped with an error',
  done: 'Done',
  deleted: 'Deleted',
}

const word = computed(() => WORDS[props.note.event])
const chat = computed(() => props.note.chatId || props.chatId || '')
const expanded = ref(false)
const clamps = ref(false)
const excerptRef = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null

/** Whether the excerpt runs past its clamp, so the toggle is worth showing. */
function measure(): void {
  const element = excerptRef.value
  if (!element || expanded.value) return
  clamps.value = element.scrollHeight > element.clientHeight + 1
}

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined' && excerptRef.value) {
    observer = new ResizeObserver(measure)
    observer.observe(excerptRef.value)
  }
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.note.excerpt, () => void nextTick(measure))
</script>

<template>
  <div class="task-update" :data-event="note.event" data-task-update>
    <span class="task-update-glyph" aria-hidden="true">
      <svg v-if="note.event === 'finished' || note.event === 'done'" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" /><path d="M6.4 10.3l2.4 2.3 4.8-4.9" /></svg>
      <svg v-else-if="note.event === 'failed'" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" /><path d="M10 6.2v4.6M10 13.6v.2" /></svg>
      <svg v-else viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" /><path d="M6.6 13.4l6.8-6.8" /></svg>
    </span>
    <div class="task-update-body">
      <p class="task-update-head">
        <span class="task-update-what">
          <a
            v-if="note.event !== 'deleted'"
            class="md-task-link task-update-title"
            :href="todoPageHref(note.todoId)"
            :data-todo-link="note.todoId"
          >{{ note.title }}</a>
          <span v-else class="task-update-title">{{ note.title }}</span>
          <span class="task-update-sep" aria-hidden="true"> · </span>
          <span class="task-update-word">{{ word }}</span>
        </span>
        <a v-if="chat" class="md-chat-link task-update-open" :href="chatPageHref(chat)" :data-thread-link="chat">Open chat</a>
      </p>
      <template v-if="note.excerpt">
        <p ref="excerptRef" class="task-update-excerpt" :class="{ 'is-clamped': !expanded }">{{ note.excerpt }}</p>
        <button
          v-if="clamps || expanded"
          type="button"
          class="task-update-more"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ expanded ? 'Show less' : 'Show more' }}
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.task-update {
  display: flex;
  gap: 10px;
  width: 100%;
  max-width: var(--conversation-readable-width, 100%);
  min-width: 0;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 22px;
}

.task-update-glyph {
  display: inline-flex;
  width: 20px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
}

.task-update-glyph svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.task-update[data-event='finished'] .task-update-glyph circle {
  fill: color-mix(in srgb, var(--status-ready) 18%, transparent);
  stroke: none;
}

.task-update[data-event='finished'] .task-update-glyph path {
  stroke: var(--status-ready);
}

.task-update[data-event='done'] .task-update-glyph circle {
  fill: color-mix(in srgb, var(--text-tertiary) 18%, transparent);
  stroke: none;
}

.task-update[data-event='done'] .task-update-glyph path {
  stroke: var(--text-tertiary);
}

.task-update[data-event='failed'] .task-update-glyph circle {
  fill: color-mix(in srgb, var(--status-danger) 18%, transparent);
  stroke: none;
}

.task-update[data-event='failed'] .task-update-glyph path {
  stroke: var(--status-danger);
  stroke-width: 2;
}

.task-update[data-event='deleted'] .task-update-glyph svg {
  stroke: var(--text-faint);
  stroke-width: 1.6;
}

.task-update-body {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

/* "Open chat" follows on the same line when it fits, else starts the next one, as Duet's "Open session" does. */
.task-update-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 14px;
  margin: 0;
  overflow-wrap: anywhere;
}

.task-update-what {
  min-width: 0;
}

.task-update-title:not(a) {
  color: var(--text-secondary);
  text-decoration: line-through;
  text-decoration-color: color-mix(in srgb, currentColor 50%, transparent);
}

.task-update-sep {
  color: var(--text-faint);
}

.task-update-word {
  font-weight: 600;
}

.task-update[data-event='finished'] .task-update-word {
  color: var(--status-ready);
}

.task-update[data-event='failed'] .task-update-word {
  color: var(--status-danger);
}

.task-update[data-event='done'] .task-update-word,
.task-update[data-event='deleted'] .task-update-word {
  color: var(--text-tertiary);
}

/* The chat link reads as an action, not as underlined prose. */
:root body a.md-chat-link.task-update-open[data-thread-link] {
  text-decoration: none;
  white-space: nowrap;
}

.task-update-excerpt {
  margin: 2px 0 0;
  color: var(--text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.task-update-excerpt.is-clamped {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
}

.task-update-more {
  align-self: flex-start;
  min-height: 32px;
  margin: -4px 0 -6px;
  padding: 4px 0;
  border: 0;
  background: none;
  color: var(--text-tertiary);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.task-update-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 6px;
}

@media (hover: hover) and (pointer: fine) {
  .task-update-more:hover {
    color: var(--text-secondary);
  }
}
</style>
