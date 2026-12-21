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
import { useTaskStates } from '../../../composables/useTaskStates'
import { useTodos } from '../../../composables/useTodos'
import { taskHome } from '../../../utils/channelTree'
import { isSuggestedTodo, taskDueLine } from '../../../utils/inboxTasks'
import { taskRepeatWords } from '../../../utils/schedulesView'
import { canPutOff, notYetBackLine, taskState } from '../../../utils/taskStates'
import MoreSheet, { type MoreAction } from '../chrome/MoreSheet.vue'
import { taskMenuRows } from './taskMenu'

/**
 * A task's ⋯, the same on every task page, as Duet's: what the task is and where it lives at the
 * top, then Not yet while the task waits on Jo, Rename (in the sheet, with the mic), its note, its
 * due date, its repeat, Move to another channel, Move to another model, and Dismiss for an idea
 * (taskMenu.ts); Not yet, the due date, repeat and both moves open TaskPageHost's sheets. The note row comes back as `select('note')`,
 * for the page to make its note a field, and Dismiss as `select('dismiss')` once saved, for the page
 * to close. A page adds its own rows after these (`extra`), which come back as `select` too: a
 * started task's conversation adds Details and Delete. Why a change couldn't save comes back as
 * `failed`, for the page to say.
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
const taskStates = useTaskStates()

/**
 * Not yet, for a task that waits on Jo: offered, or once put off, when it comes back. A repeat
 * between runs, and a task Working, Paused or Queued, waits on nobody, so it has none.
 */
const notYet = computed(() => {
  const todo = props.todo
  if (!todo || todo.completedAtIso || schedules.taskSchedule(todo.id)?.enabled) return null
  const state = taskStates?.rowsById.value.get(todo.id)?.state ?? taskState(todo, null, { now: props.now })
  if (state === 'not_yet' && todo.snoozedUntilIso) return { back: notYetBackLine(todo.snoozedUntilIso, props.now) }
  return canPutOff(state) ? 'offer' as const : null
})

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
    notYet: notYet.value,
    idea: Boolean(todo && isSuggestedTodo(todo) && !todo.threadId && !todo.queued && !todo.completedAtIso),
    movable: Boolean(todo?.threadId && !todo.runHere && !todo.completedAtIso),
    extra: props.extra,
  })
})

function choose(id: string): void {
  const todo = props.todo
  if (!todo) return
  if (id === 'move' || id === 'due' || id === 'repeat' || id === 'model') openTaskSheet(id, todo.id)
  else if (id === 'not-yet') openTaskSheet('notYet', todo.id)
  else if (id === 'dismiss') void dismiss(todo)
  else emit('select', id)
}

/** Dismiss: the idea is done, as Dismissed, under Resolved; a chat adding it again gets it back. */
async function dismiss(todo: TodoItem): Promise<void> {
  try {
    await updateTodo(todo.id, { dismissed: true })
    emit('select', 'dismiss')
  } catch (cause) {
    emit('failed', todo.id, cause instanceof Error ? cause.message : 'Couldn’t dismiss the idea')
  }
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
