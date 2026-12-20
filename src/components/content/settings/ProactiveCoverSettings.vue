<template>
  <div class="proactive-cover" data-proactive-cover>
    <section class="settings-section" aria-labelledby="proactive-cover-title">
      <p id="proactive-cover-title" class="settings-label">Cover paused channels</p>
      <div class="settings-group">
        <SettingsRow
          kind="switch"
          title="Let a backup answer"
          :description="switchLine"
          :checked="on"
          :disabled="!ready || saving || (!on && noBackups)"
          data-proactive-cover-switch
          @toggle="void save({ coverPausedChannels: !on })"
        />
      </div>
      <p class="settings-caption">
        When a channel's chat runs out of usage, the first backup above that can run answers in its place. Once your main model is back, after 30 minutes at least, the channel's own chat takes over again.
        The backup reads the channel's recent messages, so they go to that backup's provider. Each channel can keep to its own model in its settings.
      </p>
    </section>

    <section v-if="on && !noBackups" class="settings-section" aria-labelledby="proactive-cover-cap-title">
      <p id="proactive-cover-cap-title" class="settings-label">Daily cap for paid backups</p>
      <div class="settings-group" role="radiogroup" aria-labelledby="proactive-cover-cap-title" data-proactive-cover-cap>
        <button
          v-for="choice in choices"
          :key="choice.usd"
          type="button"
          role="radio"
          class="proactive-cover-choice"
          :aria-checked="choice.usd === cap"
          :disabled="!ready || saving"
          @click="void save({ coverDailyCapUsd: choice.usd })"
        >
          <span class="proactive-cover-choice-title">{{ choice.label }}</span>
          <span v-if="choice.detail" class="proactive-cover-choice-detail">{{ choice.detail }}</span>
          <Check v-if="choice.usd === cap" class="proactive-cover-check" aria-hidden="true" />
        </button>
      </div>
      <p class="settings-caption">
        What backups that charge per use, such as OpenCode's paid models, may spend in a day covering. At the cap, channels wait for their own model until the next day, and you get one note.
      </p>
    </section>

    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check } from '@lucide/vue'
import { useProactiveSettings } from '../../../composables/useProactiveSettings'
import { COVER_CAP_CHOICES, DEFAULT_PROACTIVE_SETTINGS, dollars, type ProactiveSettings } from '../../../types/proactive'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * Settings › Proactive work › Cover paused channels: whether a backup answers for a channel whose
 * chat ran out of usage (channelCover.ts on the server), off until Jo switches it on, and what
 * backups that charge per use may spend a day doing so. Only meaningful with a backup to cover:
 * without one, the switch says to add one first. Each choice saves at once.
 */
type Choice = { usd: number; label: string; detail: string }

const { settings, save: saveSettings } = useProactiveSettings()
const saving = ref(false)
const error = ref('')

const ready = computed(() => settings.value !== null)
const on = computed(() => settings.value?.coverPausedChannels === true)
const noBackups = computed(() => (settings.value?.backupModels.length ?? 0) === 0)
const cap = computed(() => settings.value?.coverDailyCapUsd ?? DEFAULT_PROACTIVE_SETTINGS.coverDailyCapUsd)

const switchLine = computed(() => {
  if (noBackups.value) return on.value ? 'No backups to answer: add one above.' : 'Add a backup above first.'
  return on.value ? `Paid backups stop for the day at ${dollars(cap.value)}.` : 'Channels wait for their own model.'
})

const choices = computed<Choice[]>(() => {
  const offered: Choice[] = COVER_CAP_CHOICES.map((usd) => ({ usd, label: `${dollars(usd)} a day`, detail: usd === DEFAULT_PROACTIVE_SETTINGS.coverDailyCapUsd ? 'Recommended' : '' }))
  if (offered.some((choice) => choice.usd === cap.value)) return offered
  return [...offered, { usd: cap.value, label: `${dollars(cap.value)} a day`, detail: 'Set elsewhere' }].sort((a, b) => a.usd - b.usd)
})

async function save(patch: Partial<Omit<ProactiveSettings, 'updatedAtIso'>>): Promise<void> {
  saving.value = true
  error.value = ''
  try {
    await saveSettings(patch)
  } catch (caught) {
    error.value = caught instanceof Error && caught.message ? caught.message : 'Couldn’t save it. Try again.'
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.proactive-cover {
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.proactive-cover-choice {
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

.proactive-cover-choice:active:not(:disabled) {
  background: var(--surface-hover);
}

.proactive-cover-choice:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.proactive-cover-choice:disabled {
  cursor: not-allowed;
}

.proactive-cover-choice-title {
  font-size: 16px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
}

.proactive-cover-choice-detail {
  margin-left: auto;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 20px;
}

.proactive-cover-check {
  width: 20px;
  height: 20px;
  flex: none;
  margin-left: auto;
  color: var(--text-primary);
}

.proactive-cover-choice-detail + .proactive-cover-check {
  margin-left: 4px;
}
</style>
