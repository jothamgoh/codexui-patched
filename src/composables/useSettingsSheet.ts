import { ref } from 'vue'

/**
 * Settings, as Claude Duet opens it from the round button with Jo's initial: one sheet for the app,
 * with pages of its own for quiet hours, the morning brief, what Claude can do without asking,
 * proactive work and OpenCode's model providers.
 * One copy for the page, so any screen can open it on a page.
 */

export type SettingsPage = 'main' | 'quietHours' | 'morningBrief' | 'standingRules' | 'proactive' | 'opencode' | 'opencodeProvider'

const open = ref(false)
const page = ref<SettingsPage>('main')

/** Opens Settings, on its first page or on one of its own. */
export function openSettings(at: SettingsPage = 'main'): void {
  page.value = at
  open.value = true
}

export function useSettingsSheet() {
  return { open, page, openSettings }
}
