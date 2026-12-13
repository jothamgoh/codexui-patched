<template>
  <section class="morning-brief" aria-label="Morning brief" data-morning-brief>
    <div class="settings-section">
      <div class="settings-group">
        <SettingsRow
          kind="switch"
          :icon="Sunrise"
          title="Morning brief"
          :description="statusLine"
          :checked="enabled"
          :disabled="!ready || busy"
          @toggle="void save({ enabled: !enabled })"
        />
      </div>
      <p class="settings-caption">{{ about }}</p>
    </div>

    <div class="settings-section">
      <p id="morning-brief-time" class="settings-label">Time</p>
      <div class="settings-group" role="radiogroup" aria-labelledby="morning-brief-time">
        <button type="button" role="radio" class="morning-brief-choice" :aria-checked="atQuietHoursEnd" :disabled="!ready || busy" @click="chooseQuietEnd">
          <span class="morning-brief-choice-title">When quiet hours end</span>
          <span class="morning-brief-choice-detail">{{ quietEndDetail }}</span>
          <Check v-if="atQuietHoursEnd" class="morning-brief-check" aria-hidden="true" />
        </button>
        <button type="button" role="radio" class="morning-brief-choice" :aria-checked="!atQuietHoursEnd" :disabled="!ready || busy" @click="chooseSetTime">
          <span class="morning-brief-choice-title">At a set time</span>
          <Check v-if="!atQuietHoursEnd" class="morning-brief-check" aria-hidden="true" />
        </button>
        <SettingsRow v-if="!atQuietHoursEnd" title="At">
          <input class="settings-field" type="time" step="60" required aria-label="Time of the morning brief" :value="shownForm.time" :disabled="!ready || busy" @change="changeTime">
        </SettingsRow>
      </div>
    </div>

    <div class="settings-section">
      <p id="morning-brief-days" class="settings-label">Days</p>
      <div class="settings-group" role="radiogroup" aria-labelledby="morning-brief-days">
        <button
          v-for="choice in DAY_CHOICES"
          :key="choice.value"
          type="button"
          role="radio"
          class="morning-brief-choice"
          :aria-checked="daysChoice === choice.value"
          :disabled="!ready || busy"
          @click="chooseDays(choice.value)"
        >
          <span class="morning-brief-choice-title">{{ choice.label }}</span>
          <Check v-if="daysChoice === choice.value" class="morning-brief-check" aria-hidden="true" />
        </button>
        <div v-if="daysChoice === 'chosen'" class="morning-brief-days" role="group" aria-label="On these days">
          <button
            v-for="day in WEEK_DAYS"
            :key="day"
            type="button"
            class="morning-brief-day"
            :class="{ 'is-chosen': shownForm.days.includes(day) }"
            :aria-pressed="shownForm.days.includes(day)"
            :aria-label="WEEK_DAY_NAMES[day].name"
            :disabled="!ready || busy"
            @click="toggleDay(day)"
          >
            {{ WEEK_DAY_NAMES[day].letter }}
          </button>
        </div>
      </div>
    </div>

    <div class="settings-section">
      <p class="settings-label">What should it cover?</p>
      <div class="morning-brief-cover">
        <DictationField
          v-model="draft"
          multiline
          label="What should it cover?"
          rows="3"
          maxlength="1000"
          placeholder="Include my calendar; skip job radar."
          :disabled="!ready"
          @busy-change="dictating = $event"
        />
        <div class="morning-brief-cover-actions">
          <span v-if="savedNote" class="morning-brief-saved" role="status">{{ savedNote }}</span>
          <button type="button" class="morning-brief-save" :disabled="!changed || busy || dictating" @click="void savePrompt()">
            {{ saving ? 'Saving…' : 'Save' }}
          </button>
        </div>
      </div>
      <p class="settings-caption">Claude follows these words each time, on top of your tasks and cards.</p>
    </div>

    <div class="morning-brief-last">
      <p class="morning-brief-last-line">
        <span class="morning-brief-last-label">Last brief:</span>&#32;<template v-if="last">{{ last.when }} · <span :class="`is-${last.tone}`">{{ last.state }}</span>{{ last.reason ? ` · ${last.reason}` : '' }}</template><template v-else>none yet.</template>
      </p>
      <button type="button" class="morning-brief-run" :disabled="!ready || busy || last?.open === true" @click="void runNow()">
        <Play aria-hidden="true" />
        {{ starting ? 'Starting…' : 'Run now' }}
      </button>
    </div>
    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, Play, Sunrise } from '@lucide/vue'
