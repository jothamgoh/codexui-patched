<template>
  <button class="inbox-health" type="button" @click="emit('open')">
    <CircleAlert class="inbox-health-glyph" aria-hidden="true" />
    <span class="inbox-health-copy" :class="{ 'is-one-line': !problem.detail }">
      <span class="inbox-health-title">{{ problem.title }}</span>
      <span class="inbox-health-line">{{ problem.detail }}<span v-if="problem.detail" class="inbox-health-sep"> · </span><span class="inbox-health-go">Accounts<ChevronRight aria-hidden="true" /></span></span>
    </span>
  </button>
</template>

<script setup lang="ts">
import { ChevronRight, CircleAlert } from '@lucide/vue'
import type { ProviderHealthProblem } from '../../utils/providerHealth'

/**
 * A quiet banner at the top of Chats while Codex or Claude can't run chats: what is wrong, then
 * "<why> · Accounts ›", or "Accounts ›" beside it when there is no why, wrapping under it in the
 * narrow desktop sidebar. It shows only when something is wrong; This Mac at the end of the list
 * says how the Mac is either way. A tap opens the Accounts card, where Jo signs in again.
 */
defineProps<{ problem: ProviderHealthProblem }>()

const emit = defineEmits<{ (event: 'open'): void }>()
</script>

<style scoped>
.inbox-health {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 16px 12px 14px;
  border-radius: 18px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.inbox-health:active {
  background: var(--surface-hover);
}

.inbox-health:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.inbox-health-glyph {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--status-attention);
}

.inbox-health-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.inbox-health-copy.is-one-line {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 10px;
}

.inbox-health-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
}

.inbox-health-line {
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 19px;
}

.inbox-health-sep {
  color: var(--text-tertiary);
}

.inbox-health-go {
  display: inline-flex;
  align-items: center;
  color: var(--text-primary);
  font-weight: 500;
  white-space: nowrap;
  vertical-align: bottom;
}

.inbox-health-go svg {
  width: 15px;
  height: 15px;
  margin-left: 1px;
}

@media (hover: hover) {
  .inbox-health:hover {
    background: var(--surface-hover);
  }
}
</style>
