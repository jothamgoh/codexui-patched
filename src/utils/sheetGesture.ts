/**
 * When a drag on a phone sheet closes it, as an iOS sheet decides: a pull down from its top
 * (its header, or its content scrolled to the top) follows the finger, and on release the sheet
 * closes if it went far enough or was flicked, else springs back. Kept free of Vue so the tests
 * can load it on its own.
 */

/** Movement in px before a touch counts as heading one way or the other. */
export const DRAG_SLOP_PX = 4
/** A touch held this long before it moves is selecting text, not dragging the sheet. */
export const LONG_PRESS_MS = 450
/** Past this share of the sheet's height, a release closes it however slowly the finger moved. */
export const DISMISS_DISTANCE_RATIO = 0.35
/** A flick: moving down at least this fast at release (px per ms) closes the sheet... */
export const DISMISS_VELOCITY = 0.6
/** ...once it has moved at least this far. */
export const MIN_FLICK_PX = 30
/** Moving back up at least this fast at release keeps the sheet open, wherever it is. */
export const RETURN_VELOCITY = -0.3
/** How far back the samples for the release speed reach. */
export const VELOCITY_WINDOW_MS = 100

export type DragStart = {
  /** The touch began on the sheet's header or grabber, which close it from anywhere. */
  fromHandle: boolean
  /** The sheet's content was scrolled to its top when the touch began. */
  atTop: boolean
}

/**
 * What a touch that has moved by (dx, dy) does: drag the sheet, leave it to the content
 * (scrolling, a sideways swipe), or not yet tell. A pull down closes from the handle, or from
 * the content at its top; a push up from the handle stretches the sheet a little.
 */
export function dragIntent(start: DragStart, dx: number, dy: number): 'drag' | 'content' | 'undecided' {
  const across = Math.abs(dx)
  if (across < DRAG_SLOP_PX && Math.abs(dy) < DRAG_SLOP_PX) {
    // iOS starts scrolling on the first move it is not stopped from: a pull down from the top is
    // taken at once, before its rubber band begins.
    return dy > 0 && dy >= across && (start.fromHandle || start.atTop) ? 'drag' : 'undecided'
  }
  if (across > Math.abs(dy)) return 'content'
  if (dy > 0) return start.fromHandle || start.atTop ? 'drag' : 'content'
  return start.fromHandle ? 'drag' : 'content'
}

/**
 * Where the sheet sits for a finger `dy` px below where it started: with it on the way down,
 * resisting more and more on the way up, as iOS rubber-bands past an edge.
 */
export function sheetOffset(dy: number, stretch = 120): number {
  if (dy >= 0) return dy
  return -stretch * (1 - 1 / ((-dy * 0.55) / stretch + 1))
}

export type DragSample = { y: number; t: number }

/** The finger's speed at release in px per ms, down positive, from the samples of the last VELOCITY_WINDOW_MS. */
export function releaseVelocity(samples: readonly DragSample[]): number {
  const last = samples.at(-1)
  if (!last) return 0
  const first = samples.find((sample) => last.t - sample.t <= VELOCITY_WINDOW_MS) ?? last
  const elapsed = last.t - first.t
  return elapsed > 0 ? (last.y - first.y) / elapsed : 0
}

/** Whether a sheet let go `offset` px down, moving at `velocity`, closes or springs back. */
export function shouldDismiss(offset: number, velocity: number, height: number): boolean {
  if (offset <= 0 || velocity <= RETURN_VELOCITY) return false
  if (offset >= height * DISMISS_DISTANCE_RATIO) return true
  return velocity >= DISMISS_VELOCITY && offset >= MIN_FLICK_PX
}

/** How long the sheet takes to slide the rest of the way out, faster after a faster flick. */
export function dismissDurationMs(offset: number, velocity: number, height: number): number {
  const remaining = Math.max(0, height - offset)
  const speed = Math.max(velocity, 1.4)
  return Math.round(Math.min(320, Math.max(160, remaining / speed)))
}

/** How far a sheet has gone from open (0) to closed (1), for its backdrop and the screen behind it. */
export function dismissProgress(offset: number, height: number): number {
  return height > 0 ? Math.min(1, Math.max(0, offset / height)) : 0
}
