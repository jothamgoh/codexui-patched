import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NotificationSchedule } from '../api/notificationSettings'
import { DEFAULT_HOME_TIME_ZONE } from '../types/schedules'

/**
 * Quiet hours: when the server holds chat alerts back. They follow the wall clock in the schedule's
 * time zone as it is now, so a daylight-saving change, a sleep or a late timer can only delay a
 * check, never move a time.
 */

const DEFAULT_NOTIFICATION_SCHEDULE: NotificationSchedule = {
  timeZone: DEFAULT_HOME_TIME_ZONE,
  quietHours: { enabled: false, from: '23:00', to: '08:00' },
}

const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/u

/** Where the settings live, in CODEX_HOME, with the pushes quiet hours hold (notificationScheduler.ts). */
export const NOTIFICATION_SCHEDULE_STATE_FILE = 'codexui-notification-schedule.json'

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
  const quiet = asRecord(record?.quietHours)
  const defaults = DEFAULT_NOTIFICATION_SCHEDULE
  return {
    timeZone: canonicalTimeZone(record?.timeZone) ?? defaults.timeZone,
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

/** The saved settings, read from `codexHome` each time, so a change applies at once; the defaults when there are none. */
function readSavedSchedule(codexHome: string): NotificationSchedule {
  try {
    return readStoredSchedule(asRecord(JSON.parse(readFileSync(join(codexHome, NOTIFICATION_SCHEDULE_STATE_FILE), 'utf8')))?.schedule)
  } catch {
    return DEFAULT_NOTIFICATION_SCHEDULE
  }
}

/** The home time zone, which schedules run on: the quiet-hours setting's. */
export function readHomeTimeZone(codexHome: string): string {
  return readSavedSchedule(codexHome).timeZone
}

/** Quiet hours as saved now: the morning brief comes when they end. */
export function readQuietHours(codexHome: string): NotificationSchedule['quietHours'] {
  return readSavedSchedule(codexHome).quietHours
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
  const quiet = readSection(patch, 'quietHours')
  const next: NotificationSchedule = {
    timeZone,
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

const clockFormats = new Map<string, Intl.DateTimeFormat>()

/** Minutes past midnight on the wall clock in `timeZone`. */
export function minuteOfDay(at: number | Date, timeZone: string): number {
  let format = clockFormats.get(timeZone)
  if (!format) {
    // Gregorian calendar and Latin digits whatever the host locale, as scheduleRules does.
    format = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    clockFormats.set(timeZone, format)
  }
  const parts: Record<string, string> = {}
  for (const part of format.formatToParts(at)) parts[part.type] = part.value
  return Number(parts.hour) * 60 + Number(parts.minute)
}

/** Whether quiet hours hold pushes at this minute of the day. 23:00 to 08:00 spans midnight. */
export function isQuietAt(minutes: number, quiet: NotificationSchedule['quietHours']): boolean {
  const from = parseClockTime(quiet.from)
  const to = parseClockTime(quiet.to)
  if (!quiet.enabled || from === null || to === null || from === to) return false
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to
}
