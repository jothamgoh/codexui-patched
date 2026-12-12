/**
 * Whether a finished reply alerts the user's devices: Web Push, Telegram, and the open page. A
 * scheduled task's reply follows the task's notification policy. A reply a chat gave only because
 * CodexUI handed it [Task] notes alerts only when it fails: the task's own chat already alerted
 * the user, and a chat that needs them posts an inbox card, which alerts by itself.
 */

/** Set on the `turn/completed` of a reply that only [Task] notes started (see chatMailbox.ts). */
export const FOLLOW_UP_TURN_FLAG = 'codexuiFollowUp'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function isFollowUpTurn(params: unknown): boolean {
  return asRecord(params)?.[FOLLOW_UP_TURN_FLAG] === true
}

/** For a `turn/completed`'s params and its turn's status. */
export function turnAlerts(params: unknown, status: string): boolean {
  const policy = asRecord(asRecord(params)?.codexuiAutomation)?.notificationPolicy ?? (isFollowUpTurn(params) ? 'failure' : 'always')
  if (policy === 'never') return false
  return policy !== 'failure' || status === 'failed'
}
