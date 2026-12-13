import { ref } from 'vue'
import type { UiMessage } from '../../../types/codex'
import { copyText } from './clipboard'

export type MessageMenuAction = 'reply' | 'copy' | 'fork' | 'rollback'

/** Longest quote Reply puts in the composer; the agent already has the whole message. */
const REPLY_QUOTE_MAX_CHARS = 1200

/** The words Reply quotes: the message, cut at a word boundary when it is long. */
export function replyQuote(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= REPLY_QUOTE_MAX_CHARS) return trimmed
  const cut = trimmed.slice(0, REPLY_QUOTE_MAX_CHARS)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > REPLY_QUOTE_MAX_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

/**
 * Reply, Copy, Fork from here and Roll back to here for a message. A touch
 * screen opens them in a bottom sheet when the message is tapped (useMessageTap);
 * a desktop has a "⋯" under the message, a dropdown on wide screens. Neither
 * touches the message text, so a long press still selects text natively.
 */
export function useMessageMenu(options: {
  canFork: (message: UiMessage) => boolean
  canRollback: (message: UiMessage) => boolean
  fork: (message: UiMessage) => void
  rollback: (message: UiMessage) => void
  reply: (message: UiMessage) => void
}) {
  /** The message whose phone menu sheet is open. */
  const menuMessage = ref<UiMessage | null>(null)
  const copyNotice = ref('')
  let copyNoticeTimer = 0

  function actionsFor(message: UiMessage): MessageMenuAction[] {
    const hasText = message.text.trim().length > 0
    const list: MessageMenuAction[] = []
    if (hasText) list.push('reply', 'copy')
    if (options.canFork(message)) list.push('fork')
    if (options.canRollback(message)) list.push('rollback')
    return list
  }

  function run(message: UiMessage, action: MessageMenuAction): void {
    if (action === 'copy') {
      void copyText(message.text).then(() => {
        copyNotice.value = 'Copied'
        window.clearTimeout(copyNoticeTimer)
        copyNoticeTimer = window.setTimeout(() => { copyNotice.value = '' }, 1400)
      })
    } else if (action === 'reply') {
      options.reply(message)
    } else if (action === 'fork') {
      options.fork(message)
    } else {
      options.rollback(message)
    }
  }

  /** An action picked in the phone sheet: the sheet closes before the next dialog opens. */
  function onSheetAction(action: MessageMenuAction): void {
    const message = menuMessage.value
    menuMessage.value = null
    if (!message) return
    if (action === 'fork' || action === 'rollback') window.setTimeout(() => run(message, action), 200)
    else run(message, action)
  }

  function reset(): void {
    menuMessage.value = null
  }

  function dispose(): void {
    window.clearTimeout(copyNoticeTimer)
  }

  return { menuMessage, copyNotice, actionsFor, run, onSheetAction, reset, dispose }
}
