<template>
  <section class="proactive-work" aria-label="Proactive work" data-proactive-work>
    <p class="settings-caption">Your channels' chats work all day, on their own. These settings keep them going without running through your Claude usage.</p>

    <ProactiveCondenseSettings />

    <!--
      Which model runs proactive work, and the backups that take over when it runs out of usage:
      ProactiveModelSettings.vue goes here, below condensing. It reads and saves its own fields
      (mainModel, backupModels, coverPausedChannels) through useProactiveSettings, as condensing does.
    -->
  </section>
</template>

<script setup lang="ts">
import { onMounted } from 'vue'
import { useProactiveSettings } from '../../../composables/useProactiveSettings'
import ProactiveCondenseSettings from './ProactiveCondenseSettings.vue'
import './settings.css'

/**
 * Settings › Proactive work: how channels' chats keep going on their own. Each part is its own
 * component over the one settings file (types/proactive.ts), read again each time the page opens.
 */
const { refresh } = useProactiveSettings()
onMounted(() => { void refresh() })
</script>

<style scoped>
.proactive-work {
  display: flex;
  flex-direction: column;
  gap: 22px;
}
</style>
