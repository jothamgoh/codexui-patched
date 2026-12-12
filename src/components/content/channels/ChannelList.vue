<template>
  <nav class="channel-list" :class="`is-${variant}`" aria-label="Channels">
    <p v-if="variant === 'sidebar'" class="channel-list-label">Channels</p>
    <ul class="channel-list-rows">
      <li v-for="channel in channels" :key="channel.id" class="channel-list-item">
        <button
          type="button"
          class="channel-list-row"
          :class="{ 'is-selected': channel.id === selectedId }"
          :aria-current="channel.id === selectedId ? 'page' : undefined"
          @click="emit('select', channel.id)"
        >
          <ChannelIcon :icon="channel.icon" :color="channel.color" :size="variant === 'sidebar' ? 'small' : 'medium'" :tile="variant !== 'sidebar'" />
          <span class="channel-list-text">
            <span class="channel-list-name">{{ channel.name }}</span>
            <span v-if="variant !== 'sidebar'" class="channel-list-note">{{ noteFor(channel) }}</span>
          </span>
          <span v-if="(badges[channel.id] ?? 0) > 0" class="channel-list-badge" :aria-label="`${badges[channel.id]} need you`">{{ badges[channel.id] }}</span>
        </button>
        <button
          type="button"
          class="channel-list-more"
          :aria-label="`Edit ${channel.name}`"
          :title="`Edit ${channel.name}`"
          @click="emit('edit', channel)"
        >
          <Ellipsis aria-hidden="true" />
        </button>
      </li>
    </ul>
    <button type="button" class="channel-list-new" @click="emit('create')">
      <Plus aria-hidden="true" />
      <span>New channel</span>
    </button>
  </nav>
</template>

<script setup lang="ts">
import { Ellipsis, Plus } from '@lucide/vue'
import { EVERYTHING_CHANNEL_ID, type Channel } from '../../../types/channels'
import ChannelIcon from './ChannelIcon.vue'

/**
 * The channels, as Duet's drawer lists them: "Everything" (your main channel) first, then the
 * others with the start of their purpose, and "New channel". Each one can be edited, or deleted
 * from its edit sheet. The phone drawer, the desktop sidebar and the desktop picker use it.
 */
withDefaults(defineProps<{
  channels: Channel[]
  /** The channel on show, if one is. */
  selectedId: string
  variant?: 'drawer' | 'sidebar' | 'sheet'
  /** How many tasks need Jo in each channel, by id; a channel with none shows no badge. */
  badges?: Record<string, number>
}>(), { variant: 'drawer', badges: () => ({}) })

const emit = defineEmits<{
  (event: 'select', channelId: string): void
  (event: 'edit', channel: Channel): void
  (event: 'create'): void
}>()

function noteFor(channel: Channel): string {
  if (channel.id === EVERYTHING_CHANNEL_ID) return 'Your main channel'
  return channel.purpose.replace(/\s+/gu, ' ').trim() || 'A channel'
}
</script>

<style scoped>
.channel-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.channel-list-label {
  margin: 0;
  padding: 6px 10px 2px;
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
}

.channel-list-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.channel-list-item {
  position: relative;
  display: flex;
  align-items: center;
}

.channel-list-row {
  display: flex;
  min-width: 0;
  min-height: 60px;
  flex: 1;
  align-items: center;
  gap: 12px;
  padding: 8px 52px 8px 12px;
  border-radius: 18px;
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.channel-list-row.is-selected {
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-strong);
}

.channel-list-row:active {
  background: var(--surface-hover);
}

.channel-list-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.channel-list-name {
  overflow: hidden;
  font-size: 17px;
  font-weight: 600;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.channel-list-note {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.channel-list-badge {
  min-width: 22px;
  flex: none;
  padding: 2px 7px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--status-attention) 18%, transparent);
  color: var(--status-attention);
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.channel-list-more {
  position: absolute;
  right: 4px;
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

.channel-list-more svg {
  width: 20px;
  height: 20px;
}

.channel-list-new {
  display: flex;
  min-height: 52px;
  align-items: center;
  gap: 14px;
  padding: 0 22px;
  border-radius: 18px;
  color: var(--text-primary);
  font-size: 17px;
  -webkit-tap-highlight-color: transparent;
}

.channel-list-new svg {
  width: 22px;
  height: 22px;
  stroke-width: 1.75;
}

.channel-list-new:active,
.channel-list-more:active {
  background: var(--surface-hover);
}

.channel-list-row:focus-visible,
.channel-list-more:focus-visible,
.channel-list-new:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* The desktop sidebar: compact rows like its other links, the edit button on hover. */
.channel-list.is-sidebar {
  gap: 2px;
}

.channel-list.is-sidebar .channel-list-rows {
  gap: 2px;
}

.channel-list.is-sidebar .channel-list-row {
  min-height: 38px;
  gap: 10px;
  padding: 0 40px 0 10px;
  border-radius: 12px;
}

.channel-list.is-sidebar .channel-list-row.is-selected {
  background: var(--sidebar-row-active);
  box-shadow: var(--sidebar-row-active-shadow);
}

.channel-list.is-sidebar .channel-list-row:hover {
  background: var(--sidebar-row-hover);
}

.channel-list.is-sidebar .channel-list-name {
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
}

.channel-list.is-sidebar .channel-list-more {
  right: 2px;
  width: 32px;
  height: 32px;
  opacity: 0;
}

.channel-list.is-sidebar .channel-list-item:hover .channel-list-more,
.channel-list.is-sidebar .channel-list-more:focus-visible {
  opacity: 1;
}

.channel-list.is-sidebar .channel-list-more svg {
  width: 16px;
  height: 16px;
}

.channel-list.is-sidebar .channel-list-new {
  min-height: 38px;
  gap: 10px;
  padding: 0 10px;
  border-radius: 12px;
  color: var(--text-secondary);
  font-size: 14px;
}

.channel-list.is-sidebar .channel-list-new:hover {
  background: var(--sidebar-row-hover);
  color: var(--text-primary);
}

.channel-list.is-sidebar .channel-list-new svg {
  width: 18px;
  height: 18px;
}
</style>
