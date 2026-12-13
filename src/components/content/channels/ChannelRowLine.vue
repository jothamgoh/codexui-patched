<template>
  <span class="channel-row-line" :data-tone="tone">
    <svg v-if="tone === 'working'" class="channel-row-ring" viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="4.5" />
    </svg>
    <span class="channel-row-words">{{ activity?.label ?? note }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ChannelActivity } from '../../../utils/channelActivity'

/**
 * The line under a channel's name in the drawer and the sidebar, in Duet's quiet way: while its
 * chat works, a small turning ring and what it is doing in the working blue ("Searching Gmail");
 * while it waits on Jo, what it needs in amber ("Needs your OK"); else the channel's own note.
 */
const props = defineProps<{
  activity?: ChannelActivity
  /** Its purpose, or "Your main channel". */
  note: string
}>()

const tone = computed(() => {
  if (!props.activity) return 'quiet'
  return props.activity.state === 'working' ? 'working' : 'attention'
})
</script>

<style scoped>
.channel-row-line {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 5px;
}

.channel-row-words {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.channel-row-line[data-tone='working'] {
  color: var(--status-working);
}

.channel-row-line[data-tone='attention'] {
  color: var(--status-attention);
  font-weight: 600;
}

/* Duet's working mark, the dashed ring a working row turns, at the line's size: six dashes, so the gaps show this small. */
.channel-row-ring {
  width: 0.95em;
  height: 0.95em;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-dasharray: 1.9 2.812;
  stroke-linecap: round;
  animation: channel-row-ring-spin 2.4s linear infinite;
}

@keyframes channel-row-ring-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .channel-row-ring {
    animation: none;
  }
}
</style>
