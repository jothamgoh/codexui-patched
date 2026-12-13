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
import { useSchedules } from '../../../composables/useSchedules'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTodos } from '../../../composables/useTodos'
import { taskHome } from '../../../utils/channelTree'
import { taskDueLine } from '../../../utils/inboxTasks'
import { taskRepeatWords } from '../../../utils/schedulesView'
import MoreSheet, { type MoreAction } from '../chrome/MoreSheet.vue'
import { taskMenuRows } from './taskMenu'

/**
 * A task's ⋯, the same on every task page, as Duet's: what the task is and where it lives at the
 * top, then Rename (in the sheet, with the mic), its note, its due date, its repeat and Move to
 * another channel (taskMenu.ts); the due date, repeat and move open TaskPageHost's sheets. The note
 * row comes back as `select('note')`, for the page to make its note a field. A page
 * adds its own rows after these (`extra`), which come back as `select` too: a started task's
 * conversation adds Details, its chat on its own and Delete. Why a change couldn't save comes back
 * as `failed`, for the page to say.
 */
const props = withDefaults(defineProps<{
  open: boolean
  todo: TodoItem | null
  /** The time now, in ms, for the due date's words. */
  now: number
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
const schedules = useSchedules()

const heading = computed(() => props.todo ? { title: props.todo.text, detail: channelById(taskHome(props.todo, channels.value))?.name ?? '' } : null)

const actions = computed(() => {
  const todo = props.todo
  const timeZone = schedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  return taskMenuRows({
    channelCount: channels.value.length,
    hasNote: Boolean(todo?.note?.trim()),
    done: Boolean(todo?.completedAtIso),
    due: todo ? taskDueLine(todo, new Date(props.now))?.text ?? '' : '',
    repeat: todo ? taskRepeatWords(schedules.taskSchedule(todo.id), timeZone) : '',
    extra: props.extra,
  })
})

function choose(id: string): void {
  const todo = props.todo
  if (!todo) return
  if (id === 'move' || id === 'due' || id === 'repeat') openTaskSheet(id, todo.id)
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
