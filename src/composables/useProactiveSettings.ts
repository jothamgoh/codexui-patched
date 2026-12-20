import { ref } from 'vue'
import { getProactiveSettings, saveProactiveSettings } from '../api/proactiveSettings'
import type { ProactiveSettings } from '../types/proactive'

/**
 * Proactive work's settings, as Settings › Proactive work shows them: kept on the server, so the
 * phone and the desktop agree, and read again each time the page opens. One copy for the page, which
 * each part of the page (condensing, models) reads and saves its own fields of.
 */

const settings = ref<ProactiveSettings | null>(null)
const loadError = ref('')

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

async function refresh(): Promise<void> {
  try {
    settings.value = await getProactiveSettings()
    loadError.value = ''
  } catch (error) {
    loadError.value = errorText(error, 'Couldn’t load the proactive work settings. Try again.')
  }
}

/** Saves the fields given; the server's copy of all of them comes back. Throws why it couldn't. */
async function save(patch: Partial<Omit<ProactiveSettings, 'updatedAtIso'>>): Promise<void> {
  settings.value = await saveProactiveSettings(patch)
  loadError.value = ''
}

export function useProactiveSettings() {
  return { settings, loadError, refresh, save }
}
