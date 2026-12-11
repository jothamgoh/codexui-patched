<script setup lang="ts">
import { Copy, GitFork, TextSelect, Undo2 } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'

export type MessageMenuAction = 'copy' | 'select' | 'fork' | 'rollback'

defineProps<{
  open: boolean
  /** The start of the message, so it is clear which one the menu acts on. */
  preview: string
  actions: MessageMenuAction[]
}>()

const emit = defineEmits<{ 'update:open': [value: boolean]; action: [action: MessageMenuAction] }>()

const LABELS: Record<MessageMenuAction, string> = {
  copy: 'Copy',
  select: 'Select text',
  fork: 'Fork from here',
  rollback: 'Roll back to here',
}
const ICONS = { copy: Copy, select: TextSelect, fork: GitFork, rollback: Undo2 }
</script>

<template>
  <BottomSheet :open="open" title="Message actions" hide-header @update:open="emit('update:open', $event)">
    <div class="message-menu" data-message-menu>
      <p v-if="preview" class="message-menu-preview">{{ preview }}</p>
      <div class="message-menu-list" role="menu">
        <button
          v-for="action in actions"
          :key="action"
          type="button"
          role="menuitem"
          class="message-menu-item"
          :class="{ 'is-danger': action === 'rollback' }"
          @click="emit('action', action)"
        >
          <span>{{ LABELS[action] }}</span>
          <component :is="ICONS[action]" class="message-menu-icon" aria-hidden="true" />
        </button>
      </div>
    </div>
  </BottomSheet>
</template>

<style scoped>
.message-menu {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 0 4px;
}

.message-menu-preview {
  display: -webkit-box;
  margin: 0 4px;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 0.875rem;
  line-height: 1.4;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}

.message-menu-list {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 16px;
  background: var(--surface-card);
}

.message-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 52px;
  padding: 0 18px;
  color: var(--text-primary);
  font-size: 1rem;
  text-align: left;
}

.message-menu-item + .message-menu-item {
  border-top: 1px solid var(--border-subtle);
}

.message-menu-item:active {
  background: var(--surface-hover);
}

.message-menu-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.message-menu-item.is-danger {
  color: var(--status-danger);
}

.message-menu-icon {
  flex: none;
  width: 20px;
  height: 20px;
  stroke-width: 1.75;
}
</style>
