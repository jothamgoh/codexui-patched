<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { clockLabel } from '../../../utils/morningBrief'

/**
 * A time-of-day field that reads the way the app writes times, "8:00 AM", where the browser's own
 * time box says "08:00 AM". The words show; the browser's time input lies over them unseen, so a
 * tap still opens the phone's time wheel, and a desktop opens its picker on click.
 */
const props = defineProps<{
  /** "08:00", as the input holds it. */
  value: string
  label: string
  disabled?: boolean
  step?: number
}>()
const emit = defineEmits<{ change: [time: string] }>()

/** What the field holds while it is being changed, before the change is saved. */
const picked = ref(props.value)
watch(() => props.value, (value) => { picked.value = value })
const words = computed(() => clockLabel(picked.value) || clockLabel(props.value))

function onInput(event: Event): void {
  picked.value = (event.target as HTMLInputElement).value
}

function onChange(event: Event): void {
  const time = (event.target as HTMLInputElement).value
  // A cleared field keeps the saved time.
  if (time) emit('change', time)
  else picked.value = props.value
}

function openPicker(event: MouseEvent): void {
  // A phone opens its wheel by itself on the tap; a desktop's hidden box needs its picker opened.
  if (!window.matchMedia('(pointer: fine)').matches) return
  try {
    (event.currentTarget as HTMLInputElement).showPicker()
  } catch {
    // Not offered here: the box still takes typed digits, and the words follow them.
  }
}
</script>

<template>
  <span class="clock-field" :class="{ 'is-disabled': disabled }">
    <span class="clock-field-words" aria-hidden="true">{{ words }}</span>
    <input
      class="clock-field-input"
      type="time"
      required
      :step="step"
      :value="value"
      :aria-label="label"
      :disabled="disabled"
      @input="onInput"
      @change="onChange"
      @click="openPicker"
    >
  </span>
</template>

<style scoped>
.clock-field {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 6rem;
  font-variant-numeric: tabular-nums;
}

.clock-field:focus-within {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.clock-field.is-disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.clock-field-words {
  white-space: nowrap;
  pointer-events: none;
}

.clock-field-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  opacity: 0;
  cursor: pointer;
  /* 16 px keeps iOS from zooming the page when the field takes focus. */
  font-size: 16px;
  color-scheme: light dark;
}

.clock-field-input:disabled {
  cursor: not-allowed;
}
</style>
