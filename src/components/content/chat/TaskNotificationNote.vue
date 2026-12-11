<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, CodeXml } from '@lucide/vue'

const props = defineProps<{ text: string }>()

function readTag(tag: string): string {
  return props.text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'u'))?.[1]?.trim() ?? ''
}

/** Claude Code files a finished background task as a user message; show what finished. */
const summary = computed(() => readTag('summary') || readTag('status') || 'Background task update')
</script>

<template>
  <details class="task-note" data-task-notification>
    <summary class="task-note-row">
      <CodeXml class="task-note-icon" aria-hidden="true" />
      <span class="task-note-summary"><span class="sr-only">Sent to the session: </span>{{ summary }}</span>
      <ChevronRight class="task-note-chevron" aria-hidden="true" />
    </summary>
    <pre class="task-note-raw">{{ text.trim() }}</pre>
  </details>
</template>

<style scoped>
.task-note {
  width: 100%;
  min-width: 0;
}

.task-note-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  color: var(--text-tertiary);
  font-size: 0.9375rem;
  list-style: none;
  cursor: pointer;
}

.task-note-row::-webkit-details-marker {
  display: none;
}

.task-note-icon {
  flex: none;
  width: 18px;
  height: 18px;
}

.task-note-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-note-chevron {
  flex: none;
  width: 16px;
  height: 16px;
  transition: transform 160ms ease;
}

.task-note[open] .task-note-chevron {
  transform: rotate(90deg);
}

.task-note-raw {
  max-height: 40dvh;
  margin: 4px 0 0;
  padding: 14px 16px;
  overflow: auto;
  border-radius: 18px;
  background: var(--surface-muted);
  color: var(--text-secondary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.8125rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

:global(html[data-theme='dark']) .task-note-raw {
  background: var(--bubble-assistant-bg);
}
</style>
