<template>
  <div class="inbox-row" :class="{ 'is-swiping': offset !== 0 }">
    <div v-if="canDismiss" class="inbox-row-swipe is-left is-dismiss" :class="{ 'is-shown': offset < 0 }" aria-hidden="true">
      <X />
      <span>Dismiss</span>
    </div>
    <div v-if="doneAction" class="inbox-row-swipe is-right" :class="[doneAction === 'mark_done' ? 'is-done' : 'is-undone', { 'is-shown': offset > 0 }]" aria-hidden="true">
      <Check v-if="doneAction === 'mark_done'" />
      <RotateCcw v-else />
      <span>{{ doneAction === 'mark_done' ? 'Done' : 'Not done' }}</span>
    </div>
    <div
      class="inbox-row-face"
      :style="offset !== 0 ? { transform: `translateX(${offset}px)`, transition: 'none' } : undefined"
      @touchstart="gestures.onTouchStart"
      @touchmove="gestures.onTouchMove"
      @touchend="gestures.onTouchEnd"
      @touchcancel="gestures.reset"
    >
      <button
        class="inbox-row-main"
        type="button"
        :aria-label="label || undefined"
        :aria-expanded="expandable ? expanded : undefined"
        @click="onClick"
        @contextmenu="gestures.onContextMenu"
      >
        <InboxGlyph :state="state" class="inbox-row-glyph" />
        <span class="inbox-row-copy">
          <span class="inbox-row-top">
            <span class="inbox-row-title">{{ title }}</span>
            <span class="inbox-row-when">
              <kbd v-if="shortcut" class="inbox-row-shortcut" :aria-label="`Command ${shortcut}`">⌘{{ shortcut }}</kbd>
              <span v-if="unread" class="inbox-row-dot" />
              <span v-if="unread" class="sr-only">Unread,</span>
              <span>{{ time }}</span>
            </span>
          </span>
          <span class="inbox-row-line" :class="{ 'has-more': hasActions }">
            <span class="inbox-row-state" :class="`is-${tone}`">{{ stateLabel }}</span>
            <template v-if="context"><span class="inbox-row-sep" aria-hidden="true"> · </span><span class="inbox-row-context">{{ context }}</span></template>
            <template v-if="update"><span class="inbox-row-sep" aria-hidden="true"> · </span><span>{{ update }}</span></template>
          </span>
        </span>
      </button>
      <div v-if="hasActions || doneAction || boardAction" class="inbox-row-tools">
        <button
          v-if="boardAction"
          class="inbox-row-tool is-hover-only"
          type="button"
          :aria-label="`View board for ${title}`"
          title="View board"
          @click.stop="emit('viewBoard')"
        >
          <SquareKanban />
        </button>
        <button
          v-if="doneAction"
          class="inbox-row-tool is-hover-only"
          :class="{ 'is-done': doneAction === 'mark_done' }"
          type="button"
          :aria-label="`${doneAction === 'mark_done' ? 'Mark done' : 'Mark not done'}: ${title}`"
          :title="doneAction === 'mark_done' ? 'Mark done' : 'Mark not done'"
          @click.stop="emit('toggleDone')"
        >
          <Check v-if="doneAction === 'mark_done'" />
          <RotateCcw v-else />
        </button>
        <button
          v-if="hasActions"
          class="inbox-row-tool inbox-row-more"
          type="button"
          :aria-label="`More actions for ${title}`"
          title="More actions"
          @click.stop="emit('actions')"
        >
          <MoreHorizontal />
        </button>
      </div>
    </div>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Check, MoreHorizontal, RotateCcw, SquareKanban, X } from '@lucide/vue'
import { INBOX_STATE_TONES, type InboxState } from '../../../utils/notificationActivity'
import InboxGlyph from './InboxGlyph.vue'
import { useRowGestures } from './useRowGestures'

/**
 * One inbox row in Claude Duet's style: a status glyph, the title on up to two lines with
 * its time, then "<state> · <latest update>". Tap opens it. On a phone a long press asks
 * for its actions, a swipe to the left dismisses it and a swipe to the right marks it
 * done; with a mouse the same show as buttons on hover, and the … button is always there.
 */
const props = withDefaults(defineProps<{
  state: InboxState
  stateLabel: string
  title: string
  update?: string
  /** The project board the row belongs to, named before the update. */
  context?: string
  time: string
  unread?: boolean
  /** The main button's accessible name, when its text alone would not say what tapping does. */
  label?: string
  hasActions?: boolean
  /** A swipe to the left dismisses the row. */
  canDismiss?: boolean
  /** A swipe to the right (or the hover button) marks the chat done, or not done. */
  doneAction?: 'mark_done' | 'mark_not_done'
  /** A hover button opens the row's project board. */
  boardAction?: boolean
  /** The row's ⌘ number, shown with a mouse. */
  shortcut?: number
  /** Tapping opens an answer under the row instead of the chat. */
  expandable?: boolean
  expanded?: boolean
}>(), { update: '', context: '', unread: false, label: '', hasActions: false, canDismiss: false, boardAction: false, shortcut: 0, expandable: false, expanded: false })

const emit = defineEmits<{
  (event: 'open'): void
  (event: 'actions'): void
  (event: 'dismiss'): void
  (event: 'toggleDone'): void
  (event: 'viewBoard'): void
}>()

const tone = computed(() => INBOX_STATE_TONES[props.state])

