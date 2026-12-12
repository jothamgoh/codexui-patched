import { computed, ref, shallowRef } from 'vue'
import { getSchedules, readSchedulesSnapshot } from '../api/schedules'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import { SCHEDULES_UPDATED_METHOD, type SchedulesSnapshot } from '../types/schedules'
import { checkInSchedule, repeatTimings, taskSchedule } from '../utils/schedulesView'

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
  }
}
