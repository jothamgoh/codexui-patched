<template>
  <section class="settings-section" aria-labelledby="notification-settings-title">
    <p id="notification-settings-title" class="settings-label">Notifications</p>
    <div class="settings-group">
      <SettingsRow
        kind="switch"
        :icon="Bell"
        title="Get notified"
        :description="pushDescription"
        :checked="pushOn"
        :disabled="pushLocked"
        @toggle="void togglePush()"
      />
      <SettingsRow
        v-if="pushOn"
        kind="switch"
        :icon="AppWindow"
        title="Even with the app open"
        description="Off, alerts come only while the app isn't in front."
        :checked="mode === 'always'"
        :disabled="isBusy"
        @toggle="void setTurnNotificationMode(mode === 'always' ? 'unfocused' : 'always')"
      />
      <SettingsRow kind="link" :icon="Moon" title="Quiet hours" :value="quietWords" @open="emit('open', 'quietHours')" />
      <SettingsRow kind="link" :icon="Sunrise" title="Morning brief" :value="briefWords" @open="emit('open', 'morningBrief')" />
      <SettingsRow
        kind="switch"
        :icon="Send"
        title="Telegram"
        :description="telegramWords"
        :checked="telegram?.enabled === true"
        :disabled="telegramBusy || telegram?.available !== true"
        @toggle="void toggleTelegram()"
      />
      <SettingsRow v-if="pushOn" kind="link" :icon="BellRing" title="Send a test alert" :disabled="isBusy" @open="void testWebPushNotification()" />
    </div>
    <ol v-if="status === 'needs-install'" class="notification-install-steps settings-caption">
      <li>Open this site in Safari.</li>
      <li>Tap Share, then Add to Home Screen.</li>
      <li>Open Agents from its new Home Screen icon.</li>
    </ol>
    <p v-if="status === 'blocked' && isIOS" class="settings-caption">
      On iPhone, open Settings → Notifications → Agents and turn on Allow Notifications, then open Settings here again.
      If Agents isn't listed there, remove it from the Home Screen, add it again from Safari, and tap Allow when asked.
    </p>
    <p v-else-if="status === 'blocked'" class="settings-caption">Allow alerts for Agents in your browser and in your computer's settings, then open Settings here again.</p>
    <p v-if="testMessage" class="settings-caption" role="status">{{ testMessage }} If no banner came, allow alerts for your browser in your computer's settings.</p>
    <p v-if="errorMessage" class="settings-error" role="alert">{{ errorMessage }}</p>
    <p v-if="telegramError" class="settings-error" role="alert">{{ telegramError }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { AppWindow, Bell, BellRing, Moon, Send, Sunrise } from '@lucide/vue'
import { useCheckIn } from '../../../composables/useCheckIn'
import { useNotificationSettings } from '../../../composables/useNotificationSettings'
import type { SettingsPage } from '../../../composables/useSettingsSheet'
import { useWebPushNotifications } from '../../../composables/useWebPushNotifications'
import { EVERYTHING_CHANNEL_ID } from '../../../types/channels'
import { clockLabel, daysWords, quietHoursEnd, quietHoursWords, ruleTime } from '../../../utils/morningBrief'
import { checkInFormOf, WEEK_DAYS } from '../../../utils/schedulesView'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * Settings' Notifications, as Claude Duet groups them: Get notified on this device, Quiet hours and
 * the Morning brief on pages of their own, and Telegram, which this Mac sends to as well.
 */
const emit = defineEmits<{ (event: 'open', page: SettingsPage): void }>()

const {
  status,
  mode,
  isBusy,
  errorMessage,
  testMessage,
  isEnabled,
  isIOS,
  enableWebPushNotifications,
  setTurnNotificationMode,
  testWebPushNotification,
} = useWebPushNotifications()
const { schedule, telegram, telegramBusy, telegramError, toggleTelegram } = useNotificationSettings()
const brief = useCheckIn(() => EVERYTHING_CHANNEL_ID)

const pushOn = computed(() => isEnabled.value && mode.value !== 'off')
/** Alerts this device can't get, or a change on its way, leave the switch as it is. */
const pushLocked = computed(() => isBusy.value || ['loading', 'needs-install', 'unsupported', 'blocked'].includes(status.value))

const pushDescription = computed(() => {
  switch (status.value) {
    case 'needs-install': return 'On iPhone, alerts only work in the app you add to the Home Screen.'
    case 'blocked': return 'Alerts are turned off for Agents on this device.'
    case 'unsupported': return "This browser can't get alerts here. They need a secure (https) address and a browser that supports them."
    case 'error': return "Agents couldn't finish setting up alerts. Try again."
    case 'loading': return 'Checking this device…'
    default: return 'Claude can notify you when a chat finishes or needs you, even while the app is closed. This applies on this device.'
  }
})

async function togglePush(): Promise<void> {
  // A tap may ask for permission: it is the gesture iPhone wants.
  if (pushOn.value) await setTurnNotificationMode('off')
  else await enableWebPushNotifications()
}

const quietWords = computed(() => quietHoursWords(schedule.value?.quietHours))

/** "8:00 AM", "Weekdays, 8:00 AM", or "Off". */
const briefWords = computed(() => {
  if (!brief.ready.value) return ''
  if (!brief.enabled.value) return 'Off'
  const time = brief.atQuietHoursEnd.value ? quietHoursEnd(schedule.value?.quietHours) : ruleTime(brief.rule.value)
  const days = checkInFormOf(brief.rule.value)?.days ?? [...WEEK_DAYS]
  const at = time ? clockLabel(time) : 'On'
  return days.length === WEEK_DAYS.length ? at : `${daysWords(days)}, ${at}`
})

const telegramWords = computed(() => {
  if (!telegram.value) return 'Checking Telegram…'
  if (!telegram.value.available) return 'No Telegram bot is set up on this computer.'
  return 'Each alert also goes to Telegram, as a link.'
})
</script>

<style scoped>
.notification-install-steps {
  margin: 0;
  padding-left: 36px;
  list-style: decimal;
}
</style>
