import { hasPrimaryModifier, type ShortcutPlatform } from './shortcutKeys'

export type ComposerKeyEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
>

/** ⌘↩ sends on a Mac, Ctrl+Enter on Linux and Windows; a plain Enter starts a new line. */
export function shouldSubmitComposerWithCommandEnter(event: ComposerKeyEvent, platform: ShortcutPlatform): boolean {
  return event.key === 'Enter'
    && hasPrimaryModifier(event, platform)
    && !event.altKey
    && !event.shiftKey
    && !event.isComposing
}
