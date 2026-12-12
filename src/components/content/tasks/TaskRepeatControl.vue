<template>
  <button
    type="button"
    class="task-repeat-chip"
    :class="{ 'is-set': schedule !== null, 'is-off': schedule !== null && !schedule.enabled }"
    :aria-expanded="open"
    aria-haspopup="dialog"
    data-task-repeat
    @click="openSheet"
  >
    <Repeat aria-hidden="true" />
    <span>{{ chipLabel }}</span>
  </button>

  <BottomSheet v-model:open="open" title="Repeat" max-height="92dvh" width="520px">
    <div class="repeat-sheet">
      <section v-if="schedule" class="repeat-summary" aria-label="How it repeats">
        <p class="repeat-summary-when">Repeats {{ when }}, {{ schedule.chat === 'fresh' ? 'in a new chat each time' : 'in its own chat' }}.</p>
        <p class="repeat-summary-next" :class="{ 'is-off': !nextIso }">{{ nextLine }}</p>
        <button type="button" class="repeat-button" :disabled="starting || runOpen" @click="void runNow()">
          <Play aria-hidden="true" />
          {{ starting ? 'Starting…' : 'Run now' }}
        </button>
      </section>

      <section v-if="schedule" class="repeat-section" aria-label="Runs">
        <h3 class="repeat-section-title">Runs</h3>
        <p v-if="runs.length === 0" class="repeat-note">No runs yet.</p>
        <ol v-else class="repeat-runs">
          <li v-for="run in runs" :key="run.id">
            <component
              :is="run.threadId ? 'a' : 'div'"
              class="repeat-run"
              :class="{ 'is-link': run.threadId }"
              v-bind="run.threadId ? { href: chatPageHref(run.threadId), 'data-thread-link': run.threadId, 'aria-label': `${run.label}, ${run.when}, ${run.state}. Open its chat.` } : {}"
            >
              <span class="repeat-run-number">{{ run.label }}</span>
              <span class="repeat-run-body">
                <span class="repeat-run-when">{{ run.when }}<template v-if="run.manual"> · started by you</template></span>
                <span class="repeat-run-state"><span :class="`is-${run.tone}`">{{ run.state }}</span><template v-if="run.reason"> · {{ run.reason }}</template></span>
              </span>
              <ChevronRight v-if="run.threadId" class="repeat-run-open" aria-hidden="true" />
            </component>
          </li>
        </ol>
      </section>

      <section class="repeat-section" :aria-label="schedule ? 'Change it' : 'When it runs'">
        <h3 class="repeat-section-title">{{ schedule ? 'Change it' : 'When it runs' }}</h3>
        <p v-if="form.every === null" class="repeat-note">It repeats {{ when }}, which these choices can't show. Pick one to replace it.</p>
        <div class="repeat-chips" role="radiogroup" aria-label="How often">
          <button
            v-for="choice in EVERY_CHOICES"
            :key="choice.id"
            type="button"
            role="radio"
            class="repeat-chip"
            :class="{ 'is-chosen': form.every === choice.id }"
            :aria-checked="form.every === choice.id"
            @click="form.every = choice.id"
          >
            {{ choice.label }}
          </button>
        </div>
        <div v-if="form.every === 'week'" class="repeat-days" role="group" aria-label="On these days">
          <button
            v-for="day in WEEK_DAYS"
            :key="day"
            type="button"
            class="repeat-day"
            :class="{ 'is-chosen': form.days.includes(day) }"
            :aria-pressed="form.days.includes(day)"
            :aria-label="WEEK_DAY_NAMES[day].name"
            @click="toggleDay(day)"
          >
            {{ WEEK_DAY_NAMES[day].letter }}
          </button>
        </div>
        <label v-if="form.every !== 'hour'" class="repeat-field is-inline">
          <span class="repeat-label">At</span>
          <input v-model="form.time" class="repeat-time" type="time" step="60" required>
        </label>
        <label v-else class="repeat-field is-inline">
          <span class="repeat-label">Minutes past the hour</span>
          <select v-model.number="form.minute" class="repeat-time">
            <option v-for="minute in minuteChoices" :key="minute" :value="minute">:{{ String(minute).padStart(2, '0') }}</option>
          </select>
        </label>

        <div class="repeat-modes" role="radiogroup" aria-label="Where each run happens">
          <button
            v-for="mode in CHAT_CHOICES"
            :key="mode.id"
            type="button"
            role="radio"
            class="repeat-mode"
            :class="{ 'is-chosen': chat === mode.id }"
            :aria-checked="chat === mode.id"
            @click="chat = mode.id"
          >
            <span class="repeat-mode-dot" aria-hidden="true" />
            <span class="repeat-mode-copy">
              <span class="repeat-mode-title">{{ mode.label }}</span>
              <span class="repeat-mode-note">{{ mode.note }}</span>
            </span>
          </button>
        </div>

        <label class="repeat-field">
          <span class="repeat-label">What each run does</span>
          <DictationField
            v-model="prompt"
            multiline
            label="What each run does"
            rows="2"
            maxlength="4000"
            placeholder="Leave empty to follow the task's brief"
            @busy-change="dictating = $event"
          />
        </label>
      </section>

      <p v-if="error" class="repeat-error" role="alert">{{ error }}</p>
      <div class="repeat-actions">
        <button
          v-if="schedule"
          type="button"
          class="repeat-stop"
          :class="{ 'is-confirming': confirmingStop }"
          :disabled="busy"
          @click="void stop()"
          @blur="confirmingStop = false"
        >
          {{ confirmingStop ? 'Tap again to stop' : 'Stop repeating' }}
        </button>
        <button type="button" class="repeat-save" :disabled="!canSave" @click="void save()">
          {{ saveLabel }}
        </button>
      </div>
      <p v-if="confirmingStop" class="repeat-hint">Its runs leave the list. The chats they ran in stay.</p>
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight, Play, Repeat } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { TodoItem } from '../../../api/chatTasks'
import { runTaskRepeat, setTaskRepeat } from '../../../api/schedules'
import { useSchedules } from '../../../composables/useSchedules'
import type { ScheduleChatMode } from '../../../types/schedules'
import { dayClockWords, ruleWords } from '../../../utils/scheduleParts'
import {
  repeatFormOf,
  repeatRequestOf,
  runViews,
  weekDayAt,
  WEEK_DAY_NAMES,
  WEEK_DAYS,
  type RepeatEvery,
  type RepeatForm,
  type WeekDay,
} from '../../../utils/schedulesView'
import { chatPageHref } from '../../../utils/taskLinks'
import DictationField from '../DictationField.vue'