import { useCheckIn } from '../../../composables/useCheckIn'
import { useNotificationSettings } from '../../../composables/useNotificationSettings'
import { EVERYTHING_CHANNEL_ID } from '../../../types/channels'
import { briefDaysOf, clockLabel, daysFor, daysWords, isQuietTime, quietHoursEnd, type BriefDays } from '../../../utils/morningBrief'
import { nextRunWords } from '../../../utils/scheduleParts'
import { checkInFormOf, checkInRuleOf, WEEK_DAY_NAMES, WEEK_DAYS, type CheckInForm, type WeekDay } from '../../../utils/schedulesView'
import DictationField from '../DictationField.vue'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * The morning brief, as Settings › Notifications and Everything's sheet set it: on or off, when quiet
 * hours end or at a set time, every day, weekdays or chosen days, and Jo's own words on what it
 * should cover. It is Everything's check-in; each change saves at once, the words when Jo saves them.
 */
const DAY_CHOICES: Array<{ value: BriefDays; label: string }> = [
  { value: 'every', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'chosen', label: 'Chosen days' },
]

const { now, ready, enabled, rule, prompt, atQuietHoursEnd, timeZone, nextIso, last, busy, saving, starting, error, save, runNow } = useCheckIn(() => EVERYTHING_CHANNEL_ID)
const { schedule: notificationSchedule, refresh: refreshNotificationSettings } = useNotificationSettings()
if (!notificationSchedule.value) void refreshNotificationSettings()

const quiet = computed(() => notificationSchedule.value?.quietHours ?? null)
const form = computed(() => checkInFormOf(rule.value))
/** The choices shown: the rule's, or for one they can't show, every day at 8:00 AM. */
const shownForm = computed<CheckInForm>(() => form.value ?? { days: [...WEEK_DAYS], time: '08:00' })
/** Chosen days stay open once picked, even while they happen to be every day or the weekdays. */
const pickingDays = ref(false)
const daysChoice = computed<BriefDays>(() => (pickingDays.value ? 'chosen' : briefDaysOf(shownForm.value.days)))
const time = computed(() => (atQuietHoursEnd.value ? quietHoursEnd(quiet.value) : shownForm.value.time))

const quietEndDetail = computed(() => (quiet.value?.enabled ? clockLabel(quiet.value.to) : `${clockLabel(quietHoursEnd(quiet.value))} while they're off`))

/**
 * "Every day at 7:00 AM, when quiet hours end · next tomorrow", or "Every day at 8:00 AM · next
 * tomorrow" while quiet hours are off, or plainly that it's off.
 */
const statusLine = computed(() => {
  if (!ready.value) return 'Loading…'
  if (!enabled.value) return 'Off. Switch it on for what needs you each morning, in one alert.'
  const when = `${daysWords(shownForm.value.days)} at ${clockLabel(time.value)}${atQuietHoursEnd.value && quiet.value?.enabled ? ', when quiet hours end' : ''}`
  return nextIso.value ? `${when} · next ${nextRunWords(nextIso.value, now.value, timeZone.value, `at ${clockLabel(time.value)}`)}` : when
})

const about = computed(() => {
  const lines = ['Claude goes through your tasks and cards and tells you what needs you, each with its link. You get one alert, or none when nothing needs you.']
  if (enabled.value && quiet.value?.enabled && atQuietHoursEnd.value) lines.push('It also says what came in overnight, in place of the quiet hours summary.')
  else if (enabled.value && isQuietTime(time.value, quiet.value)) lines.push('Its alert waits until quiet hours end.')
  return lines.join(' ')
})

