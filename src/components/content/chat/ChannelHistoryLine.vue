<script setup lang="ts">
import { History } from '@lucide/vue'

/**
 * One quiet line at the top of a channel's conversation once the channel has moved on to a new
 * chat: "Earlier in this channel" opens the chat before this one, to read. In an earlier chat, the
 * line says whose it is (`note`), and "Back to the channel" opens the chat on duty. A task moved to
 * another model says the same in its own words: "Earlier chat", "Back to the task".
 */
withDefaults(defineProps<{
  /** What the line says before its links, such as "An earlier chat of “Japan trip”"; '' for none. */
  note?: string
  /** Shows the link to the chat before, which emits `earlier`. */
  earlier?: boolean
  /** Shows the link back to the chat that carries on, which emits `latest`. */
  latest?: boolean
  earlierLabel?: string
  latestLabel?: string
}>(), { note: '', earlier: false, latest: false, earlierLabel: 'Earlier in this channel', latestLabel: 'Back to the channel' })

const emit = defineEmits<{ earlier: []; latest: [] }>()
</script>

<template>
  <p class="channel-history-line" data-channel-history-line>
    <History class="channel-history-icon" aria-hidden="true" />
    <span v-if="note" class="channel-history-note">{{ note }}</span>
    <template v-if="earlier">
      <span v-if="note" aria-hidden="true">·</span>
      <button type="button" class="channel-history-link" data-channel-earlier @click="emit('earlier')">{{ earlierLabel }}</button>
    </template>
    <template v-if="latest">
      <span v-if="note || earlier" aria-hidden="true">·</span>
      <button type="button" class="channel-history-link" data-channel-latest @click="emit('latest')">{{ latestLabel }}</button>
    </template>
  </p>
</template>

<style scoped>
.channel-history-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px 6px;
  margin: 4px auto 0;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  text-align: center;
}

.channel-history-icon {
  width: 14px;
  height: 14px;
  flex: none;
}

.channel-history-link {
  min-height: 32px;
  padding: 0 2px;
  border: 0;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}
</style>
