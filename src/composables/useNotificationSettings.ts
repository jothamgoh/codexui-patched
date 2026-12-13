import { ref } from 'vue'
import {
  getNotificationSchedule,
  getTelegramNotificationConfig,
  saveNotificationSchedule,
  setTelegramNotificationsEnabled,
  type NotificationSchedule,
  type NotificationSchedulePatch,
  type TelegramNotificationConfig,
} from '../api/notificationSettings'

/**
 * Quiet hours and Telegram alerts, as Settings shows them: kept on the server, so the phone and the
 * desktop agree. One copy for the page; Settings reads it again each time it opens.
 */

const schedule = ref<NotificationSchedule | null>(null)
const scheduleError = ref('')
const telegram = ref<TelegramNotificationConfig | null>(null)
const telegramBusy = ref(false)
const telegramError = ref('')
let saves: Promise<void> = Promise.resolve()
let latestSave = 0

async function refreshSchedule(): Promise<void> {
  try {
    schedule.value = await getNotificationSchedule()
    scheduleError.value = ''
  } catch (error) {
    scheduleError.value = `Couldn’t load quiet hours: ${error instanceof Error ? error.message : 'no answer'}`
  }
}

async function refreshTelegram(): Promise<void> {
  telegramError.value = ''
  try {
    telegram.value = await getTelegramNotificationConfig()
  } catch (error) {
    telegramError.value = error instanceof Error ? error.message : 'Couldn’t load the Telegram setting'
  }
}

function withPatch(current: NotificationSchedule, patch: NotificationSchedulePatch): NotificationSchedule {
  return { timeZone: patch.timeZone ?? current.timeZone, quietHours: { ...current.quietHours, ...patch.quietHours } }
}

/**
 * Shows a quiet-hours change at once and saves one change at a time; only the newest answer is
 * shown, so a quick second tap is neither lost nor undone. A refused change puts the server's back.
 */
function saveSchedule(patch: NotificationSchedulePatch): Promise<void> {
  if (schedule.value) schedule.value = withPatch(schedule.value, patch)
  const id = ++latestSave
  saves = saves.then(async () => {
    try {
      const value = await saveNotificationSchedule(patch)
      if (id !== latestSave) return
      schedule.value = value
      scheduleError.value = ''
    } catch (error) {
      if (id !== latestSave) return
      scheduleError.value = error instanceof Error ? error.message : 'Couldn’t save the change'
      schedule.value = await getNotificationSchedule().catch(() => schedule.value)
    }
  })
  return saves
}

async function toggleTelegram(): Promise<void> {
  if (telegramBusy.value || !telegram.value?.available) return
  telegramBusy.value = true
  telegramError.value = ''
  try {
    telegram.value = await setTelegramNotificationsEnabled(!telegram.value.enabled)
  } catch (error) {
    telegramError.value = error instanceof Error ? error.message : 'Couldn’t change the Telegram setting'
  } finally {
    telegramBusy.value = false
  }
}

/** Reads quiet hours and Telegram again. */
export function refreshNotificationSettings(): Promise<void> {
  return Promise.all([refreshSchedule(), refreshTelegram()]).then(() => undefined)
}

export function useNotificationSettings() {
  return { schedule, scheduleError, saveSchedule, telegram, telegramBusy, telegramError, toggleTelegram, refresh: refreshNotificationSettings }
}
