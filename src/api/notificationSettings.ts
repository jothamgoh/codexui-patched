export type TelegramNotificationConfig = {
  available: boolean
  enabled: boolean
}

type NotificationApiResponse<T> = {
  data?: T
  error?: string
}

async function callTelegramApi<T>(init?: RequestInit): Promise<T> {
  const response = await fetch('/codex-api/telegram/config', init)
  let payload: NotificationApiResponse<T> | null = null
  try {
    payload = await response.json() as NotificationApiResponse<T>
  } catch {
    payload = null
  }

  if (!response.ok) {
    throw new Error(payload?.error || `Telegram request failed with HTTP ${response.status.toString()}`)
  }
  if (!payload?.data) {
    throw new Error('Notification server returned an invalid response')
  }
  return payload.data
}

export async function getTelegramNotificationConfig(): Promise<TelegramNotificationConfig> {
  return callTelegramApi<TelegramNotificationConfig>()
}

export async function setTelegramNotificationsEnabled(
  enabled: boolean,
): Promise<TelegramNotificationConfig> {
  return callTelegramApi<TelegramNotificationConfig>({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
}

/**
 * When the server speaks up on its own, kept on the server so the phone and the desktop agree.
 * Times are "HH:MM" on a 24-hour clock in `timeZone`.
 */
export type NotificationSchedule = {
  /** An IANA time zone, such as Asia/Singapore. */
  timeZone: string
  /** One push a day with the to-dos due, the chats that need you and what is unread. */
  morningBrief: { enabled: boolean; time: string }
  /** Chat alerts wait from `from` to `to` and arrive as one summary; questions and approvals still come through. */
  quietHours: { enabled: boolean; from: string; to: string }
}

/** The fields to change; the rest stay as they are. */
export type NotificationSchedulePatch = {
  timeZone?: string
  morningBrief?: Partial<NotificationSchedule['morningBrief']>
  quietHours?: Partial<NotificationSchedule['quietHours']>
}

export const NOTIFICATION_SCHEDULE_PATH = '/codex-api/notifications/schedule'

async function readScheduleResponse(response: Response): Promise<NotificationSchedule> {
  const payload = await response.json().catch(() => null) as NotificationApiResponse<NotificationSchedule> | null
  if (!response.ok) throw new Error(payload?.error || `Notification schedule request failed with HTTP ${response.status.toString()}`)
  if (!payload?.data) throw new Error('Notification server returned an invalid response')
  return payload.data
}

/** GET /codex-api/notifications/schedule → { data: NotificationSchedule } */
export async function getNotificationSchedule(): Promise<NotificationSchedule> {
  return readScheduleResponse(await fetch(NOTIFICATION_SCHEDULE_PATH))
}

/** PUT /codex-api/notifications/schedule NotificationSchedulePatch → { data: NotificationSchedule } */
export async function saveNotificationSchedule(patch: NotificationSchedulePatch): Promise<NotificationSchedule> {
  return readScheduleResponse(await fetch(NOTIFICATION_SCHEDULE_PATH, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }))
}
