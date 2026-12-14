<template>
  <div class="inbox-undo-region" role="status">
    <Transition name="inbox-undo" mode="out-in">
      <div
        v-if="offer"
        :key="offer.id"
        class="inbox-undo"
        @pointerenter="pause"
        @pointerleave="resume"
        @focusin="pause"
        @focusout="resume"
      >
        <span class="inbox-undo-text">{{ offer.message }}</span>
        <span class="inbox-undo-sep" aria-hidden="true">·</span>
        <button class="inbox-undo-button" type="button" @click="emit('undo')">Undo</button>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import { UNDO_NOTE_MS } from '../../../utils/inboxCards'

/** The least the offer has left once the pointer or focus moves away. */
const RESUME_MS = 1500

/**
 * The note a change leaves at the foot of the inbox, such as "Marked 19 chats done · Undo" or
 * "Chose “Postgres” · Undo", for a few seconds. It waits while the pointer or keyboard focus is
 * on it; an answer or a delete it offers to undo is sent on time regardless, and the note goes with it.
 */
const props = defineProps<{ offer: { id: number | string; message: string } | null }>()

const emit = defineEmits<{
  (event: 'undo'): void
  /** Its time is up. */
  (event: 'expire'): void
}>()

let timer: ReturnType<typeof setTimeout> | null = null
let deadline = 0
let remaining = UNDO_NOTE_MS

function stop(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

function run(): void {
  stop()
  deadline = Date.now() + remaining
  timer = setTimeout(() => {
    timer = null
    emit('expire')
  }, remaining)
}

function pause(): void {
  if (!timer) return
  stop()
  remaining = deadline - Date.now()
}

function resume(): void {
  if (timer || !props.offer) return
  remaining = Math.max(remaining, RESUME_MS)
  run()
}

watch(() => props.offer?.id, (id) => {
  stop()
  remaining = UNDO_NOTE_MS
  if (id !== undefined) run()
}, { immediate: true })

onBeforeUnmount(stop)
</script>

<style scoped>
.inbox-undo-region {
  display: flex;
  justify-content: center;
  pointer-events: none;
}

.inbox-undo {
  display: inline-flex;
  min-height: 48px;
  max-width: 100%;
  align-items: center;
  gap: 8px;
  padding: 2px 4px 2px 20px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow: var(--shadow-float), inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
  font-size: 15px;
  line-height: 20px;
  pointer-events: auto;
}

.inbox-undo-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inbox-undo-sep {
  color: var(--text-tertiary);
}

.inbox-undo-button {
  min-height: 44px;
  flex: none;
  padding: 0 16px 0 2px;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.inbox-undo-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

@media (hover: hover) {
  .inbox-undo-button:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
}

.inbox-undo-enter-active,
.inbox-undo-leave-active {
  transition: opacity 160ms ease, transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.inbox-undo-enter-from,
.inbox-undo-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (prefers-reduced-motion: reduce) {
  .inbox-undo-enter-active,
  .inbox-undo-leave-active {
    transition: none;
  }
}
</style>
