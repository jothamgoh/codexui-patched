<template>
  <DialogRoot :open="image !== null" @update:open="!$event && emit('close')">
    <DialogPortal>
      <DialogOverlay class="inbox-image-viewer-backdrop" />
      <DialogContent class="inbox-image-viewer" v-bind="{ 'aria-describedby': undefined }" @click="emit('close')">
        <DialogTitle class="sr-only">{{ image?.label || 'Picture' }}</DialogTitle>
        <button class="inbox-image-viewer-close" type="button" aria-label="Close picture" @click.stop="emit('close')">
          <X aria-hidden="true" />
        </button>
        <img v-if="image" class="inbox-image-viewer-image" :src="image.src" :alt="image.label" @click.stop>
        <p v-if="image?.label" class="inbox-image-viewer-label" @click.stop>{{ image.label }}</p>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { X } from '@lucide/vue'
import { useCloseOnLeave } from '../../../composables/useCloseOnLeave'

/**
 * A card's picture at full size over everything, as the chat opens a message's image: a tap
 * outside it, the close button or Escape puts it away and leaves the card open. Leaving the screen
 * it opened on puts it away too.
 */
const props = defineProps<{ image: { src: string; label: string } | null }>()
const emit = defineEmits<{ (event: 'close'): void }>()

useCloseOnLeave(() => props.image !== null, () => emit('close'))
</script>

<style scoped>
.inbox-image-viewer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: rgba(0, 0, 0, 0.82);
}

.inbox-image-viewer {
  position: fixed;
  inset: 0;
  z-index: 71;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: calc(env(safe-area-inset-top, 0px) + 56px) 12px calc(env(safe-area-inset-bottom, 0px) + 24px);
  outline: none;
}

.inbox-image-viewer-image {
  display: block;
  max-width: min(100%, 1200px);
  max-height: 100%;
  min-height: 0;
  border-radius: 14px;
  object-fit: contain;
  background: #fff;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
}

.inbox-image-viewer-label {
  margin: 0;
  color: rgba(255, 255, 255, 0.82);
  font-size: 14px;
  line-height: 20px;
  text-align: center;
}

.inbox-image-viewer-close {
  position: absolute;
  top: calc(env(safe-area-inset-top, 0px) + 8px);
  right: 12px;
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.inbox-image-viewer-close svg {
  width: 22px;
  height: 22px;
}

.inbox-image-viewer-close:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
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
