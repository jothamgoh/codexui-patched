<template>
  <BottomSheet :open="open" :title="title" hide-header max-height="94dvh" width="520px" @update:open="setOpen">
    <div class="settings-sheet" data-settings-sheet>
      <header class="settings-sheet-head">
        <button v-if="page !== 'main'" type="button" class="settings-sheet-back" :aria-label="page === 'opencodeProvider' ? 'Back to Model providers' : 'Back to Settings'" @click="goBack">
          <ArrowLeft aria-hidden="true" />
        </button>
        <span v-else class="settings-sheet-back is-empty" aria-hidden="true" />
        <h2 class="settings-sheet-title">{{ title }}</h2>
        <button type="button" class="settings-sheet-done" @click="setOpen(false)">Done</button>
      </header>

      <div v-if="page === 'main'" class="settings-sheet-page">
        <div class="settings-group">
          <button type="button" class="settings-sheet-account" @click="emit('openAccounts')">
            <span class="settings-sheet-avatar" aria-hidden="true">
              <template v-if="initial">{{ initial }}</template>
              <UserRound v-else />
            </span>
            <span class="settings-sheet-account-copy">
              <span class="settings-sheet-account-title">{{ email || 'Not signed in' }}</span>
              <span class="settings-sheet-account-line">Accounts and usage</span>
            </span>
            <ChevronRight class="settings-sheet-chevron" aria-hidden="true" />
          </button>
        </div>
        <section class="settings-section" aria-labelledby="settings-claude-title">
          <p id="settings-claude-title" class="settings-label">Claude</p>
          <div class="settings-group">
            <SettingsRow kind="link" :icon="ShieldCheck" title="What Claude can do without asking" :value="rulesWords" @open="page = 'standingRules'" />
          </div>
        </section>
        <section class="settings-section" aria-labelledby="settings-proactive-title">
          <p id="settings-proactive-title" class="settings-label">Proactive work</p>
          <div class="settings-group">
            <SettingsRow kind="link" :icon="Gauge" title="Keep channels running" :description="proactiveLine" @open="page = 'proactive'" />
          </div>
        </section>
        <section v-if="openCodeStatus" class="settings-section" aria-labelledby="settings-opencode-title">
          <p id="settings-opencode-title" class="settings-label">OpenCode</p>
          <div class="settings-group">
            <SettingsRow
              kind="link"
              :icon="Boxes"
              title="Model providers"
              :description="openCodeLine"
              :value="openCodeStatus.connected ? '' : 'Not running'"
              :tone="openCodeStatus.connected ? '' : 'attention'"
              @open="page = 'opencode'"
            />
          </div>
        </section>
        <NotificationSettings @open="page = $event" />
        <VoiceSettings />
        <section class="settings-section" aria-labelledby="settings-general-title">
          <p id="settings-general-title" class="settings-label">General</p>
          <div class="settings-group settings-sheet-general">
            <slot name="general" />
          </div>
        </section>
      </div>
      <QuietHoursPage v-else-if="page === 'quietHours'" class="settings-sheet-page" />
      <StandingRulesPage v-else-if="page === 'standingRules'" class="settings-sheet-page" />
      <ProactiveWorkPage v-else-if="page === 'proactive'" class="settings-sheet-page" />
      <OpenCodeProvidersPage v-else-if="page === 'opencode'" class="settings-sheet-page" @open="openProvider" />
      <OpenCodeProviderPage v-else-if="page === 'opencodeProvider'" class="settings-sheet-page" @changed="onProvidersChanged" />
      <MorningBriefSettings v-else class="settings-sheet-page" />
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { ArrowLeft, Boxes, ChevronRight, Gauge, ShieldCheck, UserRound } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { refreshNotificationSettings } from '../../../composables/useNotificationSettings'
import { useOpenCodeProviders } from '../../../composables/useOpenCodeProviders'
import { refreshProviderHealth, useAccountIdentity, useOpenCodeStatus } from '../../../composables/useProviderHealth'
import { useSettingsSheet, type SettingsPage } from '../../../composables/useSettingsSheet'
import { useProactiveSettings } from '../../../composables/useProactiveSettings'
import { setPointWords } from '../../../types/proactive'
import { useStandingRules } from '../../../composables/useStandingRules'
import { useWebPushNotifications } from '../../../composables/useWebPushNotifications'
import MorningBriefSettings from './MorningBriefSettings.vue'
import NotificationSettings from './NotificationSettings.vue'
import OpenCodeProviderPage from './OpenCodeProviderPage.vue'
import OpenCodeProvidersPage from './OpenCodeProvidersPage.vue'
import ProactiveWorkPage from './ProactiveWorkPage.vue'
import QuietHoursPage from './QuietHoursPage.vue'
import SettingsRow from './SettingsRow.vue'
import StandingRulesPage from './StandingRulesPage.vue'
import { providerNames } from '../../../utils/opencodeIntegrations'
import VoiceSettings from './VoiceSettings.vue'
import './settings.css'

