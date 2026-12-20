<template>
  <section class="channel-cover" aria-labelledby="channel-cover-title" data-channel-cover-control>
    <div class="channel-cover-head">
      <div class="channel-cover-copy">
        <p id="channel-cover-title" class="channel-cover-title">Let a backup cover it</p>
        <p class="channel-cover-status" :class="{ 'is-on': allows && coveringOn }">{{ statusLine }}</p>
      </div>
      <button
        type="button"
        class="channel-cover-switch"
        role="switch"
        :data-enabled="allows"
        :aria-checked="allows"
        aria-label="Let a backup cover it"
        :disabled="busy"
        @click="void toggle()"
      >
        <span class="channel-cover-switch-thumb" />
      </button>
    </div>
    <p v-if="error" class="channel-cover-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChannels } from '../../../composables/useChannels'
import { useProactiveSettings } from '../../../composables/useProactiveSettings'

/**
 * A channel's "Let a backup cover it", in its sheet: whether a backup model may answer here while
 * the channel's chat is out of usage (Settings › Proactive work › Cover paused channels). On for
 * every channel until Jo switches it off, such as to keep a private channel on its own model. Saves
 * at once, apart from the channel's own Save; a backup covering now hands back at once.
 */
const props = defineProps<{ channelId: string }>()

const { update, channelById } = useChannels()
const { settings, refresh } = useProactiveSettings()
const busy = ref(false)
const error = ref('')

/** The channel as the server last said, so the switch shows its own save. */
const allows = computed(() => channelById(props.channelId)?.backupCovers !== false)
const coveringOn = computed(() => settings.value?.coverPausedChannels === true && (settings.value?.backupModels.length ?? 0) > 0)

const statusLine = computed(() => {
  if (!allows.value) return 'Off. This channel waits for its own model, and its messages never go to a backup.'
  if (!coveringOn.value) return 'Covering is off in Settings › Proactive work, so this channel waits for its own model.'
  return "When its chat runs out of usage, a backup answers here until it's back."
})

onMounted(() => { if (!settings.value) void refresh() })

async function toggle(): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    await update(props.channelId, { backupCovers: !allows.value })
  } catch (caught) {
    error.value = caught instanceof Error && caught.message ? caught.message : 'Couldn’t save it. Try again.'
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.channel-cover {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.channel-cover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.channel-cover-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.channel-cover-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
}

.channel-cover-status {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 19px;
}

.channel-cover-status.is-on {
  color: var(--text-secondary);
}

/* A 51 × 31 switch, as iOS draws one, inside a 44 px target, as the check-in's. */
.channel-cover-switch {
  position: relative;
  display: inline-flex;
  width: 51px;
  height: 31px;
  flex: none;
  margin-top: 2px;
  padding: 2px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  transition: background-color 160ms ease;
  -webkit-tap-highlight-color: transparent;
}

.channel-cover-switch::before {
  content: '';
  position: absolute;
  inset: -7px -4px;
}

.channel-cover-switch[data-enabled='true'] {
  background: var(--status-ready);
}

.channel-cover-switch-thumb {
  width: 27px;
  height: 27px;
  border-radius: var(--radius-pill);
  background: #fff;
  box-shadow: 0 2px 4px rgb(0 0 0 / 0.2);
  transition: transform 160ms ease;
}

.channel-cover-switch[data-enabled='true'] .channel-cover-switch-thumb {
  transform: translateX(20px);
}

.channel-cover-switch:disabled {
  opacity: 0.55;
}

.channel-cover-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}
</style>
