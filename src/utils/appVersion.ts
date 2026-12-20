import type { ComposerDraftMap } from './composerDrafts'

/**
 * Keeping an open app on the version the server has. A page loaded before an update keeps running
 * its old code until it reloads, and a phone keeps the app open for days, so the app looks for a
 * newer build when it comes back to the screen and reloads itself when nothing unsent would be lost.
 */

/** The app's own script as a page names it, such as "/assets/index-D7uKJm-v.js"; null in dev. */
export function appScriptIn(html: string): string | null {
  return html.match(/<script[^>]*\bsrc="(\/assets\/index-[^"]+\.js)"/u)?.[1] ?? null
}

/** Whether any chat has something typed, attached or noted that a reload would lose. */
export function hasUnsentDrafts(drafts: ComposerDraftMap): boolean {
  return Object.values(drafts).some((draft) => draft.text.trim() !== ''
    || draft.selectedImages.length > 0
    || draft.fileAttachments.length > 0
    || draft.selectedThreads.length > 0
    || draft.responseTextAnnotations.length > 0)
}

/** Whether to reload now: the server has another build, and nothing unsent is on screen. */
export function shouldReload(input: { loaded: string | null; live: string | null; unsent: boolean; editing: boolean }): boolean {
  if (!input.loaded || !input.live || input.loaded === input.live) return false
  return !input.unsent && !input.editing
}
