<template>
  <div class="relayed" data-relayed-message>
    <button
      v-if="canOpen"
      type="button"
      class="relayed-from"
      :title="`Open ${message.from.name}`"
      @click="taskStates?.openSender(message.from)"
    >
      <component :is="message.from.kind === 'channel' ? Layers : MessageCircle" class="relayed-icon" aria-hidden="true" />
      <span>From {{ message.from.name }}</span>
      <ChevronRight class="relayed-chevron" aria-hidden="true" />
    </button>
    <p v-else class="relayed-from">
      <component :is="message.from.kind === 'channel' ? Layers : MessageCircle" class="relayed-icon" aria-hidden="true" />
      <span>From {{ message.from.name }}</span>
    </p>
    <p v-if="message.text" class="relayed-text">{{ message.text }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, Layers, MessageCircle } from '@lucide/vue'
import { useTaskStates } from '../../../composables/useTaskStates'
import type { RelayedMessage } from '../../../utils/relayedMessages'

/**
 * A message another chat sent this one, as a task hears from the channel or chat that follows it:
 * a small bubble that says who it is from ("From Everything", a link to that channel or chat)
 * instead of Jo's own bubble.
 */
defineProps<{ message: RelayedMessage }>()

const taskStates = useTaskStates()
const canOpen = computed(() => taskStates !== null)
</script>

<style scoped>
.relayed {
  display: flex;
  width: fit-content;
  max-width: min(85%, 600px);
  flex-direction: column;
  align-self: flex-end;
  align-items: flex-end;
  gap: 2px;
}

.relayed-from {
  display: inline-flex;
  min-height: 32px;
  align-items: center;
  gap: 5px;
  margin: 0;
  padding: 0 4px;
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  -webkit-tap-highlight-color: transparent;
}

button.relayed-from:hover {
  color: var(--text-secondary);
}

button.relayed-from:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.relayed-icon {
  width: 14px;
  height: 14px;
  stroke-width: 1.9;
}

.relayed-chevron {
  width: 14px;
  height: 14px;
  margin-left: -2px;
}

.relayed-text {
  margin: 0;
  padding: 9px 14px;
  border-radius: 18px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 15px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