function chooseQuietEnd(): void {
  if (!atQuietHoursEnd.value) void save({ atQuietHoursEnd: true })
}

function chooseSetTime(): void {
  if (atQuietHoursEnd.value) void save({ atQuietHoursEnd: false, rule: checkInRuleOf({ days: shownForm.value.days, time: time.value }) })
}

function changeTime(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  if (!/^\d{2}:\d{2}$/u.test(value) || value === shownForm.value.time) return
  void save({ rule: checkInRuleOf({ ...shownForm.value, time: value }) })
}

function chooseDays(choice: BriefDays): void {
  pickingDays.value = choice === 'chosen'
  if (choice === 'chosen') return
  const days = daysFor(choice, shownForm.value.days)
  if (days.join() !== shownForm.value.days.join()) void save({ rule: checkInRuleOf({ ...shownForm.value, days }) })
}

function toggleDay(day: WeekDay): void {
  const days = shownForm.value.days.includes(day) ? shownForm.value.days.filter((entry) => entry !== day) : [...shownForm.value.days, day]
  if (days.length === 0) {
    error.value = 'The brief comes on at least one day.'
    return
  }
  void save({ rule: checkInRuleOf({ ...shownForm.value, days: daysFor('chosen', days) }) })
}

/** Jo's words, as he edits them; the saved ones come back whenever they change elsewhere. */
const draft = ref('')
const dictating = ref(false)
const savedNote = ref('')
watch(prompt, (value) => { draft.value = value ?? '' }, { immediate: true })
const changed = computed(() => draft.value.trim() !== (prompt.value ?? ''))
watch(draft, () => { savedNote.value = '' })

async function savePrompt(): Promise<void> {
  await save({ prompt: draft.value.trim() })
  if (!error.value) savedNote.value = 'Saved'
}
</script>

<style scoped>
.morning-brief {
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.morning-brief-choice {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.morning-brief-choice:active:not(:disabled) {
  background: var(--surface-hover);
}

.morning-brief-choice:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.morning-brief-choice:disabled {
  cursor: not-allowed;
}

.morning-brief-choice-title {
  font-size: 16px;
  line-height: 22px;
}

.morning-brief-choice-detail {
  margin-left: auto;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 20px;
}

.morning-brief-check {
  width: 20px;
  height: 20px;
  flex: none;
  margin-left: auto;
  color: var(--text-primary);
}

.morning-brief-choice-detail + .morning-brief-check {
  margin-left: 4px;
}

.morning-brief-days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  padding: 10px 12px 14px;
  background: var(--surface-card);
}

.morning-brief-day {
  aspect-ratio: 1;
  max-width: 44px;
  justify-self: center;
  width: 100%;
  border-radius: var(--radius-pill);
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 600;
}

.morning-brief-day.is-chosen {
  background: var(--text-primary);
  color: var(--content-bg);
}

.morning-brief-day:disabled {
  opacity: 0.5;
}

.morning-brief-cover {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 20px;
  background: var(--surface-card);
}

.morning-brief-cover-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.morning-brief-saved {
  color: var(--text-tertiary);
  font-size: 14px;
}

.morning-brief-save,
.morning-brief-run {
  display: inline-flex;
  min-height: 40px;
  align-items: center;
  gap: 6px;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-size: 15px;
}

.morning-brief-save:disabled,
.morning-brief-run:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.morning-brief-run :deep(svg) {
  width: 16px;
  height: 16px;
}

.morning-brief-last {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 16px;
}

.morning-brief-last-line {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.morning-brief-last-label {
  color: var(--text-secondary);
}

.morning-brief-last-line .is-working { color: var(--status-working); }
.morning-brief-last-line .is-ready { color: var(--status-ready); }
.morning-brief-last-line .is-attention { color: var(--status-attention); }
.morning-brief-last-line .is-danger { color: var(--status-danger); }
</style>
