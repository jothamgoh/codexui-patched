<template>
  <section class="notification-setting-group schedule-group" aria-label="Morning brief">
    <div class="schedule-toggle-row">
      <div>
        <p class="schedule-title">Morning brief</p>
        <p class="schedule-description">
          One push a day with the to-dos due, the chats that need you and what's unread. Skipped when there's nothing to say.
        </p>
      </div>
      <button
        class="schedule-switch-target"
        type="button"
        role="switch"
        :aria-checked="briefOn"
        aria-label="Morning brief"
        :disabled="!schedule"
        @click="save({ morningBrief: { enabled: !briefOn } })"
      >
        <span class="schedule-switch" :data-enabled="briefOn"><span class="schedule-switch-thumb" /></span>
      </button>
    </div>
    <label class="schedule-field">
      <span class="schedule-label">Time</span>
      <input
        class="schedule-time"
        type="time"
        required
        :value="schedule?.morningBrief.time ?? '08:00'"
        :disabled="!schedule || !briefOn"
        @change="onTimeChange($event, (time) => ({ morningBrief: { time } }))"
      >
    </label>
    <p v-if="schedule" class="schedule-note">
      Times are {{ zoneName(schedule.timeZone) }} time.
      <button v-if="deviceZoneDiffers" class="schedule-link" type="button" @click="save({ timeZone: deviceZone })">
        Use {{ zoneName(deviceZone) }} time
      </button>
    </p>
  </section>

  <section class="notification-setting-group schedule-group" aria-label="Quiet hours">
    <div class="schedule-toggle-row">
      <div>
        <p class="schedule-title">Quiet hours</p>
        <p class="schedule-description">
          Chat alerts wait and arrive as one “While you were away” summary when quiet hours end. Questions and approvals still come through.
        </p>
      </div>
      <button
        class="schedule-switch-target"
        type="button"
        role="switch"
        :aria-checked="quietOn"
        aria-label="Quiet hours"
        :disabled="!schedule"
        @click="save({ quietHours: { enabled: !quietOn } })"
      >
        <span class="schedule-switch" :data-enabled="quietOn"><span class="schedule-switch-thumb" /></span>
      </button>
    </div>
    <label class="schedule-field">
      <span class="schedule-label">From</span>
      <input
        class="schedule-time"
        type="time"
        required
        :value="schedule?.quietHours.from ?? '23:00'"
        :disabled="!schedule || !quietOn"
        @change="onTimeChange($event, (from) => ({ quietHours: { from } }))"
      >
    </label>
    <label class="schedule-field">
      <span class="schedule-label">To</span>
      <input
        class="schedule-time"
        type="time"
        required
        :value="schedule?.quietHours.to ?? '08:00'"
        :disabled="!schedule || !quietOn"
        @change="onTimeChange($event, (to) => ({ quietHours: { to } }))"
      >
    </label>
    <p v-if="errorMessage" class="schedule-error" role="alert">{{ errorMessage }}</p>
  </section>
</template>

<script lang="ts">
import { computed, ref } from 'vue'
import {
  getNotificationSchedule,
  saveNotificationSchedule,
  type NotificationSchedule,
  type NotificationSchedulePatch,
} from '../../../api/notificationSettings'

// Module state, like InboxSettings': the panel refreshes it as it opens.
const schedule = ref<NotificationSchedule | null>(null)
const errorMessage = ref('')
let saves: Promise<void> = Promise.resolve()
let latestSave = 0

/** Loads the schedule; the notification panel calls this each time it opens. */
export function refreshNotificationSchedule(): void {
  void getNotificationSchedule().then((value) => {
    schedule.value = value
    errorMessage.value = ''
  }, (error: unknown) => {
    errorMessage.value = `Could not load the morning brief and quiet hours: ${error instanceof Error ? error.message : 'no answer'}`
  })
}

function withPatch(current: NotificationSchedule, patch: NotificationSchedulePatch): NotificationSchedule {
  return {
    timeZone: patch.timeZone ?? current.timeZone,
    morningBrief: { ...current.morningBrief, ...patch.morningBrief },
    quietHours: { ...current.quietHours, ...patch.quietHours },
  }
}

