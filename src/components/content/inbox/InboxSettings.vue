<template>
  <div class="inbox-settings">
    <section class="notification-setting-group">
      <div>
        <p class="notification-setting-title">Alerts on this device</p>
        <p class="notification-setting-status" :data-status="pushIndicatorStatus">{{ statusLabel }}</p>
      </div>

      <p class="notification-setting-description">{{ statusDescription }}</p>

      <ol v-if="status === 'needs-install'" class="notification-install-steps">
        <li>Open this site in Safari.</li>
        <li>Tap Share, then Add to Home Screen.</li>
        <li>Open Agents from its new Home Screen icon.</li>
      </ol>

      <template v-else-if="status !== 'unsupported'">
        <label class="notification-mode-field">
          <span class="notification-mode-label">Chat alerts</span>
          <select
            class="notification-mode-select"
            :value="mode"
            :disabled="isBusy || status === 'blocked'"
            @change="onModeChange"
          >
            <option value="off">Never</option>
            <option value="unfocused">When the app isn’t in front</option>
            <option value="always">Always</option>
          </select>
        </label>

        <div class="notification-settings-actions">
          <button
            v-if="!isEnabled && status !== 'blocked'"
            class="notification-primary-action"
            type="button"
            :disabled="isBusy"
            @click="void enableWebPushNotifications()"
          >
            <LoaderCircle v-if="isBusy" class="notification-action-icon is-spinning" />
            <BellRing v-else class="notification-action-icon" />
            <span>{{ isBusy ? 'Turning on…' : 'Turn on alerts' }}</span>
          </button>

          <button
            v-if="isEnabled"
            class="notification-secondary-action"
            type="button"
            :disabled="isBusy"
            @click="void testWebPushNotification()"
          >
            <LoaderCircle v-if="isBusy" class="notification-action-icon is-spinning" />
            <Bell v-else class="notification-action-icon" />
            <span>{{ isBusy ? 'Sending…' : 'Send a test alert' }}</span>
          </button>
        </div>
      </template>

      <p v-if="status === 'blocked' && isIOS" class="notification-note">
        On iPhone, open Settings → Notifications → Agents and turn on Allow Notifications, then open these settings again.
        If Agents isn’t listed there, remove it from the Home Screen, add it again from Safari, and tap Allow when asked.
      </p>
      <p v-else-if="status === 'blocked'" class="notification-note">
        Allow alerts for Agents in your browser and in macOS Settings, then open these settings again.
      </p>
      <p v-if="errorMessage" class="notification-error" role="alert">{{ errorMessage }}</p>
      <p v-if="testMessage" class="notification-success" role="status">
        {{ testMessage }}
        <span>If no banner appeared, allow Google Chrome in macOS Settings → Notifications.</span>
      </p>
    </section>

    <section class="notification-setting-group">
      <div class="notification-toggle-row">
        <div>
          <p class="notification-setting-title">Telegram alerts</p>
          <p class="notification-setting-description">
            Send each chat alert to Telegram too, as a link. Turning this off keeps the bot set up.
          </p>
        </div>
        <button
          class="notification-switch"
          :data-enabled="telegramConfig?.enabled === true"
          type="button"
          role="switch"
          :aria-checked="telegramConfig?.enabled === true"
          :aria-label="telegramConfig?.enabled ? 'Turn off Telegram alerts' : 'Turn on Telegram alerts'"
          :disabled="telegramBusy || telegramConfig?.available !== true"
          @click="void toggleTelegramNotifications()"
        >
          <span class="notification-switch-thumb" />
        </button>
      </div>
      <p class="notification-note">
        {{ telegramStatusLabel }}
      </p>
      <p v-if="telegramError" class="notification-error" role="alert">{{ telegramError }}</p>
    </section>

    <NotificationScheduleSettings />

    <section class="notification-setting-group" aria-label="Voice commands">
      <div class="notification-toggle-row">
        <div>
          <p class="notification-setting-title">Auto-send voice commands</p>
          <p class="notification-setting-description">
            A clear send or new chat goes out without a tap. Say “draft” or “don't send” to only type it in.
          </p>
        </div>
        <button
          class="voice-setting-switch"
          type="button"
          role="switch"
          :aria-checked="voiceSettings?.autoSend === true"
          aria-label="Auto-send voice commands"
          :disabled="voiceBusy || !voiceSettings"
          @click="void saveVoice({ autoSend: !voiceSettings?.autoSend })"
        >
          <span class="notification-switch" :data-enabled="voiceSettings?.autoSend === true"><span class="notification-switch-thumb" /></span>
        </button>
      </div>
      <label class="notification-mode-field">
        <span class="notification-mode-label">Undo window</span>
        <select
          class="notification-mode-select voice-setting-select"
          :value="voiceSettings?.delaySeconds ?? 0"
          :disabled="voiceBusy || !voiceSettings || !voiceSettings.autoSend"
          @change="void saveVoice({ delaySeconds: Number(($event.target as HTMLSelectElement).value) as VoiceSendDelay })"
        >
          <option v-for="delay in VOICE_SEND_DELAYS" :key="delay" :value="delay">{{ delay === 0 ? 'Send immediately' : `${delay} s to cancel` }}</option>
        </select>
      </label>
      <label class="notification-mode-field">
        <span class="notification-mode-label">Folder for new chats by voice</span>
        <select
          class="notification-mode-select voice-setting-select"
          :value="voiceSettings?.defaultProject ?? ''"
          :disabled="voiceBusy || !voiceSettings"
          @change="void saveVoice({ defaultProject: ($event.target as HTMLSelectElement).value })"
        >
          <option value="">{{ voiceFallbackProject ? `${voiceFallbackProject.label} (the default)` : 'None: ask me' }}</option>
          <option v-for="project in voiceProjects" :key="project.id" :value="project.id">{{ project.label }}</option>
        </select>
      </label>
      <p class="notification-note">
        Used when you name no project, for example “find me hotels in Johor Bahru”. A project you name always wins.
      </p>
      <p v-if="voiceError" class="notification-error" role="alert">{{ voiceError }}</p>
    </section>
  </div>
