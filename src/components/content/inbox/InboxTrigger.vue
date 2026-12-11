<template>
  <button class="inbox-trigger" type="button">
    <Bell class="inbox-trigger-bell" aria-hidden="true" />
    <span v-if="needsYou > 0" class="inbox-trigger-count" aria-hidden="true">{{ needsYou > 9 ? '9+' : needsYou }}</span>
    <span v-if="unread" class="inbox-trigger-dot" :class="{ 'is-beside-count': needsYou > 0 }" aria-hidden="true" />
    <span v-if="running" class="inbox-trigger-ring" aria-hidden="true">
      <svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="19 7.7" /></svg>
    </span>
    <span v-if="alert" class="inbox-trigger-alert" aria-hidden="true">!</span>
  </button>
</template>

<script setup lang="ts">
import { Bell } from '@lucide/vue'

/**
 * The round bell that opens the inbox, 40 px like the header's other round buttons. An
 * amber count when chats need you, an orange dot when something is unread, a small
 * turning blue ring while work runs, and a small amber "!" while Codex or Claude cannot
 * run chats. The panel gives it its accessible name.
 */
withDefaults(defineProps<{ running: boolean; needsYou: number; unread: boolean; alert?: boolean }>(), { alert: false })
</script>

<style scoped>
.inbox-trigger {
  position: relative;
  display: inline-flex;
  width: 40px;
  height: 40px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
}

.inbox-trigger:active {
  background: var(--surface-hover);
}

.inbox-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.inbox-trigger-bell {
  width: 20px;
  height: 20px;
}

.inbox-trigger-count {
  position: absolute;
  top: -4px;
  right: -5px;
  display: inline-flex;
  min-width: 19px;
  height: 19px;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: var(--radius-pill);
  background: var(--status-attention);
  box-shadow: 0 0 0 2px var(--content-bg);
  color: var(--content-bg);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.inbox-trigger-dot {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 10px;
  height: 10px;
  border-radius: var(--radius-pill);
  background: var(--status-unread);
  box-shadow: 0 0 0 2px var(--content-bg);
}

/* With a count in the corner, the unread dot moves to the other top corner. */
.inbox-trigger-dot.is-beside-count {
  right: auto;
  left: 2px;
}

.inbox-trigger-ring {
  position: absolute;
  right: -3px;
  bottom: -3px;
  display: inline-flex;
  width: 18px;
  height: 18px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--content-bg);
  color: var(--status-working, #6da7ec);
}

.inbox-trigger-ring svg {
  animation: inbox-trigger-spin 1.1s linear infinite;
}

/* Bottom left, across from the running ring. */
.inbox-trigger-alert {
  position: absolute;
  bottom: -3px;
  left: -3px;
  display: inline-flex;
  width: 16px;
  height: 16px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--status-attention);
  box-shadow: 0 0 0 2px var(--content-bg);
  color: var(--content-bg);
  font-size: 11px;
  font-weight: 800;
  line-height: 1;
}

@keyframes inbox-trigger-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .inbox-trigger-ring svg {
    animation: none;
  }
}

/* The desktop panel opens over the bell; its marks would peek out past the panel's corner. */
@media (min-width: 768px) {
  .inbox-trigger.is-covered {
    visibility: hidden;
  }
}
</style>
