<template>
  <BottomSheet :open="open" :title="title" @update:open="emit('update:open', $event)">
    <slot name="before" />
    <div v-for="group in groups" :key="group.label" class="option-sheet-group">
      <p v-if="group.label" class="option-sheet-group-label">{{ group.label }}</p>
      <div class="option-sheet-rows" role="listbox" :aria-label="group.label || title">
        <button
          v-for="option in group.options"
          :key="option.value"
          type="button"
          role="option"
          class="option-sheet-row"
          :class="{ 'is-selected': option.value === modelValue }"
          :aria-selected="option.value === modelValue"
          :disabled="disabled"
          @click="choose(option.value)"
        >
          <span class="option-sheet-copy">
            <span class="option-sheet-label">{{ option.label }}</span>
            <span v-if="option.description" class="option-sheet-description">{{ option.description }}</span>
          </span>
          <Check v-if="option.value === modelValue" class="option-sheet-check" aria-hidden="true" />
        </button>
      </div>
    </div>
    <slot />
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Check } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'

export type SheetOption = {
  value: string
  label: string
  description?: string
  /** Options sharing a group are listed together under it, in the order the groups first appear. */
  group?: string
}

/**
 * A phone picker in the style of Claude Duet's mode sheet: one row per option, the current one
 * ticked. A choice closes it, unless `stayOpen`, for a sheet that shows its choice's progress in
 * its slots (`before` above the rows, the default one below).
 */
const props = withDefaults(defineProps<{
  open: boolean
  title: string
  modelValue: string
  options: SheetOption[]
  disabled?: boolean
  stayOpen?: boolean
}>(), { disabled: false, stayOpen: false })

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:modelValue': [value: string]
}>()

const groups = computed(() => {
  const byLabel = new Map<string, SheetOption[]>()
  for (const option of props.options) {
    const label = option.group ?? ''
    byLabel.set(label, [...(byLabel.get(label) ?? []), option])
  }
  return [...byLabel].map(([label, options]) => ({ label, options }))
})

function choose(value: string): void {
  if (value !== props.modelValue) emit('update:modelValue', value)
  if (!props.stayOpen) emit('update:open', false)
}
</script>

<style scoped>
.option-sheet-group + .option-sheet-group {
  margin-top: 16px;
}

.option-sheet-group-label {
  margin: 0 0 8px;
  padding: 0 4px;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-tertiary);
}

.option-sheet-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.option-sheet-row {
  display: flex;
  width: 100%;
  min-height: 56px;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
}

.option-sheet-row:active:not(:disabled) {
  background: var(--surface-hover);
}

.option-sheet-row:disabled {
  opacity: 0.5;
}

.option-sheet-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.option-sheet-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.option-sheet-label {
  font-size: 16px;
  font-weight: 500;
  line-height: 22px;
}

.option-sheet-description {
  font-size: 14px;
  line-height: 19px;
  color: var(--text-tertiary);
}

.option-sheet-row.is-selected .option-sheet-label {
  color: var(--accent);
}

.option-sheet-check {
  width: 22px;
  height: 22px;
  flex: none;
  color: var(--accent);
}
</style>
