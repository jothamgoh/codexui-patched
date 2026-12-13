<template>
  <div class="due-chips" :class="{ 'is-wrapped': wrap }" role="group" :aria-label="label">
    <button
      v-for="choice in dateChoices"
      :key="choice.id"
      type="button"
      class="due-chip"
      :class="{ 'is-chosen': chosen === choice.id }"
      :aria-pressed="chosen === choice.id"
      :disabled="disabled"
      @click="pick(choice.id)"
    >
      {{ choice.label }}
    </button>
    <span class="due-chip-picker">
      <button
        type="button"
        class="due-chip"
        :class="{ 'is-chosen': chosen === 'picked' }"
        :aria-pressed="chosen === 'picked'"
        :disabled="disabled"
        @click="openPicker"
      >
        <CalendarDays aria-hidden="true" />
        {{ chosen === 'picked' && pickedLabel ? pickedLabel : 'Pick a date' }}
      </button>
      <input
        ref="dateInput"
        class="due-chip-date"
        type="date"
        tabindex="-1"
        aria-hidden="true"
        :value="dateInputValue(modelValue)"
        :disabled="disabled"
        @change="onDatePicked"
      >
    </span>
    <button type="button" class="due-chip is-clear" :disabled="disabled || !modelValue" @click="pick('none')">None</button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { CalendarDays } from '@lucide/vue'
import {
  dateInputValue,
  dueChoiceFor,
  dueDateLabel,
  dueFromChoice,
  dueFromDateInput,
  weekendChoiceLabel,
  type DueChoice,
} from '../../../utils/inboxTasks'

/**
 * A to-do's due date as one row of chips: Today, Tomorrow, the weekend, Pick a date (the
 * system date picker) and None, which clears it. Light enough to sit by the add field; in a task's
 * due date sheet the chips wrap onto lines of their own (`wrap`).
 */
const props = withDefaults(defineProps<{
  /** The due time, or null for none. */
  modelValue: string | null
  /** The time now, in ms. */
  now: number
  label?: string
  disabled?: boolean
  /** Wrap onto more lines instead of scrolling sideways. */
  wrap?: boolean
}>(), { label: 'Due date', disabled: false, wrap: false })

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

const dateInput = ref<HTMLInputElement | null>(null)
const nowDate = computed(() => new Date(props.now))
const chosen = computed(() => dueChoiceFor(props.modelValue, nowDate.value))
const pickedLabel = computed(() => {
  const time = Date.parse(props.modelValue ?? '')
  return Number.isFinite(time) ? dueDateLabel(new Date(time), nowDate.value) : ''
})
const dateChoices = computed<Array<{ id: DueChoice; label: string }>>(() => [
  { id: 'today', label: 'Today' },
  { id: 'tomorrow', label: 'Tomorrow' },
  { id: 'weekend', label: weekendChoiceLabel(nowDate.value) },
])

function pick(choice: DueChoice): void {
  emit('update:modelValue', dueFromChoice(choice, nowDate.value))
}

function openPicker(): void {
  const input = dateInput.value
  if (!input) return
  try {
    input.showPicker()
  } catch {
    input.focus()
    input.click()
  }
}

function onDatePicked(event: Event): void {
  const value = dueFromDateInput((event.target as HTMLInputElement).value)
  if (value) emit('update:modelValue', value)
}
</script>

<style scoped>
.due-chips {
  display: flex;
  gap: 8px;
  margin: -4px;
  padding: 4px 28px 4px 4px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  /* The row scrolls sideways when the chips do not fit; the fade says so. */
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
}

.due-chips::-webkit-scrollbar {
  display: none;
}

.due-chips.is-wrapped {
  flex-wrap: wrap;
  padding-right: 4px;
  overflow: visible;
  -webkit-mask-image: none;
  mask-image: none;
}

.due-chip {
  display: inline-flex;
  flex: none;
  min-height: 36px;
  align-items: center;
  gap: 6px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}

.due-chip svg {
  width: 15px;
  height: 15px;
}

.due-chip:active {
  background: var(--surface-hover);
}

.due-chip.is-chosen {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.due-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.due-chip:disabled {
  opacity: 0.55;
}

.due-chip.is-clear {
  box-shadow: none;
  background: transparent;
  color: var(--text-tertiary);
}

.due-chip.is-clear:disabled {
  opacity: 0.45;
}

@media (hover: hover) and (pointer: fine) {
  .due-chip:not(.is-chosen):hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

/* The system date picker opens from this field; it stays out of sight under its chip. */
.due-chip-picker {
  position: relative;
  display: inline-flex;
}

.due-chip-date {
  position: absolute;
  inset: auto 0 0;
  width: 100%;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

@media (pointer: coarse) {
  .due-chip {
    min-height: 40px;
  }
}
</style>
