<template>
  <MoreSheet
    :open="open"
    title="This task"
    :heading="heading"
    :actions="actions"
    rename-label="Task name"
    :rename-value="todo?.text ?? ''"
    :error="error"
    @update:open="emit('update:open', $event)"
    @select="choose"
    @rename="void rename($event)"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useChannels } from '../../../composables/useChannels'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTodos } from '../../../composables/useTodos'
import { taskHome } from '../../../utils/channelTree'
import MoreSheet, { type MoreAction } from '../chrome/MoreSheet.vue'
import { taskMenuRows } from './taskMenu'

/**
 * A task's ⋯, the same on every task page, as Duet's: what the task is and where it lives at the
 * top, then Rename (in the sheet, with the mic), its note and Move to another channel (TaskPageHost's
 * sheet). The note row comes back as `select('note')`, for the page to make its note a field. A page
 * adds its own rows after these (`extra`), which come back as `select` too: a started task's
 * conversation adds Details, its chat on its own and Delete. Why a change couldn't save comes back
 * as `failed`, for the page to say.
 */
const props = withDefaults(defineProps<{
  open: boolean
  todo: TodoItem | null
  /** The page's own rows, after the task's. */
  extra?: MoreAction[]
  /** Why the last change to this task failed. */
  error?: string
}>(), { extra: () => [], error: '' })

const emit = defineEmits<{
  'update:open': [open: boolean]
  select: [id: string]
  failed: [todoId: string, message: string]
}>()

const { channels, channelById } = useChannels()
const { updateTodo } = useTodos()
const { openTaskSheet } = useTaskPage()

const heading = computed(() => props.todo ? { title: props.todo.text, detail: channelById(taskHome(props.todo, channels.value))?.name ?? '' } : null)

const actions = computed(() => taskMenuRows({ channelCount: channels.value.length, hasNote: Boolean(props.todo?.note?.trim()), extra: props.extra }))

function choose(id: string): void {
  const todo = props.todo
  if (!todo) return
  if (id === 'move') openTaskSheet('move', todo.id)
  else emit('select', id)
}

async function rename(text: string): Promise<void> {
  const todo = props.todo
  if (!todo) return
  try {
    await updateTodo(todo.id, { text })
  } catch (cause) {
    emit('failed', todo.id, cause instanceof Error ? cause.message : 'Couldn’t rename the task')
  }
}
</script>
