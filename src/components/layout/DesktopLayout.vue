<template>
  <div ref="layoutRef" class="desktop-layout" :class="{ 'is-mobile': isMobile, 'is-keyboard-open': isKeyboardOpen }" :style="layoutStyle">
    <Teleport v-if="isMobile" to="body">
      <Transition name="drawer">
        <div v-if="!isSidebarCollapsed" class="mobile-drawer-backdrop" @click="$emit('close-sidebar')">
          <aside class="mobile-drawer" @click.stop>
            <slot name="drawer" />
          </aside>
        </div>
      </Transition>
    </Teleport>

    <template v-if="!isMobile">
      <aside v-if="!isSidebarCollapsed" class="desktop-sidebar">
        <slot name="sidebar" />
      </aside>
      <button
        v-if="!isSidebarCollapsed"
        class="desktop-resize-handle"
        type="button"
        aria-label="Resize sidebar"
        @mousedown="onResizeHandleMouseDown"
      />
      <!-- A list beside the content, as Duet's Tasks page lists its tasks beside the one open. -->
      <section v-if="listOpen" class="desktop-list">
        <slot name="list" />
      </section>
    </template>

    <section class="desktop-main">
      <slot name="content" />
      <!-- Phones show the sidebar (the chats, tools and accounts) as the Chats tab's page. -->
      <div v-if="isMobile && mobileSidebarPage" ref="sidebarPageRef" class="mobile-sidebar-page" @scroll.passive="onSidebarPageScroll">
        <slot name="sidebar" />
      </div>
    </section>

    <!-- Wide screens: a panel beside the content, as Duet opens Tasks beside a chat. -->
    <aside v-if="!isMobile && asideOpen" class="desktop-aside">
      <slot name="aside" />
    </aside>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useCloseOnLeave } from '../../composables/useCloseOnLeave'
import { useMobile } from '../../composables/useMobile'
import { keepFieldAboveKeyboard, measureKeyboardLayout, raisesKeyboard } from '../../utils/keyboardViewport'

const props = withDefaults(
  defineProps<{
    /** Desktop: the sidebar is hidden. Phones: the drawer (the channels) is closed. */
    isSidebarCollapsed?: boolean
    /** Phones: show the sidebar as a page over the content, under its header and above its tab bar. */
    mobileSidebarPage?: boolean
    /** Wide screens: show the aside panel at the right of the content. */
    asideOpen?: boolean
    /** Wide screens: show the list column between the sidebar and the content. */
    listOpen?: boolean
  }>(),
  {
    isSidebarCollapsed: false,
    mobileSidebarPage: false,
    asideOpen: false,
    listOpen: false,
  },
)

const emit = defineEmits<{
  'close-sidebar': []
}>()

const { isMobile } = useMobile()

// Phones: the channels drawer covers the screen it opened on, as a sheet does, and leaving that
// screen, as a push notification does, closes it.
useCloseOnLeave(() => isMobile.value && !props.isSidebarCollapsed, () => emit('close-sidebar'))

const SIDEBAR_WIDTH_KEY = 'codex-web-local.sidebar-width.v1'
const MIN_SIDEBAR_WIDTH = 260
const MAX_SIDEBAR_WIDTH = 620
const DEFAULT_SIDEBAR_WIDTH = 288

function clampSidebarWidth(value: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, value))
}

function loadSidebarWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_SIDEBAR_WIDTH
  const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY)
  if (raw === null) return DEFAULT_SIDEBAR_WIDTH
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_SIDEBAR_WIDTH
  return clampSidebarWidth(parsed)
}

const sidebarWidth = ref(loadSidebarWidth())
const layoutRef = ref<HTMLElement | null>(null)

/** The Chats page keeps its place: back from a chat it opened, the list shows where it was. */
const sidebarPageRef = ref<HTMLElement | null>(null)
let sidebarPageScrollTop = 0
function onSidebarPageScroll(): void {
  sidebarPageScrollTop = sidebarPageRef.value?.scrollTop ?? 0
}
watch(sidebarPageRef, (page) => {
  if (page) page.scrollTop = sidebarPageScrollTop
}, { flush: 'post' })
const viewportHeightPx = ref<number | null>(null)
const viewportOffsetTopPx = ref(0)
/** The visible height while no field has focus, for telling a keyboard from a focused field. */
const restingHeightPx = ref(0)
let settleTimer: ReturnType<typeof setTimeout> | null = null
let focusFrame = 0

