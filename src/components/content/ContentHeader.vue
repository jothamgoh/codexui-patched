<template>
  <header class="content-header" :class="{ 'is-phone': isMobile, 'is-overlay': isMobile && overlay }">
    <div class="content-leading">
      <slot name="leading" />
    </div>
    <div class="content-title-group">
      <div class="content-title-pill" :class="{ 'is-hidden': isMobile && hideTitle }">
        <h1 class="content-title">{{ title }}</h1>
        <div v-if="$slots.meta" class="content-meta">
          <slot name="meta" />
        </div>
      </div>
    </div>
    <div class="content-actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
import { useMobile } from '../../composables/useMobile'

withDefaults(defineProps<{
  title: string
  /** Phones: float over the content, which scrolls under a fade, instead of taking a row. */
  overlay?: boolean
  /** Phones: keep the title for screen readers only, for a screen that shows its own heading. */
  hideTitle?: boolean
}>(), {
  overlay: false,
  hideTitle: false,
})

const { isMobile } = useMobile()
</script>

<style scoped>
@reference "tailwindcss";

.content-header {
  @apply relative z-10 w-full min-h-12 sm:min-h-14 flex items-center gap-2 sm:gap-3 px-2 sm:px-3 pt-3 sm:pt-4 pb-2 bg-white;
}

.content-title-group {
  @apply min-w-0 flex-1;
}

.content-title {
  @apply m-0 truncate text-base font-semibold leading-6 text-slate-900 max-sm:text-xs max-sm:font-medium;
}

.content-meta {
  @apply min-w-0;
}

.content-actions {
  @apply flex items-center justify-end gap-1;
}

.content-leading {
  @apply flex items-center gap-1;
}

/*
 * Phones, after Claude Duet: no bar. Round buttons and a title pill float over the content,
 * which fades out under them. The header itself lets taps through to the content between them.
 */
.content-header.is-phone {
  z-index: 20;
  min-height: 0;
  gap: 8px;
  padding: max(8px, env(safe-area-inset-top, 0px)) 12px 8px;
  background: transparent;
  pointer-events: none;
}

.content-header.is-phone.is-overlay {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
}

.content-header.is-phone.is-overlay::before {
  content: '';
  position: absolute;
  inset: 0 0 -28px;
  z-index: -1;
  background: linear-gradient(to bottom, var(--content-bg) 0%, var(--content-bg) 52%, transparent 100%);
  pointer-events: none;
}

.content-header.is-phone .content-leading,
.content-header.is-phone .content-actions {
  flex: none;
  gap: 6px;
  pointer-events: auto;
}

.content-header.is-phone .content-title-group {
  display: flex;
  justify-content: center;
}

.content-header.is-phone .content-title-pill {
  display: flex;
  min-width: 0;
  max-width: 100%;
  min-height: 44px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 4px 14px;
  border-radius: 22px;
  background: var(--float-bg);
  box-shadow: 0 0 0 1px var(--float-border), var(--shadow-float);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  pointer-events: auto;
}

.content-header.is-phone .content-title-pill.is-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.content-header.is-phone .content-title {
  max-width: 100%;
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
  color: var(--text-primary);
  text-align: center;
}

.content-header.is-phone .content-meta {
  display: flex;
  max-width: 100%;
  justify-content: center;
}
</style>
