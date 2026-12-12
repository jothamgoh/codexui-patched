<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  VisuallyHidden,
} from 'reka-ui'
import IconTablerX from '@/components/icons/IconTablerX.vue'

const props = withDefaults(defineProps<{
  open: boolean
  /** Shown centred in the sheet header. Always announced to screen readers. */
  title: string
  /** Hide the visible header row (title and close button); the drag handle stays. */
  hideHeader?: boolean
  description?: string
  /** Tallest the sheet may grow, as a CSS length. */
  maxHeight?: string
  /** How wide the centred dialog is on a wide screen, as a CSS length. */
  width?: string
}>(), {
  hideHeader: false,
  description: '',
  maxHeight: '88dvh',
  width: '480px',
})

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const dragOffset = ref(0)
let dragStartY: number | null = null
const CLOSE_DISTANCE = 80

const panelStyle = computed(() => ({
  maxHeight: props.maxHeight,
  '--bottom-sheet-width': props.width,
  transform: dragOffset.value > 0 ? `translateY(${String(dragOffset.value)}px)` : undefined,
  transition: dragStartY === null ? undefined : 'none',
}))

function setOpen(value: boolean): void {
  emit('update:open', value)
}

function onDragStart(event: PointerEvent): void {
  // Dragging to dismiss is a phone gesture; on wider screens the sheet is a centred dialog.
  if (!window.matchMedia('(max-width: 767px)').matches) return
  dragStartY = event.clientY
  dragOffset.value = 0
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onDragMove(event: PointerEvent): void {
  if (dragStartY === null) return
  dragOffset.value = Math.max(0, event.clientY - dragStartY)
}

function onDragEnd(): void {
  if (dragStartY === null) return
  const shouldClose = dragOffset.value > CLOSE_DISTANCE
  dragStartY = null
  dragOffset.value = 0
  if (shouldClose) setOpen(false)
}
</script>

<template>
  <DialogRoot :open="open" @update:open="setOpen">
    <DialogPortal>
      <DialogOverlay class="bottom-sheet-overlay" />
      <DialogContent
        class="bottom-sheet-panel"
        :style="panelStyle"
        v-bind="description ? {} : { 'aria-describedby': undefined }"
        @open-auto-focus.prevent
      >
        <div
          class="bottom-sheet-grab"
          @pointerdown="onDragStart"
          @pointermove="onDragMove"
          @pointerup="onDragEnd"
          @pointercancel="onDragEnd"
        >
          <span class="bottom-sheet-handle" aria-hidden="true" />
          <div v-if="!hideHeader" class="bottom-sheet-header">
            <button type="button" class="bottom-sheet-close" aria-label="Close" @pointerdown.stop @click="setOpen(false)">
              <IconTablerX class="bottom-sheet-close-icon" />
            </button>
            <DialogTitle class="bottom-sheet-title">{{ title }}</DialogTitle>
            <div class="bottom-sheet-actions" @pointerdown.stop>
              <slot name="actions" />
            </div>
          </div>
          <VisuallyHidden v-else>
            <DialogTitle>{{ title }}</DialogTitle>
          </VisuallyHidden>
        </div>
        <VisuallyHidden v-if="description">
          <DialogDescription>{{ description }}</DialogDescription>
        </VisuallyHidden>
        <div class="bottom-sheet-body">
          <slot />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.bottom-sheet-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--overlay);
}

.bottom-sheet-overlay[data-state='open'] {
  animation: bottom-sheet-fade-in 180ms ease-out;
}

.bottom-sheet-panel {
  position: fixed;
  z-index: 61;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface-sheet);
  color: var(--text-primary);
  border-radius: var(--radius-sheet) var(--radius-sheet) 0 0;
  padding-bottom: env(safe-area-inset-bottom, 0px);
  box-shadow: var(--shadow-float);
  transition: transform 200ms ease-out;
  outline: none;
}

.bottom-sheet-panel[data-state='open'] {
  animation: bottom-sheet-slide-up 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.bottom-sheet-grab {
  flex: none;
  touch-action: none;
  padding-top: 8px;
}

.bottom-sheet-handle {
  display: block;
  width: 36px;
  height: 5px;
  margin: 0 auto 4px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
}

.bottom-sheet-header {
  display: grid;
  grid-template-columns: 44px 1fr 44px;
  align-items: center;
  gap: 8px;
  padding: 4px 12px 8px;
}

.bottom-sheet-title {
  margin: 0;
  text-align: center;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bottom-sheet-close {
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
}

.bottom-sheet-close:active {
  background: var(--surface-hover);
}

.bottom-sheet-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.bottom-sheet-close-icon {
  width: 22px;
  height: 22px;
}

.bottom-sheet-actions {
  display: flex;
  justify-content: flex-end;
}

.bottom-sheet-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 16px 16px;
}

@media (min-width: 768px) {
  .bottom-sheet-panel {
    left: 50%;
    right: auto;
    bottom: auto;
    top: 50%;
    width: min(var(--bottom-sheet-width, 480px), calc(100vw - 32px));
    transform: translate(-50%, -50%);
    border-radius: var(--radius-card);
  }

  .bottom-sheet-panel[data-state='open'] {
    animation: bottom-sheet-fade-in 160ms ease-out;
  }

  .bottom-sheet-handle {
    display: none;
  }
}

@keyframes bottom-sheet-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes bottom-sheet-slide-up {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}
</style>
