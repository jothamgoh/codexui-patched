<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, Circle, CircleAlert, CircleCheck, CircleDashed, Lightbulb, ListTodo, MessageSquare, Trash2 } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import type { UiTodoToolCall } from '../../../types/codex'
import { todoLinkState } from '../../../utils/inboxTasks'
import { firstSentences } from './chatDetails'
import { formatDue } from './useChatTodos'

/**
 * What a chat did with Jo's tasks. A task it added reads as Duet's suggestion: a lightbulb,
 * the task's title underlined in the link colour, and the first line of why it matters under
 * it; the glyph follows the task (a dashed ring once started, a tick once done) and a tap opens
 * its task page. Other calls stay one line: "✓ Marked done: …" or "Your tasks (3) ›".
 */
const props = defineProps<{
  call: UiTodoToolCall
  /** The to-do the call names, as it is now, when the list has it. */
  todo: TodoItem | null
}>()

defineEmits<{ open: [] }>()

const text = computed(() => props.todo?.text || props.call.text || 'a task')
/** An added or started task shows as a link to it, as Duet lists the tasks a chat made. */
const suggestion = computed(() => (props.call.action === 'add' || props.call.action === 'start') && props.call.status === 'completed')
const state = computed(() => props.todo ? todoLinkState(props.todo) : 'open')
const why = computed(() => {
  const note = props.todo ? props.todo.note : props.call.note
  return note ? firstSentences(note, 1, 180) : ''
})
const due = computed(() => formatDue(props.todo ? props.todo.dueAtIso : props.call.dueAtIso))

const presentation = computed(() => {
  const call = props.call
  const withDue = (words: string) => due.value ? `${words} · ${due.value}` : words
  if (call.status === 'failed') return { icon: CircleAlert, tone: 'failed', label: `Couldn't update your tasks${call.resultText ? `: ${call.resultText}` : ''}` }
  if (call.status === 'inProgress') {
    const running: Record<string, string> = { add: 'Adding a task…', start: 'Starting a task…', message: 'Sending the task a follow-up…', complete: 'Marking a task done…', list: 'Checking your tasks…' }
    return { icon: Circle, tone: 'running', label: running[call.action] ?? 'Updating your tasks…' }
  }
  switch (call.action) {
    // A task's own chat ends or reopens its task without naming it.
    case 'complete': return { icon: CircleCheck, tone: 'done', label: props.todo || call.text ? `Marked done: ${text.value}` : 'Marked this task done' }
    case 'reopen': return { icon: Circle, tone: 'open', label: props.todo || call.text ? withDue(`Reopened: ${text.value}`) : 'Reopened this task' }
    // A task's own chat updates its task without naming it.
    case 'update': return { icon: Circle, tone: 'open', label: props.todo || call.text ? withDue(`Updated: ${text.value}`) : 'Updated this task' }
    case 'message': return { icon: MessageSquare, tone: 'open', label: `Sent a follow-up to ${props.todo || call.text ? text.value : 'a task'}` }
    case 'delete': return { icon: Trash2, tone: 'muted', label: `Deleted: ${text.value}` }
    default: return { icon: ListTodo, tone: 'muted', label: call.count === null ? 'Your tasks' : `Your tasks (${String(call.count)})` }
  }
})
</script>

<template>
  <button v-if="suggestion" type="button" class="todo-suggestion" :data-state="state" data-todo-row @click="$emit('open')">
    <span class="todo-suggestion-glyph" aria-hidden="true">
      <CircleCheck v-if="state === 'done'" />
      <CircleDashed v-else-if="state === 'started'" />
      <Lightbulb v-else />
    </span>
    <span class="todo-suggestion-text">
      <span class="sr-only">{{ call.action === 'start' ? 'Started a task: ' : 'Added a task: ' }}</span>
      <span class="todo-suggestion-title">{{ text }}</span>
      <span v-if="why || due" class="todo-suggestion-why"><template v-if="due">{{ due }}<template v-if="why"> · </template></template>{{ why }}</span>
    </span>
  </button>
  <button v-else type="button" class="todo-row" :data-tone="presentation.tone" data-todo-row @click="$emit('open')">
    <component :is="presentation.icon" class="todo-row-icon" aria-hidden="true" />
    <span class="todo-row-label">{{ presentation.label }}</span>
    <ChevronRight class="todo-row-chevron" aria-hidden="true" />
  </button>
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

.todo-row {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 10px;
  max-width: 100%;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-subtle, var(--border-strong));
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 0.9375rem;
  line-height: 1.35;
  text-align: left;
}

.todo-row:hover {
  background: var(--surface-hover);
}

.todo-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-row-icon {
  flex: none;
  width: 18px;
  height: 18px;
  color: var(--text-secondary);
}

.todo-row[data-tone='done'] .todo-row-icon {
  color: var(--status-ready);
}

.todo-row[data-tone='failed'] {
  color: var(--status-danger);
}

.todo-row[data-tone='failed'] .todo-row-icon {
  color: var(--status-danger);
}

.todo-row[data-tone='running'] .todo-row-icon {
  color: var(--status-working, #6da7ec);
}

.todo-row-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.todo-row-chevron {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--text-tertiary);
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
