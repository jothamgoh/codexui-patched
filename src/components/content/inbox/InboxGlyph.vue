<template>
  <span class="inbox-glyph" :class="[`is-${tone}`, { 'is-check': glyph === 'check' }]" aria-hidden="true" :data-glyph="glyph">
    <Lightbulb v-if="glyph === 'bulb'" class="inbox-glyph-icon" />
    <Hourglass v-else-if="glyph === 'hourglass'" class="inbox-glyph-icon" />
    <Repeat v-else-if="glyph === 'repeat'" class="inbox-glyph-icon" />
    <svg v-else viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle v-if="glyph === 'ring'" class="inbox-glyph-spin" cx="10" cy="10" r="7.5" stroke-dasharray="3.2 2.7" />
      <circle v-else-if="glyph === 'dotted'" cx="10" cy="10" r="7.5" stroke-width="1.8" stroke-dasharray="0.1 3.8" />
      <template v-else-if="glyph === 'paused'">
        <circle cx="10" cy="10" r="7.5" stroke-width="1.8" stroke-dasharray="0.1 3.8" />
        <path d="M8.4 7.6v4.8M11.6 7.6v4.8" stroke-width="1.8" />
      </template>
      <template v-else-if="glyph === 'check'">
        <circle cx="10" cy="10" r="8.25" stroke-width="1.6" />
        <path d="M6.6 10.2l2.4 2.4 4.5-4.8" stroke-width="1.6" />
      </template>
      <template v-else-if="glyph === 'gap'">
        <circle cx="10" cy="10" r="7.5" stroke-opacity="0.28" />
        <circle cx="10" cy="10" r="7.5" stroke-dasharray="40 7.2" transform="rotate(-90 10 10)" />
      </template>
      <rect v-else-if="glyph === 'box'" x="2.5" y="2.5" width="15" height="15" rx="4.5" stroke-width="1.8" />
      <template v-else>
        <circle cx="10" cy="10" r="7.5" />
        <path v-if="glyph === 'half'" d="M10 5.6a4.4 4.4 0 0 1 0 8.8z" fill="currentColor" stroke="none" />
        <template v-else-if="glyph === 'alert'">
          <path d="M10 6.4v4.3" />
          <circle cx="10" cy="13.5" r="1.05" fill="currentColor" stroke="none" />
        </template>
        <path v-else-if="glyph === 'clock'" d="M10 6.3V10l2.5 1.6" stroke-width="1.8" />
      </template>
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Hourglass, Lightbulb, Repeat } from '@lucide/vue'
import { TASK_STATE_GLYPHS, TASK_STATE_TONES, type TaskState } from '../../../utils/taskStates'

/**
 * The 20 px mark that leads a task or card row, as Claude Duet draws each state (taskStates.ts
 * TASK_STATE_GLYPHS): a turning blue dashed ring while working, an amber ring half filled when it
 * needs input, a green ring with a faint gap when it is ready for review, a dotted grey ring for an
 * idle task, the same with two bars while paused at a usage limit, a red ring with "!" when it
 * failed, a grey clock while put off, a quiet grey check circle once done, and a plain grey ring for
 * a note. Chats' rows borrow the marks for their own live states.
 */
const props = defineProps<{ state: TaskState }>()

const glyph = computed(() => TASK_STATE_GLYPHS[props.state])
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

.inbox-glyph-icon {
  stroke-width: 1.7;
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

/* Done: Duet's muted check circle, a shade above the faint rings. */
.inbox-glyph.is-check {
  color: var(--text-tertiary);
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
