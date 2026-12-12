import type { CustomNotification } from './webPushTurnNotifier.js'

/**
 * Published by the scheduler with a ScheduleAlert when a run fails with no reply to alert for it
 * (its chat could not start, never took its message, or never finished), and once a day when the
 * daily limit stops runs. The notification router sends it like an inbox alert; quiet hours hold it.
 */
export const SCHEDULE_ALERT_METHOD = 'codexui/schedule/alert'

export type ScheduleAlert = CustomNotification

/** The alert a notification carries; null for anything else. */
export function readScheduleAlert(params: unknown): ScheduleAlert | null {
  const record = params !== null && typeof params === 'object' && !Array.isArray(params) ? params as Record<string, unknown> : null
  const text = (field: string) => (typeof record?.[field] === 'string' ? (record[field] as string).trim() : '')
  const url = text('url')
  if (!text('title') || !text('tag') || !url.startsWith('/#/')) return null
  return { title: text('title'), body: text('body'), url, tag: text('tag') }
}
