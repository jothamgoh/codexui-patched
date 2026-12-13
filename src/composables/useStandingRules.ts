import { ref } from 'vue'
import { getStandingRules, saveStandingRules } from '../api/standingRules'
import type { StandingRules } from '../types/standingRules'

/**
 * The user's standing rules, as Settings shows them: kept on the server, so the phone and the desktop
 * agree, and read again each time Settings opens. One copy for the page.
 */

const standingRules = ref<StandingRules | null>(null)
const loadError = ref('')

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

async function refresh(): Promise<void> {
  try {
    standingRules.value = await getStandingRules()
    loadError.value = ''
  } catch (error) {
    loadError.value = errorText(error, 'Couldn’t load your rules. Try again.')
  }
}

/** Saves the rules as the page lists them; the server's tidied copy comes back. Throws why it couldn't. */
async function save(rules: string[]): Promise<void> {
  standingRules.value = await saveStandingRules(rules)
  loadError.value = ''
}

export function useStandingRules() {
  return { standingRules, loadError, refresh, save }
}
