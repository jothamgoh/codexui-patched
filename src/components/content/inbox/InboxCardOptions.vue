<template>
  <div class="inbox-card-options" role="group" :aria-label="`Answer: ${title}`" data-inbox-card-options>
    <button
      v-for="option in options"
      :key="option.label"
      type="button"
      class="inbox-card-option"
      :class="{ 'is-recommended': option.recommended }"
      :title="option.recommended ? 'Recommended' : undefined"
      @click="emit('choose', option.label)"
    >
      <ThumbsUp v-if="option.recommended" aria-hidden="true" />
      <CornerDownRight v-else aria-hidden="true" />
      <span class="inbox-card-option-label">{{ option.label }}</span>
      <span v-if="option.recommended" class="sr-only">(recommended)</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { CornerDownRight, ThumbsUp } from '@lucide/vue'
import type { InboxOptionView } from '../../../utils/inboxCards'

/**
 * A decision's options under its inbox row, as Duet's quick replies: one tap answers, the
 * recommended option first and filled in. The inbox holds the answer back for a few seconds
 * so Undo can take it back.
 */
defineProps<{
  title: string
  options: InboxOptionView[]
}>()

const emit = defineEmits<{ (event: 'choose', option: string): void }>()
</script>

<style scoped>
.inbox-card-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 0 16px 12px 50px;
}

.inbox-card-option {
  display: inline-flex;
  max-width: 100%;
  min-height: 44px;
  align-items: center;
  gap: 7px;
  padding: 0 16px 0 13px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
  -webkit-tap-highlight-color: transparent;
}

.inbox-card-option svg {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--text-tertiary);
}

.inbox-card-option-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The recommended answer is the primary button: near-black on cream, white on dark. */
.inbox-card-option.is-recommended {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.inbox-card-option.is-recommended svg {
  color: inherit;
  opacity: 0.8;
}

.inbox-card-option:active {
  background: var(--surface-hover);
}

.inbox-card-option.is-recommended:active {
  opacity: 0.85;
  background: var(--surface-inverse);
}

.inbox-card-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .inbox-card-option {
    min-height: 36px;
    font-size: 14px;
  }

  .inbox-card-option:not(.is-recommended):hover {
    background: var(--surface-hover);
  }

  .inbox-card-option.is-recommended:hover {
    opacity: 0.9;
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
