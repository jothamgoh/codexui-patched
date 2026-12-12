import type { ScheduleRule } from './schedules'

/**
 * A channel's check-in, as GET and PUT /codex-api/channels/:id/check-in answer it `{ data }`. At
 * its time CodexUI sends the channel's chat a digest of what the channel has, and the chat replies
 * with what needs the user. PUT takes `{ enabled?, rule? }`. POST /codex-api/channels/:id/check-in/run
 * runs it now, on or off, and answers `{ data: { run, checkIn } }`. Its runs are in GET
 * /codex-api/schedules, under its scheduleId.
 */
export type ChannelCheckIn = {
  channelId: string
  /** Its schedule; null until the check-in is first set, while it is off at the default time. */
  scheduleId: string | null
  /** Check-ins start switched off. */
  enabled: boolean
  rule: ScheduleRule
}
