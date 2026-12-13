import { computed, ref, watch, type Ref } from 'vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useSchedules } from '../../../composables/useSchedules'
import { plainErrorText } from '../../../utils/plainErrors'
import { nextRunLine, taskPageAction } from '../../../utils/schedulesView'

/**
 * A task page's wide button, wherever the page shows (TaskPage on a phone, the pane beside the
 * desktop's Tasks list): Start task, a lesser Start now for a task a chat queued, Run now for one
 * that repeats, with when it runs next, or Open chat (taskPageAction). Run now starts the repeat's
 * run with its own prompt, effort and chat; once that run's chat is the task's, `openRunChat` opens
 * it, as Start does, and a run that couldn't start says why in `error`.
 */
export function useTaskPrimaryAction(todo: Ref<TodoItem | null>, options: {
  now: Ref<number>
  /** Where the page says what went wrong; the page clears it too. */
  error: Ref<string>
  openRunChat: () => void
}) {
  const schedules = useSchedules()
  const schedule = computed(() => todo.value ? schedules.taskSchedule(todo.value.id) : null)
  const action = computed(() => todo.value ? taskPageAction(todo.value, schedule.value, schedules.snapshot.value?.runs ?? []) : 'start')
  const nextRun = computed(() => {
    const current = schedule.value
    const snapshot = schedules.snapshot.value
    return current && snapshot ? nextRunLine(current, snapshot.nextRuns[current.id] ?? null, options.now.value, snapshot.timeZone) : ''
  })
  /** Run now asked for a run that has not started yet. */
  const running = ref(false)
  /** The run Run now started here: once its chat is known, the page opens it. */
  const pageRun = ref<{ todoId: string; runId: string } | null>(null)

  watch(() => todo.value?.id ?? null, (id) => {
    if (pageRun.value?.todoId !== id) pageRun.value = null
  })

  async function runNow(): Promise<void> {
    const item = todo.value
    if (!item || running.value) return
    options.error.value = ''
    running.value = true
    try {
      const run = await schedules.runTaskNow(item.id)
      if (todo.value?.id === item.id) pageRun.value = { todoId: item.id, runId: run.id }
    } catch (cause) {
      options.error.value = cause instanceof Error ? cause.message : 'Couldn’t start the run'
    } finally {
      running.value = false
    }
  }

  // The run's chat opens once it is the task's chat; a run that couldn't start says why.
  watch(() => {
    const asked = pageRun.value
    const run = asked ? schedules.snapshot.value?.runs.find((entry) => entry.id === asked.runId) ?? null : null
    return { asked, run, threadId: todo.value?.threadId ?? null }
  }, ({ asked, run, threadId }) => {
    if (!asked || !run || todo.value?.id !== asked.todoId) return
    if (run.status === 'waiting' || run.status === 'started') {
      if (run.threadId && run.threadId === threadId) {
        pageRun.value = null
        options.openRunChat()
      }
      return
    }
    pageRun.value = null
    if (run.status !== 'finished') options.error.value = `The run didn’t start: ${plainErrorText(run.reason) || 'it stopped with an error.'}`
  })

  return { action, nextRun, running, runNow }
}
