<template>
  <Teleport :to="docked ? pipPlace! : 'body'">
    <Transition name="chat-pip" mode="out-in">
      <aside
        v-if="pip && (docked || placement.visible)"
        :key="pip.threadId"
        ref="cardRef"
        class="chat-pip"
        :class="{ 'is-docked': docked }"
        :style="docked ? undefined : placementStyle"
        aria-label="Chat status"
        data-chat-pip
      >
        <button class="chat-pip-open" type="button" :aria-label="openLabel" @click="emit('open', pip.threadId)">
          <span class="chat-pip-title">{{ pip.title }}</span>
          <span class="chat-pip-state">
            <span class="chat-pip-lead">{{ pip.lead }}</span>
            <span class="chat-pip-detail">{{ pip.detail }}</span>
          </span>
          <ChevronRight v-if="docked" class="chat-pip-chevron" aria-hidden="true" />
        </button>
        <button class="chat-pip-close" type="button" aria-label="Hide until something changes" title="Hide until something changes" @click="emit('dismiss')">
          <X aria-hidden="true" />
        </button>
      </aside>
    </Transition>
  </Teleport>
  <!-- Says when a chat needs Jo; it stays put wherever the card goes. -->
  <Teleport to="body">
    <p class="sr-only" aria-live="polite">{{ announcement }}</p>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ChevronRight, X } from '@lucide/vue'
import { useMobile } from '../../../composables/useMobile'
import { pipPlacement, type ChatPip } from '../../../utils/chatPip'
import { pipPlace } from './pipPlace'

/**
 * Claude Duet's floating card for a chat that needs Jo (see utils/chatPip.ts), in orange.
 * Phones: a slim card docked just above the reply bar (pipPlace), between the feed and the reply
 * bar, so it never covers the feed's text; where a screen has no reply bar, a compact card
 * top-right under the header. Desktop: a small card bottom-right of the chat area, above the
 * composer, or above a task page's comment field and buttons. A tap opens the chat, or a
 * decision's inbox card.
 */
const props = defineProps<{ pip: ChatPip | null }>()
const emit = defineEmits<{
  (event: 'open', threadId: string): void
  (event: 'dismiss'): void
}>()

const { isMobile } = useMobile()
const route = useRoute()
const cardRef = ref<HTMLElement | null>(null)
/** Phones dock the card above the reply bar wherever the screen keeps a place for it. */
const docked = computed(() => isMobile.value && pipPlace.value !== null)

/** A chat's request: who needs Jo in which chat. A card: its question, then the chat that posted it. */
const announcement = computed(() => {
  const pip = props.pip
  if (!pip) return ''
  return pip.cardId ? `${pip.detail}: ${pip.title} (${pip.lead})` : `${pip.lead} in ${pip.title}: ${pip.detail.toLowerCase()}.`
})
const openLabel = computed(() => props.pip ? `${announcement.value} Open the ${props.pip.cardId ? 'card' : 'chat'}.` : '')

// --- Placement --------------------------------------------------------------------
// The card floats over the page, so it reads the layout it must keep clear of: the chat area
// (beside the sidebar, less a side panel) and the composer with whatever is stacked on it, or on
// a task page with no chat, its bar of comment field and buttons.

const geometry = ref({ width: 0, height: 0, chatRight: null as number | null, composerTop: null as number | null })
/** Where the card was last drawn; before that, roughly where phones draw it. */
const lastCard = ref({ top: 68, height: 120 })
const placement = computed(() => pipPlacement({
  phone: isMobile.value,
  viewportWidth: geometry.value.width,
  viewportHeight: geometry.value.height,
  chatRight: geometry.value.chatRight,
  composerTop: geometry.value.composerTop,
  cardTop: lastCard.value.top,
  cardHeight: lastCard.value.height,
}))
const placementStyle = computed(() => ({
  ...(placement.value.right === null ? {} : { '--pip-right': `${placement.value.right.toString()}px` }),
  ...(placement.value.bottom === null ? {} : { '--pip-bottom': `${placement.value.bottom.toString()}px` }),
}))

