/**
 * On a touch screen a tap on a message opens its actions, as in Claude Duet, so no ⋯ sits under
 * each message. A long press stays the browser's text selection: it sends no click, and a press
 * held that long is not a tap. These rules pick out the taps that must open nothing.
 */

/** How far a finger may drift and still tap, in px. */
export const TAP_SLOP_PX = 10
/** A press held this long is a long press, which belongs to the browser. */
export const LONG_PRESS_MS = 500
/** A tap this soon after a text selection ended was only clearing it. */
export const SELECTION_GRACE_MS = 400
/** The feed moved this recently before the finger went down: the tap only stopped it. */
export const SCROLL_SETTLE_MS = 150
/** How long a flick keeps the feed moving after the finger lifts, so the feed's scrolling is the user's. */
export const FLICK_MS = 1500

/** Where and when the finger went down or lifted, in px and ms on one clock. */
export type TapPoint = { x: number; y: number; atMs: number }

export type MessageTap = {
  down: TapPoint
  up: TapPoint
  /** A text field, such as the composer, had focus as the finger went down. */
  fieldFocused: boolean
  /** Text was selected as the finger went down or is now, or the selection's Add to chat bar or comment box was up. */
  textSelected: boolean
  /** When a text selection last ended; -Infinity when none has. */
  selectionEndedAtMs: number
  /** When the feed last scrolled; -Infinity when it hasn't. */
  scrolledAtMs: number
  /** When a finger last finished dragging the page; -Infinity when none has. */
  draggedAtMs: number
  /** It landed on a link, a button, a code block's header, a picture or another control. */
  onControl: boolean
}

/** 'open' opens the message's actions; every other answer names why the tap opens nothing. */
export type MessageTapVerdict = 'open' | 'field' | 'selection' | 'scroll' | 'long-press' | 'control'

export function messageTapVerdict(tap: MessageTap): MessageTapVerdict {
  // The first tap away from the composer only puts the keyboard away.
  if (tap.fieldFocused) return 'field'
  if (tap.textSelected || tap.up.atMs - tap.selectionEndedAtMs < SELECTION_GRACE_MS) return 'selection'
  const moved = Math.hypot(tap.up.x - tap.down.x, tap.up.y - tap.down.y) > TAP_SLOP_PX
  // The feed still moving from the user's own flick; the feed following a reply as it streams is not that.
  const stoppedFlick = tap.scrolledAtMs > tap.down.atMs - SCROLL_SETTLE_MS && tap.draggedAtMs > tap.down.atMs - FLICK_MS
  if (moved || stoppedFlick) return 'scroll'
  if (tap.up.atMs - tap.down.atMs >= LONG_PRESS_MS) return 'long-press'
  if (tap.onControl) return 'control'
  return 'open'
}

/** What a tap on a message leaves to itself: links, buttons, fields, a code block's header, pictures and other controls. */
export const TAP_CONTROLS = [
  'a', 'button', 'input', 'textarea', 'select', 'label', 'summary', 'details', 'img', 'video', 'audio', 'iframe',
  '[role="button"]', '[role="link"]', '[role="menuitem"]', '[role="checkbox"]', '[role="switch"]', '[role="tab"]', '[role="option"]',
  '[contenteditable]:not([contenteditable="false"])', '[tabindex]:not([tabindex="-1"])', '.md-code-header',
].join(', ')
