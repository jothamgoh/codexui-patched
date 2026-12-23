<template>
  <div class="composer-chips">
    <button
      v-if="modelOptions.length > 0"
      class="composer-chip composer-chip--model"
      type="button"
      :disabled="modelDisabled"
      :aria-label="`Model: ${selectedModelLabel}`"
      @click="modelSheetOpen = true"
    >
      <span class="composer-chip-text">{{ shortModelLabel(selectedModelLabel) }}</span>
      <ChevronDown class="composer-chip-chevron" aria-hidden="true" />
    </button>
    <button
      v-if="effortOptions.length > 0"
      class="composer-chip composer-chip--effort"
      type="button"
      :disabled="effortDisabled"
      :aria-label="`${effortTitle}: ${selectedEffortLabel}`"
      @click="effortSheetOpen = true"
    >
      <span class="composer-chip-text">{{ selectedEffortLabel }}</span>
      <ChevronDown class="composer-chip-chevron" aria-hidden="true" />
    </button>
    <span v-if="cost" class="composer-cost" :aria-label="`Cost so far: ${cost}`" title="What this chat has cost so far">{{ cost }}</span>
    <span
      v-if="context"
      class="composer-context"
      role="img"
      :aria-label="context.label"
      :title="context.detail"
    >
      <span class="composer-context-ring" :class="`is-${context.tone}`" :style="{ '--context-usage-angle': context.angle }">
        <span class="composer-context-ring-core" />
      </span>
      <span v-if="context.percentText" class="composer-context-text">{{ context.percentText }}</span>
    </span>

    <OptionSheet
      v-model:open="modelSheetOpen"
      title="Model"
      :model-value="selectedModel"
      :options="modelOptions"
      @update:model-value="emit('update:model', $event)"
    />
    <OptionSheet
      v-model:open="effortSheetOpen"
      :title="effortTitle"
      :model-value="selectedEffort"
      :options="effortOptions"
      @update:model-value="emit('update:effort', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { shortModelLabel } from '../../../utils/phoneChrome'
import OptionSheet, { type SheetOption } from './OptionSheet.vue'

export type ComposerContextUsage = {
  /** How far round the ring is filled, as a CSS angle. */
  angle: string
  tone: 'normal' | 'warning' | 'critical' | 'unavailable'
  label: string
  detail: string
  percentText: string
}

/**
 * The phone composer's settings, above its pill: "Opus 5.5 ⌄", "High ⌄" and the context ring,
 * after an OpenCode chat's cost so far.
 * The chips open Claude Duet style sheets instead of the desktop dropdowns.
 */
const props = defineProps<{
  modelOptions: SheetOption[]
  selectedModel: string
  /** The chip's name for the model when it isn't the picked option's, such as the model that answered. */
  selectedModelLabel?: string
  modelDisabled?: boolean
  effortOptions: SheetOption[]
  selectedEffort: string
  effortTitle: string
  effortDisabled?: boolean
  context?: ComposerContextUsage | null
  /** An OpenCode chat's cost so far, "$0.0023"; '' or missing for none. */
  cost?: string
}>()

const emit = defineEmits<{
  'update:model': [value: string]
  'update:effort': [value: string]
}>()

const modelSheetOpen = ref(false)
const effortSheetOpen = ref(false)

const selectedModelLabel = computed(() => props.selectedModelLabel
  || props.modelOptions.find((option) => option.value === props.selectedModel)?.label || 'Model')
const selectedEffortLabel = computed(() =>
  props.effortOptions.find((option) => option.value === props.selectedEffort)?.label || props.effortTitle)
</script>

<style scoped>
.composer-chips {
  display: var(--composer-chips-display, flex);
  min-width: 0;
  align-items: center;
  gap: 6px;
  margin: 0 2px 8px;
}

/* The keyboard leaves room for the field alone, as in Claude Duet. */
:global(.desktop-layout.is-keyboard-open) {
  --composer-chips-display: none;
}

.composer-chip {
  display: inline-flex;
  min-width: 0;
  height: 32px;
  flex: 0 1 auto;
  align-items: center;
  gap: 4px;
  padding: 0 10px 0 12px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}

/* A 44 px touch target around the 32 px chip. */
.composer-chip {
  position: relative;
}

.composer-chip::after {
  content: '';
  position: absolute;
  inset: -6px -2px;
}

.composer-chip:active:not(:disabled) {
  background: var(--surface-hover);
}

.composer-chip:disabled {
  opacity: 0.5;
}

.composer-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.composer-chip--effort {
  flex-shrink: 0;
}

.composer-chip-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.composer-chip-chevron {
  width: 15px;
  height: 15px;
  flex: none;
  color: var(--text-tertiary);
}

.composer-context {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 0 6px;
  color: var(--text-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.composer-cost {
  flex: none;
  margin-left: auto;
  padding: 0 2px 0 6px;
  color: var(--text-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.composer-cost + .composer-context {
  margin-left: 0;
}

.composer-context-ring {
  position: relative;
  display: block;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-pill);
  background: conic-gradient(var(--context-usage-color, currentColor) 0deg var(--context-usage-angle), var(--surface-active) var(--context-usage-angle) 360deg);
}

.composer-context-ring-core {
  position: absolute;
  inset: 3px;
  border-radius: inherit;
  background: var(--content-bg);
}

.composer-context-ring.is-normal {
  --context-usage-color: var(--text-secondary);
}

.composer-context-ring.is-unavailable {
  --context-usage-color: transparent;
  opacity: 0.72;
}

.composer-context-ring.is-warning {
  --context-usage-color: var(--status-attention);
}

.composer-context-ring.is-critical {
  --context-usage-color: var(--status-danger);
}
</style>
