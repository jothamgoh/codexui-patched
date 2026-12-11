<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, Circle, CircleCheck, CircleAlert, ListTodo, Trash2 } from '@lucide/vue'
import type { UiTodoToolCall } from '../../../types/codex'
import { formatDue } from './useChatTodos'

/**
 * What a chat did with Jo's to-dos, as in Duet: "◯ Added to your to-dos: Review
 * the ideas doc · Sun 13 Dec", "✓ Completed: …" or "Your to-dos (3) ›". It
 * opens the inbox's To do group.
 */
const props = defineProps<{
  call: UiTodoToolCall
  /** The to-do's words when the call only names it by id. */
  knownText: string
}>()

defineEmits<{ open: [] }>()

const text = computed(() => props.call.text || props.knownText || 'a to-do')

const presentation = computed(() => {
  const call = props.call
  const due = formatDue(call.dueAtIso)
  const withDue = (words: string) => due ? `${words} · ${due}` : words
  if (call.status === 'failed') return { icon: CircleAlert, tone: 'failed', label: `Couldn't update your to-dos${call.resultText ? `: ${call.resultText}` : ''}` }
  if (call.status === 'inProgress') {
    const running: Record<string, string> = { add: 'Adding to your to-dos…', complete: 'Ticking off a to-do…', list: 'Checking your to-dos…' }
    return { icon: Circle, tone: 'running', label: running[call.action] ?? 'Updating your to-dos…' }
  }
  switch (call.action) {
    case 'add': return { icon: Circle, tone: 'open', label: withDue(`Added to your to-dos: ${text.value}`) }
    case 'complete': return { icon: CircleCheck, tone: 'done', label: `Completed: ${text.value}` }
    case 'reopen': return { icon: Circle, tone: 'open', label: withDue(`Reopened: ${text.value}`) }
    case 'update': return { icon: Circle, tone: 'open', label: withDue(`Updated: ${text.value}`) }
    case 'delete': return { icon: Trash2, tone: 'muted', label: `Removed from your to-dos: ${text.value}` }
    default: return { icon: ListTodo, tone: 'muted', label: call.count === null ? 'Your to-dos' : `Your to-dos (${String(call.count)})` }
  }
})
</script>

<template>
  <button type="button" class="todo-row" :data-tone="presentation.tone" data-todo-row @click="$emit('open')">
    <component :is="presentation.icon" class="todo-row-icon" aria-hidden="true" />
    <span class="todo-row-label">{{ presentation.label }}</span>
    <ChevronRight class="todo-row-chevron" aria-hidden="true" />
  </button>
</template>

<style scoped>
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
</style>
