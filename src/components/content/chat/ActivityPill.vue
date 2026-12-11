<script setup lang="ts">
import BackgroundWorkMark from '../BackgroundWorkMark.vue'

defineProps<{
  label: string
  /** The reply is done and only background work runs: a still mark instead of the live dot. */
  background?: boolean
}>()
</script>

<template>
  <p class="activity-pill" :class="{ 'is-background': background }" data-activity-pill>
    <BackgroundWorkMark v-if="background" class="activity-pill-mark" />
    <span v-else class="activity-pill-dot" aria-hidden="true" />
    <span class="activity-pill-label">{{ label }}</span>
  </p>
</template>

<style scoped>
.activity-pill {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 10px;
  max-width: 100%;
  min-height: 40px;
  margin: 0;
  padding: 0 18px 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-size: 0.9375rem;
  line-height: 1.3;
}

.activity-pill-dot {
  flex: none;
  width: 12px;
  height: 10px;
  border-radius: 999px;
  background: var(--brand);
  animation: activity-pill-breathe 1.6s ease-in-out infinite;
}

.activity-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-pill.is-background {
  color: var(--text-tertiary);
}

.activity-pill-mark {
  color: var(--text-tertiary);
}

@keyframes activity-pill-breathe {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.8); }
}

@media (prefers-reduced-motion: reduce) {
  .activity-pill-dot { animation: none; }
}
</style>
