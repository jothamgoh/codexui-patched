<script setup lang="ts">
import { MoreHorizontal } from '@lucide/vue'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from 'reka-ui'
import { MESSAGE_ACTION_ICONS, MESSAGE_ACTION_LABELS } from './messageActions'
import type { MessageMenuAction } from './useMessageMenu'

/**
 * The quiet "⋯" at the end of a message, for a desktop pointer: a touch screen
 * taps the message instead. A narrow window opens the message menu sheet; wider
 * ones open a dropdown that the keyboard can reach and drive.
 */
defineProps<{
  actions: MessageMenuAction[]
  /** Open the phone sheet instead of a dropdown. */
  sheet: boolean
  /** Which edge the dropdown lines up with: the bubble's right edge for Jo's messages. */
  align: 'start' | 'end'
}>()

const emit = defineEmits<{ openSheet: []; action: [action: MessageMenuAction] }>()

function onSelect(action: MessageMenuAction): void {
  emit('action', action)
}

const label = 'Message actions'
</script>

<template>
  <button
    v-if="sheet"
    type="button"
    class="message-more"
    :aria-label="label"
    data-message-more
    @click="emit('openSheet')"
  >
    <MoreHorizontal class="message-more-icon" aria-hidden="true" />
  </button>
  <DropdownMenuRoot v-else :modal="false">
    <DropdownMenuTrigger as-child>
      <button type="button" class="message-more" :aria-label="label" :title="label" data-message-more>
        <MoreHorizontal class="message-more-icon" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent class="message-more-menu" :align="align" side="bottom" :side-offset="4" :collision-padding="12">
        <DropdownMenuItem
          v-for="action in actions"
          :key="action"
          class="message-more-item"
          :class="{ 'is-danger': action === 'rollback' }"
          @select="onSelect(action)"
        >
          <component :is="MESSAGE_ACTION_ICONS[action]" class="message-more-item-icon" aria-hidden="true" />
          <span>{{ MESSAGE_ACTION_LABELS[action] }}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<style scoped>
.message-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-pill);
  color: var(--text-faint);
  transition: background-color 120ms ease, color 120ms ease;
}

.message-more:hover,
.message-more[data-state='open'] {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.message-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  color: var(--text-primary);
}

.message-more-icon {
  width: 18px;
  height: 18px;
}
</style>

<style>
/* The dropdown is portaled to the body, outside this component's scoped styles. */
.message-more-menu {
  z-index: 70;
  min-width: 200px;
  padding: 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  background: var(--surface-sheet);
  box-shadow: var(--shadow-float);
  color: var(--text-primary);
  outline: none;
}

.message-more-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  padding: 0 10px;
  border-radius: 9px;
  font-size: 0.875rem;
  cursor: default;
  outline: none;
  user-select: none;
}

.message-more-item[data-highlighted] {
  background: var(--surface-hover);
}

.message-more-item.is-danger {
  color: var(--status-danger);
}

.message-more-item-icon {
  flex: none;
  width: 16px;
  height: 16px;
  stroke-width: 1.75;
}
</style>