/**
 * Shows the change at once and saves one change at a time; only the newest answer is shown, so
 * a quick second tap or edit is neither lost nor undone.
 */
function save(patch: NotificationSchedulePatch): void {
  if (schedule.value) schedule.value = withPatch(schedule.value, patch)
  const id = ++latestSave
  saves = saves.then(async () => {
    try {
      const value = await saveNotificationSchedule(patch)
      if (id === latestSave) {
        schedule.value = value
        errorMessage.value = ''
      }
    } catch (error) {
      if (id !== latestSave) return
      errorMessage.value = error instanceof Error ? error.message : 'Could not save the change'
      // Puts the fields back to what the server has.
      schedule.value = await getNotificationSchedule().catch(() => schedule.value)
    }
  })
}

/** "Singapore" for Asia/Singapore, "New York" for America/New_York. */
function zoneName(zone: string): string {
  return (zone.split('/').at(-1) ?? zone).replace(/_/gu, ' ')
}

const deviceZone = new Intl.DateTimeFormat().resolvedOptions().timeZone
</script>

<script setup lang="ts">
/** The morning brief and quiet hours, saved on the server so the phone and the desktop agree. */
const briefOn = computed(() => schedule.value?.morningBrief.enabled === true)
const quietOn = computed(() => schedule.value?.quietHours.enabled === true)
const deviceZoneDiffers = computed(() => Boolean(schedule.value && deviceZone && schedule.value.timeZone !== deviceZone))

function onTimeChange(event: Event, patch: (time: string) => NotificationSchedulePatch): void {
  const time = (event.target as HTMLInputElement).value
  // A cleared field keeps the saved time.
  if (time) save(patch(time))
}
</script>

<style scoped>
.schedule-group {
  padding: 16px;
  border-top: 1px solid var(--border-soft);
}

.schedule-toggle-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.schedule-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--text-primary);
}

.schedule-description {
  margin-top: 4px;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}

.schedule-switch-target {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  min-width: 44px;
  min-height: 44px;
  margin: -10px 0;
  border-radius: 8px;
}

.schedule-switch-target:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.schedule-switch-target:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.schedule-switch {
  position: relative;
  display: block;
  width: 44px;
  height: 24px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  transition: background-color 150ms ease, border-color 150ms ease;
}

.schedule-switch[data-enabled='true'] {
  border-color: #22c55e;
  background: #22c55e;
}

.schedule-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: var(--radius-pill);
  background: var(--surface-elevated);
  box-shadow: 0 1px 3px color-mix(in srgb, var(--text-primary) 22%, transparent);
  transition: transform 150ms ease;
}

.schedule-switch[data-enabled='true'] .schedule-switch-thumb {
  transform: translateX(20px);
}

.schedule-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--border-soft);
}

.schedule-label {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
}

.schedule-time {
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  outline: none;
  background: var(--surface-muted);
  color: var(--text-primary);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}

.schedule-time:focus {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.schedule-time:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.schedule-note,
.schedule-error {
  margin-top: 12px;
  font-size: 12px;
  line-height: 16px;
}

.schedule-note {
  color: var(--text-muted);
}

.schedule-link {
  margin-left: 4px;
  color: var(--accent);
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.schedule-error {
  color: var(--destructive);
}

/* Phones show the settings in a sheet, as Duet's grouped setting cards. */
@media (max-width: 767px) {
  .schedule-group {
    border-top: 0;
    border-radius: var(--radius-card);
    background: var(--surface-card);
  }

  .schedule-title {
    font-size: 16px;
    line-height: 1.35;
  }

  .schedule-description {
    font-size: 14px;
    line-height: 1.45;
    color: var(--text-tertiary);
  }

  .schedule-switch[data-enabled='true'] {
    border-color: var(--status-ready);
    background: var(--status-ready);
  }

  .schedule-field {
    border-color: var(--border-subtle);
  }

  .schedule-label {
    font-size: 15px;
    line-height: 1.35;
  }

  .schedule-time {
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 12px;
    background: var(--surface-hover);
    font-size: 15px;
  }

  .schedule-note,
  .schedule-error {
    font-size: 13px;
    line-height: 1.45;
  }

  .schedule-error {
    color: var(--status-danger);
  }
}
</style>
