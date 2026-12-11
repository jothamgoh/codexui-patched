<template>
  <button
    type="button"
    class="chat-done-button"
    :class="{ 'is-done': done }"
    :aria-pressed="done"
    :aria-label="done ? 'Done. Mark as not done' : 'Mark as done'"
    :title="error || (done ? 'Done · mark as not done' : 'Mark as done')"
    :disabled="busy"
    @click="toggle"
  >
    <Check :stroke-width="done ? 2.6 : 2" aria-hidden="true" />
  </button>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Check } from '@lucide/vue'
import { useThreadDone } from '../../../composables/useThreadDone'

/**
 * Claude Duet's round ✓ in a chat's header: marks the chat done, and fills in once it is. A
 * second click takes the mark back ("Not yet").
 */
const props = defineProps<{
  threadId: string
  done: boolean
}>()

const { setDone } = useThreadDone()
const busy = ref(false)
const error = ref('')

async function toggle(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await setDone(props.threadId, !props.done)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not mark the chat done'
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.chat-done-button {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  transition: background-color 160ms ease, color 160ms ease;
}

.chat-done-button :deep(svg) {
  width: 19px;
  height: 19px;
}

@media (hover: hover) {
  .chat-done-button:hover:not(:disabled):not(.is-done) {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

/* Done: a filled circle, white with a dark tick in dark mode and near-black in light mode. */
.chat-done-button.is-done {
  padding: 4px;
  background-color: var(--text-primary);
  background-clip: content-box;
  color: var(--content-bg);
}

.chat-done-button:disabled {
  cursor: progress;
}

.chat-done-button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
</style>
