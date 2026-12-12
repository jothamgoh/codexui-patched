<template>
  <section class="check-in" aria-labelledby="check-in-title" data-check-in-control>
    <div class="check-in-head">
      <div class="check-in-copy">
        <p id="check-in-title" class="check-in-title">Check-in</p>
        <p class="check-in-status" :class="{ 'is-on': enabled }">{{ statusLine }}</p>
      </div>
      <button
        type="button"
        class="check-in-switch"
        role="switch"
        :data-enabled="enabled"
        :aria-checked="enabled"
        aria-label="Check-in"
        :disabled="!ready || busy"
        @click="void save({ enabled: !enabled })"
      >
        <span class="check-in-switch-thumb" />
      </button>
    </div>
    <p class="check-in-about">At that time, this channel's chat goes through its tasks and cards and tells you what needs you. You get one alert, or none when nothing needs you.</p>

    <p v-if="ready && !form" class="check-in-note">It runs {{ ruleWords(rule, timeZone) }}, which these choices can't show. Pick days or a time to replace it.</p>
    <div class="check-in-days" role="group" aria-label="On these days">
      <button
        v-for="day in WEEK_DAYS"
        :key="day"
        type="button"
        class="check-in-day"
        :class="{ 'is-chosen': shownForm.days.includes(day) }"
        :aria-pressed="shownForm.days.includes(day)"
        :aria-label="WEEK_DAY_NAMES[day].name"
        :disabled="!ready || busy"
        @click="toggleDay(day)"
      >
        {{ WEEK_DAY_NAMES[day].letter }}
      </button>
    </div>
    <label class="check-in-field">
      <span class="check-in-label">At</span>
      <input class="check-in-time" type="time" step="60" required :value="shownForm.time" :disabled="!ready || busy" @change="changeTime">
    </label>

    <div class="check-in-last">
      <p class="check-in-last-line">
        <span class="check-in-last-label">Last check-in:</span>
        <template v-if="last"> {{ last.when }} · <span :class="`is-${last.tone}`">{{ last.state }}</span><template v-if="last.reason"> · {{ last.reason }}</template></template>
        <template v-else> none yet.</template>
      </p>
      <button type="button" class="check-in-run" :disabled="!ready || busy || last?.open === true" @click="void runNow()">
        <Play aria-hidden="true" />
        {{ starting ? 'Starting…' : 'Run now' }}
      </button>
    </div>
    <p v-if="error" class="check-in-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Play } from '@lucide/vue'
import { getChannelCheckIn, runChannelCheckIn, setChannelCheckIn } from '../../../api/schedules'
import { useRelativeTimeClock } from '../../../composables/useRelativeTimeClock'
import { useSchedules } from '../../../composables/useSchedules'
import type { ChannelCheckIn } from '../../../types/checkIns'
import type { ScheduleRule } from '../../../types/schedules'
import { nextRunWords, ruleWords } from '../../../utils/scheduleParts'
import {
  checkInFormOf,
  checkInRuleOf,
  latestRun,
  runViews,
  WEEK_DAY_NAMES,
  WEEK_DAYS,
  type CheckInForm,
  type WeekDay,
} from '../../../utils/schedulesView'

/**
 * A channel's check-in, in its sheet: a switch, off until Jo switches it on; the days and the time
 * it runs; and the last check-in's time and how it went, with Run now, which runs it at once, on or
 * off. Each change saves at once, apart from the channel's own Save.
 */
const props = defineProps<{
  channelId: string
}>()

const schedules = useSchedules()
const now = useRelativeTimeClock()
/** The check-in as the server last answered, before it has a schedule: off, at the default time. */
const answered = ref<ChannelCheckIn | null>(null)
const saving = ref(false)
const starting = ref(false)
const error = ref('')