let observer: ResizeObserver | null = null
let observed: Element[] = []
let frame = 0

function observe(elements: Element[]): void {
  if (elements.length === observed.length && elements.every((element, index) => element === observed[index])) return
  observer?.disconnect()
  observed = elements
  for (const element of elements) observer?.observe(element)
}

function measure(): void {
  const root = document.querySelector<HTMLElement>('.content-root')
  const composer = root?.querySelector<HTMLElement>('.composer-with-queue, .thread-composer, .task-desk-bar') ?? null
  const card = cardRef.value
  observe([root, composer, card].filter((element): element is HTMLElement => element !== null))
  const rootBox = root?.getBoundingClientRect()
  const composerBox = composer?.getBoundingClientRect()
  geometry.value = {
    width: window.innerWidth,
    height: window.innerHeight,
    chatRight: root && rootBox ? rootBox.right - (Number.parseFloat(getComputedStyle(root).paddingRight) || 0) : null,
    composerTop: composerBox && composerBox.height > 0 ? composerBox.top : null,
  }
  if (card) {
    const box = card.getBoundingClientRect()
    if (box.height > 0) lastCard.value = { top: box.top, height: box.height }
  }
}

function scheduleMeasure(): void {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(measure)
}

onMounted(() => {
  observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleMeasure)
  measure()
  window.addEventListener('resize', scheduleMeasure)
  window.visualViewport?.addEventListener('resize', scheduleMeasure)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
  window.removeEventListener('resize', scheduleMeasure)
  window.visualViewport?.removeEventListener('resize', scheduleMeasure)
})

// A new card, or another page (another composer), is measured once it is drawn.
watch(() => [props.pip?.threadId, route.fullPath], () => { void nextTick(scheduleMeasure) })
</script>

