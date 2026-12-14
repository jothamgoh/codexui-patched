import { onBeforeUnmount, ref, type Ref } from 'vue'
import { MOVE_SLOP, pullOffset, restOffset, rowRelease, touchIntent, type SwipeDirection } from '../../../utils/rowGesture'

/** Closes the row resting open, if any: only one is open at a time. */
let closeOpenRow: (() => void) | null = null

/**
 * Touch gestures on a list row (rowGesture.ts decides): a long press asks for its actions, and a
 * swipe past the threshold runs the action behind it (left or right). A vertical drag is the list
 * scrolling and is left alone; the click a gesture ends in is swallowed.
 *
 * `holdOpen` opts a way in to iOS Mail's pattern: a swipe that way rests open at its button's width
 * and never acts by itself; the row's own button does. A tap on the open row (which opens nothing),
 * a swipe back, a vertical drag on it, a touch anywhere else (where any other scroll starts) or
 * another row opening closes it. The list moving under it on its own, as when a task arrives, does
 * not: the button stays where the finger is headed.
 */
export function useRowGestures(options: {
  canLongPress: () => boolean
  /** Whether a swipe that way does anything. */
  canSwipe: (direction: SwipeDirection) => boolean
  onLongPress: () => void
  /** A swipe released past the threshold, on a way the row doesn't hold open. */
  onSwipe: (direction: SwipeDirection) => void
  /** The ways a swipe rests open showing the row's button, and the row's element: a touch outside it closes the row. */
  holdOpen?: { ways: readonly SwipeDirection[]; row: Ref<HTMLElement | null> }
}) {
  const LONG_PRESS_MS = 550
  const holds = options.holdOpen?.ways ?? []

  /** How far the row's face is pulled: negative to the left. */
  const offset = ref(0)
  /** The finger is moving the face, which follows it without easing. */
  const dragging = ref(false)
  /** The way the row rests open, its button showing; null while closed. */
  const opened = ref<SwipeDirection | null>(null)
  let startX = 0
  let startY = 0
  let tracking = false
  let sliding: SwipeDirection | null = null
  /** Where the row rested when this touch began. */
  let startOpen: SwipeDirection | null = null
  let pressTimer: ReturnType<typeof setTimeout> | null = null
  let ignoreClickUntil = 0
  /** The long press fired during this touch, so lifting the finger must not click. */
  let pressed = false

  function clearPress(): void {
    if (pressTimer) clearTimeout(pressTimer)
    pressTimer = null
  }

  /** A touch outside the open row closes it. */
  function onTouchElsewhere(event: Event): void {
    const row = options.holdOpen?.row.value
    if (row && event.target instanceof Node && row.contains(event.target)) return
    reset()
  }

  function watchElsewhere(on: boolean): void {
    if (typeof document === 'undefined') return
    if (on) document.addEventListener('pointerdown', onTouchElsewhere, { capture: true })
    else document.removeEventListener('pointerdown', onTouchElsewhere, { capture: true })
  }

  /** Closes the row and forgets the touch. */
  function reset(): void {
    clearPress()
    tracking = false
    sliding = null
    dragging.value = false
    offset.value = 0
    if (!opened.value) return
    opened.value = null
    if (closeOpenRow === reset) closeOpenRow = null
    watchElsewhere(false)
  }

  function open(direction: SwipeDirection): void {
    if (closeOpenRow && closeOpenRow !== reset) closeOpenRow()
    closeOpenRow = reset
    if (!opened.value) watchElsewhere(true)
    opened.value = direction
    offset.value = restOffset(direction)
  }

  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0]
    if (!touch) return
    clearPress()
    pressed = false
    tracking = true
    sliding = null
    startOpen = opened.value
    startX = touch.clientX
    startY = touch.clientY
    // A touch on an open row closes it or moves it; it never long-presses.
    if (startOpen) return
    offset.value = 0
    if (options.canLongPress()) {
      pressTimer = setTimeout(() => {
        ignoreClickUntil = Date.now() + 650
        reset()
        pressed = true
        options.onLongPress()
      }, LONG_PRESS_MS)
    }
  }

  function onTouchMove(event: TouchEvent): void {
    const touch = event.touches[0]
    if (!tracking || !touch) return
    const deltaX = touch.clientX - startX
    const deltaY = touch.clientY - startY
    if (Math.abs(deltaX) > MOVE_SLOP || Math.abs(deltaY) > MOVE_SLOP) clearPress()
    if (!sliding) {
      const intent = touchIntent(deltaX, deltaY)
      if (intent === 'scroll') {
        if (startOpen) reset()
        tracking = false
        return
      }
      if (intent === 'undecided' || (!startOpen && !options.canSwipe(intent))) return
      sliding = intent
      dragging.value = true
    }
    if (event.cancelable) event.preventDefault()
    ignoreClickUntil = Date.now() + 450
    offset.value = pullOffset(sliding, startOpen, deltaX)
  }

  function onTouchEnd(event: TouchEvent): void {
    // The actions sheet opens under the finger; the click a release makes would land on it.
    if (pressed) {
      pressed = false
      if (event.cancelable) event.preventDefault()
      return
    }
    const release = tracking ? rowRelease({ open: startOpen, sliding, offset: offset.value, holds }) : { kind: 'close' as const, swallow: false }
    if (release.kind === 'open') {
      tracking = false
      sliding = null
      dragging.value = false
      open(release.direction)
      return
    }
    reset()
    if (release.kind === 'act') options.onSwipe(release.direction)
    else if (release.swallow) {
      // A tap that closes an open row opens nothing: neither the task nor its tick box.
      ignoreClickUntil = Date.now() + 450
      if (event.cancelable) event.preventDefault()
    }
  }

  /** A click that ends a long press or a swipe; the row should not open. */
  function swallowsClick(): boolean {
    return Date.now() < ignoreClickUntil
  }

  /** Android and desktop browsers open a context menu on a long press or right click. */
  function onContextMenu(event: MouseEvent): void {
    if (!options.canLongPress()) return
    event.preventDefault()
    if (swallowsClick()) return
    ignoreClickUntil = Date.now() + 650
    reset()
    options.onLongPress()
  }

  onBeforeUnmount(reset)

  return { offset, dragging, opened, onTouchStart, onTouchMove, onTouchEnd, reset, swallowsClick, onContextMenu }
}