</template>

<script lang="ts">
import { computed, ref } from 'vue'
import {
  getTelegramNotificationConfig,
  setTelegramNotificationsEnabled,
  type TelegramNotificationConfig,
} from '../../../api/notificationSettings'
import { getVoiceSettings, saveVoiceSettings, type VoiceSettingsResponse } from '../../../api/voice'
import type { VoiceProjectOption, VoiceSettings } from '../../../types/voice'
import { refreshNotificationSchedule } from './NotificationScheduleSettings.vue'

// Module state, like the web push composable's: the panel refreshes it as it opens,
// so the Settings view has its values before it is shown.
const telegramConfig = ref<TelegramNotificationConfig | null>(null)
const telegramBusy = ref(false)
const telegramError = ref('')
const voiceSettings = ref<VoiceSettings | null>(null)
const voiceProjectList = ref<VoiceProjectOption[]>([])
const voiceFallbackProject = ref<VoiceProjectOption | null>(null)
const voiceBusy = ref(false)
const voiceError = ref('')

/** The workspace roots, plus a saved default that is no longer one of them. */
const voiceProjects = computed(() => {
  const saved = voiceSettings.value?.defaultProject ?? ''
  const listed = voiceProjectList.value
  if (!saved || listed.some((project) => project.id === saved)) return listed
  return [...listed, { id: saved, label: saved.split('/').filter(Boolean).at(-1) ?? saved }]
})

function applyVoiceSettings(answer: VoiceSettingsResponse): void {
  voiceSettings.value = answer.settings
  voiceProjectList.value = answer.projects
  voiceFallbackProject.value = answer.fallbackProject
}

async function refreshVoiceSettings(): Promise<void> {
  voiceError.value = ''
  try {
    applyVoiceSettings(await getVoiceSettings())
  } catch (error) {
    voiceError.value = error instanceof Error ? error.message : 'Couldn’t load the voice settings'
  }
}

async function refreshTelegramConfig(): Promise<void> {
  telegramError.value = ''
  try {
    telegramConfig.value = await getTelegramNotificationConfig()
  } catch (error) {
    telegramError.value = error instanceof Error ? error.message : 'Couldn’t load the Telegram settings'
  }
}

/** Load the Telegram, schedule and voice settings; the notification panel calls this each time it opens. */
export function refreshNotificationSettings(): void {
  void refreshTelegramConfig()
  refreshNotificationSchedule()
  void refreshVoiceSettings()
}
</script>

