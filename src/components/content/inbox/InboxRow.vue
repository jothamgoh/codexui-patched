<template>
  <div class="inbox-row" :class="{ 'is-swiping': offset < 0 }">
    <div v-if="swipeable" class="inbox-row-dismiss" aria-hidden="true">
      <X />
      <span>Dismiss</span>
    </div>
    <div
      class="inbox-row-face"
      :style="offset < 0 ? { transform: `translateX(${offset}px)`, transition: 'none' } : undefined"
      @touchstart="onTouchStart"
      @touchmove="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="reset"
    >
      <button
        class="inbox-row-main"
        type="button"
        :aria-label="label || undefined"
        @click="onClick"
        @contextmenu="onContextMenu"
      >
        <InboxGlyph :state="state" class="inbox-row-glyph" />
        <span class="inbox-row-copy">
          <span class="inbox-row-top">
            <span class="inbox-row-title">{{ title }}</span>
            <span class="inbox-row-when">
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
      <button
        v-if="hasActions"
        class="inbox-row-more"
        type="button"
        :aria-label="`More actions for ${title}`"
        @click.stop="emit('actions')"
      >
        <MoreHorizontal />
      </button>
    </div>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { MoreHorizontal, X } from '@lucide/vue'
import { INBOX_STATE_TONES, type InboxState } from '../../../utils/notificationActivity'
import InboxGlyph from './InboxGlyph.vue'

/**
 * One phone inbox row in Claude Duet's style: a status glyph, the title on up to two
 * lines with its time, then "<state> · <latest update>". Tap opens it; a long press or
 * the … button asks for its actions; a swipe to the left dismisses it.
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
  swipeable?: boolean
}>(), { update: '', context: '', unread: false, label: '', hasActions: false, swipeable: false })

const emit = defineEmits<{
  (event: 'open'): void
  (event: 'actions'): void
  (event: 'dismiss'): void
}>()

const LONG_PRESS_MS = 550
const MOVE_SLOP = 8
const DISMISS_AT = -64
const MAX_PULL = -96

const tone = computed(() => INBOX_STATE_TONES[props.state])

const offset = ref(0)
let startX = 0
let startY = 0
let tracking = false
let sliding = false
let pressTimer: ReturnType<typeof setTimeout> | null = null
/** A long press or a swipe ends in a click; this swallows it. */
let ignoreClickUntil = 0

function clearPress(): void {
  if (pressTimer) clearTimeout(pressTimer)
  pressTimer = null
}

function reset(): void {
  clearPress()
  tracking = false
  sliding = false
  offset.value = 0
}

function askForActions(): void {
  ignoreClickUntil = Date.now() + 650
  reset()
  emit('actions')
}

function onTouchStart(event: TouchEvent): void {
  const touch = event.touches[0]
  if (!touch) return
  reset()
  tracking = true
  startX = touch.clientX
  startY = touch.clientY
  if (props.hasActions) pressTimer = setTimeout(askForActions, LONG_PRESS_MS)
}

function onTouchMove(event: TouchEvent): void {
  const touch = event.touches[0]
  if (!tracking || !touch) return
  const deltaX = touch.clientX - startX
  const deltaY = touch.clientY - startY
  if (Math.abs(deltaX) > MOVE_SLOP || Math.abs(deltaY) > MOVE_SLOP) clearPress()
  if (!props.swipeable) return
  if (!sliding) {
    // A vertical drag is the list scrolling; leave it alone from here on.
    if (Math.abs(deltaY) > MOVE_SLOP && Math.abs(deltaY) >= Math.abs(deltaX)) {
      tracking = false
      return
    }
    if (deltaX < -MOVE_SLOP) sliding = true
  }
  if (!sliding) return
  if (event.cancelable) event.preventDefault()
  ignoreClickUntil = Date.now() + 450
  offset.value = Math.min(0, Math.max(MAX_PULL, deltaX))
}

function onTouchEnd(): void {
  const dismiss = sliding && offset.value <= DISMISS_AT
  reset()
  if (dismiss) emit('dismiss')
}

function onClick(): void {
  if (Date.now() < ignoreClickUntil) return
  emit('open')
}

/** Android and desktop browsers open a context menu on a long press or right click. */
function onContextMenu(event: MouseEvent): void {
  if (!props.hasActions) return
  event.preventDefault()
  if (Date.now() < ignoreClickUntil) return
  askForActions()
}

onBeforeUnmount(clearPress)
</script>

<style scoped>
.inbox-row {
  position: relative;
  overflow: hidden;
  -webkit-touch-callout: none;
  user-select: none;
}

.inbox-row-dismiss {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-right: 20px;
  background: color-mix(in srgb, var(--status-danger) 22%, var(--content-bg));
  color: var(--status-danger);
  font-size: 15px;
  font-weight: 600;
  opacity: 0;
  transition: opacity 120ms ease;
}

.inbox-row.is-swiping .inbox-row-dismiss {
  opacity: 1;
}

.inbox-row-dismiss svg {
  width: 18px;
  height: 18px;
}

.inbox-row-face {
  position: relative;
  background: var(--content-bg);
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
  font-size: 17px;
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
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}

.inbox-row-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--status-unread);
}

/* One line, faded out at the end like Duet's, rather than cut with an ellipsis. */
.inbox-row-line {
  display: block;
  margin-top: 3px;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 15px;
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

.inbox-row-state.is-ready {
  color: var(--status-ready);
}

.inbox-row-state.is-attention {
  color: var(--status-attention);
}

.inbox-row-state.is-danger {
  color: var(--status-danger);
}

.inbox-row-more {
  position: absolute;
  right: 4px;
  bottom: 0;
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-faint);
  opacity: 0.7;
  -webkit-tap-highlight-color: transparent;
}

.inbox-row-more:active {
  opacity: 1;
  background: var(--surface-hover);
  color: var(--text-primary);
}

.inbox-row-more:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.inbox-row-more svg {
  width: 16px;
  height: 16px;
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
