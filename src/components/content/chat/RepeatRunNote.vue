<script setup lang="ts">
import { ref } from 'vue'
import { Repeat } from '@lucide/vue'
import type { RepeatNote } from '../../../utils/scheduleParts'

/**
 * A run of a repeating task, where its chat got the run's message: a small marker ("Repeats daily
 * at 8:45 AM · run 3") in place of the message CodexUI sent for the user. Tapping it shows what
 * the chat was asked.
 */
defineProps<{
  repeat: RepeatNote
}>()

const open = ref(false)
</script>

<template>
  <div class="repeat-run" data-repeat-run>
    <button
      type="button"
      class="repeat-run-head"
      :aria-expanded="open"
      :aria-label="`Repeats ${repeat.when}, run ${repeat.run}. ${open ? 'Hide' : 'Show'} what the chat was asked.`"
      @click="open = !open"
    >
      <Repeat class="repeat-run-icon" aria-hidden="true" />
      <span class="repeat-run-when">Repeats {{ repeat.when }}</span>
      <span class="repeat-run-sep" aria-hidden="true">·</span>
      <span class="repeat-run-number">run {{ repeat.run }}</span>
    </button>
    <p v-if="open && repeat.text" class="repeat-run-text">{{ repeat.text }}</p>
  </div>
</template>

<style scoped>
.repeat-run {
  display: flex;
  width: 100%;
  max-width: var(--conversation-readable-width, 100%);
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.repeat-run-head {
  display: inline-flex;
  max-width: 100%;
  min-height: 36px;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--text-tertiary);
  font: inherit;
  font-size: 14px;
  line-height: 18px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.repeat-run-icon {
  width: 15px;
  height: 15px;
  flex: none;
  stroke-width: 1.9;
}

.repeat-run-when {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.repeat-run-sep {
  flex: none;
  color: var(--text-faint);
}

.repeat-run-number {
  flex: none;
  white-space: nowrap;
}

.repeat-run-head:focus-visible {
  border-radius: 8px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .repeat-run-head:hover {
    color: var(--text-secondary);
  }
}

/* What the run asked, as a quiet card under the marker. */
.repeat-run-text {
  max-width: min(100%, 600px);
  margin: 0;
  padding: 9px 14px;
  border-radius: 18px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