<script setup lang="ts">
import { Bell, BellRing, LoaderCircle } from '@lucide/vue'
import { useWebPushNotifications, type TurnNotificationMode } from '../../../composables/useWebPushNotifications'
import { VOICE_SEND_DELAYS, type VoiceSendDelay } from '../../../types/voice'
import NotificationScheduleSettings from './NotificationScheduleSettings.vue'

/**
 * The notification panel's settings: Web Push, the Telegram fallback, quiet hours, and voice
 * commands. The desktop popover shows them as a tab; the phone inbox in a sheet.
 */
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

const pushIndicatorStatus = computed(() => {
  if (isEnabled.value) return 'enabled'
  if (status.value === 'blocked' || status.value === 'error') return 'attention'
  return 'inactive'
})

const statusLabel = computed(() => {
  if (status.value === 'enabled') return 'On for this device'
  if (status.value === 'loading') return 'Checking this device…'
  if (status.value === 'needs-install') return 'Needs the Home Screen app'
  if (status.value === 'blocked') return 'Blocked'
  if (status.value === 'unsupported') return 'Not available here'
  if (status.value === 'error') return 'Setup didn’t finish'
  return 'Off'
})

const statusDescription = computed(() => {
  if (status.value === 'enabled') {
    return 'You get an alert when a chat finishes or asks you something, even while the app is closed.'
  }
  if (status.value === 'needs-install') {
    return 'On iPhone, alerts only work in the app you add to the Home Screen.'
  }
  if (status.value === 'blocked') {
    return 'Alerts are turned off for Agents on this device.'
  }
  if (status.value === 'unsupported') {
    return 'This browser can’t get alerts here. They need a secure (https) address and a browser that supports them.'
  }
  if (status.value === 'error') {
    return 'Agents couldn’t finish setting up alerts. Try again.'
  }
  return 'Turn on alerts to hear when a chat finishes or needs you.'
})

const telegramStatusLabel = computed(() => {
  if (telegramBusy.value) return 'Updating…'
  if (!telegramConfig.value) return 'Checking Telegram setup…'
  if (!telegramConfig.value.available) return 'No Telegram bot is set up on this computer.'
  return telegramConfig.value.enabled
    ? 'On. Chat alerts go to Telegram too.'
    : 'Off. The bot stays set up, so you can turn this back on.'
})

async function saveVoice(patch: Partial<VoiceSettings>): Promise<void> {
  if (voiceBusy.value) return
  voiceBusy.value = true
  voiceError.value = ''
  try {
    applyVoiceSettings(await saveVoiceSettings(patch))
  } catch (error) {
    voiceError.value = error instanceof Error ? error.message : 'Couldn’t save the voice settings'
  } finally {
    voiceBusy.value = false
  }
}

async function toggleTelegramNotifications(): Promise<void> {
  if (telegramBusy.value || !telegramConfig.value?.available) return
  telegramBusy.value = true
  telegramError.value = ''
  try {
    telegramConfig.value = await setTelegramNotificationsEnabled(!telegramConfig.value.enabled)
  } catch (error) {
    telegramError.value = error instanceof Error ? error.message : 'Couldn’t change the Telegram setting'
  } finally {
    telegramBusy.value = false
  }
}

function onModeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  if (value !== 'off' && value !== 'unfocused' && value !== 'always') return
  void setTurnNotificationMode(value as TurnNotificationMode)
}
</script>

<style scoped>
@reference "tailwindcss";

.notification-setting-group {
  @apply px-4 py-4;
}

.notification-setting-group + .notification-setting-group {
  @apply border-t;
  border-color: var(--border-soft);
}

.notification-setting-title {
  @apply text-sm font-semibold;
  color: var(--text-primary);
}

.notification-setting-status {
  @apply mt-0.5 text-xs;
  color: var(--text-muted);
}

.notification-setting-status[data-status='enabled'] {
  color: #22c55e;
}

.notification-setting-status[data-status='attention'] {
  color: #f97316;
}

.notification-setting-description {
  @apply mt-2 text-xs leading-4;
  color: var(--text-secondary);
}

.notification-install-steps {
  @apply mt-3 list-decimal space-y-1 pl-5 text-xs leading-5;
  color: var(--text-secondary);
}

.notification-mode-field {
  @apply mt-4 flex items-center justify-between gap-3 border-t pt-4;
  border-color: var(--border-soft);
}

.notification-mode-label {
  @apply text-sm font-medium;
  color: var(--text-primary);
}

