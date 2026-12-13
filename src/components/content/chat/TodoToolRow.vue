<script setup lang="ts">
import { computed } from 'vue'
import { Circle, CircleCheck, CircleDashed, Lightbulb, Square } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import type { UiTodoToolCall } from '../../../types/codex'
import { useTaskStates } from '../../../composables/useTaskStates'
import { isSuggestedTodo, todoLinkState } from '../../../utils/inboxTasks'
import InboxGlyph from '../inbox/InboxGlyph.vue'
import { firstSentences } from './chatDetails'
import { formatDue } from './useChatTodos'

/**
 * A task a chat added or started, as Duet lists the tasks a chat made: a glyph, the task's title
 * underlined in the link colour, and the first line of why it matters under it; a tap opens its
 * task page. The glyph follows the task: a lightbulb for an idea, a square for the user's own
 * to-do, once started its live state as its Tasks row draws it (working, needs you, ready for
 * review, idle), a tick once done. Everything else a chat does with tasks is
 * part of its work and folds into the work log (isTaskBookkeeping); a call on its way shows a
 * quiet line where its link will be.
 */
const props = defineProps<{
  call: UiTodoToolCall
  /** The to-do the call names, as it is now, when the list has it. */
  todo: TodoItem | null
}>()

defineEmits<{ open: [] }>()

const text = computed(() => props.todo?.text || props.call.text || 'a task')
const linked = computed(() => props.call.status === 'completed')
const taskStates = useTaskStates()
/** A started task's live state, as its Tasks row shows it; null when it isn't started or isn't known here. */
const live = computed(() => props.todo?.threadId && !props.todo.completedAtIso ? taskStates?.rowsById.value.get(props.todo.id)?.state ?? null : null)
const state = computed(() => props.todo ? todoLinkState(props.todo, live.value) : 'open')
/** The user's own to-do, which a chat wrote down for them, rather than an idea of the chat's. */
const theirs = computed(() => props.todo ? !isSuggestedTodo(props.todo) && !props.todo.threadId : false)
const why = computed(() => {
  const note = props.todo ? props.todo.note : props.call.note
  return note ? firstSentences(note, 1, 180) : ''
})
const due = computed(() => formatDue(props.todo ? props.todo.dueAtIso : props.call.dueAtIso))
const running = computed(() => props.call.action === 'start' ? 'Starting a task…' : 'Adding a task…')
</script>

<template>
  <button v-if="linked" type="button" class="todo-suggestion" :data-state="state" data-todo-row @click="$emit('open')">
    <span class="todo-suggestion-glyph" aria-hidden="true">
      <CircleCheck v-if="state === 'done'" />
      <InboxGlyph v-else-if="live" :state="live" />
      <CircleDashed v-else-if="state === 'started'" />
      <Square v-else-if="theirs" />
      <Lightbulb v-else />
    </span>
    <span class="todo-suggestion-text">
      <span class="sr-only">{{ call.action === 'start' ? 'Started a task: ' : theirs ? 'Added a to-do for you: ' : 'Added an idea: ' }}</span>
      <span class="todo-suggestion-title">{{ text }}</span>
      <span v-if="why || due" class="todo-suggestion-why"><template v-if="due">{{ due }}<template v-if="why"> · </template></template>{{ why }}</span>
    </span>
  </button>
  <p v-else class="todo-row" data-tone="running" data-todo-row>
    <Circle class="todo-row-icon" aria-hidden="true" />
    <span class="todo-row-label">{{ running }}</span>
  </p>
</template>

<style scoped>
/* Laid out like a list item of the reply above it: a glyph in the margin, then the link. */
.todo-suggestion {
  display: flex;
  align-self: stretch;
  align-items: flex-start;
  gap: 10px;
  max-width: 100%;
  min-height: 44px;
  margin: 0 -8px;
  padding: 6px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.todo-suggestion:active {
  background: var(--surface-hover);
}

.todo-suggestion:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-suggestion-glyph {
  display: inline-flex;
  width: 22px;
  height: 24px;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--status-working);
}

.todo-suggestion-glyph svg {
  width: 19px;
  height: 19px;
}

.todo-suggestion[data-state='done'] .todo-suggestion-glyph {
  color: var(--status-ready);
}

.todo-suggestion-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.todo-suggestion-title {
  color: var(--status-working);
  font-size: 1rem;
  line-height: 1.5;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-decoration-color: color-mix(in srgb, currentColor 55%, transparent);
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}

.todo-suggestion-why {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--text-secondary);
  font-size: 0.9375rem;
  line-height: 1.45;
}

/* A task on its way: a quiet line where its link will be. */
.todo-row {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 10px;
  max-width: 100%;
  min-height: 40px;
  margin: 0;
  padding: 0 12px;
  color: var(--text-secondary);
  font-size: 0.9375rem;
  line-height: 1.35;
}

.todo-row-icon {
  flex: none;
  width: 18px;
  height: 18px;
  color: var(--status-working, #6da7ec);
}

.todo-row-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

@media (hover: hover) and (pointer: fine) {
  .todo-suggestion:hover {
    background: var(--surface-hover);
  }

  .todo-suggestion:hover .todo-suggestion-title {
    text-decoration-color: currentColor;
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
