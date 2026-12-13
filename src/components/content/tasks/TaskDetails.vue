<template>
  <section class="task-details" :class="{ 'is-open': open }" aria-label="Task details">
    <button type="button" class="task-details-toggle" :aria-expanded="open" @click="open = !open">
      <span class="task-details-tile" aria-hidden="true"><TextAlignStart /></span>
      <span class="task-details-label">Details</span>
      <span v-if="summary" class="task-details-summary">{{ summary }}</span>
      <ChevronDown class="task-details-chevron" aria-hidden="true" />
    </button>
    <div v-if="open" class="task-details-body">
      <TaskBrief
        ref="briefRef"
        :todo="todo"
        :now="now"
        :chat="view.chat.value"
        :plan="view.plan.value"
        :resources="view.resources.value"
        :followed-by="view.followedBy.value"
        :by-chat="view.byChat.value"
        :show-title="false"
        @save="emit('save', $event)"
        @open-thread="emit('openThread', $event)"
        @copy-path="emit('copyPath', $event)"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue'
import { ChevronDown, TextAlignStart } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import type { UiThread } from '../../../types/codex'
import TaskBrief, { type TaskEdit } from './TaskBrief.vue'
import { useTaskView } from './useTaskView'

/**
 * A started task's brief, folded away above its conversation: "Details" with a count of what is
 * inside, opening to the description, what the chat is doing, the decisions and updates, the
 * resources, who follows the task and when it is due. The header's title opens it too. It reads
 * the task's view itself: below App, it gets the task states and the open chat's plan that App
 * provides, which App's own setup cannot inject.
 */
const props = defineProps<{
  todo: TodoItem
  now: number
  /** The chats the page knows, for the names of the chats the task links to. */
  threads: UiThread[]
  homeDirectory: string
}>()

const emit = defineEmits<{
  (event: 'save', edit: TaskEdit): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
}>()

const open = defineModel<boolean>('open', { default: false })
const briefRef = ref<InstanceType<typeof TaskBrief> | null>(null)
const view = useTaskView(computed(() => props.todo.id), { threads: toRef(props, 'threads'), now: toRef(props, 'now'), homeDirectory: toRef(props, 'homeDirectory') })

function plural(count: number, word: string): string {
  return `${count.toString()} ${word}${count === 1 ? '' : 's'}`
}

/** "4 steps · 3 updates · 2 resources": what opening it shows. */
const summary = computed(() => {
  const steps = view.plan.value?.steps.length || props.todo.steps.length
  const parts = [
    steps ? plural(steps, 'step') : '',
    props.todo.updates.length ? plural(props.todo.updates.length, 'update') : '',
    view.resources.value.length ? plural(view.resources.value.length, 'resource') : '',
  ].filter(Boolean)
  return parts.join(' · ')
})

// Edits save when the details close or the task changes, as the task page saves on close.
watch(open, (value) => { if (!value) briefRef.value?.saveText() })
watch(() => props.todo.id, () => { open.value = false })
onBeforeUnmount(() => briefRef.value?.saveText())
</script>

<style scoped>
.task-details {
  width: 100%;
  margin: 4px 0 2px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

html[data-theme='dark'] .task-details {
  box-shadow: none;
}

.task-details-toggle {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 10px;
  padding: 6px 14px 6px 10px;
  border-radius: var(--radius-card);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.task-details-tile {
  display: inline-flex;
  width: 32px;
  height: 32px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.task-details-tile svg {
  width: 17px;
  height: 17px;
}

.task-details-label {
  flex: none;
  font-size: 15px;
  font-weight: 600;
}

.task-details-summary {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-details-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  margin-left: auto;
  color: var(--text-tertiary);
  transition: transform 160ms ease;
}

.task-details.is-open .task-details-chevron {
  transform: rotate(180deg);
}

.task-details-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.task-details-body {
  padding: 4px 18px 18px;
}

@media (hover: hover) and (pointer: fine) {
  .task-details-toggle:hover {
    background: var(--surface-hover);
  }
}
</style>
