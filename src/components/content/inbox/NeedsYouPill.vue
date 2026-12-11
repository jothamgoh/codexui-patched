<template>
  <Teleport to="body">
    <Transition name="needs-you-pill">
      <button
        v-if="title"
        class="needs-you-pill"
        type="button"
        :aria-label="`${agent} needs you in ${title}. Open that chat.`"
        @click="emit('open')"
      >
        <span class="needs-you-pill-dot" aria-hidden="true" />
        <span class="needs-you-pill-lead">{{ agent }} needs you</span>
        <span class="needs-you-pill-sep" aria-hidden="true">·</span>
        <span class="needs-you-pill-title">{{ title }}</span>
      </button>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * Claude Duet's "Claude needs you" pill: while one chat is open, another chat waits for
 * an approval or an answer. It floats just under the header, clear of the composer.
 */
defineProps<{ agent: 'Claude' | 'Codex'; title: string }>()
const emit = defineEmits<{ (event: 'open'): void }>()
</script>

<style scoped>
.needs-you-pill {
  position: fixed;
  z-index: 45;
  top: calc(env(safe-area-inset-top, 0px) + 68px);
  left: 50%;
  display: inline-flex;
  max-width: calc(100vw - 32px);
  height: 40px;
  align-items: center;
  gap: 6px;
  padding: 0 16px 0 14px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
  font-size: 15px;
  line-height: 20px;
  white-space: nowrap;
  transform: translateX(-50%);
  -webkit-tap-highlight-color: transparent;
}

/* A 44 px target, though the pill is drawn 40 px tall. */
.needs-you-pill::before {
  content: '';
  position: absolute;
  inset: -2px 0;
}

.needs-you-pill:active {
  background: var(--surface-hover);
}

.needs-you-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.needs-you-pill-dot {
  width: 9px;
  height: 9px;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--status-attention);
}

.needs-you-pill-dot + .needs-you-pill-lead {
  margin-left: 2px;
}

.needs-you-pill-lead {
  flex: none;
  font-weight: 600;
}

.needs-you-pill-sep {
  flex: none;
  color: var(--text-tertiary);
}

.needs-you-pill-title {
  min-width: 0;
  overflow: hidden;
  color: var(--text-secondary);
  text-overflow: ellipsis;
}

.needs-you-pill-enter-active,
.needs-you-pill-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.needs-you-pill-enter-from,
.needs-you-pill-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}

@media (prefers-reduced-motion: reduce) {
  .needs-you-pill-enter-active,
  .needs-you-pill-leave-active {
    transition: none;
  }
}
</style>
