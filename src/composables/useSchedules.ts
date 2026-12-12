import { computed, ref, shallowRef } from 'vue'
import { getSchedules, readSchedulesSnapshot, runTaskRepeat, ScheduleRequestFailed } from '../api/schedules'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import { SCHEDULES_UPDATED_METHOD, type ScheduleRun, type SchedulesSnapshot } from '../types/schedules'
import { checkInSchedule, repeatTimings, RUN_STILL_GOING, taskRunGoing, taskSchedule } from '../utils/schedulesView'

/**
 * The schedules, one copy for the page: what GET /codex-api/schedules answers, kept live by
 * `codexui/schedules/updated` and read again as the app comes back to the front. Tasks shows each
 * task's repeat from it, the task page its repeat and runs, a channel's sheet its check-in.
 */

const snapshot = shallowRef<SchedulesSnapshot | null>(null)
const loaded = ref(false)
const error = ref('')
let started = false

function apply(next: SchedulesSnapshot): void {
  snapshot.value = next
  loaded.value = true
  error.value = ''
}

async function refresh(): Promise<void> {
  try {
    apply(await getSchedules())
  } catch (cause) {
    loaded.value = true
    error.value = cause instanceof Error ? cause.message : 'Couldn’t load the repeats and check-ins.'
  }
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  subscribeCodexInPageNotifications((notification) => {
    if (notification.method !== SCHEDULES_UPDATED_METHOD) return
    const next = readSchedulesSnapshot((notification.params as { snapshot?: unknown } | null)?.snapshot)
    if (next) apply(next)
  })
  // Next runs move on while the app sits in the background, where it may miss an update.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh()
  })
  void refresh()
}

const timings = computed(() => repeatTimings(snapshot.value))

/**
 * Runs a task's repeat now, as its Run now does, and answers the run. The server refuses (409)
 * while the task's last run is still going: then it throws saying so in plain words.
 */
async function runTaskNow(todoId: string): Promise<ScheduleRun> {
  try {
    const { run } = await runTaskRepeat(todoId)
    await refresh()
    return run
  } catch (cause) {
    if (!(cause instanceof ScheduleRequestFailed) || cause.status !== 409) throw cause
    await refresh()
    throw taskRunGoing(snapshot.value, todoId) ? new Error(RUN_STILL_GOING) : cause
  }
}

export function useSchedules() {
  start()
  return {
    snapshot: computed(() => snapshot.value),
    loaded: computed(() => loaded.value),
    /** Why the schedules couldn't load; '' once they have. */
    error: computed(() => error.value),
    /** Each task that repeats, switched on with a run to come, by to-do id. */
    repeatTimings: timings,
    taskSchedule: (todoId: string) => taskSchedule(snapshot.value, todoId),
    checkInSchedule: (channelId: string) => checkInSchedule(snapshot.value, channelId),
    refresh,
    runTaskNow,
  }
}