/**
 * Settings, as Claude Duet shows them from the round button with Jo's initial: who is signed in,
 * what Claude can do without asking (his standing rules, on a page of its own), how channels keep
 * going on their own (Proactive work, on a page of its own), OpenCode's model
 * providers (a list, and a page for each), Notifications (with Quiet hours and the Morning brief on
 * pages of their own), voice commands, and the app's own settings, which App passes in as `general`. A sheet on a phone, a dialog on a wider screen.
 */
const emit = defineEmits<{
  /** "Accounts and usage": the accounts card, where Codex and Claude sign in. */
  (event: 'openAccounts'): void
  /** An OpenCode provider was connected, switched or removed: its models come and go. */
  (event: 'providersChanged'): void
}>()

const { open, page } = useSettingsSheet()
const { email, initial } = useAccountIdentity()
const { initializeWebPushNotifications } = useWebPushNotifications()
const { standingRules, refresh: refreshStandingRules } = useStandingRules()
const { settings: proactiveSettings, refresh: refreshProactiveSettings } = useProactiveSettings()

const TITLES: Record<SettingsPage, string> = { main: 'Settings', quietHours: 'Quiet hours', morningBrief: 'Morning brief', standingRules: 'Without asking', proactive: 'Proactive work', opencode: 'Model providers', opencodeProvider: 'Provider' }
const title = computed(() => (page.value === 'opencodeProvider' ? openIntegration.value?.name : '') || TITLES[page.value])

/** "3 rules", "1 rule" or "None"; nothing while they load. */
const rulesWords = computed(() => {
  const count = standingRules.value?.rules.length
  if (count === undefined) return ''
  if (count === 0) return 'None'
  return `${String(count)} ${count === 1 ? 'rule' : 'rules'}`
})

/** "Condenses long chats past 200K tokens"; nothing while the settings load. */
const proactiveLine = computed(() => {
  const tokens = proactiveSettings.value?.condenseAtTokens
  return tokens === undefined ? '' : `Condenses long chats past ${setPointWords(tokens)} tokens`
})

const openCodeStatus = useOpenCodeStatus()
const { openId, openIntegration } = useOpenCodeProviders()
/** "DeepSeek and OpenRouter", or what to do when none is connected or OpenCode isn't running. */
const openCodeLine = computed(() => {
  const status = openCodeStatus.value
  if (!status) return ''
  if (!status.connected) return 'Open the OpenCode app on this Mac to use OpenCode chats'
  return providerNames(status.providers) || 'Connect one to use its models'
})

function openProvider(integrationId: string): void {
  openId.value = integrationId
  page.value = 'opencodeProvider'
}

function goBack(): void {
  page.value = page.value === 'opencodeProvider' ? 'opencode' : 'main'
}

function onProvidersChanged(): void {
  void refreshProviderHealth(true)
  emit('providersChanged')
}

function setOpen(value: boolean): void {
  open.value = value
}

// Each time it opens, it reads this device's alerts and the server's settings again.
watch(open, (isOpen) => {
  if (!isOpen) return
  void initializeWebPushNotifications(true)
  void refreshNotificationSettings()
  void refreshProviderHealth()
  void refreshStandingRules()
  void refreshProactiveSettings()
})
</script>

<style scoped>
.settings-sheet {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* A page of its own keeps the sheet's height, so moving between pages doesn't jump. */
@media (max-width: 767px) {
  .settings-sheet {
    min-height: 78dvh;
  }
}

.settings-sheet-head {
  position: sticky;
  z-index: 1;
  top: -4px;
  display: grid;
  grid-template-columns: 72px 1fr 72px;
  align-items: center;
  margin: -4px -16px 0;
  padding: 0 12px 10px;
  background: var(--surface-sheet);
}

.settings-sheet-back {
  display: inline-flex;
  width: 40px;
  height: 40px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
}

.settings-sheet-back :deep(svg) {
  width: 22px;
  height: 22px;
}

.settings-sheet-title {
  margin: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-sheet-done {
  justify-self: end;
  min-height: 40px;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 500;
}

.settings-sheet-back:focus-visible,
.settings-sheet-done:focus-visible,
.settings-sheet-account:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.settings-sheet-page {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding: 8px 0 12px;
}

.settings-sheet-account {
  display: flex;
  width: 100%;
  min-height: 72px;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
}

.settings-sheet-avatar {
  display: inline-flex;
  width: 46px;
  height: 46px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-hover);
  font-size: 19px;
  font-weight: 600;
}

.settings-sheet-avatar :deep(svg) {
  width: 22px;
  height: 22px;
}

.settings-sheet-account-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.settings-sheet-account-title {
  overflow: hidden;
  font-size: 16px;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-sheet-account-line {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.settings-sheet-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

/* The app's own controls, each on a card row as the rows above are. */
.settings-sheet-general > :deep(*) {
  padding: 10px 16px;
  background: var(--surface-card);
}
</style>
