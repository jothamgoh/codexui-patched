<template>
  <section class="settings-section" aria-labelledby="voice-settings-title">
    <p id="voice-settings-title" class="settings-label">Voice commands</p>
    <div class="settings-group">
      <SettingsRow
        kind="switch"
        :icon="AudioLines"
        title="Send voice commands at once"
        description="A clear send or new chat goes out without a tap. Say “draft” or “don't send” to only type it in."
        :checked="settings?.autoSend === true"
        :disabled="busy || !settings"
        @toggle="void saveVoice({ autoSend: !settings?.autoSend })"
      />
      <SettingsRow title="Time to cancel">
        <select
          class="settings-field"
          aria-label="Time to cancel a voice command"
          :value="settings?.delaySeconds ?? 0"
          :disabled="busy || !settings || !settings.autoSend"
          @change="void saveVoice({ delaySeconds: Number(($event.target as HTMLSelectElement).value) as VoiceSendDelay })"
        >
          <option v-for="delay in VOICE_SEND_DELAYS" :key="delay" :value="delay">{{ delay === 0 ? 'None' : `${delay} s` }}</option>
        </select>
      </SettingsRow>
      <SettingsRow title="Folder for new chats" description="Used when you name no folder, as in “find me hotels in Johor Bahru”. A folder you name always wins.">
        <select
          class="settings-field"
          aria-label="Folder for new chats by voice"
          :value="settings?.defaultProject ?? ''"
          :disabled="busy || !settings"
          @change="void saveVoice({ defaultProject: ($event.target as HTMLSelectElement).value })"
        >
          <option value="">{{ fallbackProject ? `${fallbackProject.label} (the default)` : 'Ask me' }}</option>
          <option v-for="project in projects" :key="project.id" :value="project.id">{{ project.label }}</option>
        </select>
      </SettingsRow>
    </div>
    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { AudioLines } from '@lucide/vue'
import { getVoiceSettings, saveVoiceSettings, type VoiceSettingsResponse } from '../../../api/voice'
import { VOICE_SEND_DELAYS, type VoiceProjectOption, type VoiceSendDelay, type VoiceSettings } from '../../../types/voice'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/** Voice commands, from the Shortcut, the watch or a mic in the app: whether they send at once, and where new chats start. */
const settings = ref<VoiceSettings | null>(null)
const projectList = ref<VoiceProjectOption[]>([])
const fallbackProject = ref<VoiceProjectOption | null>(null)
const busy = ref(false)
const error = ref('')

/** The workspace roots, plus a saved default that is no longer one of them. */
const projects = computed(() => {
  const saved = settings.value?.defaultProject ?? ''
  if (!saved || projectList.value.some((project) => project.id === saved)) return projectList.value
  return [...projectList.value, { id: saved, label: saved.split('/').filter(Boolean).at(-1) ?? saved }]
})

function apply(answer: VoiceSettingsResponse): void {
  settings.value = answer.settings
  projectList.value = answer.projects
  fallbackProject.value = answer.fallbackProject
}

onMounted(async () => {
  try {
    apply(await getVoiceSettings())
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t load the voice settings'
  }
})

async function saveVoice(patch: Partial<VoiceSettings>): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    apply(await saveVoiceSettings(patch))
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t save the voice settings'
  } finally {
    busy.value = false
  }
}
</script>