const gestures = useRowGestures({
  canLongPress: () => props.hasActions,
  canSwipe: (direction) => direction === 'left' ? props.canDismiss : Boolean(props.doneAction),
  onLongPress: () => emit('actions'),
  onSwipe: (direction) => direction === 'left' ? emit('dismiss') : emit('toggleDone'),
})
const offset = gestures.offset

function onClick(): void {
  if (gestures.swallowsClick()) return
  emit('open')
}
</script>

<style scoped>
.inbox-row {
  position: relative;
  overflow: hidden;
  -webkit-touch-callout: none;
  user-select: none;
}

.inbox-row-swipe {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  font-weight: 600;
  opacity: 0;
  transition: opacity 120ms ease;
}

.inbox-row-swipe.is-shown {
  opacity: 1;
}

.inbox-row-swipe.is-left {
  justify-content: flex-end;
  padding-right: 20px;
}

.inbox-row-swipe.is-right {
  justify-content: flex-start;
  padding-left: 20px;
}

.inbox-row-swipe.is-dismiss {
  background: color-mix(in srgb, var(--status-danger) 22%, var(--inbox-bg, var(--content-bg)));
  color: var(--status-danger);
}

.inbox-row-swipe.is-done {
  background: color-mix(in srgb, var(--status-ready) 22%, var(--inbox-bg, var(--content-bg)));
  color: var(--status-ready);
}

.inbox-row-swipe.is-undone {
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.inbox-row-swipe svg {
  width: 18px;
  height: 18px;
}

.inbox-row-face {
  position: relative;
  background: var(--inbox-bg, var(--content-bg));
  touch-action: pan-y;
  transition: transform 180ms ease;
}

.inbox-row-main {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 14px;
  padding: 12px 16px;
  text-align: left;
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
  transition: background-color 120ms ease;
}

.inbox-row-main:active {
  background: var(--surface-hover);
}

.inbox-row-main:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.inbox-row-glyph {
  margin-top: 1px;
}

.inbox-row-copy {
  display: block;
  min-width: 0;
  flex: 1;
}

.inbox-row-top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.inbox-row-title {
  display: -webkit-box;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: var(--inbox-title-size, 17px);
  font-weight: 600;
  line-height: 22px;
  letter-spacing: -0.005em;
  overflow-wrap: anywhere;
}

.inbox-row-when {
  display: inline-flex;
  height: 22px;
  flex: none;
  align-items: center;
  gap: 8px;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  font-variant-numeric: tabular-nums;
}

.inbox-row-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--status-unread);
}

/* The ⌘ number is a keyboard hint, so only a mouse-and-keyboard screen shows it. */
.inbox-row-shortcut {
  display: none;
  min-width: 26px;
  height: 18px;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: 6px;
  background: var(--surface-hover);
  color: var(--text-tertiary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}

/* One line, faded out at the end like Duet's, rather than cut with an ellipsis. */
.inbox-row-line {
  display: block;
  margin-top: 3px;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  line-height: 20px;
  white-space: nowrap;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
}

.inbox-row-line.has-more {
  margin-right: 30px;
}

.inbox-row-context {
  color: var(--text-secondary);
}

.inbox-row-state.is-working {
  color: var(--status-working, #6da7ec);
}

.inbox-row-state.is-ready {
  color: var(--status-ready);
}

.inbox-row-state.is-attention {
  color: var(--status-attention);
}

.inbox-row-state.is-danger {
  color: var(--status-danger);
}

/* On a phone only the … button shows, at the bottom right as in round one. */
.inbox-row-tools {
  position: absolute;
  right: 4px;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 2px;
}

.inbox-row-tool {
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-faint);
  -webkit-tap-highlight-color: transparent;
}

.inbox-row-tool.is-hover-only {
  display: none;
}

.inbox-row-more {
  opacity: 0.7;
}

.inbox-row-tool:active {
  opacity: 1;
  background: var(--surface-hover);
  color: var(--text-primary);
}

.inbox-row-tool:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.inbox-row-tool svg {
  width: 16px;
  height: 16px;
}

/* With a mouse: a hover lights the row, its ⌘ number shows, and its buttons appear
   over the time at the top right. */
@media (hover: hover) and (pointer: fine) {
  .inbox-row-main:hover {
    background: var(--surface-hover);
  }

  .inbox-row-shortcut {
    display: inline-flex;
  }

  .inbox-row-line.has-more {
    margin-right: 0;
  }

  .inbox-row-tools {
    top: 8px;
    right: 10px;
    bottom: auto;
    gap: 4px;
    padding-left: 24px;
    background: linear-gradient(to right, transparent, var(--surface-hover) 24px);
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }

  .inbox-row-face:hover .inbox-row-tools,
  .inbox-row-face:focus-within .inbox-row-tools {
    opacity: 1;
    pointer-events: auto;
  }

  .inbox-row-face:focus-within:not(:hover) .inbox-row-tools {
    background: linear-gradient(to right, transparent, var(--inbox-bg, var(--content-bg)) 24px);
  }

  .inbox-row-tool,
  .inbox-row-tool.is-hover-only {
    display: inline-flex;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    background: var(--inbox-bg, var(--content-bg));
    box-shadow: inset 0 0 0 1px var(--border-subtle);
    color: var(--text-secondary);
    opacity: 1;
  }

  .inbox-row-tool:hover {
    background: var(--surface-active);
    color: var(--text-primary);
  }

  .inbox-row-tool.is-done:hover {
    color: var(--status-ready);
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
