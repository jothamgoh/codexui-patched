<template>
  <section class="quiet-hours" aria-label="Quiet hours" data-quiet-hours>
    <DayTimeline :quiet="quiet" :brief-time="briefTime" />
    <div class="settings-section">
      <div class="settings-group">
        <SettingsRow kind="switch" :icon="Moon" title="Quiet hours" :checked="quietOn" :disabled="!schedule" @toggle="void saveSchedule({ quietHours: { enabled: !quietOn } })" />
        <SettingsRow title="From">
          <input class="settings-field" type="time" required aria-label="Quiet hours start" :value="quiet?.from ?? '23:00'" :disabled="!schedule || !quietOn" @change="changeTime($event, 'from')">
        </SettingsRow>
        <SettingsRow title="Until">
          <input class="settings-field" type="time" required aria-label="Quiet hours end" :value="quiet?.to ?? '08:00'" :disabled="!schedule || !quietOn" @change="changeTime($event, 'to')">
        </SettingsRow>
      </div>
      <p class="settings-caption">{{ caption }}</p>
      <p v-if="schedule" class="settings-caption">
        Times are {{ zoneName(schedule.timeZone) }} time.
        <button v-if="deviceZoneDiffers" type="button" @click="void saveSchedule({ timeZone: deviceZone })">Use {{ zoneName(deviceZone) }} time</button>
      </p>
      <p v-if="scheduleError" class="settings-error" role="alert">{{ scheduleError }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Moon } from '@lucide/vue'
import { useCheckIn } from '../../../composables/useCheckIn'
import { useNotificationSettings } from '../../../composables/useNotificationSettings'
import { EVERYTHING_CHANNEL_ID } from '../../../types/channels'
import { clockLabel, isQuietTime, quietHoursEnd, ruleTime } from '../../../utils/morningBrief'
import DayTimeline from './DayTimeline.vue'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * Quiet hours, as Claude Duet's page draws them: the day with its quiet band, when the morning brief
 * comes, From and Until. Saved on the server, so the phone and the desktop agree.
 */
const { schedule, scheduleError, saveSchedule } = useNotificationSettings()
const brief = useCheckIn(() => EVERYTHING_CHANNEL_ID)

const quiet = computed(() => schedule.value?.quietHours ?? null)
const quietOn = computed(() => quiet.value?.enabled === true)
/** When the brief comes, or null while it is off. */
const briefTime = computed(() => {
  if (!brief.enabled.value) return null
  return brief.atQuietHoursEnd.value ? quietHoursEnd(quiet.value) : ruleTime(brief.rule.value)
})

const caption = computed(() => {
  const held = quietOn.value
    ? 'Claude holds its alerts during these hours and sends one summary when they end. Questions and approvals still come through.'
    : 'Switch them on to hold alerts overnight and get one summary when they end. Questions and approvals always come through.'
  const time = briefTime.value
  if (!time) return held
  if (brief.atQuietHoursEnd.value) return `${held} ${quietOn.value ? 'Your morning brief comes after they end.' : `Your morning brief comes at ${clockLabel(time)}.`}`
  return `${held} Your morning brief comes at ${clockLabel(time)}${isQuietTime(time, quiet.value) ? ', and its alert waits until they end' : ''}.`
})

function changeTime(event: Event, field: 'from' | 'to'): void {
  const time = (event.target as HTMLInputElement).value
  // A cleared field keeps the saved time.
  if (time) void saveSchedule({ quietHours: field === 'from' ? { from: time } : { to: time } })
}

/** "Singapore" for Asia/Singapore, "New York" for America/New_York. */
function zoneName(zone: string): string {
  return (zone.split('/').at(-1) ?? zone).replace(/_/gu, ' ')
}

const deviceZone = new Intl.DateTimeFormat().resolvedOptions().timeZone
const deviceZoneDiffers = computed(() => Boolean(schedule.value && deviceZone && schedule.value.timeZone !== deviceZone))
</script>

<style scoped>
.quiet-hours {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
</style>
