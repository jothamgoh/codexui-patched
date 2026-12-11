<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight } from '@lucide/vue'

/** "Step 2 of 5 · Run the tests ›" under a working turn; it opens the chat details. */
const props = defineProps<{
  label: string
  done: number
  total: number
}>()

defineEmits<{ open: [] }>()

const RADIUS = 7
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
const dash = computed(() => `${String((props.total ? props.done / props.total : 0) * CIRCUMFERENCE)} ${String(CIRCUMFERENCE)}`)
</script>

<template>
  <button type="button" class="plan-pill" data-plan-pill @click="$emit('open')">
    <svg class="plan-pill-ring" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" :r="RADIUS" class="plan-pill-track" />
      <circle cx="9" cy="9" :r="RADIUS" class="plan-pill-progress" :stroke-dasharray="dash" />
    </svg>
    <span class="plan-pill-label">{{ label }}</span>
    <ChevronRight class="plan-pill-chevron" aria-hidden="true" />
  </button>
</template>

<style scoped>
.plan-pill {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 9px;
  max-width: 100%;
  min-height: 36px;
  padding: 0 10px 0 12px;
  border: 1px solid var(--border-subtle, var(--border-strong));
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-secondary);
  font-size: 0.875rem;
  line-height: 1.3;
  text-align: left;
}

.plan-pill:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.plan-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.plan-pill-ring {
  flex: none;
  width: 18px;
  height: 18px;
  transform: rotate(-90deg);
}

.plan-pill-track,
.plan-pill-progress {
  fill: none;
  stroke-width: 2.25;
}

.plan-pill-track {
  stroke: var(--border-strong);
}

.plan-pill-progress {
  stroke: var(--status-working, #6da7ec);
  stroke-linecap: round;
}

.plan-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-pill-chevron {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--text-tertiary);
}
</style>
