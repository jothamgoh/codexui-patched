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
      :asked="asked"
      @save="emit('save', $event)"
      @open-thread="emit('openThread', $event)"
      @copy-path="emit('copyPath', $event)"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef } from 'vue'
import type { TodoItem } from '../../../api/chatTasks'
import type { UiThread } from '../../../types/codex'
import TaskBrief, { type TaskEdit } from './TaskBrief.vue'
import { useTaskView } from './useTaskView'

/**
 * A started task's brief at the top of its page, as Duet draws it: the title and description, when
 * it was noticed, what the chat is doing, the decisions and updates, the resources and what it made
 * (TaskBrief), with the conversation going on below. The message that carried the brief into the
 * task's chat leaves the feed there; what it told the chat (`asked`, its instructions with the
 * rest) stays behind a small "What Claude was asked" at the brief's end. It reads the task's view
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
</style>