/**
 * A task's repeat on its page: a chip beside the due date ("Repeats daily at 8:45 AM", or "Repeat"
 * for a task that doesn't), opening a sheet with when it runs next and Run now, its last runs (each
 * with its number, time, state and chat), and the choices: every day, weekday, week (on which days)
 * or hour, at what time, in its own chat or a new chat each time, and what each run does. Saving
 * sets it as todo_update repeat does; Stop repeating takes it off, with a second tap.
 */
const props = defineProps<{
  todo: TodoItem
  /** The time now, in ms. */
  now: number
}>()

const EVERY_CHOICES: Array<{ id: RepeatEvery; label: string }> = [
  { id: 'day', label: 'Daily' },
  { id: 'weekday', label: 'Weekdays' },
  { id: 'week', label: 'Weekly' },
  { id: 'hour', label: 'Hourly' },
]
const CHAT_CHOICES: Array<{ id: ScheduleChatMode; label: string; note: string }> = [
  { id: 'same', label: 'In its own chat', note: "Each run carries on in the task's chat." },
  { id: 'fresh', label: 'In a new chat each time', note: 'Each run starts fresh. Earlier runs keep their chats.' },
]

const schedules = useSchedules()
const open = ref(false)
const form = ref<RepeatForm>({ every: 'day', days: ['MO'], time: '09:00', minute: 0 })
const chat = ref<ScheduleChatMode>('same')
const prompt = ref('')
const saving = ref(false)
const starting = ref(false)
const dictating = ref(false)
const confirmingStop = ref(false)
const error = ref('')

