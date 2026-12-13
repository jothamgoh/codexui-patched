/**
 * Keyboard shortcuts on every computer Jo uses: ⌘ on his Mac, Ctrl on Linux (Omarchy) and Windows.
 * Omarchy's Hyprland keeps Super for itself (Super+1–9 switch workspaces, Super+K lists its keys,
 * Super+J splits), so Linux shortcuts use Ctrl, and hints say "Ctrl". Kept free of Vue so the tests
 * load it; the functions take the platform, which the page reads once (SHORTCUT_PLATFORM).
 */

export type ShortcutPlatform = 'mac' | 'other'

type NavigatorLike = { platform?: string; userAgentData?: { platform?: string } }

/** A Mac, iPhone or iPad uses ⌘; every other computer, Ctrl. */
export function shortcutPlatform(nav?: NavigatorLike | null): ShortcutPlatform {
  const platform = nav?.userAgentData?.platform || nav?.platform || ''
  return /mac|iphone|ipad|ipod/iu.test(platform) ? 'mac' : 'other'
}

/** The page's platform, read once. */
export const SHORTCUT_PLATFORM: ShortcutPlatform = shortcutPlatform(typeof navigator === 'undefined' ? null : navigator as NavigatorLike)

/** The key held for shortcuts, as KeyboardEvent.key names it: holding it shows the chats' numbers. */
export function primaryModifierKey(platform: ShortcutPlatform): 'Meta' | 'Control' {
  return platform === 'mac' ? 'Meta' : 'Control'
}

/** Whether the shortcut key is down, and not the other one: ⌘ without Ctrl on a Mac, Ctrl without Super elsewhere. */
export function hasPrimaryModifier(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>, platform: ShortcutPlatform): boolean {
  return platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

/** How a Mac writes a few keys. */
const MAC_KEYS: Readonly<Record<string, string>> = { Enter: '↩' }

/** A shortcut as the platform writes it: "⌘K", "⌘⌥]", "⌘↩" on a Mac; "Ctrl+K", "Ctrl+Alt+]", "Ctrl+Enter" elsewhere. */
export function shortcutLabel(key: string, platform: ShortcutPlatform, options: { alt?: boolean } = {}): string {
  if (platform === 'mac') return `⌘${options.alt ? '⌥' : ''}${MAC_KEYS[key] ?? key}`
  return ['Ctrl', ...(options.alt ? ['Alt'] : []), key].join('+')
}
