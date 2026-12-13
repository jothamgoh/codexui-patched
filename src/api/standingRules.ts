import { STANDING_RULES_PATH, type StandingRules } from '../types/standingRules'

async function readResponse(response: Response): Promise<StandingRules> {
  const payload = await response.json().catch(() => null) as { data?: StandingRules; error?: string } | null
  if (!response.ok) throw new Error(payload?.error || `Couldn’t reach your rules (error ${response.status.toString()}).`)
  if (!payload?.data) throw new Error('Couldn’t read your rules: the answer was empty.')
  return payload.data
}

/** GET /codex-api/standing-rules → { data: StandingRules } */
export async function getStandingRules(): Promise<StandingRules> {
  return readResponse(await fetch(STANDING_RULES_PATH, { cache: 'no-store' }))
}

/** PUT /codex-api/standing-rules { rules } → { data: StandingRules }, tidied as the server keeps them. */
export async function saveStandingRules(rules: string[]): Promise<StandingRules> {
  return readResponse(await fetch(STANDING_RULES_PATH, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules }),
  }))
}
