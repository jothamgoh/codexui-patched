<template>
  <div v-if="tasks.length > 0" class="background-tasks">
    <div class="background-tasks-inner">
      <button class="background-tasks-summary" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        <BackgroundWorkMark class="background-tasks-mark" />
        <span class="background-tasks-label">{{ summary }}</span>
        <svg class="background-tasks-chevron" :class="{ 'is-open': expanded }" xmlns="http://www.w3.org/2000/svg"
          width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <ul v-if="expanded" class="background-tasks-list">
        <li v-for="task in tasks" :key="task.id" class="background-task-row">
          <span class="background-task-type">{{ typeLabel(task.type) }}</span>
          <span class="background-task-text" :title="task.description">{{ task.description || 'Background task' }}</span>
          <button class="background-task-stop" type="button" title="Stop this background task" @click="$emit('stop', task.id)">Stop</button>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { UiBackgroundTask } from '../../api/codexGateway'
import BackgroundWorkMark from './BackgroundWorkMark.vue'

const props = defineProps<{ tasks: UiBackgroundTask[] }>()

defineEmits<{ stop: [taskId: string] }>()

const expanded = ref(false)

// One task is named, so a monitor that waits for hours reads as what it is.
const summary = computed(() => {
  const [only] = props.tasks
  if (props.tasks.length === 1 && only?.description) return `Running in the background: ${only.description}`
  const count = props.tasks.length
  return `${count} background ${count === 1 ? 'task' : 'tasks'} running`
})

const TYPE_LABELS: Record<string, string> = {
  local_bash: 'Command',
  local_agent: 'Agent',
  local_workflow: 'Workflow',
  mcp_task: 'Tool',
}

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? 'Task'
}
</script>

<style scoped>
@reference "tailwindcss";

/* After Claude Duet: a calm rounded pill above the composer that opens into a card. */
.background-tasks {
  @apply w-full mx-auto mb-2 px-3 sm:px-5;
  max-width: calc(var(--chat-column-width) + 2.5rem);
}

.background-tasks-inner {
  @apply flex max-h-[30dvh] flex-col overflow-y-auto;
  border-radius: 20px;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

.background-tasks-summary {
  @apply flex w-full min-w-0 items-center gap-2.5 border-0 bg-transparent text-left text-sm;
  min-height: 40px;
  padding: 0 14px 0 16px;
  color: var(--text-secondary);
}

.background-tasks-mark {
  color: var(--status-working);
}

.background-tasks-label {
  @apply min-w-0 flex-1 truncate;
}

.background-tasks-chevron {
  @apply h-4 w-4 shrink-0 transition-transform;
  color: var(--text-tertiary);
}

.background-tasks-chevron.is-open {
  @apply rotate-180;
}

.background-tasks-list {
  @apply m-0 flex list-none flex-col gap-0.5 p-0;
  padding: 0 8px 8px;
}

.background-task-row {
  @apply flex min-w-0 items-center gap-2.5 text-sm;
  min-height: 40px;
  padding: 0 4px 0 8px;
}

.background-task-type {
  @apply shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium;
  background: var(--surface-active);
  color: var(--text-secondary);
}

.background-task-text {
  @apply min-w-0 flex-1 truncate;
  color: var(--text-primary);
}

.background-task-stop {
  @apply h-8 shrink-0 rounded-full border-0 px-3.5 text-[13px] font-semibold transition;
  background: var(--surface-active);
  color: var(--text-primary);
}

.background-task-stop:hover {
  background: var(--surface-hover);
}

/* Phones: finger-sized rows and buttons. */
@media (max-width: 767px) {
  .background-tasks {
    margin-bottom: 8px;
    padding: 0 16px;
  }

  .background-tasks .background-tasks-inner {
    border-radius: 22px;
  }

  .background-tasks .background-tasks-summary {
    min-height: 44px;
    gap: 10px;
    font-size: 15px;
  }

  .background-tasks .background-tasks-chevron {
    width: 18px;
    height: 18px;
  }

  .background-tasks .background-task-row {
    min-height: 48px;
    gap: 10px;
    font-size: 15px;
  }

  .background-tasks .background-task-stop {
    height: 34px;
    padding: 0 14px;
    font-size: 14px;
  }
}
</style>
