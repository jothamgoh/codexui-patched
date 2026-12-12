<template>
  <header class="content-header" :class="{ 'is-phone': isMobile, 'is-overlay': isMobile && overlay }">
    <div class="content-leading">
      <slot name="leading" />
    </div>
    <div class="content-title-group">
      <div class="content-title-pill" :class="{ 'is-hidden': hideTitle, 'is-clickable': titleClickable }">
        <h1 class="content-title">
          <button
            v-if="titleClickable"
            type="button"
            class="content-title-button"
            aria-haspopup="dialog"
            :title="titleHint || undefined"
            :aria-label="titleHint ? `${title}: ${titleHint}` : undefined"
            @click="emit('title-click')"
          ><slot name="title">{{ title }}</slot></button>
          <template v-else><slot name="title">{{ title }}</slot></template>
        </h1>
        <ChevronDown v-if="titleClickable && !isMobile && !hideTitleChevron" class="content-title-chevron" aria-hidden="true" />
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
import { ChevronDown } from '@lucide/vue'
import { useMobile } from '../../composables/useMobile'

withDefaults(defineProps<{
  title: string
  /** Phones: float over the content, which scrolls under a fade, instead of taking a row. */
  overlay?: boolean
  /** Keep the title for screen readers only, for a screen that shows its own heading. */
  hideTitle?: boolean
  /** The title (and its pill) is a button, for a chat's details. */
  titleClickable?: boolean
  titleHint?: string
  /** The line under the title carries its own ▾, as Tasks' channel does. */
  hideTitleChevron?: boolean
}>(), {
  overlay: false,
  hideTitle: false,
  titleClickable: false,
  titleHint: '',
  hideTitleChevron: false,
})

const emit = defineEmits<{ 'title-click': [] }>()

const { isMobile } = useMobile()
</script>

<style scoped>
@reference "tailwindcss";

/*
 * Wide screens, after Claude Duet: no bar or border. The title sits centred over the conversation
 * with its "folder · status" line, between round buttons, and the page fades in under it.
 */
.content-header {
  @apply relative z-10 w-full;
  display: grid;
  grid-template-columns: minmax(min-content, 1fr) minmax(0, auto) minmax(min-content, 1fr);
  align-items: center;
  gap: 12px;
  min-height: 3.75rem;
  padding: 10px 14px 6px;
  background: var(--content-bg);
}

.content-header:not(.is-phone)::after {
  content: '';
  position: absolute;
  top: 100%;
  right: 0;
  left: 0;
  height: 16px;
  background: linear-gradient(to bottom, var(--content-bg), transparent);
  pointer-events: none;
}

.content-title-group {
  @apply min-w-0;
  display: flex;
  justify-content: center;
}

.content-title-pill {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, auto) auto;
  align-items: center;
  justify-items: center;
  column-gap: 4px;
  min-width: 0;
  max-width: 100%;
  padding: 4px 12px;
  border-radius: 16px;
  transition: background-color 160ms ease;
}

.content-title-pill.is-clickable:hover {
  background: var(--surface-hover);
}

.content-title {
  @apply m-0 min-w-0 max-w-full truncate text-[15px] font-semibold leading-5;
  color: var(--text-primary);
}

/*
 * The whole pill answers a click on the title. The button is as wide as the title can be, so a
 * long title ends in "…" instead of being clipped mid-word by the heading around it.
 */
.content-title-button {
  display: block;
  max-width: 100%;
  overflow: hidden;
  font: inherit;
  color: inherit;
  text-align: inherit;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.content-title-button::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}

.content-title-button:focus-visible {
  outline: none;
}

.content-title-pill:has(.content-title-button:focus-visible) {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.content-title-chevron {
  width: 14px;
  height: 14px;
  color: var(--text-tertiary);
}

.content-meta {
  @apply min-w-0 max-w-full;
  display: flex;
  grid-column: 1 / -1;
  justify-content: center;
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
  display: flex;
  min-height: 0;
  gap: 6px;
  padding: max(8px, env(safe-area-inset-top, 0px)) 10px 8px;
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
  flex: 1 1 0;
}

.content-header.is-phone .content-title-pill {
  display: flex;
  min-width: 0;
  max-width: 100%;
  min-height: 40px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 3px 14px;
  border-radius: 20px;
  background: var(--float-bg);
  box-shadow: 0 0 0 1px var(--float-border), var(--shadow-float);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  pointer-events: auto;
}

.content-header.is-phone .content-title-pill.is-clickable:active {
  background: var(--surface-hover);
}

.content-title-pill.is-hidden {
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
