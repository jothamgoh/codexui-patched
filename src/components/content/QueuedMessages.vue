<template>
  <div v-if="messages.length > 0" class="queued-messages">
    <div class="queued-messages-inner">
    <div v-for="msg in messages" :key="msg.id" class="queued-row">
      <svg class="queued-row-icon" xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
          d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <span class="queued-row-text">
        {{ msg.text || selectionCountLabel(msg.responseTextAnnotations?.length ?? 0) }}
      </span>
      <span
        v-if="msg.text && (msg.responseTextAnnotations?.length ?? 0) > 0"
        class="queued-row-selection-count"
      >
        {{ selectionCountLabel(msg.responseTextAnnotations?.length ?? 0) }}
      </span>
      <div class="queued-row-actions">
        <button class="queued-row-steer" type="button" title="Send now without interrupting work" @click="$emit('steer', msg.id)">Steer</button>
        <button class="queued-row-delete" type="button" aria-label="Delete queued message" title="Delete queued message" @click="$emit('delete', msg.id)">
          <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
          </svg>
        </button>
      </div>
    </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ResponseTextAnnotation } from '../../types/codex'

defineProps<{
  messages: Array<{ id: string; text: string; responseTextAnnotations?: ResponseTextAnnotation[] }>
}>()

defineEmits<{
  steer: [messageId: string]
  delete: [messageId: string]
}>()

function selectionCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'selection' : 'selections'}`
}
</script>

<style scoped>
@reference "tailwindcss";

/* After Claude Duet: each waiting message is its own rounded pill above the composer. */
.queued-messages {
  @apply w-full mx-auto mb-2 px-3 sm:px-5;
  max-width: calc(var(--chat-column-width) + 2.5rem);
}

.queued-messages-inner {
  @apply flex max-h-[30dvh] flex-col gap-1.5 overflow-y-auto;
}

.queued-row {
  @apply flex min-w-0 flex-none items-center gap-2.5 text-sm;
  min-height: 40px;
  padding: 3px 4px 3px 14px;
  border-radius: 20px;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

.queued-row-icon {
  @apply h-4 w-4 shrink-0;
  color: var(--text-tertiary);
}

.queued-row-text {
  @apply min-w-0 flex-1 truncate;
  color: var(--text-secondary);
}

.queued-row-selection-count {
  @apply shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium;
  background: var(--surface-active);
  color: var(--text-secondary);
}

.queued-row-actions {
  @apply flex shrink-0 items-center gap-1;
}

.queued-row-steer {
  @apply h-8 rounded-full border-0 px-3.5 text-[13px] font-semibold transition;
  background: var(--surface-active);
  color: var(--text-primary);
}

.queued-row-steer:hover {
  background: var(--surface-hover);
}

.queued-row-delete {
  @apply inline-flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent transition;
  color: var(--text-tertiary);
}

.queued-row-delete:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* Phones: finger-sized rows and buttons. */
@media (max-width: 767px) {
  .queued-messages {
    margin-bottom: 8px;
    padding: 0 16px;
  }

  .queued-messages .queued-messages-inner {
    gap: 6px;
  }

  .queued-messages .queued-row {
    min-height: 44px;
    gap: 10px;
    padding: 4px 4px 4px 14px;
    border-radius: 22px;
  }

  .queued-messages .queued-row-text {
    font-size: 15px;
  }

  .queued-messages .queued-row-steer {
    height: 34px;
    padding: 0 14px;
    font-size: 14px;
  }

  .queued-messages .queued-row-delete {
    width: 36px;
    height: 36px;
  }

  .queued-messages .queued-row-delete svg {
    width: 18px;
    height: 18px;
  }
}
</style>