const schedule = computed(() => schedules.checkInSchedule(props.channelId))
const timeZone = computed(() => schedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
const ready = computed(() => schedule.value !== null || answered.value !== null)
const enabled = computed(() => schedule.value?.enabled ?? answered.value?.enabled ?? false)
const rule = computed<ScheduleRule>(() => schedule.value?.rule ?? answered.value?.rule ?? { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0' })
const form = computed(() => checkInFormOf(rule.value))
/** The choices shown: the rule's, or for one they can't show, every day at its time. */
const shownForm = computed<CheckInForm>(() => form.value ?? { days: [...WEEK_DAYS], time: '08:00' })
const busy = computed(() => saving.value || starting.value)
const nextIso = computed(() => schedule.value ? schedules.snapshot.value?.nextRuns[schedule.value.id] ?? null : null)

/** "Daily at 8:00 AM · next tomorrow", or plainly that it's off. */
const statusLine = computed(() => {
  if (!ready.value) return 'Loading…'
  const words = ruleWords(rule.value, timeZone.value)
  if (!enabled.value) return `Off. Switch it on to hear what needs you ${words}.`
  const when = words.charAt(0).toUpperCase() + words.slice(1)
  return nextIso.value ? `${when} · next ${nextRunWords(nextIso.value, now.value, timeZone.value, words)}` : when
})

/** The last check-in, as a run list says it. */
const last = computed(() => {
  const current = schedule.value
  const run = current ? latestRun(schedules.snapshot.value?.runs ?? [], current.id) : null
  return run ? runViews([run], run.scheduleId, now.value, timeZone.value, 1)[0] ?? null : null
})

async function load(): Promise<void> {
  answered.value = null
  error.value = ''
  try {
    answered.value = await getChannelCheckIn(props.channelId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t load the check-in.'
  }
}

watch(() => props.channelId, () => void load(), { immediate: true })

async function save(patch: { enabled?: boolean; rule?: ScheduleRule }): Promise<void> {
  if (busy.value) return
  saving.value = true
  error.value = ''
  try {
    answered.value = await setChannelCheckIn(props.channelId, patch)
    await schedules.refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t save the check-in.'
  } finally {
    saving.value = false
  }
}

function toggleDay(day: WeekDay): void {
  const days = shownForm.value.days.includes(day) ? shownForm.value.days.filter((entry) => entry !== day) : [...shownForm.value.days, day]
  if (days.length === 0) {
    error.value = 'A check-in runs on at least one day.'
    return
  }
  void save({ rule: checkInRuleOf({ ...shownForm.value, days }) })
}

function changeTime(event: Event): void {
  const time = (event.target as HTMLInputElement).value
  if (!/^\d{2}:\d{2}$/u.test(time) || time === shownForm.value.time) return
  void save({ rule: checkInRuleOf({ ...shownForm.value, time }) })
}

async function runNow(): Promise<void> {
  if (busy.value) return
  starting.value = true
  error.value = ''
  try {
    answered.value = (await runChannelCheckIn(props.channelId)).checkIn
    await schedules.refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t start the check-in.'
  } finally {
    starting.value = false
  }
}
</script>

<style scoped>
.check-in {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.check-in-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.check-in-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.check-in-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
}

.check-in-status {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 19px;
}

.check-in-status.is-on {
  color: var(--text-secondary);
}

/* A 51 × 31 switch, as iOS draws one, inside a 44 px target. */
.check-in-switch {
  position: relative;
  display: inline-flex;
  width: 51px;
  height: 31px;
  flex: none;
  margin-top: 2px;
  padding: 2px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  transition: background-color 160ms ease;
  -webkit-tap-highlight-color: transparent;
}

.check-in-switch::before {
  content: '';
  position: absolute;
  inset: -7px -4px;
}

.check-in-switch[data-enabled='true'] {
  background: var(--status-ready);
}

.check-in-switch-thumb {
  width: 27px;
  height: 27px;
  border-radius: var(--radius-pill);
  background: #fff;
  box-shadow: 0 2px 4px rgb(0 0 0 / 0.2);
  transition: transform 160ms ease;
}

.check-in-switch[data-enabled='true'] .check-in-switch-thumb {
  transform: translateX(20px);
}

.check-in-switch:disabled {
  opacity: 0.55;
}

.check-in-about,
.check-in-note {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 1.4;
}

.check-in-days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}

.check-in-day {
  display: inline-flex;
  min-width: 0;
  min-height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--content-bg);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
  -webkit-tap-highlight-color: transparent;
}

.check-in-day.is-chosen {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.check-in-day:disabled,
.check-in-time:disabled {
  opacity: 0.55;
}

.check-in-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.check-in-label {
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 500;
}

.check-in-time {
  min-height: 44px;
  padding: 0 14px;
  border: 0;
  border-radius: 14px;
  background: var(--content-bg);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-primary);
  font: inherit;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  color-scheme: light dark;
}

.check-in-last {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.check-in-last-line {
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.check-in-last-label {
  color: var(--text-primary);
  font-weight: 500;
}

.is-working {
  color: var(--status-working);
}

.is-ready {
  color: var(--status-ready);
}

.is-attention {
  color: var(--status-attention);
}

.is-danger {
  color: var(--status-danger);
}

.check-in-run {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  gap: 8px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.check-in-run svg {
  width: 16px;
  height: 16px;
}

.check-in-run:disabled {
  opacity: 0.5;
}

.check-in-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

.check-in-switch:focus-visible,
.check-in-day:focus-visible,
.check-in-run:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .check-in-day:not(.is-chosen):not(:disabled):hover,
  .check-in-run:hover:not(:disabled) {
    background: var(--surface-hover);
  }
}
</style>
