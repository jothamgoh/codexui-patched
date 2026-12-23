<template>
  <BottomSheet :open="open" title="Model and effort" @update:open="emit('update:open', $event)">
    <div class="model-sheet-rows">
      <button
        v-if="modelOptions.length > 0"
        type="button"
        class="model-sheet-row"
        :disabled="modelDisabled"
        :aria-label="`Model: ${modelLabel}`"
        @click="modelPickerOpen = true"
      >
        <span class="model-sheet-label">Model</span>
        <span class="model-sheet-value">{{ shortModelLabel(modelLabel) }}</span>
        <ChevronRight class="model-sheet-chevron" aria-hidden="true" />
      </button>
      <button
        v-if="effortOptions.length > 0"
        type="button"
        class="model-sheet-row"
        :disabled="effortDisabled"
        :aria-label="`${effortTitle}: ${effortLabel}`"
        @click="effortPickerOpen = true"
      >
        <span class="model-sheet-label">{{ effortTitle }}</span>
        <span class="model-sheet-value">{{ effortLabel }}</span>
        <ChevronRight class="model-sheet-chevron" aria-hidden="true" />
      </button>
    </div>
  </BottomSheet>
  <!-- The pickers the chips open, over this sheet: it shows the new choice once one closes. -->
  <OptionSheet
    v-model:open="modelPickerOpen"
    title="Model"
    :model-value="selectedModel"
    :options="modelOptions"
    @update:model-value="emit('update:model', $event)"
  />
  <OptionSheet
    v-model:open="effortPickerOpen"
    :title="effortTitle"
    :model-value="selectedEffort"
    :options="effortOptions"
    @update:model-value="emit('update:effort', $event)"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { shortModelLabel } from '../../../utils/phoneChrome'
import OptionSheet, { type SheetOption } from './OptionSheet.vue'

/**
 * A channel's "Model and effort", opened from its composer's "+": one row for each, as Claude
 * Duet's session card lists Where and Permission. A row opens the same picker as the chips that
 * ordinary chats show above their composer.
 */
const props = defineProps<{
  open: boolean
  modelOptions: SheetOption[]
  selectedModel: string
  /** The row's name for the model when it isn't the picked option's, such as the model that answered. */
  selectedModelLabel?: string
  modelDisabled?: boolean
  effortOptions: SheetOption[]
  selectedEffort: string
  effortTitle: string
  effortDisabled?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:model': [value: string]
  'update:effort': [value: string]
}>()

const modelPickerOpen = ref(false)
const effortPickerOpen = ref(false)

// Without a choice, the chat runs on Claude's default.
const modelLabel = computed(() => props.selectedModelLabel
  || props.modelOptions.find((option) => option.value === props.selectedModel)?.label || 'Default')
const effortLabel = computed(() =>
  props.effortOptions.find((option) => option.value === props.selectedEffort)?.label || 'Default')

watch(() => props.open, (open) => {
  if (open) return
  modelPickerOpen.value = false
  effortPickerOpen.value = false
})
</script>

<style scoped>
.model-sheet-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.model-sheet-row {
  display: flex;
  width: 100%;
  min-height: 60px;
  align-items: center;
  gap: 12px;
  padding: 10px 14px 10px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.model-sheet-row:active:not(:disabled) {
  background: var(--surface-hover);
}

.model-sheet-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.model-sheet-row:disabled {
  opacity: 0.5;
}

.model-sheet-label {
  flex: none;
  font-size: 16px;
}

.model-sheet-value {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 15px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-sheet-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}
</style>