.notification-mode-select {
  @apply min-h-9 max-w-48 rounded-lg border px-2.5 text-sm outline-none;
  border-color: var(--border-strong);
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-mode-select:focus {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.notification-settings-actions {
  @apply mt-4 flex flex-wrap gap-2;
}

.notification-primary-action,
.notification-secondary-action {
  @apply inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60;
}

.notification-primary-action {
  background: var(--surface-inverse);
  color: var(--primary-foreground);
}

.notification-secondary-action {
  border: 1px solid var(--border-strong);
  background: var(--surface-muted);
  color: var(--text-primary);
}

.notification-primary-action:hover:not(:disabled),
.notification-secondary-action:hover:not(:disabled) {
  filter: brightness(0.96);
}

.notification-action-icon {
  @apply h-4 w-4;
}

.notification-toggle-row {
  @apply flex items-start justify-between gap-4;
}

.notification-toggle-row .notification-setting-description {
  @apply mt-1;
}

.notification-switch {
  @apply relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50;
  border-color: var(--border-strong);
  background: var(--surface-muted);
}

.notification-switch[data-enabled='true'] {
  border-color: #22c55e;
  background: #22c55e;
}

.voice-setting-switch {
  @apply -my-2.5 grid min-h-11 min-w-11 shrink-0 place-items-center rounded-lg disabled:cursor-not-allowed disabled:opacity-50;
}

.voice-setting-switch .notification-switch {
  @apply mt-0 block;
}

.voice-setting-switch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.voice-setting-select {
  @apply min-h-11;
}

.notification-switch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.notification-switch-thumb {
  @apply absolute left-0.5 top-0.5 h-4.5 w-4.5 rounded-full transition;
  background: var(--surface-elevated);
  box-shadow: 0 1px 3px color-mix(in srgb, var(--text-primary) 22%, transparent);
}

.notification-switch[data-enabled='true'] .notification-switch-thumb {
  transform: translateX(1.25rem);
}

.notification-note,
.notification-error,
.notification-success {
  @apply mt-3 text-xs leading-4;
}

.notification-note {
  color: var(--text-muted);
}

.notification-error {
  color: var(--destructive);
}

.notification-success {
  color: #15803d;
}

.notification-success span {
  @apply mt-1 block;
  color: var(--text-muted);
}

html[data-theme='dark'] .notification-success {
  color: var(--status-ready);
}

.is-spinning {
  animation: inbox-settings-spin 800ms linear infinite;
}

@keyframes inbox-settings-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Phones show the settings in a bottom sheet, as Duet's grouped setting cards. */
@media (max-width: 767px) {
  .inbox-settings {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-bottom: 8px;
  }

  .notification-setting-group {
    padding: 16px;
    border-radius: var(--radius-card);
    background: var(--surface-card);
  }

  .notification-setting-group + .notification-setting-group {
    border-top: 0;
  }

  .notification-setting-title {
    font-size: 16px;
    line-height: 1.35;
  }

  .notification-setting-status {
    margin-top: 2px;
    font-size: 14px;
  }

  .notification-setting-status[data-status='enabled'] {
    color: var(--status-ready);
  }

  .notification-setting-status[data-status='attention'] {
    color: var(--status-attention);
  }

  .notification-setting-description,
  .notification-install-steps {
    font-size: 14px;
    line-height: 1.45;
    color: var(--text-tertiary);
  }

  .notification-mode-field {
    align-items: center;
    border-color: var(--border-subtle);
  }

  .notification-mode-label {
    font-size: 15px;
    line-height: 1.35;
  }

  .notification-mode-select {
    min-height: 44px;
    max-width: 13rem;
    border: 0;
    border-radius: 12px;
    background: var(--surface-hover);
    font-size: 15px;
  }

  .notification-settings-actions {
    flex-direction: column;
  }

  .notification-primary-action,
  .notification-secondary-action {
    width: 100%;
    min-height: 44px;
    border-radius: var(--radius-pill);
    font-size: 15px;
  }

  .notification-primary-action {
    color: var(--content-bg);
  }

  .notification-secondary-action {
    border-color: var(--border-strong);
    background: transparent;
  }

  .notification-switch[data-enabled='true'] {
    border-color: var(--status-ready);
    background: var(--status-ready);
  }

  .notification-note,
  .notification-error,
  .notification-success {
    font-size: 13px;
    line-height: 1.45;
  }

  .notification-error {
    color: var(--status-danger);
  }
}
</style>
