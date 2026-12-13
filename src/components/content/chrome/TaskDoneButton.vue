<template>
  <button
    type="button"
    class="task-done-button"
    :class="{ 'is-done': done, 'is-ready': ready && !done }"
    :aria-pressed="done"
    :aria-label="done ? 'Task done. Mark not done' : 'Mark the task done'"
    :title="error || (done ? 'Mark not done' : 'Mark the task done')"
  >
    <Check :stroke-width="done ? 2.6 : 2" aria-hidden="true" />
  </button>
</template>

<script setup lang="ts">
import { Check } from '@lucide/vue'

/**
 * Claude Duet's round ✓ in the header of a task's page and of the task's own chat: it marks the
 * task done, and fills in once it is. A second click brings the task back. Other chats have none.
 */
defineProps<{
  done: boolean
  /** Every item of Jo's checklist is ticked: the ✓ stands out, for him to close the to-do. */
  ready?: boolean
  /** Why the last click didn't save, shown as its tooltip. */
  error?: string
}>()
</script>

<style scoped>
.task-done-button {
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

.task-done-button svg {
  width: 19px;
  height: 19px;
}

@media (hover: hover) {
  .task-done-button:hover:not(.is-done) {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

.task-done-button.is-done {
  background: var(--status-ready);
  color: #fff;
}

.task-done-button.is-ready {
  box-shadow: inset 0 0 0 1.5px var(--status-ready);
  color: var(--status-ready);
}

.task-done-button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
</style>
