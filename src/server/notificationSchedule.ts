import type { NotificationSchedule } from '../api/notificationSettings'
import { DEFAULT_AUTOMATION_TIME_ZONE } from '../types/automations'

/**
 * When the server speaks up on its own: the morning brief and quiet hours. Every rule reads the
 * wall clock in the schedule's time zone as it is now, so a daylight-saving change, a sleep or a
 * late timer can only delay a check, never move a time.
 */

export const DEFAULT_NOTIFICATION_SCHEDULE: NotificationSchedule = {
  timeZone: DEFAULT_AUTOMATION_TIME_ZONE,
  morningBrief: { enabled: true, time: '08:00' },
  quietHours: { enabled: false, from: '23:00', to: '08:00' },
}

/** A brief the server was down or asleep for still goes out this late: until noon for 08:00. */
export const BRIEF_CATCH_UP_MINUTES = 4 * 60

const DAY_MINUTES = 24 * 60
const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/u

/** A settings change the caller has to fix; the message says what is wrong. */
export class ScheduleInputError extends Error {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Minutes after midnight for "HH:MM" (a time field may add seconds), or null. */
export function parseClockTime(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = CLOCK_TIME.exec(value.trim())
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

/** "HH:MM" for a time field's value, or null. */
function normalizeClockTime(value: unknown): string | null {
  const minutes = parseClockTime(value)
  if (minutes === null) return null
  const pad = (part: number) => part.toString().padStart(2, '0')
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

/** The zone's canonical IANA name, or null when Intl does not know it. */
export function canonicalTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value.trim() }).resolvedOptions().timeZone
  } catch {
    return null
  }
}

/** Saved settings, each field falling back to its default, so a damaged file never stops the server. */
export function readStoredSchedule(value: unknown): NotificationSchedule {
  const record = asRecord(value)
  const brief = asRecord(record?.morningBrief)
  const quiet = asRecord(record?.quietHours)
  const defaults = DEFAULT_NOTIFICATION_SCHEDULE
  return {
    timeZone: canonicalTimeZone(record?.timeZone) ?? defaults.timeZone,
    morningBrief: {
      enabled: typeof brief?.enabled === 'boolean' ? brief.enabled : defaults.morningBrief.enabled,
      time: normalizeClockTime(brief?.time) ?? defaults.morningBrief.time,
    },
    quietHours: {
      enabled: typeof quiet?.enabled === 'boolean' ? quiet.enabled : defaults.quietHours.enabled,
      from: normalizeClockTime(quiet?.from) ?? defaults.quietHours.from,
      to: normalizeClockTime(quiet?.to) ?? defaults.quietHours.to,
    },
  }
}

function readSection(patch: Record<string, unknown>, name: string): Record<string, unknown> | null {
  if (patch[name] === undefined) return null
  const section = asRecord(patch[name])
  if (!section) throw new ScheduleInputError(`${name} must be an object.`)
  return section
}

function readEnabled(section: Record<string, unknown>, name: string, current: boolean): boolean {
  if (section.enabled === undefined) return current
  if (typeof section.enabled !== 'boolean') throw new ScheduleInputError(`${name}.enabled must be true or false.`)
  return section.enabled
}

function readTime(section: Record<string, unknown>, name: string, field: string, current: string): string {
  if (section[field] === undefined) return current
  const time = normalizeClockTime(section[field])
  if (!time) throw new ScheduleInputError(`${name}.${field} must be a time such as 08:00.`)
  return time
}

/** The settings with a request's changes; fields it leaves out stay. Throws ScheduleInputError. */
export function applySchedulePatch(current: NotificationSchedule, body: unknown): NotificationSchedule {
  const patch = asRecord(body)
  if (!patch) throw new ScheduleInputError('Expected a JSON object.')
  let timeZone = current.timeZone
  if (patch.timeZone !== undefined) {
    const zone = canonicalTimeZone(patch.timeZone)
    if (!zone) throw new ScheduleInputError('timeZone must be an IANA time zone, such as Asia/Singapore.')
    timeZone = zone
  }
  const brief = readSection(patch, 'morningBrief')
  const quiet = readSection(patch, 'quietHours')
  const next: NotificationSchedule = {
    timeZone,
    morningBrief: brief
      ? { enabled: readEnabled(brief, 'morningBrief', current.morningBrief.enabled), time: readTime(brief, 'morningBrief', 'time', current.morningBrief.time) }
      : { ...current.morningBrief },
    quietHours: quiet
      ? {
        enabled: readEnabled(quiet, 'quietHours', current.quietHours.enabled),
        from: readTime(quiet, 'quietHours', 'from', current.quietHours.from),
        to: readTime(quiet, 'quietHours', 'to', current.quietHours.to),
      }
      : { ...current.quietHours },
  }
  if (next.quietHours.from === next.quietHours.to) throw new ScheduleInputError('Quiet hours need different start and end times.')
  return next
}

/** A wall clock in one time zone: its calendar date ("2026-12-12") and the minutes past midnight. */
export type ZonedClock = { date: string; minutes: number }

const clockFormats = new Map<string, Intl.DateTimeFormat>()

export function zonedClock(at: number | Date, timeZone: string): ZonedClock {
  let format = clockFormats.get(timeZone)
  if (!format) {
    // Gregorian calendar and Latin digits whatever the host locale, as automationStore does.
    format = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    clockFormats.set(timeZone, format)
  }
  const parts: Record<string, string> = {}
  for (const part of format.formatToParts(at)) parts[part.type] = part.value
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) }
}

/**
 * Whether the morning brief goes out now: it has not gone out today, the clock has reached its
 * time, and the previous check came before that time or there was none (the server just started,
 * or the Mac slept through it). Until four hours late, so a server down at 08:00 that starts
 * before noon still sends it. Turning the brief on, or moving it to a time already past, starts
 * the next day, because the previous check already saw that time.
 */
export function briefDue(input: {
  schedule: NotificationSchedule
  /** The date of the last brief, in the schedule's zone. */
  lastBriefDate: string | null
  now: ZonedClock
  previous: ZonedClock | null
}): boolean {
  const { enabled, time } = input.schedule.morningBrief
  const start = parseClockTime(time)
  if (!enabled || start === null || input.lastBriefDate === input.now.date) return false
  if (input.now.minutes < start || input.now.minutes >= Math.min(start + BRIEF_CATCH_UP_MINUTES, DAY_MINUTES)) return false
  const { previous } = input
  return !previous || previous.date !== input.now.date || previous.minutes < start
}

/** Whether quiet hours hold pushes at this minute of the day. 23:00 to 08:00 spans midnight. */
export function isQuietAt(minutes: number, quiet: NotificationSchedule['quietHours']): boolean {
  const from = parseClockTime(quiet.from)
  const to = parseClockTime(quiet.to)
  if (!quiet.enabled || from === null || to === null || from === to) return false
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to
}
