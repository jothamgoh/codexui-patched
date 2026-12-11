<template>
  <span class="chat-header-subtitle">
    <span v-if="status" class="chat-header-dot" :data-tone="status.tone" aria-hidden="true" />
    <span v-if="folder" class="chat-header-folder">{{ folder }}</span>
    <template v-if="status">
      <span v-if="folder" class="chat-header-separator" aria-hidden="true">·</span>
      <span class="chat-header-status" :data-tone="status.tone">{{ status.label }}</span>
    </template>
  </span>
</template>

<script setup lang="ts">
import type { ChatHeaderStatus } from '../../../utils/phoneChrome'

/** "● codexui-patched · Working" under a chat's title. The folder gives way first. */
defineProps<{
  folder?: string
  status?: ChatHeaderStatus | null
}>()
</script>

<style scoped>
.chat-header-subtitle {
  display: flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-tertiary);
  white-space: nowrap;
}

.chat-header-dot {
  position: relative;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  background: var(--text-faint);
}

.chat-header-dot[data-tone='working'] {
  background: var(--status-working);
}

.chat-header-dot[data-tone='working']::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: inherit;
  border: 1.5px solid var(--status-working);
  opacity: 0;
  animation: chat-header-dot-pulse 2s ease-out infinite;
}

.chat-header-dot[data-tone='attention'] {
  background: var(--status-attention);
}

.chat-header-dot[data-tone='ready'] {
  background: var(--status-ready);
}

.chat-header-folder {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chat-header-separator,
.chat-header-status {
  flex: none;
}

.chat-header-status[data-tone='working'] {
  color: var(--status-working);
}

.chat-header-status[data-tone='ready'] {
  color: var(--status-ready);
}

.chat-header-status[data-tone='attention'] {
  color: var(--status-attention);
  font-weight: 600;
}

@keyframes chat-header-dot-pulse {
  0% { opacity: 0.7; transform: scale(0.6); }
  80%, 100% { opacity: 0; transform: scale(1.4); }
}

@media (prefers-reduced-motion: reduce) {
  .chat-header-dot[data-tone='working']::after {
    animation: none;
  }
}
</style>
