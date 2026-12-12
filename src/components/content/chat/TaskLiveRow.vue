<template>
  <button type="button" class="task-live" :aria-label="`${row.title}, working${row.update ? `: ${row.update}` : ''}. Open the task.`" @click="emit('open')">
    <span class="task-live-connector" aria-hidden="true" />
    <MessageCircle class="task-live-icon" aria-hidden="true" />
    <span class="task-live-title">{{ row.title }}</span>
    <span class="task-live-sep" aria-hidden="true">·</span>
    <span class="task-live-state">
      <svg class="task-live-ring" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" /></svg>
      Working
    </span>
    <template v-if="row.update">
      <span class="task-live-sep" aria-hidden="true">·</span>
      <span class="task-live-step">{{ row.update }}</span>
    </template>
  </button>
</template>

<script setup lang="ts">
import { MessageCircle } from '@lucide/vue'
import type { TaskRow } from '../../../utils/tasksView'

/**
 * The live row that ends a chat's feed while one of the tasks it follows is at work, as Duet's
 * channel shows it: "Book the Nagano rental car · Working · Reading a page". It opens the task.
 */
defineProps<{ row: TaskRow }>()
const emit = defineEmits<{ (event: 'open'): void }>()
</script>

<style scoped>
.task-live {
  position: relative;
  display: flex;
  width: 100%;
  max-width: var(--conversation-readable-width, 100%);
  min-width: 0;
  min-height: 44px;
  align-items: center;
  gap: 6px;
  padding: 0 4px 0 26px;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.task-live-connector {
  position: absolute;
  top: 50%;
  left: 8px;
  width: 12px;
  height: 22px;
  border-top: 1.5px solid var(--text-faint);
  border-left: 1.5px solid var(--text-faint);
  border-top-left-radius: 9px;
}

.task-live-icon {
  width: 17px;
  height: 17px;
  flex: none;
  stroke-width: 1.8;
}

/* The task's name gives way first, so its state and step stay readable. */
.task-live-title {
  min-width: 3em;
  flex: 0 100 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-live-sep {
  flex: none;
  color: var(--text-faint);
}

.task-live-state {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  color: var(--status-working);
  white-space: nowrap;
}

.task-live-ring {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-dasharray: 30 14;
  stroke-linecap: round;
  animation: task-live-spin 1.2s linear infinite;
}

.task-live-step {
  min-width: 4em;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-live:hover .task-live-title {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.task-live:focus-visible {
  border-radius: 12px;
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@keyframes task-live-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .task-live-ring {
    animation: none;
  }
}
</style>
