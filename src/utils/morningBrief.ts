import type { NotificationSchedule } from '../api/notificationSettings'
import type { ScheduleRule } from '../types/schedules'
import { clockWords } from './scheduleParts'
import { checkInFormOf, checkInRuleOf, WEEK_DAYS, type WeekDay } from './schedulesView'

/**
 * The morning brief, as in Claude Duet: Everything's check-in, which comes when quiet hours end
 * (8:00 AM while they are off) and opens with a greeting. These rules are shared by the server,
 * which keeps the brief's time with quiet hours, and the pages that set it. Free of Vue.
 */

/** When the brief comes while quiet hours are off, and the time a new brief starts at. */
export const BRIEF_DEFAULT_TIME = '08:00'

/** The schedules state marks the default as applied under this name, so it is applied once. */
export const BRIEF_DEFAULT_NAME = 'morningBrief'

export type QuietHours = NotificationSchedule['quietHours']

/** "HH:MM" to minutes past midnight; null for anything else. */
export function clockMinutes(time: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(time.trim())
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

/** "8:00 AM" for "08:00"; '' for anything else. */
export function clockLabel(time: string): string {
  const minutes = clockMinutes(time)
  return minutes === null ? '' : clockWords(Math.floor(minutes / 60), minutes % 60)
}

/** When the brief comes for "When quiet hours end": as they end, or 8:00 AM while they are off. */
export function quietHoursEnd(quiet: QuietHours | null | undefined): string {
  return quiet?.enabled && clockMinutes(quiet.to) !== null ? quiet.to : BRIEF_DEFAULT_TIME
}

/** "11:00 PM to 8:00 AM", or "Off". */
export function quietHoursWords(quiet: QuietHours | null | undefined): string {
  if (!quiet?.enabled) return 'Off'
  return `${clockLabel(quiet.from)} to ${clockLabel(quiet.to)}`
}

/** Whether quiet hours hold pushes at `time` ("HH:MM"): 23:00 to 08:00 spans midnight. */
export function isQuietTime(time: string, quiet: QuietHours | null | undefined): boolean {
  const at = clockMinutes(time)
  const from = clockMinutes(quiet?.from ?? '')
  const to = clockMinutes(quiet?.to ?? '')
  if (!quiet?.enabled || at === null || from === null || to === null || from === to) return false
  return from < to ? at >= from && at < to : at >= from || at < to
}

/** A rule on the same days at `time`; a rule the day choices can't show stays as it is. */
export function ruleAtTime(rule: ScheduleRule, time: string): ScheduleRule {
  const form = checkInFormOf(rule)
  return form ? checkInRuleOf({ days: form.days, time }) : rule
}

/** The time a rule runs at, as a time field holds it; null for one the choices can't show. */
export function ruleTime(rule: ScheduleRule): string | null {
  return checkInFormOf(rule)?.time ?? null
}

/** Which days, as the brief's choices offer them. */
export type BriefDays = 'every' | 'weekdays' | 'chosen'

const WORK_DAYS: readonly WeekDay[] = ['MO', 'TU', 'WE', 'TH', 'FR']

export function briefDaysOf(days: readonly WeekDay[]): BriefDays {
  if (days.length === WEEK_DAYS.length) return 'every'
  if (days.length === WORK_DAYS.length && WORK_DAYS.every((day) => days.includes(day))) return 'weekdays'
  return 'chosen'
}

/** The days a choice stands for; "chosen" keeps the days picked, or every day when none are. */
export function daysFor(choice: BriefDays, chosen: readonly WeekDay[]): WeekDay[] {
  if (choice === 'every') return [...WEEK_DAYS]
  if (choice === 'weekdays') return [...WORK_DAYS]
  return chosen.length > 0 ? WEEK_DAYS.filter((day) => chosen.includes(day)) : [...WEEK_DAYS]
}

const SHORT_DAYS: Record<WeekDay, string> = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' }

/** "Every day", "Weekdays", "Mon, Wed and Fri". */
export function daysWords(days: readonly WeekDay[]): string {
  const choice = briefDaysOf(days)
  if (choice === 'every') return 'Every day'
  if (choice === 'weekdays') return 'Weekdays'
  const names = WEEK_DAYS.filter((day) => days.includes(day)).map((day) => SHORT_DAYS[day])
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`
}

/** The greeting a check-in's reply opens with, and the brief's push is titled with, by the hour it came. */
export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning'
  if (hour >= 12 && hour < 18) return 'Good afternoon'
  return 'Good evening'
}

const hourFormats = new Map<string, Intl.DateTimeFormat>()

/** The hour on the wall clock of `timeZone`, 0 to 23. */
export function hourIn(instantMs: number, timeZone: string): number {
  let format = hourFormats.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB-u-nu-latn', { timeZone, hour: 'numeric', hourCycle: 'h23' })
    hourFormats.set(timeZone, format)
  }
  return Number(format.format(instantMs))
}