<style scoped>
.chat-pip {
  position: fixed;
  z-index: 35;
  top: calc(max(8px, env(safe-area-inset-top, 0px)) + 60px);
  right: max(12px, env(safe-area-inset-right, 0px));
  width: clamp(156px, 40vw, 190px);
  border-radius: 20px;
  /* Duet's needs-you orange: the brand colour deepened until white text reads on it. */
  background: color-mix(in srgb, var(--brand) 78%, #000);
  box-shadow: var(--shadow-float);
  color: #fff;
}

/* Over a started task's sheet, below that sheet's header, which sits lower than a screen's. */
@media (max-width: 767px) {
  :global(html.has-task-sheet .chat-pip) {
    top: calc(var(--sheet-top-gap, calc(env(safe-area-inset-top, 0px) + 10px)) + 64px);
  }
}

.chat-pip-open {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 3px;
  padding: 11px 12px 12px;
  border-radius: inherit;
  color: inherit;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.chat-pip-open:active {
  background: rgba(0, 0, 0, 0.12);
}

.chat-pip-open:focus-visible,
.chat-pip-close:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}

/* The ✕ sits in the card's top-left corner, as in Duet: the title's first line starts after it. */
.chat-pip-title {
  display: -webkit-box;
  overflow: hidden;
  text-indent: 31px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

/* Phones: who needs Jo, then what for on a line of its own. */
.chat-pip-state {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.chat-pip-lead,
.chat-pip-detail {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-pip-lead {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

.chat-pip-detail {
  color: rgba(255, 255, 255, 0.88);
  font-size: 13px;
  line-height: 18px;
}

.chat-pip-close {
  position: absolute;
  top: 7px;
  left: 8px;
  display: inline-flex;
  width: 26px;
  height: 26px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: rgba(0, 0, 0, 0.2);
  color: #fff;
  -webkit-tap-highlight-color: transparent;
}

/* A 44 px target around the small button. */
.chat-pip-close::before {
  content: '';
  position: absolute;
  inset: -9px;
}

.chat-pip-close :deep(svg) {
  width: 15px;
  height: 15px;
}

/*
 * Phones, docked above the reply bar: a slim card the width of the reply bar, ✕ on the left, the
 * chat's name and what it needs on two lines, and a chevron. The feed ends above it.
 */
.chat-pip.is-docked {
  position: relative;
  z-index: auto;
  top: auto;
  right: auto;
  width: 100%;
  margin-bottom: 8px;
  border-radius: 20px;
}

.chat-pip.is-docked .chat-pip-open {
  min-height: 56px;
  justify-content: center;
  gap: 1px;
  padding: 8px 38px 9px 52px;
}

.chat-pip.is-docked .chat-pip-title {
  text-indent: 0;
  font-size: 15px;
  -webkit-line-clamp: 1;
}

.chat-pip.is-docked .chat-pip-state {
  flex-direction: row;
  align-items: center;
  gap: 0;
}

.chat-pip.is-docked .chat-pip-lead {
  flex: none;
  max-width: 100%;
}

.chat-pip.is-docked .chat-pip-detail::before {
  content: '·';
  margin: 0 6px;
  color: rgba(255, 255, 255, 0.75);
}

.chat-pip.is-docked .chat-pip-close {
  top: 50%;
  left: 9px;
  width: 30px;
  height: 30px;
  transform: translateY(-50%);
}

.chat-pip-chevron {
  position: absolute;
  top: 50%;
  right: 12px;
  width: 18px;
  height: 18px;
  color: rgba(255, 255, 255, 0.85);
  transform: translateY(-50%);
}

/* Desktop: bottom-right of the chat area, just above the composer (see pipPlacement). */
@media (min-width: 768px) {
  .chat-pip {
    top: auto;
    right: var(--pip-right, 20px);
    bottom: var(--pip-bottom, 140px);
    width: 288px;
    border-radius: var(--radius-card);
  }

  .chat-pip-open {
    gap: 4px;
    padding: 13px 16px 14px;
  }

  .chat-pip-close {
    top: 9px;
    left: 11px;
    width: 28px;
    height: 28px;
  }

  .chat-pip-title {
    text-indent: 32px;
    font-size: 15px;
    -webkit-line-clamp: 2;
  }

  /* Who needs Jo and what for share a line, as in an inbox row. */
  .chat-pip-state {
    flex-direction: row;
    align-items: center;
    gap: 0;
  }

  .chat-pip-lead {
    flex: none;
    max-width: 100%;
  }

  .chat-pip-detail {
    font-size: 13.5px;
  }

  .chat-pip-detail::before {
    content: '·';
    margin: 0 6px;
    color: rgba(255, 255, 255, 0.75);
  }

  .chat-pip-open:hover {
    background: rgba(0, 0, 0, 0.1);
  }

  .chat-pip-close:hover {
    background: rgba(0, 0, 0, 0.3);
  }
}

.chat-pip-enter-active {
  transition: opacity 200ms ease, transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.chat-pip-leave-active {
  transition: opacity 260ms ease;
}

.chat-pip-enter-from {
  opacity: 0;
  transform: translateY(-8px) scale(0.98);
}

.chat-pip-leave-to {
  opacity: 0;
}

/* Docked above the reply bar, and on desktop, it rises into place. */
.chat-pip.is-docked.chat-pip-enter-from {
  transform: translateY(8px) scale(0.98);
}

@media (min-width: 768px) {
  .chat-pip-enter-from {
    transform: translateY(8px) scale(0.98);
  }
}

@media (prefers-reduced-motion: reduce) {
  .chat-pip-enter-active {
    transition: opacity 120ms linear;
  }

  .chat-pip-enter-from,
  .chat-pip.is-docked.chat-pip-enter-from {
    transform: none;
  }
}
</style>
