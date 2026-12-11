import { onBeforeUnmount, ref } from 'vue'

/**
 * Touch gestures on an inbox row: a long press asks for its actions, and a swipe past the
 * threshold runs the action behind it (left or right). A vertical drag is the list
 * scrolling and is left alone; the click a gesture ends in is swallowed.
 */
export function useRowGestures(options: {
  canLongPress: () => boolean
  /** Whether a swipe that way does anything. */
  canSwipe: (direction: 'left' | 'right') => boolean
  onLongPress: () => void
  onSwipe: (direction: 'left' | 'right') => void
}) {
  const LONG_PRESS_MS = 550
  const MOVE_SLOP = 8
  const SWIPE_AT = 64
  const MAX_PULL = 104

  /** How far the row's face is pulled: negative to the left. */
  const offset = ref(0)
  let startX = 0
  let startY = 0
  let tracking = false
  let sliding: 'left' | 'right' | null = null
  let pressTimer: ReturnType<typeof setTimeout> | null = null
  let ignoreClickUntil = 0
  /** The long press fired during this touch, so lifting the finger must not click. */
  let pressed = false

  function clearPress(): void {
    if (pressTimer) clearTimeout(pressTimer)
    pressTimer = null
  }

  function reset(): void {
    clearPress()
    tracking = false
    sliding = null
    offset.value = 0
  }

  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0]
    if (!touch) return
    reset()
    pressed = false
    tracking = true
    startX = touch.clientX
    startY = touch.clientY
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
      if (Math.abs(deltaY) > MOVE_SLOP && Math.abs(deltaY) >= Math.abs(deltaX)) {
        tracking = false
        return
      }
      const direction = deltaX < -MOVE_SLOP ? 'left' : deltaX > MOVE_SLOP ? 'right' : null
      if (!direction || !options.canSwipe(direction)) return
      sliding = direction
    }
    if (event.cancelable) event.preventDefault()
    ignoreClickUntil = Date.now() + 450
    offset.value = sliding === 'left' ? Math.min(0, Math.max(-MAX_PULL, deltaX)) : Math.max(0, Math.min(MAX_PULL, deltaX))
  }

  function onTouchEnd(event: TouchEvent): void {
    // The actions sheet opens under the finger; the click a release makes would land on it.
    if (pressed) {
      pressed = false
      if (event.cancelable) event.preventDefault()
      return
    }
    const direction = sliding && Math.abs(offset.value) >= SWIPE_AT ? sliding : null
    reset()
    if (direction) options.onSwipe(direction)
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

  onBeforeUnmount(clearPress)

  return { offset, onTouchStart, onTouchMove, onTouchEnd, reset, swallowsClick, onContextMenu }
}
