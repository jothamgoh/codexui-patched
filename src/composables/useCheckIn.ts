import { computed, ref, watch } from 'vue'
import { getChannelCheckIn, runChannelCheckIn, setChannelCheckIn } from '../api/schedules'
import type { ChannelCheckIn, ChannelCheckInPatch } from '../types/checkIns'
import type { ScheduleRule } from '../types/schedules'
import { latestRun, runViews } from '../utils/schedulesView'
import { useRelativeTimeClock } from './useRelativeTimeClock'
import { useSchedules } from './useSchedules'

/** A check-in never set: off, every day at 8:00 AM, as the server answers it. */
const NEVER_SET_RULE: ScheduleRule = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' }

/**
 * One channel's check-in, as its controls show and change it: the channel's sheet, and for
 * Everything's, the morning brief in Settings. Live from the schedules, with the server's own
 * answer for one never set; each change saves at once.
 */
export function useCheckIn(channelId: () => string) {
  const schedules = useSchedules()
  const now = useRelativeTimeClock()
  /** The check-in as the server last answered, for one with no schedule yet. */
  const answered = ref<ChannelCheckIn | null>(null)
  const saving = ref(false)
  const starting = ref(false)
  const error = ref('')

  const schedule = computed(() => schedules.checkInSchedule(channelId()))
  const timeZone = computed(() => schedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const ready = computed(() => schedule.value !== null || answered.value !== null)
  const enabled = computed(() => schedule.value?.enabled ?? answered.value?.enabled ?? false)
  const rule = computed<ScheduleRule>(() => schedule.value?.rule ?? answered.value?.rule ?? NEVER_SET_RULE)
  const prompt = computed(() => (schedule.value ? schedule.value.prompt : answered.value?.prompt ?? null))
  const atQuietHoursEnd = computed(() => schedule.value?.atQuietHoursEnd ?? answered.value?.atQuietHoursEnd ?? false)
  const busy = computed(() => saving.value || starting.value)
  const nextIso = computed(() => (schedule.value ? schedules.snapshot.value?.nextRuns[schedule.value.id] ?? null : null))
  /** The last run, as a run list says it. */
  const last = computed(() => {
    const current = schedule.value
    const run = current ? latestRun(schedules.snapshot.value?.runs ?? [], current.id) : null
    return run ? runViews([run], run.scheduleId, now.value, timeZone.value, 1)[0] ?? null : null
  })

  async function load(): Promise<void> {
    answered.value = null
    error.value = ''
    try {
      answered.value = await getChannelCheckIn(channelId())
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Couldn’t load the check-in.'
    }
  }

  watch(channelId, () => void load(), { immediate: true })

  async function save(patch: ChannelCheckInPatch): Promise<void> {
    if (busy.value) return
    saving.value = true
    error.value = ''
    try {
      answered.value = await setChannelCheckIn(channelId(), patch)
      await schedules.refresh()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Couldn’t save the check-in.'
    } finally {
      saving.value = false
    }
  }

  async function runNow(): Promise<void> {
    if (busy.value) return
    starting.value = true
    error.value = ''
    try {
      answered.value = (await runChannelCheckIn(channelId())).checkIn
      await schedules.refresh()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Couldn’t start the check-in.'
    } finally {
      starting.value = false
    }
  }

  return { now, ready, enabled, rule, prompt, atQuietHoursEnd, timeZone, nextIso, last, busy, saving, starting, error, save, runNow }
}
