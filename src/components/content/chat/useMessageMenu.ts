import { computed, ref, type Ref } from 'vue'
import type { UiMessage } from '../../../types/codex'
import { copyText } from './clipboard'
import type { MessageMenuAction } from './MessageMenuSheet.vue'

const LONG_PRESS_MS = 450
const LONG_PRESS_SLOP_PX = 10

/**
 * Phones keep Copy, Select text, Fork and Roll back in a menu opened by a long
 * press on a message, instead of icons under every message. A long press must
 * not also select text, so messages only become selectable through Select text.
 */
export function useMessageMenu(options: {
  enabled: Ref<boolean>
  canFork: (message: UiMessage) => boolean
  canRollback: (message: UiMessage) => boolean
  fork: (message: UiMessage) => void
  rollback: (message: UiMessage) => void
  preview: (message: UiMessage) => string
}) {
  const menuMessage = ref<UiMessage | null>(null)
  /** A message whose text can be selected, after "Select text" in its menu. */
  const selectableMessageId = ref<string | null>(null)
  const copyNotice = ref('')
  let copyNoticeTimer = 0
  let longPress: { timer: number; x: number; y: number } | null = null
  let suppressClickUntil = 0

  const actions = computed<MessageMenuAction[]>(() => {
    const message = menuMessage.value
    if (!message) return []
    const hasText = message.text.trim().length > 0
    const list: MessageMenuAction[] = []
    if (hasText) list.push('copy')
    if (hasText && message.role === 'assistant') list.push('select')
    if (options.canFork(message)) list.push('fork')
    if (options.canRollback(message)) list.push('rollback')
    return list
  })
  const preview = computed(() => menuMessage.value ? options.preview(menuMessage.value) : '')

  function canOpen(message: UiMessage): boolean {
    return options.enabled.value && (message.role === 'user' || message.role === 'assistant')
      && selectableMessageId.value !== message.id
  }

  function cancelLongPress(): void {
    if (longPress) window.clearTimeout(longPress.timer)
    longPress = null
  }

  function open(message: UiMessage): void {
    // The press that opened the menu must not also follow a link or press a button.
    suppressClickUntil = Date.now() + 700
    window.getSelection()?.removeAllRanges()
    navigator.vibrate?.(8)
    menuMessage.value = message
  }

  function onPointerDown(event: PointerEvent, message: UiMessage): void {
    if (!canOpen(message) || (event.pointerType === 'mouse' && event.button !== 0)) return
    cancelLongPress()
    longPress = {
      x: event.clientX,
      y: event.clientY,
      timer: window.setTimeout(() => {
        longPress = null
        open(message)
      }, LONG_PRESS_MS),
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (longPress && Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > LONG_PRESS_SLOP_PX) cancelLongPress()
  }

  function onContextMenu(event: MouseEvent, message: UiMessage): void {
    if (!canOpen(message)) return
    event.preventDefault()
    cancelLongPress()
    open(message)
  }

  function onClickCapture(event: MouseEvent): void {
    if (Date.now() >= suppressClickUntil) return
    event.preventDefault()
    event.stopPropagation()
  }

  function onAction(action: MessageMenuAction): void {
    const message = menuMessage.value
    menuMessage.value = null
    if (!message) return
    if (action === 'copy') {
      void copyText(message.text).then(() => {
        copyNotice.value = 'Copied'
        window.clearTimeout(copyNoticeTimer)
        copyNoticeTimer = window.setTimeout(() => { copyNotice.value = '' }, 1400)
      })
    } else if (action === 'select') {
      selectableMessageId.value = message.id
    } else {
      // Let the menu sheet close before the next dialog opens.
      window.setTimeout(() => {
        if (action === 'fork') options.fork(message)
        else options.rollback(message)
      }, 200)
    }
  }

  /** Leaves text selection when the user presses anywhere but the message or the selection's own controls. */
  function onDocumentPointerDown(target: Element, keepSelection: boolean): void {
    const id = selectableMessageId.value
    if (!id || keepSelection) return
    if (!target.closest(`[data-message-id="${CSS.escape(id)}"], [data-response-selection-actions], [data-response-annotation-editor], .response-annotation-marker`)) {
      selectableMessageId.value = null
    }
  }

  function reset(): void {
    cancelLongPress()
    menuMessage.value = null
    selectableMessageId.value = null
  }

  function dispose(): void {
    cancelLongPress()
    window.clearTimeout(copyNoticeTimer)
  }

  return {
    menuMessage, selectableMessageId, copyNotice, actions, preview,
    onPointerDown, onPointerMove, cancelLongPress, onContextMenu, onClickCapture, onAction, onDocumentPointerDown, reset, dispose,
  }
}