/**
 * Fits the layout to the part of the window above the keyboard, undoing iOS's pan to a field in
 * the layout (see keyboardViewport.ts). With `reveal`, the focused field is also kept in view.
 */
function syncViewport(focused: Element | null = document.activeElement, reveal = false): void {
  const field = raisesKeyboard(focused) ? focused : null
  const inLayout = field !== null && layoutRef.value?.contains(field) === true
  const before = viewportHeightPx.value
  const layout = measureKeyboardLayout(window, focused, field === null || inLayout)
  viewportHeightPx.value = layout.height
  viewportOffsetTopPx.value = layout.top
  if (layout.height === null) {
    restingHeightPx.value = Math.round(window.visualViewport?.height ?? window.innerHeight)
    document.documentElement.style.removeProperty('--visual-viewport-height')
  } else {
    document.documentElement.style.setProperty('--visual-viewport-height', `${layout.height}px`)
  }

  if (field === null || !inLayout || layout.height === null) return
  // The keyboard rose or grew over the field, or the field took focus under it.
  if (reveal || before === null || layout.height < before) {
    const keyboardTop = layout.top + layout.height
    void nextTick(() => keepFieldAboveKeyboard(field, keyboardTop, window))
  }
}

// Measure again once a burst of viewport events settles: a phone can report the keyboard's
// final size after its last event.
function settleViewport(): void {
  if (settleTimer) clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    settleTimer = null
    syncViewport()
  }, 150)
}

function onViewportChange(): void {
  syncViewport()
  settleViewport()
}

function onFocusIn(): void {
  if (raisesKeyboard(document.activeElement)) syncViewport(document.activeElement, true)
  else syncViewportNextFrame()
  settleViewport()
}

function onFocusOut(): void {
  syncViewportNextFrame()
  settleViewport()
}

// Focus leaving every field lets the layout down in the next frame: WebKit reports the keyboard
// gone only after it has slid away, and a layout held short until then leaves blank space under
// it. Not sooner: a tap moves focus on its mousedown and aims its click after, so a layout
// dropped in between would slide the tapped button out from under the finger.
function syncViewportNextFrame(): void {
  cancelAnimationFrame(focusFrame)
  focusFrame = requestAnimationFrame(() => syncViewport())
}

onMounted(() => {
  syncViewport()
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange)
  window.visualViewport?.addEventListener('resize', onViewportChange)
  window.visualViewport?.addEventListener('scroll', onViewportChange)
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', onFocusOut)
})

onUnmounted(() => {
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange)
  window.visualViewport?.removeEventListener('resize', onViewportChange)
  window.visualViewport?.removeEventListener('scroll', onViewportChange)
  document.removeEventListener('focusin', onFocusIn)
  document.removeEventListener('focusout', onFocusOut)
  if (settleTimer) clearTimeout(settleTimer)
  cancelAnimationFrame(focusFrame)
  document.documentElement.style.removeProperty('--visual-viewport-height')
})

const layoutStyle = computed(() => {
  const style: Record<string, string> = {}
  if (viewportHeightPx.value && viewportHeightPx.value > 0) {
    style['--layout-viewport-height'] = `${viewportHeightPx.value}px`
  }
  if (viewportOffsetTopPx.value > 0) {
    style['--layout-viewport-top'] = `${viewportOffsetTopPx.value}px`
  }
  if (isMobile.value) {
    style['--sidebar-width'] = '0px'
    style['--layout-columns'] = 'minmax(0, 1fr)'
    return style
  }
  const aside = props.asideOpen ? ' var(--aside-width)' : ''
  const list = props.listOpen ? 'var(--list-width) ' : ''
  if (props.isSidebarCollapsed) {
    style['--sidebar-width'] = '0px'
    style['--layout-columns'] = `${list}minmax(0, 1fr)${aside}`
    return style
  }
  style['--sidebar-width'] = `${sidebarWidth.value}px`
  style['--layout-columns'] = `var(--sidebar-width) 1px ${list}minmax(0, 1fr)${aside}`
  return style
})

const isKeyboardOpen = computed(() =>
  isMobile.value && viewportHeightPx.value !== null && restingHeightPx.value - viewportHeightPx.value > 120)

