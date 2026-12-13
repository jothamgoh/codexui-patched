<template>
  <nav class="phone-tab-bar" aria-label="Tabs">
    <div class="phone-tab-pill">
      <button
        v-for="tab in TABS"
        :key="tab.id"
        type="button"
        class="phone-tab"
        :class="{ 'is-active': tab.id === active }"
        :aria-current="tab.id === active ? 'page' : undefined"
        :aria-label="labelFor(tab)"
        :title="tab.label"
        @click="emit('select', tab.id)"
      >
        <component :is="tab.icon" class="phone-tab-icon" aria-hidden="true" />
        <span v-if="dots[tab.id]" class="phone-tab-dot" :class="`is-${dots[tab.id]}`" aria-hidden="true" />
      </button>
    </div>
  </nav>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import { LaptopMinimal, ListChecks, MessageCircle } from '@lucide/vue'
import type { PhoneTab } from '../../../utils/appRoutes'

/**
 * Duet's tab bar: a floating pill with Chat (the channel's conversation), Tasks, and Chats (the
 * Mac mini's chats). A small dot on a tab says it has news: amber when something needs Jo,
 * orange when something is unread, and Duet's working blue, softly pulsing, while a channel works
 * (the Chat tab, since Chats doesn't list a channel's chat).
 */
const props = withDefaults(defineProps<{
  active: PhoneTab | null
  dots?: Partial<Record<PhoneTab, 'attention' | 'unread' | 'working'>>
}>(), { dots: () => ({}) })

const emit = defineEmits<{ (event: 'select', tab: PhoneTab): void }>()

const TABS: Array<{ id: PhoneTab; label: string; icon: Component }> = [
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'tasks', label: 'Tasks', icon: ListChecks },
  { id: 'chats', label: 'Chats', icon: LaptopMinimal },
]

const DOT_WORDS = { attention: 'needs you', unread: 'unread', working: 'working' } as const

function labelFor(tab: { id: PhoneTab; label: string }): string {
  const dot = props.dots[tab.id]
  return dot ? `${tab.label}, ${DOT_WORDS[dot]}` : tab.label
}
</script>

<style scoped>
.phone-tab-bar {
  position: relative;
  z-index: 25;
  display: flex;
  flex: none;
  justify-content: center;
  padding: 6px 16px calc(env(safe-area-inset-bottom, 0px) + 8px);
  background: var(--content-bg);
}

.phone-tab-pill {
  display: grid;
  width: 100%;
  max-width: 420px;
  height: 60px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  gap: 4px;
  padding: 5px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  box-shadow: 0 0 0 1px var(--float-border), var(--shadow-float);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
}

.phone-tab {
  position: relative;
  display: inline-flex;
  height: 50px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  -webkit-tap-highlight-color: transparent;
  transition: background-color 160ms ease, color 160ms ease;
}

.phone-tab.is-active {
  background: var(--surface-active);
  box-shadow: inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
}

.phone-tab:active {
  background: var(--surface-hover);
}

.phone-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.phone-tab-icon {
  width: 24px;
  height: 24px;
  stroke-width: 1.75;
}

.phone-tab.is-active .phone-tab-icon {
  stroke-width: 2.1;
}

.phone-tab-dot {
  position: absolute;
  top: 9px;
  left: calc(50% + 9px);
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  box-shadow: 0 0 0 2px var(--float-bg);
}

.phone-tab-dot.is-unread {
  background: var(--status-unread, var(--brand));
}

.phone-tab-dot.is-attention {
  background: var(--status-attention);
}

/* The header's working dot: blue, with a ring that softly grows and fades. */
.phone-tab-dot.is-working {
  background: var(--status-working);
}

.phone-tab-dot.is-working::after {
  position: absolute;
  inset: -3px;
  border: 1.5px solid var(--status-working);
  border-radius: inherit;
  content: '';
  opacity: 0;
  animation: phone-tab-dot-pulse 2s ease-out infinite;
}

@keyframes phone-tab-dot-pulse {
  0% { opacity: 0.7; transform: scale(0.6); }
  80%, 100% { opacity: 0; transform: scale(1.4); }
}

@media (prefers-reduced-motion: reduce) {
  .phone-tab-dot.is-working::after {
    animation: none;
  }
}
</style>
