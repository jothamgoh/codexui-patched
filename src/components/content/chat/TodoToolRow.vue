<script setup lang="ts">
import { computed, ref } from 'vue'
import { Circle, CircleCheck, CircleDashed, Lightbulb, ListChecks, Square } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import type { UiTodoToolCall } from '../../../types/codex'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTaskStates } from '../../../composables/useTaskStates'
import { useTodos } from '../../../composables/useTodos'
import { isSuggestedTodo, todoLinkState } from '../../../utils/inboxTasks'
import InboxGlyph from '../inbox/InboxGlyph.vue'
import { firstSentences } from './chatDetails'
import { addedLines, addsCompact, canUndoAdds, undoLabel, type AddedTask } from './todoAdds'
import { formatDue } from './useChatTodos'

/**
 * A task a chat added or started, as Duet lists the tasks a chat made: a glyph, the task's title
 * underlined in the link colour, and the first line of why it matters under it; a tap opens its
 * task page. The glyph follows the task: a lightbulb for an idea, a square for the user's own
 * to-do, once started its live state as its Tasks row draws it (working, needs you, ready for
 * review, idle), a tick once done. Everything else a chat does with tasks is
 * part of its work and folds into the work log (isTaskBookkeeping); a call on its way shows a
 * quiet line where its link will be.
 *
 * What one reply added stands on one row (call.added, todoAdds.ts): several tasks, or a checklist,
 * as one compact line, "Added 3 to-dos: …", "Suggested 2 ideas: …", "Added a checklist: Get ready
 * for Japan · 8 items", each title a link, with one Undo that removes what that reply added while
 * none of it has been touched. A single plain to-do or idea keeps its own row, with its Undo.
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

const { todos, loaded, removeTodo } = useTodos()
const { openTask } = useTaskPage()
/** What this reply added, each task as the list has it now. */
const added = computed<AddedTask[]>(() => (props.call.added ?? []).map((call) => ({ call, todo: call.todoId ? todos.value.find((todo) => todo.id === call.todoId) ?? null : null })))
const compact = computed(() => addsCompact(added.value, loaded.value))
const lines = computed(() => addedLines(added.value, loaded.value))
const undoable = computed(() => loaded.value && canUndoAdds(added.value))
const undoing = ref(false)
const undoError = ref('')

/** Undo: removes every task this reply added that is still on the list. */
async function undo(): Promise<void> {
  if (undoing.value || !undoable.value) return
  undoing.value = true
  undoError.value = ''
  try {
    for (const { todo } of added.value) if (todo) await removeTodo(todo.id)
  } catch (cause) {
    undoError.value = `Couldn’t take it back. ${cause instanceof Error ? cause.message : 'Try again.'}`
  } finally {
    undoing.value = false
  }
}
</script>

<template>
  <div v-if="compact" class="todo-added" data-todo-added>
    <div class="todo-added-lines">
      <p v-for="line in lines" :key="line.kind" class="todo-added-line" :data-kind="line.kind">
        <span class="todo-added-glyph" aria-hidden="true">
          <Lightbulb v-if="line.kind === 'ideas'" />
          <ListChecks v-else-if="line.checklists" />
          <Square v-else />
        </span>
        <span class="todo-added-text">
          <span class="todo-added-lead">{{ line.lead }}</span>
          <template v-for="(task, index) in line.tasks" :key="task.key">{{ index > 0 ? ', ' : ' ' }}<button v-if="task.todoId" type="button" class="todo-added-link" @click="openTask(task.todoId)">{{ task.title }}</button><span v-else class="todo-added-gone">{{ task.title }}</span><span v-if="task.items > 0" class="todo-added-items"> · {{ task.items }} {{ task.items === 1 ? 'item' : 'items' }}</span></template>
        </span>
      </p>
      <p v-if="undoError" class="todo-added-error" role="alert">{{ undoError }}</p>
    </div>
    <button v-if="undoable" type="button" class="todo-added-undo" :aria-label="undoLabel(lines)" :disabled="undoing" data-todo-undo @click="void undo()">
      {{ undoing ? 'Undoing…' : 'Undo' }}
    </button>
  </div>
  <div v-else-if="linked" class="todo-suggestion-row">
    <button type="button" class="todo-suggestion" :data-state="state" data-todo-row @click="$emit('open')">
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
        <span v-if="undoError" class="todo-added-error" role="alert">{{ undoError }}</span>
      </span>
    </button>
    <button v-if="undoable" type="button" class="todo-added-undo" :aria-label="undoLabel(lines)" :disabled="undoing" data-todo-undo @click="void undo()">
      {{ undoing ? 'Undoing…' : 'Undo' }}
    </button>
  </div>
  <p v-else class="todo-row" data-tone="running" data-todo-row>
    <Circle class="todo-row-icon" aria-hidden="true" />
    <span class="todo-row-label">{{ running }}</span>
  </p>
</template>

<style scoped>
/* What one reply added: one quiet block under it, its lines on the left and Undo on the right. */
.todo-added,
.todo-suggestion-row {
  display: flex;
  align-self: stretch;
  align-items: flex-start;
  gap: 8px;
  max-width: 100%;
}

.todo-added-lines {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  padding: 8px 0;
}

.todo-added-line {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.9375rem;
  line-height: 1.5;
}

.todo-added-glyph {
  display: inline-flex;
  width: 22px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--text-tertiary);
}

.todo-added-glyph svg {
  width: 18px;
  height: 18px;
}

.todo-added-text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.todo-added-lead {
  color: var(--text-secondary);
}

/* Each task's title, in the link colour, as a reply's task links are. */
.todo-added-link {
  display: inline;
  padding: 0;
  border: 0;
  background: none;
  color: var(--status-working);
  font: inherit;
  text-align: left;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-decoration-color: color-mix(in srgb, currentColor 55%, transparent);
  text-underline-offset: 3px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.todo-added-link:focus-visible {
  border-radius: 4px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-added-gone {
  color: var(--text-tertiary);
}

.todo-added-items {
  color: var(--text-tertiary);
}

.todo-added-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 0.875rem;
  line-height: 1.4;
}

/* Undo: a quiet word with a 44 px target, as Duet's toasts offer it. */
.todo-added-undo {
  display: inline-flex;
  min-width: 44px;
  min-height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-size: 0.9375rem;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.todo-added-undo:active:not(:disabled) {
  background: var(--surface-hover);
}

.todo-added-undo:disabled {
  color: var(--text-tertiary);
}

.todo-added-undo:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Laid out like a list item of the reply above it: a glyph in the margin, then the link. */
.todo-suggestion {
  display: flex;
  min-width: 0;
  flex: 1;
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
  .todo-added-undo:hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .todo-added-link:hover {
    text-decoration-color: currentColor;
  }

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
