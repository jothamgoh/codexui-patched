import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { messageTapVerdict, TAP_CONTROLS, type MessageTapVerdict, type TapPoint } from './messageTap'

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])

/** Whether an element takes typing, so a tap away from it only puts the keyboard away. */
function isTextField(element: Element | null): element is HTMLElement {
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled
  if (element instanceof HTMLInputElement) return !element.readOnly && !element.disabled && !NON_TEXT_INPUTS.has(element.type)
  return element instanceof HTMLElement && element.isContentEditable
}

function hasTextSelection(): boolean {
  const selection = document.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim())
}

type Press = TapPoint & { pointerId: number; fieldFocused: boolean; textSelected: boolean }

/**
 * Taps on messages, for a touch screen: what each finger did, recorded without touching it (passive
 * listeners, nothing prevented, no timers), so a long press stays the browser's text selection. A
 * click on a message asks verdict() whether it was a plain tap that opens the message's actions.
 */
export function useMessageTap(options: {
  /** Touch screens only; a desktop keeps its hover ⋯. */
  enabled: Readonly<Ref<boolean>>
  /** The selection's Add to chat bar or the comment box is up. */
  selectionShown: () => boolean
}) {
  let press: Press | null = null
  let lift: TapPoint | null = null
  let scrolledAtMs = -Infinity
  let draggedAtMs = -Infinity
  let panning = false
  let selectionEndedAtMs = -Infinity
  let selecting = false

  // Before any other handler, so a selection another handler clears on the way down still counts.
  function onPointerDown(event: PointerEvent): void {
    if (!event.isPrimary) return
    press = {
      x: event.clientX, y: event.clientY, atMs: performance.now(), pointerId: event.pointerId,
      fieldFocused: isTextField(document.activeElement),
      textSelected: hasTextSelection() || options.selectionShown(),
    }
    lift = null
  }

  function onPointerUp(event: PointerEvent): void {
    if (press?.pointerId === event.pointerId) lift = { x: event.clientX, y: event.clientY, atMs: performance.now() }
  }

  /** The browser took the finger to scroll; its drag lasts until the finger lifts. */
  function onPointerCancel(): void {
    press = null
    lift = null
    panning = true
    draggedAtMs = performance.now()
  }

  function onTouchEnd(): void {
    if (panning) draggedAtMs = performance.now()
    panning = false
  }

  function onScroll(): void {
    scrolledAtMs = performance.now()
  }

  function onSelectionChange(): void {
    const selected = hasTextSelection()
    if (selecting && !selected) selectionEndedAtMs = performance.now()
    selecting = selected
  }

  /**
   * What a click on a message was: 'open' for a plain tap on it, else why it opens nothing; null on
   * a desktop pointer. A click without a press of its own, as a screen reader sends, counts as a tap.
   */
  function verdict(event: MouseEvent, message: Element): MessageTapVerdict | null {
    if (!options.enabled.value) return null
    const atMs = performance.now()
    const own = press && lift && atMs - lift.atMs < 1000 ? { down: press, up: lift } : null
    press = null
    lift = null
    const here = { x: event.clientX, y: event.clientY, atMs }
    const target = event.target instanceof Element ? event.target : null
    const control = target?.closest(TAP_CONTROLS) ?? null
    const field = document.activeElement
    const result = messageTapVerdict({
      down: own?.down ?? here,
      up: own?.up ?? here,
      fieldFocused: own ? own.down.fieldFocused : isTextField(field),
      textSelected: (own?.down.textSelected ?? false) || hasTextSelection() || options.selectionShown(),
      selectionEndedAtMs,
      scrolledAtMs,
      draggedAtMs,
      onControl: control !== null && message.contains(control),
    })
    // Put the keyboard away when the browser left the field focused.
    if (result === 'field' && !control && isTextField(field) && !(target && field.contains(target))) field.blur()
    return result
  }

  onMounted(() => {
    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
    window.addEventListener('pointerup', onPointerUp, { capture: true, passive: true })
    window.addEventListener('pointercancel', onPointerCancel, { capture: true, passive: true })
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true })
    window.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true })
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    document.addEventListener('selectionchange', onSelectionChange)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('pointerdown', onPointerDown, { capture: true })
    window.removeEventListener('pointerup', onPointerUp, { capture: true })
    window.removeEventListener('pointercancel', onPointerCancel, { capture: true })
    window.removeEventListener('touchend', onTouchEnd, { capture: true })
    window.removeEventListener('touchcancel', onTouchEnd, { capture: true })
    document.removeEventListener('scroll', onScroll, { capture: true })
    document.removeEventListener('selectionchange', onSelectionChange)
  })

  return { verdict }
}