const schedule = computed(() => schedules.taskSchedule(props.todo.id))
const timeZone = computed(() => schedules.snapshot.value?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
const when = computed(() => schedule.value ? ruleWords(schedule.value.rule, timeZone.value) : '')
const nextIso = computed(() => schedule.value ? schedules.snapshot.value?.nextRuns[schedule.value.id] ?? null : null)
const runs = computed(() => schedule.value ? runViews(schedules.snapshot.value?.runs ?? [], schedule.value.id, props.now, timeZone.value) : [])
const runOpen = computed(() => runs.value.some((run) => run.open))
const busy = computed(() => saving.value || starting.value)

const chipLabel = computed(() => {
  if (!schedule.value) return 'Repeat'
  return schedule.value.enabled ? `Repeats ${when.value}` : 'Repeat is off'
})

/** "Next run: tomorrow 8:45 AM", or why there is none, in plain words. */
const nextLine = computed(() => {
  if (!schedule.value) return ''
  if (!schedule.value.enabled) return "It's off: it doesn't run until you switch it back on."
  if (!nextIso.value) return "It doesn't run again: its rule has no more runs."
  return `Next run: ${dayClockWords(nextIso.value, props.now, timeZone.value)}.`
})

/** Minutes offered for every hour: each five, and the one its rule has. */
const minuteChoices = computed(() => [...new Set([...Array.from({ length: 12 }, (_, index) => index * 5), form.value.minute])].sort((left, right) => left - right))

/** The choices as the server takes them, or null while they can't be saved. */
const request = computed(() => {
  const value = form.value
  if (value.every === null) return null
  if (value.every === 'week' && value.days.length === 0) return null
  if (value.every !== 'hour' && !/^\d{2}:\d{2}$/u.test(value.time)) return null
  return repeatRequestOf({ ...value, every: value.every }, chat.value, prompt.value)
})

/** What saving the task's repeat as it is would send, to tell whether anything changed. */
const savedRequest = computed(() => {
  const current = schedule.value
  if (!current) return null
  const saved = repeatFormOf(current.rule, weekDayAt(props.now, timeZone.value))
  return saved.every === null ? null : repeatRequestOf({ ...saved, every: saved.every }, current.chat, current.prompt ?? '')
})

const changed = computed(() => !schedule.value || !schedule.value.enabled || JSON.stringify(request.value) !== JSON.stringify(savedRequest.value))
const canSave = computed(() => !busy.value && !dictating.value && request.value !== null && changed.value)
const saveLabel = computed(() => {
  if (saving.value) return 'Saving…'
  if (!schedule.value) return 'Repeat this task'
  return schedule.value.enabled ? 'Save changes' : 'Switch on'
})

/** The choices as the task's repeat has them, or for one that doesn't repeat, every day at 9:00 AM. */
function resetForm(): void {
  const current = schedule.value
  form.value = repeatFormOf(current?.rule ?? null, weekDayAt(props.now, timeZone.value))
  chat.value = current?.chat ?? 'same'
  prompt.value = current?.prompt ?? ''
  confirmingStop.value = false
  error.value = ''
}

function openSheet(): void {
  resetForm()
  open.value = true
}

function toggleDay(day: WeekDay): void {
  const days = form.value.days.includes(day) ? form.value.days.filter((entry) => entry !== day) : [...form.value.days, day]
  form.value = { ...form.value, days: WEEK_DAYS.filter((entry) => days.includes(entry)) }
}

function failed(cause: unknown, fallback: string): void {
  error.value = cause instanceof Error ? cause.message : fallback
}

async function save(): Promise<void> {
  const body = request.value
  if (!body || !canSave.value) return
  saving.value = true
  error.value = ''
  try {
    await setTaskRepeat(props.todo.id, body)
    await schedules.refresh()
    resetForm()
  } catch (cause) {
    failed(cause, 'Couldn’t save the repeat.')
  } finally {
    saving.value = false
  }
}

async function stop(): Promise<void> {
  if (!confirmingStop.value) {
    confirmingStop.value = true
    return
  }
  saving.value = true
  error.value = ''
  try {
    await setTaskRepeat(props.todo.id, null)
    await schedules.refresh()
    resetForm()
  } catch (cause) {
    failed(cause, 'Couldn’t stop the repeat.')
  } finally {
    saving.value = false
    confirmingStop.value = false
  }
}

async function runNow(): Promise<void> {
  starting.value = true
  error.value = ''
  try {
    await runTaskRepeat(props.todo.id)
    await schedules.refresh()
  } catch (cause) {
    failed(cause, 'Couldn’t start the run.')
  } finally {
    starting.value = false
  }
}
</script>

<style scoped>
/* As the due date's chip beside it: quiet, a 44 px target on phones without looking it. */
.task-repeat-chip {
  position: relative;
  display: inline-flex;
  max-width: 100%;
  height: 26px;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  color: var(--text-tertiary);
  font-size: 13px;
  -webkit-tap-highlight-color: transparent;
}

.task-repeat-chip::before {
  content: '';
  position: absolute;
  inset: -9px -4px;
}

.task-repeat-chip svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.task-repeat-chip span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-repeat-chip.is-set {
  color: var(--text-secondary);
}

.task-repeat-chip.is-off {
  color: var(--text-tertiary);
}

.task-repeat-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.repeat-sheet {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 8px;
}

.repeat-summary {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 14px 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.repeat-summary-when {
  margin: 0;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.35;
}

.repeat-summary-next {
  margin: 0 0 8px;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1.4;
}

.repeat-summary-next.is-off {
  color: var(--status-attention);
}

.repeat-button {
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

.repeat-button svg {
  width: 16px;
  height: 16px;
}

.repeat-button:disabled {
  opacity: 0.5;
}

.repeat-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.repeat-section-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.repeat-note {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 1.4;
}

.repeat-runs {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.repeat-run {
  display: flex;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  margin: 0 -8px;
  padding: 6px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
}

.repeat-run.is-link:active {
  background: var(--surface-hover);
}

.repeat-run-number {
  flex: none;
  width: 52px;
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.repeat-run-body {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.repeat-run-when {
  font-size: 15px;
  line-height: 20px;
}

.repeat-run-state {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 19px;
  overflow-wrap: anywhere;
}

.repeat-run-open {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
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

.repeat-chips {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.repeat-chip,
.repeat-day {
  display: inline-flex;
  min-width: 0;
  min-height: 44px;
  align-items: center;
  justify-content: center;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}

.repeat-chip {
  padding: 0 6px;
}

.repeat-chip.is-chosen,
.repeat-day.is-chosen {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.repeat-days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}

.repeat-day {
  min-width: 0;
  min-height: 44px;
  padding: 0;
}

.repeat-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.repeat-field.is-inline {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.repeat-label {
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 500;
}

.repeat-time {
  min-height: 44px;
  padding: 0 14px;
  border: 0;
  border-radius: 14px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-primary);
  font: inherit;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  color-scheme: light dark;
}

.repeat-modes {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.repeat-mode {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 16px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.repeat-mode.is-chosen {
  box-shadow: inset 0 0 0 1.5px var(--text-secondary);
}

.repeat-mode-dot {
  width: 18px;
  height: 18px;
  flex: none;
  margin-top: 1px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1.5px var(--text-faint);
}

.repeat-mode.is-chosen .repeat-mode-dot {
  box-shadow: inset 0 0 0 5px var(--text-primary);
}

.repeat-mode-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.repeat-mode-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
}

.repeat-mode-note {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 19px;
}

/* The mic sits at the field's right, as the composer's does. */
.repeat-field :deep([data-dictation-target]) {
  width: 100%;
  min-height: 76px;
  padding: 12px 52px 12px 16px;
  border: 0;
  border-radius: 16px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.4;
  outline: none;
  resize: none;
}

.repeat-field :deep([data-dictation-target]:focus-visible) {
  box-shadow: inset 0 0 0 2px var(--status-working);
}

.repeat-field :deep([data-dictation-target]::placeholder) {
  color: var(--text-tertiary);
}

.repeat-field :deep(.dictation-field-mic) {
  top: 4px;
  right: 4px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.repeat-field :deep(.dictation-field-mic svg) {
  width: 21px;
  height: 21px;
}

.repeat-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

.repeat-actions {
  display: flex;
  gap: 10px;
}

.repeat-save,
.repeat-stop {
  min-height: 50px;
  flex: 1;
  border-radius: var(--radius-pill);
  font-size: 16px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.repeat-save {
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.repeat-stop {
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--status-danger);
}

.repeat-stop.is-confirming {
  background: var(--status-danger);
  box-shadow: none;
  color: #fff;
}

.repeat-save:disabled,
.repeat-stop:disabled {
  opacity: 0.5;
}

.repeat-hint {
  margin: -8px 0 0;
  color: var(--text-tertiary);
  font-size: 13px;
  text-align: center;
}

.repeat-button:focus-visible,
.repeat-run:focus-visible,
.repeat-chip:focus-visible,
.repeat-day:focus-visible,
.repeat-mode:focus-visible,
.repeat-save:focus-visible,
.repeat-stop:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .task-repeat-chip:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }

  .repeat-run.is-link:hover,
  .repeat-button:hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .repeat-chip:not(.is-chosen):hover,
  .repeat-day:not(.is-chosen):hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}
</style>
