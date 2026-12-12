<script setup lang="ts">
import { computed, ref, watch } from 'vue'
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
import { useCloseOnLeave } from '@/composables/useCloseOnLeave'
import { useSheetDrag } from '@/composables/useSheetDrag'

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
  /**
   * Closing puts focus back on what opened the sheet, which scrolls it into view. False when the
   * sheet closes to take Jo somewhere else, such as to the newest message of the chat behind it.
   */
  returnFocus?: boolean
}>(), {
  hideHeader: false,
  description: '',
  maxHeight: '88dvh',
  width: '480px',
  returnFocus: true,
})

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const bodyRef = ref<HTMLElement | null>(null)
const panel = computed(() => bodyRef.value?.closest<HTMLElement>('.bottom-sheet-panel') ?? null)
/** The sheet was dragged away, so it leaves where the finger let it go, without its own slide. */
const dismissedByDrag = ref(false)
const overlayStyle = ref<Record<string, string>>({})

const panelStyle = computed(() => ({
  maxHeight: props.maxHeight,
  '--bottom-sheet-width': props.width,
}))

function setOpen(value: boolean): void {
  emit('update:open', value)
}

// A sheet covers the screen it opened on: once the app leaves that screen, by a push notification
// opening a chat or going back, the sheet closes as if dismissed.
useCloseOnLeave(() => props.open, () => setOpen(false))

// Phones drag a sheet down to close it, from its grabber or from its content scrolled to the top;
// a wider screen shows it as a centred dialog.
useSheetDrag({
  sheet: panel,
  scroller: () => bodyRef.value,
  isHandle: (target) => Boolean(target.closest('.bottom-sheet-grab')),
  enabled: () => props.open && window.matchMedia('(max-width: 767px)').matches,
  onDismiss: () => {
    dismissedByDrag.value = true
    setOpen(false)
  },
  onProgress: (progress, transition) => {
    overlayStyle.value = { opacity: String(1 - progress), transition: transition === 'none' ? 'none' : `opacity ${transition}` }
  },
})

watch(() => props.open, (open) => {
  if (!open) return
  dismissedByDrag.value = false
  overlayStyle.value = {}
})
</script>

<template>
  <DialogRoot :open="open" @update:open="setOpen">
    <DialogPortal>
      <DialogOverlay class="bottom-sheet-overlay" :style="overlayStyle" :data-dismissed="dismissedByDrag || undefined" />
      <DialogContent
        class="bottom-sheet-panel"
        :style="panelStyle"
        :data-dismissed="dismissedByDrag || undefined"
        v-bind="description ? {} : { 'aria-describedby': undefined }"
        @open-auto-focus.prevent
        @close-auto-focus="(event: Event) => { if (!returnFocus) event.preventDefault() }"
      >
        <div class="bottom-sheet-grab">
          <span class="bottom-sheet-handle" aria-hidden="true" />
          <div v-if="!hideHeader" class="bottom-sheet-header">
            <button type="button" class="bottom-sheet-close" aria-label="Close" @click="setOpen(false)">
              <IconTablerX class="bottom-sheet-close-icon" />
            </button>
            <DialogTitle class="bottom-sheet-title">{{ title }}</DialogTitle>
            <div class="bottom-sheet-actions">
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
        <div ref="bodyRef" class="bottom-sheet-body">
          <slot />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
/* On the panels' layer, so a sheet opened over another dims the one below: the later one paints on top. */
.bottom-sheet-overlay {
  position: fixed;
  inset: 0;
  z-index: 61;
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

/* Closed by a button, a tap outside or Esc, a sheet slides back down; dragged away, it is already gone. */
.bottom-sheet-panel[data-state='closed'] {
  animation: bottom-sheet-slide-down 200ms cubic-bezier(0.4, 0, 1, 1);
}

.bottom-sheet-overlay[data-state='closed'] {
  animation: bottom-sheet-fade-out 200ms ease-in;
}

.bottom-sheet-panel[data-dismissed][data-state='closed'],
.bottom-sheet-overlay[data-dismissed][data-state='closed'] {
  animation: none;
}

.bottom-sheet-grab {
  flex: none;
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

  .bottom-sheet-panel[data-state='closed'] {
    animation: bottom-sheet-fade-out 140ms ease-in;
  }

  .bottom-sheet-handle {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bottom-sheet-panel[data-state],
  .bottom-sheet-overlay[data-state] {
    animation: none;
  }
}

@keyframes bottom-sheet-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes bottom-sheet-fade-out {
  from { opacity: 1; }
  to { opacity: 0; }
}

@keyframes bottom-sheet-slide-up {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}

@keyframes bottom-sheet-slide-down {
  from { transform: translateY(0); }
  to { transform: translateY(100%); }
}
</style>
