<template>
  <span class="inbox-glyph" :class="`is-${tone}`" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle v-if="shape === 'ring'" class="inbox-glyph-spin" cx="10" cy="10" r="7.5" stroke-dasharray="3.2 2.7" />
      <circle v-else-if="shape === 'dotted'" cx="10" cy="10" r="7.5" stroke-width="1.8" stroke-dasharray="0.1 3.8" />
      <template v-else-if="shape === 'filled-check'">
        <circle cx="10" cy="10" r="8.5" fill="currentColor" stroke="none" />
        <path class="inbox-glyph-knock" d="M6.6 10.3l2.3 2.3 4.5-4.8" />
      </template>
      <template v-else>
        <circle cx="10" cy="10" r="7.5" />
        <template v-if="shape === 'circle'" />
        <circle v-else-if="shape === 'dot'" cx="10" cy="10" r="3" fill="currentColor" stroke="none" />
        <template v-else-if="shape === 'alert'">
          <path d="M10 6.4v4.3" />
          <circle cx="10" cy="13.5" r="1.05" fill="currentColor" stroke="none" />
        </template>
        <path v-else d="M8.4 7.6v4.8M11.6 7.6v4.8" />
      </template>
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { TASK_STATE_TONES, type TaskState } from '../../../utils/tasksView'

/**
 * The 20 px status mark that leads an inbox or task row, as Claude Duet draws it: a turning blue
 * dashed ring while working, an amber ring with a dot when it needs you, a green ring when
 * it is ready for review, a dotted grey ring for an idle task (nothing new for you), a grey filled
 * check once done, and red when it failed. A grey ring is a chat finished long ago and never
 * marked done, or a to-do's chat the inbox knows nothing more about.
 */
const props = defineProps<{ state: TaskState }>()

const shape = computed(() => ({
  working: 'ring',
  needs_ok: 'dot',
  needs_answer: 'dot',
  ready: 'circle',
  idle: 'dotted',
  done: 'filled-check',
  finished: 'circle',
  failed: 'alert',
  paused: 'pause',
  todo: 'circle',
  started: 'circle',
} as const)[props.state])

const tone = computed(() => TASK_STATE_TONES[props.state])
</script>

<style scoped>
.inbox-glyph {
  display: inline-flex;
  width: 20px;
  height: 20px;
  flex: none;
}

.inbox-glyph svg {
  width: 20px;
  height: 20px;
}

.inbox-glyph.is-working {
  color: var(--status-working, #6da7ec);
}

.inbox-glyph.is-ready {
  color: var(--status-ready);
}

.inbox-glyph.is-attention {
  color: var(--status-attention);
}

.inbox-glyph.is-danger {
  color: var(--status-danger);
}

.inbox-glyph.is-quiet {
  color: var(--text-faint);
}

/* The check is cut out of the filled circle in the page's own colour. */
.inbox-glyph-knock {
  stroke: var(--inbox-bg, var(--content-bg));
  stroke-width: 2.2;
}

.inbox-glyph-spin {
  transform-origin: 10px 10px;
  animation: inbox-glyph-spin 2.4s linear infinite;
}

@keyframes inbox-glyph-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .inbox-glyph-spin {
    animation: none;
  }
}
</style>
