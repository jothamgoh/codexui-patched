import type { Pinia } from 'pinia'
import { useComposerDraftStore } from '../stores/composerDrafts'
import { appScriptIn, hasUnsentDrafts, shouldReload } from '../utils/appVersion'

/** How often an app left on screen looks again. */
const CHECK_EVERY_MS = 15 * 60_000

/** A text box or editable area has the focus: something may be half typed there. */
function editing(): boolean {
  const element = document.activeElement
  if (!element) return false
  if (element instanceof HTMLTextAreaElement) return element.value.trim() !== ''
  if (element instanceof HTMLInputElement) return element.type !== 'button' && element.value.trim() !== ''
  return element instanceof HTMLElement && element.isContentEditable
}

/**
 * Reloads the app once the server serves a newer build (utils/appVersion.ts): when it comes back
 * to the screen or online, and every 15 minutes while shown, unless a draft or a half-typed box
 * would be lost, in which case it looks again next time.
 */
export function watchForAppUpdates(pinia: Pinia): void {
  const loaded = appScriptIn(document.documentElement.outerHTML)
  if (!loaded) return
  const drafts = useComposerDraftStore(pinia)
  let checking = false
  const check = async (): Promise<void> => {
    if (checking || document.visibilityState !== 'visible') return
    checking = true
    try {
      const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' })
      if (!response.ok) return
      const live = appScriptIn(await response.text())
      if (shouldReload({ loaded, live, unsent: hasUnsentDrafts(drafts.draftsByThreadId), editing: editing() })) window.location.reload()
    } catch {
      // Offline or the server restarting: look again next time.
    } finally {
      checking = false
    }
  }
  document.addEventListener('visibilitychange', () => void check())
  window.addEventListener('online', () => void check())
  window.setInterval(() => void check(), CHECK_EVERY_MS)
}
