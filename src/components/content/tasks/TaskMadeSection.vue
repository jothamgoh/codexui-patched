<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useTaskPage } from '../../../composables/useTaskPage'
import type { MadeAskResult, MadeItem } from '../../../types/made'
import FilePreviewSheet, { type FilePreview } from '../chat/FilePreviewSheet.vue'
import MadeRows from '../chat/MadeRows.vue'
import { useMadeList } from '../chat/useMadeList'
import type { TaskChatState } from './TaskBrief.vue'

/**
 * A task's "Made", as Duet's Make list keeps what Claude made: the files its chats made (its
 * repeats' earlier chats too) and what they listed, such as renders and pages put online, newest
 * first, with the files they only changed folded away. A row opens the file's preview, where
 * "Ask for a change" sends the chat that made it Jo's words. Shown only once it has something.
 */
const props = defineProps<{
  todo: TodoItem
  now: number
  /** The task's chat, whose finished replies may have made more. */
  chat?: TaskChatState | null
}>()

const emit = defineEmits<{ (event: 'openThread', threadId: string): void }>()

const { openTask } = useTaskPage()
const scope = computed(() => ({ todoId: props.todo.id }))
// Listed items change the task; a reply that ends changes its chat's state. A string, so an
// update to another task, which hands this one over anew, loads nothing.
const { items } = useMadeList(scope, () => `${props.todo.updatedAtIso}|${props.todo.threadId ?? ''}|${props.chat?.tone ?? ''}`)
const preview = ref<FilePreview | null>(null)

function open(item: MadeItem): void {
  preview.value = { scope: scope.value, item }
}

/** The task's own chat opens as its conversation; a chat it ran in before, or a channel's, as that chat. */
function openChat(result: MadeAskResult): void {
  preview.value = null
  if (result.threadId === props.todo.threadId && !props.todo.runHere) openTask(props.todo.id)
  else emit('openThread', result.threadId)
}
</script>

<template>
  <section v-if="items.length > 0" class="task-made" aria-label="Made" data-task-made>
    <h2 class="task-made-title">Made</h2>
    <MadeRows :items="items" :scope="scope" :now="now" @open="open" />
    <FilePreviewSheet :file="preview" @close="preview = null" @open-chat="openChat" />
  </section>
</template>

<style scoped>
/* Spaced as the brief's sections before it (TaskBrief). */
.task-made {
  margin-top: 24px;
}

.task-made-title {
  margin: 0 0 10px;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
</style>
