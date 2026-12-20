import { PROACTIVE_SETTINGS_PATH, type ProactiveSettings } from '../types/proactive'

async function readResponse(response: Response): Promise<ProactiveSettings> {
  const payload = await response.json().catch(() => null) as { data?: ProactiveSettings; error?: string } | null
  if (!response.ok) throw new Error(payload?.error || `Couldn’t reach the proactive work settings (error ${response.status.toString()}).`)
  if (!payload?.data) throw new Error('Couldn’t read the proactive work settings: the answer was empty.')
  return payload.data
}

/** GET /codex-api/proactive-settings → { data: ProactiveSettings } */
export async function getProactiveSettings(): Promise<ProactiveSettings> {
  return readResponse(await fetch(PROACTIVE_SETTINGS_PATH, { cache: 'no-store' }))
}

/** PUT /codex-api/proactive-settings with the fields to change → { data: ProactiveSettings }, as the server keeps them. */
export async function saveProactiveSettings(patch: Partial<Omit<ProactiveSettings, 'updatedAtIso'>>): Promise<ProactiveSettings> {
  return readResponse(await fetch(PROACTIVE_SETTINGS_PATH, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }))
}
