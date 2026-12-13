<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MessageCircle } from '@lucide/vue'
import { todoPageHref } from '../../../api/chatTasks'
import { useHomeDirectory } from '../../../composables/useHomeDirectory'
import { useTaskStates } from '../../../composables/useTaskStates'
import type { InboxTone } from '../../../utils/notificationActivity'
import { taskLiveState } from '../../../utils/tasksView'
import type { TaskNote, TaskNoteEvent } from '../../../utils/taskNotes'
import { plainProse } from './plainProse'

/**
 * A [Task] note in a chat that follows the task, as Duet's channel feed shows a task's update:
 * a connector header naming the task and how it is doing now ("Book the Nagano rental car ·
 * Working"), which opens the task, and under it the start of the task's reply in a bubble, as
 * plain prose, a few lines until expanded.
 */
const props = defineProps<{
  note: TaskNote
}>()

/** What the note said happened, for a task the app no longer knows. */
const EVENT_STATES: Record<TaskNoteEvent, { label: string; tone: InboxTone }> = {
  finished: { label: 'Ready for review', tone: 'ready' },
  failed: { label: 'Failed', tone: 'danger' },
  done: { label: 'Done', tone: 'quiet' },
  deleted: { label: 'Deleted', tone: 'quiet' },
}

const taskStates = useTaskStates()
const row = computed(() => taskStates?.rowsById.value.get(props.note.todoId) ?? null)
const deleted = computed(() => props.note.event === 'deleted' || (taskStates !== null && row.value === null && taskStates.rowsById.value.size > 0))
/** The task's state now, not when the note was written: a later reply may have it working again. */
const state = computed(() => deleted.value ? EVENT_STATES.deleted : row.value ? taskLiveState(row.value) : EVENT_STATES[props.note.event])
const title = computed(() => row.value?.title || props.note.title)
const homeDirectory = useHomeDirectory()
/** The reply's words without its markdown, its paths under the home folder as `~/…`. */
const excerpt = computed(() => plainProse(props.note.excerpt, homeDirectory.value))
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
watch(excerpt, () => void nextTick(measure))
</script>

<template>
  <div class="task-update" :data-event="note.event" :data-tone="state.tone" data-task-update>
    <a
      v-if="!deleted"
      class="task-update-head"
      :href="todoPageHref(note.todoId)"
      :data-todo-link="note.todoId"
      :aria-label="`${title}, ${state.label}. Open the task.`"
    >
      <span class="task-update-connector" aria-hidden="true" />
      <MessageCircle class="task-update-icon" aria-hidden="true" />
      <span class="task-update-title">{{ title }}</span>
      <span class="task-update-sep" aria-hidden="true">·</span>
      <span class="task-update-word">{{ state.label }}</span>
    </a>
    <p v-else class="task-update-head is-gone">
      <span class="task-update-connector" aria-hidden="true" />
      <MessageCircle class="task-update-icon" aria-hidden="true" />
      <span class="task-update-title">{{ title }}</span>
      <span class="task-update-sep" aria-hidden="true">·</span>
      <span class="task-update-word">Deleted</span>
    </p>
    <div v-if="excerpt" class="task-update-bubble">
      <p ref="excerptRef" class="task-update-excerpt" :class="{ 'is-clamped': !expanded }">{{ excerpt }}</p>
      <button
        v-if="clamps || expanded"
        type="button"
        class="task-update-more"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? 'Show less' : 'Show more' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.task-update {
  display: flex;
  width: 100%;
  max-width: var(--conversation-readable-width, 100%);
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

/* Duet's connector: a thin hook from the feed's edge into the task's name. */
.task-update-head {
  position: relative;
  display: flex;
  min-height: 44px;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 0 4px 0 26px;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
}

:root body a.task-update-head[data-todo-link] {
  color: var(--text-secondary);
  text-decoration: none;
}

.task-update-connector {
  position: absolute;
  top: 50%;
  left: 8px;
  width: 12px;
  height: 22px;
  border-top: 1.5px solid var(--text-faint);
  border-left: 1.5px solid var(--text-faint);
  border-top-left-radius: 9px;
}

.task-update-icon {
  width: 17px;
  height: 17px;
  flex: none;
  stroke-width: 1.8;
}

.task-update-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

a.task-update-head:hover .task-update-title {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.task-update-head.is-gone .task-update-title {
  text-decoration: line-through;
  text-decoration-color: color-mix(in srgb, currentColor 50%, transparent);
}

.task-update-sep {
  flex: none;
  color: var(--text-faint);
}

.task-update-word {
  flex: none;
  white-space: nowrap;
}

.task-update[data-tone='working'] .task-update-word { color: var(--status-working); }
.task-update[data-tone='ready'] .task-update-word { color: var(--status-ready); }
.task-update[data-tone='attention'] .task-update-word { color: var(--status-attention); }
.task-update[data-tone='danger'] .task-update-word { color: var(--status-danger); }
.task-update[data-tone='quiet'] .task-update-word { color: var(--text-tertiary); }

.task-update-head:focus-visible {
  border-radius: 12px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* The task's reply, in a card shaped as the conversation's reply cards are. */
.task-update-bubble {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 15px;
  border-radius: 18px;
  background: var(--bubble-assistant-bg);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.5;
}

html[data-theme='dark'] .task-update-bubble {
  box-shadow: none;
}

.task-update-excerpt {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.task-update-excerpt.is-clamped {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
  line-clamp: 5;
}

.task-update-more {
  align-self: flex-start;
  min-height: 36px;
  margin: 0 0 -6px;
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
