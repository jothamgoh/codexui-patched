<template>
  <span class="task-channel-tag" data-todo-channel>
    <ChannelIcon :icon="channel.icon" :color="channel.color" size="small" />
    <span class="task-channel-tag-name">{{ channelTagName(channel.name) }}</span>
  </span>
</template>

<script setup lang="ts">
import type { Channel } from '../../../types/channels'
import { channelTagName } from '../../../utils/tasksView'
import ChannelIcon from '../channels/ChannelIcon.vue'

/** Duet's "#holiday-plans" at the right end of a row's line on Everything's list: the channel's icon in its colour, and its name. */
defineProps<{ channel: Pick<Channel, 'name' | 'icon' | 'color'> }>()
</script>

<style scoped>
.task-channel-tag {
  display: inline-flex;
  max-width: 46%;
  flex: none;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: var(--inbox-meta-size, 13px);
  line-height: 18px;
  white-space: nowrap;
}

.task-channel-tag-name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-channel-tag :deep(.channel-icon) {
  width: 14px;
  height: 14px;
}
</style>
