/**
 * Whether a finished reply alerts the user's devices: Web Push, Telegram, and the open page. A
 * scheduled run's reply follows its schedule's setting and alerts under the run's title. A reply a
 * chat gave only because CodexUI handed it [Task] notes alerts only when it fails: the task's own
 * chat already alerted the user, and a chat that needs them posts an inbox card, which alerts by
 * itself.
 */

/** Set on the `turn/completed` of a reply that only [Task] notes started (see chatMailbox.ts). */
export const FOLLOW_UP_TURN_FLAG = 'codexuiFollowUp'

/**
 * Set on the `turn/completed` of the reply a scheduled run started, matched by turn id: when it
 * alerts, the title it alerts under, such as "Check-in · Work", and any text it alerts with in
 * place of the reply's start, such as a check-in's first line.
 */
export const RUN_TURN_TAG = 'codexuiRun'

export const RUN_NOTIFY_SETTINGS = ['always', 'failure', 'never'] as const
export type RunNotify = (typeof RUN_NOTIFY_SETTINGS)[number]
export type RunTurnTag = { notify: RunNotify; title: string; body?: string }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function isFollowUpTurn(params: unknown): boolean {
  return asRecord(params)?.[FOLLOW_UP_TURN_FLAG] === true
}

/** A completion's run tag; null when it has none, or one without a known `notify`. */
export function readRunTag(params: unknown): RunTurnTag | null {
  const tag = asRecord(asRecord(params)?.[RUN_TURN_TAG])
  const notify = RUN_NOTIFY_SETTINGS.find((setting) => setting === tag?.notify)
  if (!notify) return null
  const body = typeof tag?.body === 'string' ? tag.body.trim() : ''
  return { notify, title: typeof tag?.title === 'string' ? tag.title.trim() : '', ...(body ? { body } : {}) }
}

/** The title a scheduled run's reply alerts under; '' for any other reply. */
export function runAlertTitle(params: unknown): string {
  return readRunTag(params)?.title ?? ''
}

/** The text a scheduled run's finished reply alerts with in place of the reply's start; '' when it has none. */
export function runAlertBody(params: unknown): string {
  return readRunTag(params)?.body ?? ''
}

/** For a `turn/completed`'s params and its turn's status. */
export function turnAlerts(params: unknown, status: string): boolean {
  const policy = readRunTag(params)?.notify
    // The scheduled tasks the scheduler replaces tag their replies this way until they are removed.
    ?? asRecord(asRecord(params)?.codexuiAutomation)?.notificationPolicy
    ?? (isFollowUpTurn(params) ? 'failure' : 'always')
  if (policy === 'never') return false
  return policy !== 'failure' || status === 'failed'
}