function saveSidebarWidth(value: number): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(value))
}

function onResizeHandleMouseDown(event: MouseEvent): void {
  event.preventDefault()
  const startX = event.clientX
  const startWidth = sidebarWidth.value

  const onMouseMove = (moveEvent: MouseEvent) => {
    const delta = moveEvent.clientX - startX
    sidebarWidth.value = clampSidebarWidth(startWidth + delta)
  }

  const onMouseUp = () => {
    saveSidebarWidth(sidebarWidth.value)
    window.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('mouseup', onMouseUp)
  }

  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp)
}
</script>

<style scoped>
@reference "tailwindcss";

.desktop-layout {
  @apply grid overflow-hidden;
  background: var(--app-bg);
  color: var(--text-primary);
  position: fixed;
  inset: 0;
  top: var(--layout-viewport-top, 0px);
  width: 100%;
  height: 100vh;
  height: 100dvh;
  height: var(--layout-viewport-height, 100dvh);
  grid-template-columns: var(--layout-columns);
  overscroll-behavior: none;
  touch-action: manipulation;
}

.desktop-sidebar {
  @apply min-h-0 overflow-y-auto;
  background: var(--sidebar-bg);
  color: var(--text-primary);
  overscroll-behavior: contain;
}

/* The sidebar's edge: a faint line that darkens while you hover to resize. */
.desktop-resize-handle {
  @apply relative w-px cursor-col-resize transition;
  background: var(--border-subtle);
}

.desktop-resize-handle:hover {
  background: var(--border-strong);
}

.desktop-resize-handle::before {
  content: '';
  @apply absolute -left-2 -right-2 top-0 bottom-0;
}

.desktop-main {
  @apply min-h-0 overflow-y-hidden overflow-x-visible;
  position: relative;
  background: var(--content-bg);
  overscroll-behavior: none;
}

/* Duet's Tasks panel at the right and its Tasks list at the left: about 400 px each, on a hairline. */
.desktop-layout {
  --aside-width: clamp(340px, 30vw, 420px);
  --list-width: clamp(320px, 32vw, 420px);
}

.desktop-list {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border-right: 1px solid var(--border-subtle);
  background: var(--content-bg);
}

.desktop-aside {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border-left: 1px solid var(--border-subtle);
  background: var(--content-bg);
}

/* The Chats tab: the sidebar's chats scroll under the floating header and above the tab bar. */
.mobile-sidebar-page {
  position: absolute;
  z-index: 10;
  inset: 0;
  overflow-y: auto;
  padding-top: calc(max(8px, env(safe-area-inset-top, 0px)) + 56px);
  padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 80px);
  background: var(--content-bg);
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.mobile-drawer-backdrop {
  @apply fixed inset-0 z-40;
  background: var(--overlay);
}

/*
 * The phone drawer, after Claude Duet: the channels on their own rounded surface. The Chats page
 * below takes the sidebar's links, larger; the chat list draws its own cards (SidebarThreadTree).
 */
.mobile-drawer {
  @apply absolute top-0 left-0 bottom-0 overflow-y-auto;
  width: min(88vw, 25rem);
  max-width: calc(100vw - 2.5rem);
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  border-radius: 0 var(--radius-sheet) var(--radius-sheet) 0;
  background: var(--sidebar-bg);
  color: var(--text-primary);
  box-shadow: var(--shadow-float);
  overscroll-behavior: contain;
}

.mobile-sidebar-page :deep(.sidebar-primary-link) {
  height: auto;
  min-height: 48px;
  gap: 14px;
  padding: 0 12px;
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 16px;
}

.mobile-sidebar-page :deep(.sidebar-primary-link-icon) {
  width: 22px;
  height: 22px;
  color: var(--text-secondary);
}

.drawer-enter-active,
.drawer-leave-active {
  @apply transition-opacity duration-200;
}

.drawer-enter-active .mobile-drawer,
.drawer-leave-active .mobile-drawer {
  transition: transform 200ms ease;
}

.drawer-enter-from {
  @apply opacity-0;
}

.drawer-enter-from .mobile-drawer {
  transform: translateX(-100%);
}

.drawer-leave-to {
  @apply opacity-0;
}

.drawer-leave-to .mobile-drawer {
  transform: translateX(-100%);
}
</style>
