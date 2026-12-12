<template>
  <Teleport to="body">
    <Transition name="chat-pip" mode="out-in">
      <aside
        v-if="pip && placement.visible"
        :key="pip.threadId"
        ref="cardRef"
        class="chat-pip"
        :style="placementStyle"
        aria-label="Chat status"
      >
        <button class="chat-pip-open" type="button" :aria-label="openLabel" @click="emit('open', pip.threadId)">
          <span class="chat-pip-title">{{ pip.title }}</span>
          <span class="chat-pip-state">
            <span class="chat-pip-lead">{{ pip.lead }}</span>
            <span class="chat-pip-detail">{{ pip.detail }}</span>
          </span>
        </button>
        <button class="chat-pip-close" type="button" aria-label="Hide until something changes" title="Hide until something changes" @click="emit('dismiss')">
          <X aria-hidden="true" />
        </button>
      </aside>
    </Transition>
    <!-- Says when a chat needs Jo. -->
    <p class="sr-only" aria-live="polite">{{ announcement }}</p>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { X } from '@lucide/vue'
import { useMobile } from '../../../composables/useMobile'
import { pipPlacement, type ChatPip } from '../../../utils/chatPip'

/**
 * Claude Duet's floating card for a chat that needs Jo (see utils/chatPip.ts), in orange.
 * Phones: a compact card top-right under the header. Desktop: a small card bottom-right of the
 * chat area, above the composer. A tap opens the chat, or a decision's inbox card.
 */
const props = defineProps<{ pip: ChatPip | null }>()
const emit = defineEmits<{
  (event: 'open', threadId: string): void
  (event: 'dismiss'): void
}>()

const { isMobile } = useMobile()
const route = useRoute()
const cardRef = ref<HTMLElement | null>(null)

const announcement = computed(() => props.pip ? `${props.pip.lead} in ${props.pip.title}: ${props.pip.detail.toLowerCase()}.` : '')
const openLabel = computed(() => props.pip ? `${announcement.value} Open the ${props.pip.cardId ? 'card' : 'chat'}.` : '')

// --- Placement --------------------------------------------------------------------
// The card floats over the page, so it reads the layout it must keep clear of: the chat area
// (beside the sidebar, less a side panel) and the composer with whatever is stacked on it.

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
  const composer = root?.querySelector<HTMLElement>('.composer-with-queue, .thread-composer') ?? null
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

@media (min-width: 768px) {
  .chat-pip-enter-from {
    transform: translateY(8px) scale(0.98);
  }
}

@media (prefers-reduced-motion: reduce) {
  .chat-pip-enter-active {
    transition: opacity 120ms linear;
  }

  .chat-pip-enter-from {
    transform: none;
  }
}
</style>
