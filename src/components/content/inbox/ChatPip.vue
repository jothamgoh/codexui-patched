<template>
  <Teleport to="body">
    <Transition name="chat-pip" mode="out-in">
      <aside
        v-if="pip && placement.visible"
        :key="pip.threadId"
        ref="cardRef"
        class="chat-pip"
        :class="[`is-${tone}`, { 'is-urgent': urgent }]"
        :style="placementStyle"
        aria-label="Chat status"
      >
        <button class="chat-pip-open" type="button" :aria-label="openLabel" @click="emit('open', pip.threadId)">
          <span class="chat-pip-title">{{ pip.title }}</span>
          <span class="chat-pip-state">
            <span class="chat-pip-lead">
              <InboxGlyph v-if="!urgent" class="chat-pip-glyph" :state="pip.state" />
              <span class="chat-pip-lead-text">{{ pip.lead }}</span>
            </span>
            <span v-if="pip.detail" class="chat-pip-detail">{{ pip.detail }}</span>
          </span>
          <span v-if="pip.plan" class="chat-pip-plan">{{ pip.plan }}</span>
        </button>
        <button class="chat-pip-close" type="button" aria-label="Hide until something changes" title="Hide until something changes" @click="emit('dismiss')">
          <X aria-hidden="true" />
        </button>
      </aside>
    </Transition>
    <!-- Says when a chat needs Jo or has finished; its steps would be too chatty to read out. -->
    <p class="sr-only" aria-live="polite">{{ announcement }}</p>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { X } from '@lucide/vue'
import { useMobile } from '../../../composables/useMobile'
import { pipPlacement, type ChatPip } from '../../../utils/chatPip'
import { INBOX_STATE_TONES } from '../../../utils/notificationActivity'
import InboxGlyph from './InboxGlyph.vue'

/**
 * Claude Duet's floating mini-window for a chat at work (see utils/chatPip.ts). Phones: a
 * compact card top-right under the header. Desktop: a small card bottom-right of the chat
 * area, above the composer. Orange when the chat needs Jo; a tap opens the chat.
 */
const props = defineProps<{ pip: ChatPip | null }>()
const emit = defineEmits<{
  (event: 'open', threadId: string): void
  (event: 'dismiss'): void
}>()

const { isMobile } = useMobile()
const route = useRoute()
const cardRef = ref<HTMLElement | null>(null)

const urgent = computed(() => props.pip?.state === 'needs_ok' || props.pip?.state === 'needs_answer')
const tone = computed(() => props.pip ? INBOX_STATE_TONES[props.pip.state] : 'quiet')
const announcement = computed(() => {
  const pip = props.pip
  if (!pip || pip.state === 'working') return ''
  return urgent.value ? `${pip.lead} in ${pip.title}: ${pip.detail.toLowerCase()}.` : `${pip.title}: ${pip.lead.toLowerCase()}.`
})
const openLabel = computed(() => {
  const pip = props.pip
  if (!pip) return ''
  if (urgent.value) return `${pip.lead} in ${pip.title}: ${pip.detail.toLowerCase()}. Open the ${pip.cardId ? 'card' : 'chat'}.`
  return `${pip.title}: ${[pip.lead, pip.detail, pip.plan].filter(Boolean).join(', ')}. Open the chat.`
})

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
watch(() => [props.pip?.threadId, props.pip?.state, route.fullPath], () => { void nextTick(scheduleMeasure) })
</script>

<style scoped>
.chat-pip {
  --pip-fg: var(--text-primary);
  --pip-soft: var(--text-secondary);
  --pip-faint: var(--text-tertiary);
  /* Duet's needs-you orange: the brand colour deepened until white text reads on it. */
  --pip-urgent: color-mix(in srgb, var(--brand) 78%, #000);
  position: fixed;
  z-index: 35;
  top: calc(max(8px, env(safe-area-inset-top, 0px)) + 60px);
  right: max(12px, env(safe-area-inset-right, 0px));
  width: clamp(156px, 40vw, 190px);
  border-radius: 20px;
  /* Floats like the header's controls, but a little more solid: text runs under it. */
  background: color-mix(in srgb, var(--surface-card) 94%, transparent);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--pip-fg);
  transition: background-color 200ms ease;
}

.chat-pip.is-urgent {
  --pip-fg: #fff;
  --pip-soft: rgba(255, 255, 255, 0.88);
  --pip-faint: rgba(255, 255, 255, 0.75);
  background: var(--pip-urgent);
  box-shadow: var(--shadow-float);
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
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}

.chat-pip.is-urgent .chat-pip-open:active {
  background: rgba(0, 0, 0, 0.12);
}

.chat-pip-open:focus-visible,
.chat-pip-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.chat-pip.is-urgent .chat-pip-open:focus-visible,
.chat-pip.is-urgent .chat-pip-close:focus-visible {
  outline-color: #fff;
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

/* Phones: the coloured state, then what it is doing on a line of its own. */
.chat-pip-state {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.chat-pip-lead {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

.chat-pip.is-working .chat-pip-lead {
  color: var(--status-working);
}

.chat-pip.is-ready .chat-pip-lead {
  color: var(--status-ready);
}

.chat-pip.is-danger .chat-pip-lead {
  color: var(--status-danger);
}

.chat-pip-lead-text,
.chat-pip-detail,
.chat-pip-plan {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-pip-glyph,
.chat-pip-glyph :deep(svg) {
  width: 16px;
  height: 16px;
}

.chat-pip-detail {
  color: var(--pip-soft);
  font-size: 13px;
  line-height: 18px;
}

.chat-pip-plan {
  color: var(--pip-faint);
  font-size: 12.5px;
  line-height: 17px;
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
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
  color: var(--pip-fg);
  -webkit-tap-highlight-color: transparent;
}

/* A 44 px target around the small button. */
.chat-pip-close::before {
  content: '';
  position: absolute;
  inset: -9px;
}

.chat-pip.is-urgent .chat-pip-close {
  background: rgba(0, 0, 0, 0.2);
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

  /* The state and what it is doing share a line, as in an inbox row. */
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
    color: var(--pip-faint);
  }

  .chat-pip-plan {
    font-size: 13px;
  }

  .chat-pip-open:hover {
    background: color-mix(in srgb, var(--text-primary) 5%, transparent);
  }

  .chat-pip.is-urgent .chat-pip-open:hover {
    background: rgba(0, 0, 0, 0.1);
  }

  .chat-pip-close:hover {
    background: color-mix(in srgb, var(--text-primary) 16%, transparent);
  }

  .chat-pip.is-urgent .chat-pip-close:hover {
    background: rgba(0, 0, 0, 0.3);
  }
}

.chat-pip-enter-active {
  transition: opacity 200ms ease, transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.chat-pip-leave-active {
  transition: opacity 260ms ease;
}

/* A finished chat's card fades out slowly once its moment has passed. */
.chat-pip.is-ready.chat-pip-leave-active,
.chat-pip.is-danger.chat-pip-leave-active {
  transition-duration: 700ms;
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
  .chat-pip {
    transition: none;
  }

  .chat-pip-enter-active {
    transition: opacity 120ms linear;
  }

  .chat-pip-enter-from {
    transform: none;
  }
}
</style>
