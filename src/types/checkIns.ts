import type { ScheduleRule } from './schedules'

/**
 * A channel's check-in, as GET and PUT /codex-api/channels/:id/check-in answer it `{ data }`. At
 * its time CodexUI sends the channel's chat a digest of what the channel has, and the chat replies
 * with what needs the user. Everything's check-in is the morning brief. PUT takes `{ enabled?,
 * rule?, prompt?, atQuietHoursEnd? }`. POST /codex-api/channels/:id/check-in/run runs it now, on
 * or off, and answers `{ data: { run, checkIn } }`. Its runs are in GET /codex-api/schedules, under
 * its scheduleId.
 */
export type ChannelCheckIn = {
  channelId: string
  /** Its schedule; null until the check-in is first set, while it is off at the default time. */
  scheduleId: string | null
  /** Check-ins start switched off; the morning brief is switched on once (see BRIEF_DEFAULT_NAME). */
  enabled: boolean
  rule: ScheduleRule
  /** What the user wants it to cover, in their words: "Include my calendar; skip job radar." */
  prompt: string | null
  /** It comes when quiet hours end, at 8:00 AM while they are off, instead of at a time of its own. */
  atQuietHoursEnd: boolean
}

/** What PUT /codex-api/channels/:id/check-in takes; what it leaves out stays. */
export type ChannelCheckInPatch = Partial<Pick<ChannelCheckIn, 'enabled' | 'rule' | 'prompt' | 'atQuietHoursEnd'>>
