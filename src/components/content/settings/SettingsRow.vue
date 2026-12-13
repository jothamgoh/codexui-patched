<template>
  <button
    v-if="kind === 'switch'"
    type="button"
    class="settings-row"
    role="switch"
    :aria-checked="checked"
    :disabled="disabled"
    @click="emit('toggle')"
  >
    <component :is="icon" v-if="icon" class="settings-row-icon" aria-hidden="true" />
    <span class="settings-row-copy">
      <span class="settings-row-title">{{ title }}</span>
      <span v-if="description" class="settings-row-description">{{ description }}</span>
    </span>
    <span class="settings-row-switch" :data-on="checked" aria-hidden="true"><span class="settings-row-thumb" /></span>
  </button>
  <button v-else-if="kind === 'link'" type="button" class="settings-row" :disabled="disabled" @click="emit('open')">
    <component :is="icon" v-if="icon" class="settings-row-icon" aria-hidden="true" />
    <span class="settings-row-copy">
      <span class="settings-row-title">{{ title }}</span>
      <span v-if="description" class="settings-row-description">{{ description }}</span>
    </span>
    <span v-if="value" class="settings-row-value" :data-tone="tone || undefined">{{ value }}</span>
    <ChevronRight class="settings-row-chevron" aria-hidden="true" />
  </button>
  <div v-else class="settings-row is-static">
    <component :is="icon" v-if="icon" class="settings-row-icon" aria-hidden="true" />
    <span class="settings-row-copy">
      <span class="settings-row-title">{{ title }}</span>
      <span v-if="description" class="settings-row-description">{{ description }}</span>
    </span>
    <slot />
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import { ChevronRight } from '@lucide/vue'

/**
 * One row of Settings, as Claude Duet draws them: an icon, the setting's name with a line under it,
 * and on the right a switch, a value with ›, or a control of its own (the default slot).
 */
withDefaults(defineProps<{
  kind?: 'switch' | 'link' | 'static'
  icon?: Component
  title: string
  description?: string
  /** A link's value, on the right before ›: "11:00 PM to 8:00 AM". */
  value?: string
  /** A value that needs Jo, in amber. */
  tone?: '' | 'attention'
  checked?: boolean
  disabled?: boolean
}>(), { kind: 'static', icon: undefined, description: '', value: '', tone: '', checked: false, disabled: false })

const emit = defineEmits<{ (event: 'toggle'): void; (event: 'open'): void }>()
</script>

<style scoped>
.settings-row {
  display: flex;
  width: 100%;
  min-height: 56px;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

button.settings-row:active:not(:disabled) {
  background: var(--surface-hover);
}

button.settings-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

button.settings-row:disabled {
  cursor: not-allowed;
}

button.settings-row:disabled .settings-row-copy,
button.settings-row:disabled .settings-row-switch {
  opacity: 0.5;
}

.settings-row-icon {
  width: 22px;
  height: 22px;
  flex: none;
  align-self: flex-start;
  margin-top: 1px;
  color: var(--text-secondary);
  stroke-width: 1.75;
}

.settings-row-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}

.settings-row-title {
  font-size: 16px;
  line-height: 22px;
}

.settings-row-description {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.settings-row-value {
  flex: none;
  max-width: 50%;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-row-value[data-tone='attention'] {
  color: var(--status-attention);
}

.settings-row-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  margin-left: -6px;
  color: var(--text-tertiary);
}

/* A 51 × 31 switch, as iOS draws one. */
.settings-row-switch {
  position: relative;
  display: inline-flex;
  width: 51px;
  height: 31px;
  flex: none;
  padding: 2px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  transition: background-color 160ms ease;
}

.settings-row-switch[data-on='true'] {
  background: var(--status-ready);
}

.settings-row-thumb {
  width: 27px;
  height: 27px;
  border-radius: var(--radius-pill);
  background: #fff;
  box-shadow: 0 2px 4px rgb(0 0 0 / 0.2);
  transition: transform 160ms ease;
}

.settings-row-switch[data-on='true'] .settings-row-thumb {
  transform: translateX(20px);
}

@media (prefers-reduced-motion: reduce) {
  .settings-row-switch,
  .settings-row-thumb {
    transition: none;
  }
}

@media (hover: hover) {
  button.settings-row:hover:not(:disabled) {
    background: var(--surface-hover);
  }
}
</style>
