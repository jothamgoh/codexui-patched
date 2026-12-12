import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import {
  LONG_PRESS_MS,
  dismissDurationMs,
  dismissProgress,
  dragIntent,
  releaseVelocity,
  sheetOffset,
  shouldDismiss,
  type DragSample,
  type DragStart,
} from '../utils/sheetGesture'

/** iOS's sheet curves: a spring back that settles with a hint of overshoot, and a quick ease out. */
const SPRING_BACK = '420ms cubic-bezier(0.25, 1.15, 0.5, 1)'
const SLIDE_OUT_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
const PRESENT = '360ms cubic-bezier(0.32, 0.72, 0, 1)'
/** Touches here belong to the control under them, never to the sheet. */
const NO_DRAG = 'select, [contenteditable=""], [contenteditable="true"], [data-sheet-no-drag]'

/**
 * A text field keeps a touch while it is being edited, or when it scrolls its own text; an idle
 * field is part of the sheet, as a text view in an iOS sheet is.
 */
function fieldKeeps(target: Element): boolean {
  const field = target.closest<HTMLElement>('input, textarea')
  if (!field) return false
  return field === document.activeElement || field.scrollHeight > field.clientHeight + 1
}

type SheetDragOptions = {
  /** The element that moves with the finger. */
  sheet: Ref<HTMLElement | null>
  /** The sheet's scrolling content: a pull down that starts with it at its top closes the sheet. */
  scroller?: () => HTMLElement | null
  /** A pull down that starts here closes the sheet from anywhere: its header or grabber. */
  isHandle?: (target: Element, point: { x: number; y: number }) => boolean
  /** Whether a drag may close the sheet now: on a phone, while it is open. */
  enabled: () => boolean
  /** Called once the sheet has slid away. */
  onDismiss: () => void
  /**
   * Each step of a drag or a slide: how far the sheet has gone from open (0) to closed (1), and
   * the CSS transition the sheet takes to get there ('none' while the finger leads).
   */
  onProgress?: (progress: number, transition: string) => void
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Drag-to-dismiss for a phone sheet, as iOS sheets do it: a pull down from the header, or from
 * the content scrolled to its top, moves the sheet with the finger, and on release it slides away
 * or springs back (see sheetGesture.ts). Scrolling, sideways swipes, fields, a long press and a
 * text selection are left alone. With reduced motion the sheet still follows the finger but
 * jumps instead of sliding.
 */
export function useSheetDrag(options: SheetDragOptions) {
  const dragging = ref(false)
  let phase: 'idle' | 'pending' | 'dragging' | 'ignored' | 'settling' = 'idle'
  let start: DragStart & { x: number; y: number; t: number; height: number } | null = null
  let samples: DragSample[] = []
  let offset = 0
  let frame = 0
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let bound: HTMLElement | null = null

  function place(nextOffset: number, transition: string): void {
    const sheet = options.sheet.value
    if (!sheet) return
    offset = nextOffset
    sheet.style.transition = transition === 'none' ? 'none' : `transform ${transition}`
    sheet.style.transform = nextOffset === 0 && transition !== 'none' ? 'translate3d(0, 0, 0)' : `translate3d(0, ${String(nextOffset)}px, 0)`
    options.onProgress?.(dismissProgress(nextOffset, start?.height ?? sheet.getBoundingClientRect().height), transition)
  }

  /** Leaves the sheet where CSS puts it, without a transform of its own. */
  function reset(): void {
    const sheet = options.sheet.value
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = null
    cancelAnimationFrame(frame)
    phase = 'idle'
    dragging.value = false
    offset = 0
    start = null
    if (sheet) {
      sheet.style.transition = ''
      sheet.style.transform = ''
    }
  }

  function settle(durationMs: number, done: () => void): void {
    phase = 'settling'
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = null
      done()
    }, durationMs + 40)
  }

  function springBack(): void {
    if (prefersReducedMotion()) {
      place(0, 'none')
      reset()
      return
    }
    place(0, SPRING_BACK)
    settle(420, reset)
  }

  /** Slides the sheet away from where it is, then hands over to onDismiss. */
  function slideOut(velocity = 0): Promise<void> {
    const sheet = options.sheet.value
    const height = sheet?.getBoundingClientRect().height ?? window.innerHeight
    dragging.value = false
    return new Promise((resolve) => {
      const finish = () => {
        phase = 'idle'
        options.onDismiss()
        resolve()
      }
      if (!sheet || prefersReducedMotion()) {
        if (sheet) place(height, 'none')
        finish()
        return
      }
      const duration = dismissDurationMs(offset, velocity, height)
      place(height + 24, `${String(duration)}ms ${SLIDE_OUT_EASE}`)
      settle(duration, finish)
    })
  }

  /** Slides the sheet up into place, as a sheet arrives. */
  function present(): void {
    const sheet = options.sheet.value
    if (!sheet || prefersReducedMotion()) return
    const height = sheet.getBoundingClientRect().height || window.innerHeight
    place(height, 'none')
    void sheet.getBoundingClientRect()
    requestAnimationFrame(() => {
      place(0, PRESENT)
      settle(360, reset)
    })
  }

  function onTouchStart(event: TouchEvent): void {
    if (phase === 'settling') return
    phase = 'idle'
    const sheet = options.sheet.value
    const target = event.target instanceof Element ? event.target : null
    if (!sheet || !target || event.touches.length !== 1 || !options.enabled()) return
    if (target.closest(NO_DRAG) || fieldKeeps(target)) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && sheet.contains(selection.anchorNode)) return
    const touch = event.touches[0]!
    const scroller = options.scroller?.() ?? null
    start = {
      x: touch.clientX,
      y: touch.clientY,
      t: event.timeStamp,
      height: sheet.getBoundingClientRect().height,
      fromHandle: options.isHandle?.(target, { x: touch.clientX, y: touch.clientY }) ?? false,
      atTop: !scroller || scroller.scrollTop <= 0,
    }
    samples = [{ y: touch.clientY, t: event.timeStamp }]
    phase = 'pending'
  }

  function onTouchMove(event: TouchEvent): void {
    if ((phase !== 'pending' && phase !== 'dragging') || !start) return
    if (event.touches.length !== 1) {
      if (phase === 'dragging') springBack()
      else phase = 'ignored'
      return
    }
    const touch = event.touches[0]!
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (phase === 'pending') {
      if (event.timeStamp - start.t > LONG_PRESS_MS) {
        phase = 'ignored'
        return
      }
      const intent = dragIntent(start, dx, dy)
      if (intent === 'undecided') return
      if (intent === 'content') {
        phase = 'ignored'
        return
      }
      phase = 'dragging'
      dragging.value = true
    }
    if (event.cancelable) event.preventDefault()
    samples.push({ y: touch.clientY, t: event.timeStamp })
    if (samples.length > 12) samples = samples.slice(-12)
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => place(sheetOffset(dy), 'none'))
  }

  function onTouchEnd(event: TouchEvent): void {
    if (phase !== 'dragging' || !start) {
      if (phase !== 'settling') phase = 'idle'
      return
    }
    cancelAnimationFrame(frame)
    const velocity = event.type === 'touchcancel' ? 0 : releaseVelocity(samples)
    if (event.type !== 'touchcancel' && shouldDismiss(offset, velocity, start.height)) void slideOut(velocity)
    else springBack()
  }

  function bind(sheet: HTMLElement | null): void {
    if (bound === sheet) return
    if (bound) {
      bound.removeEventListener('touchstart', onTouchStart)
      bound.removeEventListener('touchmove', onTouchMove)
      bound.removeEventListener('touchend', onTouchEnd)
      bound.removeEventListener('touchcancel', onTouchEnd)
    }
    bound = sheet
    if (!sheet) return
    sheet.addEventListener('touchstart', onTouchStart, { passive: true })
    sheet.addEventListener('touchmove', onTouchMove, { passive: false })
    sheet.addEventListener('touchend', onTouchEnd, { passive: true })
    sheet.addEventListener('touchcancel', onTouchEnd, { passive: true })
  }

  watch(options.sheet, bind, { immediate: true, flush: 'post' })
  onBeforeUnmount(() => {
    bind(null)
    if (settleTimer) clearTimeout(settleTimer)
    cancelAnimationFrame(frame)
  })

  return {
    /** A finger is moving the sheet now. */
    dragging,
    /** Slides the sheet away, then calls onDismiss: for a Back or Close button. */
    dismiss: (): Promise<void> => slideOut(0),
    present,
    reset,
  }
}
