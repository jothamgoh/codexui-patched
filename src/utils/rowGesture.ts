/**
 * What a touch on a list row does, as iOS lists decide. A vertical drag is the list scrolling, and
 * a sideways swipe pulls the row's face to show what is behind it. Released far enough, a swipe
 * acts at once (Done, Pin), unless its row holds that way open: then the row rests open at its
 * button's width, as Delete does in iOS Mail and Reminders, and only a tap on the button acts. A
 * tap on the open row or a swipe back closes it. Kept free of Vue so the tests can load it on its own.
 */

/** Movement in px before a touch counts as a swipe or a scroll; it ends a long press too. */
export const MOVE_SLOP = 8
/** How far the face must be pulled, in px, for a release to act or to open the row. */
export const SWIPE_AT = 64
/** The furthest the face follows the finger. */
export const MAX_PULL = 104
/** Where a row held open rests: its button's width. */
export const OPEN_WIDTH = 88

export type SwipeDirection = 'left' | 'right'

/** What a touch that has moved (dx, dy) px since it began is: not clear yet, the list scrolling, or a swipe one way. */
export function touchIntent(dx: number, dy: number): 'undecided' | 'scroll' | SwipeDirection {
  if (Math.abs(dy) > MOVE_SLOP && Math.abs(dy) >= Math.abs(dx)) return 'scroll'
  if (dx < -MOVE_SLOP) return 'left'
  if (dx > MOVE_SLOP) return 'right'
  return 'undecided'
}

/** Where the face rests: 0 closed, or open showing the button behind it, negative to the left. */
export function restOffset(open: SwipeDirection | null): number {
  if (open === 'left') return -OPEN_WIDTH
  return open === 'right' ? OPEN_WIDTH : 0
}

/**
 * Where the face is for a finger `dx` px from where it touched down. A closed row follows the swipe
 * its own way only; an open row moves from where it rests, back to closed or a little further out.
 */
export function pullOffset(sliding: SwipeDirection, open: SwipeDirection | null, dx: number): number {
  const at = restOffset(open) + dx
  return (open ?? sliding) === 'left' ? Math.min(0, Math.max(-MAX_PULL, at)) : Math.max(0, Math.min(MAX_PULL, at))
}

/** What lifting the finger does. */
export type RowRelease =
  /** Back to closed. `swallow`: the touch was a tap on an open row, which must not open the row too. */
  | { kind: 'close'; swallow: boolean }
  /** Rests open that way, its button showing. */
  | { kind: 'open'; direction: SwipeDirection }
  /** Runs the action behind it at once. */
  | { kind: 'act'; direction: SwipeDirection }

export function rowRelease(touch: {
  /** The way the row rested open when the touch began, or null. */
  open: SwipeDirection | null
  /** The way the face was pulled, or null when the finger never moved past the slop. */
  sliding: SwipeDirection | null
  /** Where the face is now. */
  offset: number
  /** The ways a swipe rests open instead of acting. */
  holds: readonly SwipeDirection[]
}): RowRelease {
  const far = Math.abs(touch.offset) >= SWIPE_AT
  if (touch.open) {
    if (!touch.sliding) return { kind: 'close', swallow: true }
    return far ? { kind: 'open', direction: touch.open } : { kind: 'close', swallow: false }
  }
  if (!touch.sliding || !far) return { kind: 'close', swallow: false }
  return touch.holds.includes(touch.sliding) ? { kind: 'open', direction: touch.sliding } : { kind: 'act', direction: touch.sliding }
}
