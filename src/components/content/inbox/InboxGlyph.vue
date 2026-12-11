<template>
  <span class="inbox-glyph" :class="`is-${tone}`" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle v-if="shape === 'ring'" class="inbox-glyph-spin" cx="10" cy="10" r="7.5" stroke-dasharray="35 12.1" />
      <template v-else>
        <circle cx="10" cy="10" r="7.5" />
        <circle v-if="shape === 'dot'" cx="10" cy="10" r="3" fill="currentColor" stroke="none" />
        <path v-else-if="shape === 'check'" d="M6.9 10.2l2.2 2.2 4-4.4" />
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
import { INBOX_STATE_TONES, type InboxState } from '../../../utils/notificationActivity'

/**
 * The 20 px status mark that leads an inbox row, as in Claude Duet: a turning green
 * ring while working, amber when it needs you, a green check when it is ready, a grey
 * check once done, and red when it failed.
 */
const props = defineProps<{ state: InboxState }>()

const shape = computed(() => ({
  working: 'ring',
  needs_ok: 'dot',
  needs_answer: 'dot',
  ready: 'check',
  done: 'check',
  failed: 'alert',
  paused: 'pause',
} as const)[props.state])

const tone = computed(() => INBOX_STATE_TONES[props.state])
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

.inbox-glyph-spin {
  transform-origin: 10px 10px;
  animation: inbox-glyph-spin 1.1s linear infinite;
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
