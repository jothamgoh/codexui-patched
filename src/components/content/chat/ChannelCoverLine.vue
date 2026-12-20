<script setup lang="ts">
import { LifeBuoy } from '@lucide/vue'

/**
 * One quiet line at the top of a channel's conversation while a backup covers for its chat, which
 * ran out of usage: "DeepSeek V4.1 Flash is covering while Claude is out. Back around tomorrow
 * 8:00 AM." (coverLine in utils/channelCover.ts).
 */
defineProps<{ text: string }>()
</script>

<template>
  <p class="channel-cover-line" role="status" data-channel-cover-line>
    <LifeBuoy class="channel-cover-line-icon" aria-hidden="true" />
    <span>{{ text }}</span>
  </p>
</template>

<style scoped>
.channel-cover-line {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 6px;
  max-width: 34rem;
  margin: 4px auto 0;
  padding: 0 12px;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.35;
  text-align: center;
}

.channel-cover-line-icon {
  width: 14px;
  height: 14px;
  flex: none;
  margin-top: 2px;
}
</style>
