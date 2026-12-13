<template>
  <section class="task-details" aria-label="Task">
    <TaskBrief
      ref="briefRef"
      :todo="todo"
      :now="now"
      :chat="view.chat.value"
      :plan="view.plan.value"
      :resources="view.resources.value"
      :followed-by="view.followedBy.value"
      :by-chat="view.byChat.value"
      :repeat-line="view.repeatLine.value"
      @save="emit('save', $event)"
      @open-thread="emit('openThread', $event)"
      @copy-path="emit('copyPath', $event)"
    />
    <details v-if="asked" class="task-asked" @toggle="askedOpen = ($event.target as HTMLDetailsElement).open">
      <summary class="task-asked-toggle">
        <ChevronRight class="task-asked-chevron" aria-hidden="true" />
        <span>What {{ view.chat.value?.agent ?? 'Claude' }} was asked</span>
      </summary>
      <div v-if="askedOpen" class="task-asked-text" v-html="askedHtml" />
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef } from 'vue'
import { ChevronRight } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useTodos } from '../../../composables/useTodos'
import type { UiThread } from '../../../types/codex'
import { todoLinkState } from '../../../utils/inboxTasks'
import { withTaskLinkStates } from '../chat/appLinks'
import { renderChatMarkdown } from '../chat/chatMarkdown'
import TaskBrief, { type TaskEdit } from './TaskBrief.vue'
import { useTaskView } from './useTaskView'

/**
 * A started task's brief at the top of its page, as Duet draws it: the title and description, when
 * it was noticed, what the chat is doing, the decisions and updates, the resources and what it made
 * (TaskBrief), with the conversation going on below. The message that carried the brief into the
 * task's chat leaves the feed there; what it told the chat (`asked`, its instructions with the
 * rest) stays behind a small "What Claude was asked" under the brief. It reads the task's view
 * itself: below App, it gets the task states and the open chat's plan that App provides, which
 * App's own setup cannot inject.
 */
const props = withDefaults(defineProps<{
  todo: TodoItem
  now: number
  /** The chats the page knows, for the names of the chats the task links to. */
  threads: UiThread[]
  homeDirectory: string
  /** The message that carried the brief into the task's chat, as markdown; '' when it isn't loaded. */
  asked?: string
}>(), { asked: '' })

const emit = defineEmits<{
  (event: 'save', edit: TaskEdit): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
}>()

const briefRef = ref<InstanceType<typeof TaskBrief> | null>(null)
const view = useTaskView(computed(() => props.todo.id), { threads: toRef(props, 'threads'), now: toRef(props, 'now'), homeDirectory: toRef(props, 'homeDirectory') })
const askedOpen = ref(false)
const { todos } = useTodos()
const askedHtml = computed(() => (askedOpen.value && props.asked
  ? withTaskLinkStates(renderChatMarkdown(props.asked), (todoId) => todoLinkState(todos.value.find((todo) => todo.id === todoId)))
  : ''))

// Edits save as each field loses focus, and as the page goes.
onBeforeUnmount(() => briefRef.value?.saveText())

/** The ⋯'s note row: the note becomes a field with its mic, scrolled into view. */
function editNote(): void {
  void briefRef.value?.editNote()
}

defineExpose({ editNote })
</script>

<style scoped>
.task-details {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 10px;
  padding: 6px 0 10px;
}

.task-asked {
  color: var(--text-tertiary);
  font-size: 14px;
}

.task-asked-toggle {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  gap: 6px;
  color: var(--text-tertiary);
  list-style: none;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.task-asked-toggle::-webkit-details-marker {
  display: none;
}

.task-asked-chevron {
  width: 15px;
  height: 15px;
  flex: none;
  transition: transform 160ms ease;
}

.task-asked[open] .task-asked-chevron {
  transform: rotate(90deg);
}

.task-asked-toggle:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* What the chat was sent, as a quiet card, rendered as a reply is. */
.task-asked-text {
  margin-top: 4px;
  padding: 10px 14px;
  border-radius: 18px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.45;
  overflow-wrap: anywhere;
  user-select: text;
}

.task-asked-text :deep(> :first-child) {
  margin-top: 0;
}

.task-asked-text :deep(> :last-child) {
  margin-bottom: 0;
}

.task-asked-text :deep(:is(p, ul, ol)) {
  margin: 0 0 0.6em;
}

.task-asked-text :deep(:is(ul, ol)) {
  padding-left: 1.3em;
}

.task-asked-text :deep(ul) {
  list-style: disc;
}

.task-asked-text :deep(ol) {
  list-style: decimal;
}

@media (hover: hover) and (pointer: fine) {
  .task-asked-toggle:hover {
    color: var(--text-secondary);
  }
}
</style>
