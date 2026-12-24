<template>
  <button class="model-field" type="button" :disabled="disabled" :aria-label="ariaLabel" data-model-field @click="pickerOpen = true">
    <component :is="icon" class="model-field-icon" aria-hidden="true" />
    <span class="model-field-label">{{ label }}</span>
    <span class="model-field-value">
      <span class="model-field-name">{{ choice?.label ?? (valueLabel || modelValue || 'Choose a model') }}</span>
      <span v-if="choice?.group" class="model-field-group">{{ choice.group }}</span>
    </span>
    <ChevronRight class="model-field-chevron" aria-hidden="true" />
  </button>
  <OptionSheet v-model:open="pickerOpen" :title="sheetTitle" :model-value="modelValue" :options="choices" @update:model-value="choose" />
</template>

<script setup lang="ts">
import { computed, ref, type Component } from 'vue'
import { ChevronRight, Cpu } from '@lucide/vue'
import type { ModelChoice } from '../../../utils/modelChoices'
import OptionSheet from './OptionSheet.vue'

/**
 * A "Model" row beside FolderField's "Where", for a sheet that starts a chat: the model's name and
 * who runs it, and on a tap every model, grouped as the composer's picker groups them. The effort's
 * row under it is one too, with its own icon, label and choices.
 */
const props = withDefaults(defineProps<{
  modelValue: string
  choices: ModelChoice[]
  /** The model's name when the list doesn't have it, such as Claude's default before Claude lists its models. */
  valueLabel?: string
  disabled?: boolean
  icon?: Component
  label?: string
  sheetTitle?: string
  ariaLabel?: string
}>(), { valueLabel: '', disabled: false, icon: () => Cpu, label: 'Model', sheetTitle: 'Model', ariaLabel: 'Choose the model' })

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const pickerOpen = ref(false)
const choice = computed(() => props.choices.find((entry) => entry.value === props.modelValue) ?? null)

function choose(value: string): void {
  pickerOpen.value = false
  emit('update:modelValue', value)
}
</script>

<style scoped>
.model-field {
  display: flex;
  width: 100%;
  min-height: 60px;
  align-items: center;
  gap: 12px;
  padding: 10px 12px 10px 16px;
  border-radius: 18px;
  background: var(--surface-hover);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

html[data-theme='dark'] .model-field {
  background: color-mix(in srgb, var(--surface-hover) 70%, var(--surface-card));
}

.model-field:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.model-field:disabled {
  opacity: 0.6;
}

.model-field-icon {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--text-secondary);
}

.model-field-label {
  flex: none;
  font-size: 16px;
}

.model-field-value {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
}

.model-field-name,
.model-field-group {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-field-name {
  font-size: 15px;
}

.model-field-group {
  color: var(--text-tertiary);
  font-size: 13px;
}

.model-field-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}
</style>
