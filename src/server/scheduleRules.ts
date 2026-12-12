import rrulePackage from 'rrule'
import type { ScheduleRule } from '../types/schedules'

export type { ScheduleRule }

/**
 * The calendar maths behind scheduled runs: RFC 5545 rules (RRULE) read on the wall clock of a time
 * zone, and which occurrence of a rule is due. rrule computes in "floating" time, Dates whose UTC
 * fields hold the zone's wall-clock time; toFloating and fromFloating convert to and from instants.
 */

const { RRule, rrulestr } = rrulePackage
type Recurrence = InstanceType<typeof RRule>

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * Where a rule is read: the time zone of its wall clock, and when it starts (DTSTART; COUNT counts
 * from here). anchorIso is an occurrence the rule produced and that is claimed, such as the last one
 * claimed: a search starts there instead of at the start, which a year of an hourly rule makes slow.
 * It starts at the start anyway where the anchor could change the occurrences: a COUNT rule, an
 * anchor before the start or after the last claim, or a daylight-saving change within a day of it.
 */
export type RuleFrame = { timeZone: string; startIso: string; anchorIso?: string | null }

/** New rules run at least this far apart on the wall clock, so no rule can start a chat every minute. */
export const MIN_RULE_GAP_MS = HOUR_MS
/** How late a check-in may start; a later one is recorded as missed. */
export const CHECK_IN_GRACE_MS = 2 * HOUR_MS
/** How late a task's repeat may start; a later one is recorded as missed. */
export const TASK_GRACE_MS = 4 * HOUR_MS

/** A rule the scheduler will not take; the message says why, for the person or chat that wrote it. */
export class ScheduleRuleError extends Error {}

// ── Wall clocks ─────────────────────────────────────────────────────────

const wallFormatters = new Map<string, Intl.DateTimeFormat>()

/** The wall-clock time in `timeZone` at an instant, as floating milliseconds. */
function wallTimeAt(instantMs: number, timeZone: string): number {
  let formatter = wallFormatters.get(timeZone)
  if (!formatter) {
    // Gregorian calendar and Latin digits whatever the host locale.
    formatter = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    wallFormatters.set(timeZone, formatter)
  }
  const parts: Record<string, number> = {}
  for (const part of formatter.formatToParts(instantMs)) parts[part.type] = Number(part.value)
  const milliseconds = ((instantMs % 1000) + 1000) % 1000
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, milliseconds)
}

/** The wall-clock time in `timeZone` at an instant, as a floating Date. */
export function toFloating(instant: Date, timeZone: string): Date {
  return new Date(wallTimeAt(instant.getTime(), timeZone))
}

/**
 * The instant a floating wall-clock time names in `timeZone`. A time a daylight-saving change
 * repeats is its first occurrence; a time the change skips moves forward by the gap (02:30 on the
 * day clocks jump from 02:00 to 03:00 is 03:30), as RFC 5545 reads both.
 */
export function fromFloating(floating: Date, timeZone: string): Date {
  const wall = floating.getTime()
  const offsetAt = (instantMs: number) => wallTimeAt(instantMs, timeZone) - instantMs
  // A day either side of the wall time brackets any change near it.
  const before = offsetAt(wall - DAY_MS)
  const after = offsetAt(wall + DAY_MS)
  for (const candidate of [wall - before, wall - after]) {
    if (wallTimeAt(candidate, timeZone) === wall) return new Date(candidate)
  }
  return new Date(wall - before)
}

// ── Rules ───────────────────────────────────────────────────────────────

/** An RRULE without its RRULE: prefix, in upper case; throws when rrule cannot read it. */
export function parseRrule(value: string): string {
  const normalized = value.trim().replace(/^RRULE:/iu, '').toUpperCase()
  rrulestr(`RRULE:${normalized}`)
  return normalized
}

/** Whether an RRULE runs once (COUNT=1); legacy jobs pause after such a run. */
export function isSingleRunRrule(rrule: string): boolean {
  return /(?:^|;)COUNT=1(?:;|$)/iu.test(rrule)
}

/**
 * The first occurrence after `after`, as ISO, or '' when the rule has no more. The rule starts at
 * `startIso` (falling back to `after`) to the millisecond, as the legacy scheduled tasks read it.
 */
export function nextOccurrenceIso(rrule: string, after: Date, startIso: string, timeZone: string): string {
  const start = new Date(startIso)
  const dtstart = toFloating(Number.isFinite(start.getTime()) ? start : after, timeZone)
  const recurrence = rrulestr(`RRULE:${parseRrule(rrule)}`, { dtstart }) as Recurrence
  // The old scheduled tasks reach rrule through here too: a rule rrule would search for ever must
  // fail, not freeze the server.
  assertSearchable(recurrence)
  const next = recurrence.after(toFloating(after, timeZone), false)
  return next ? fromFloating(next, timeZone).toISOString() : ''
}

/** A rule's occurrences as instants (ms), searched around an instant. */
type Occurrences = {
  /** The newest occurrence at or before `instantMs`. */
  atOrBefore: (instantMs: number) => number | null
  /** The first occurrence after `instantMs`. */
  after: (instantMs: number) => number | null
}

/** Rules start on a whole minute, the minute after `startIso` unless it is one, so runs fall on whole minutes. */
function ruleStart(startIso: string): number {
  const start = Date.parse(startIso)
  if (!Number.isFinite(start)) throw new ScheduleRuleError(`The rule's start "${startIso}" is not a date and time.`)
  return Math.ceil(start / MINUTE_MS) * MINUTE_MS
}

// ── Searches that end ───────────────────────────────────────────────────

const TIME_PARTS = [['byhour', 'BYHOUR', 23], ['byminute', 'BYMINUTE', 59], ['bysecond', 'BYSECOND', 59]] as const

function greatestCommonDivisor(left: number, right: number): number {
  return right === 0 ? left : greatestCommonDivisor(right, left % right)
}

function twoDigits(value: number): string {
  return value.toString().padStart(2, '0')
}

/**
 * Throws for a rule rrule would search for ever. Stepping by hours, minutes or seconds, rrule loops
 * until the time matches BYHOUR (BYMINUTE, BYSECOND), so it never returns for a time it never
 * reaches: BYHOUR=24, or FREQ=HOURLY;INTERVAL=2;BYHOUR=9 from an even hour.
 */
function assertSearchable(recurrence: Recurrence): void {
  const { freq, interval, dtstart, byhour, byminute, bysecond } = recurrence.options
  for (const [field, name, max] of TIME_PARTS) {
    const values: unknown[] = [recurrence.origOptions[field] ?? []].flat()
    if (values.some((value) => !Number.isInteger(value) || (value as number) < 0 || (value as number) > max)) {
      throw new ScheduleRuleError(`${name} takes whole numbers from 0 to ${max.toString()}.`)
    }
  }
  const stepped = freq === RRule.MINUTELY ? [byhour, byminute] : freq === RRule.SECONDLY ? [byhour, byminute, bysecond] : []
  if (stepped.some((values) => values?.length)) {
    throw new ScheduleRuleError('Set BYHOUR, BYMINUTE and BYSECOND on FREQ=HOURLY or a longer FREQ, such as FREQ=HOURLY;BYMINUTE=30.')
  }
  if (freq !== RRule.HOURLY || !byhour?.length) return
  // From its start, an hourly rule reaches only the hours a multiple of INTERVAL away, round the clock.
  const step = greatestCommonDivisor(interval, 24)
  const from = dtstart.getUTCHours()
  if (!byhour.some((hour) => (hour - from) % step === 0)) {
    throw new ScheduleRuleError(`Every ${interval.toString()} hours from ${twoDigits(from)}:00, the rule never reaches BYHOUR=${byhour.join(',')}.`)
  }
}

/**
 * Whether any day matches the rule's day filters (BYMONTH, BYMONTHDAY, BYYEARDAY, BYWEEKNO and
 * BYDAY): a yearly rule with the same filters looks a year at a time. A rule that steps by weeks or
 * less would step to the year 9999, seconds of work, before finding none, as for 30 February.
 */
function someDayMatches(recurrence: Recurrence): boolean {
  const { freq, dtstart, wkst, bymonth, bymonthday, bynmonthday, byyearday, byweekno, byweekday } = recurrence.options
  // Monthly and yearly rules step by months or years: their own search ends quickly.
  if (freq < RRule.WEEKLY) return true
  const monthDays = [...bymonthday, ...bynmonthday]
  const yearly = new RRule({
    freq: RRule.YEARLY,
    dtstart,
    wkst,
    byhour: 0,
    byminute: 0,
    bysecond: 0,
    ...(bymonth?.length ? { bymonth } : {}),
    ...(monthDays.length ? { bymonthday: monthDays } : {}),
    ...(byyearday?.length ? { byyearday } : {}),
    ...(byweekno?.length ? { byweekno } : {}),
    ...(byweekday?.length ? { byweekday } : {}),
  })
  return yearly.after(dtstart, true) !== null
}

/** Stepping whole weeks of days, hours, minutes or seconds keeps the weekday of DTSTART: BYDAY needs it. */
function weekdayReached(recurrence: Recurrence): boolean {
  const { freq, interval, dtstart, byweekday } = recurrence.options
  const stepMs = freq === RRule.DAILY ? DAY_MS : freq === RRule.HOURLY ? HOUR_MS : freq === RRule.MINUTELY ? MINUTE_MS : freq === RRule.SECONDLY ? 1000 : 0
  if (!stepMs || !byweekday?.length || (interval * stepMs) % (7 * DAY_MS) !== 0) return true
  // rrule numbers weekdays from Monday.
  return byweekday.includes((dtstart.getUTCDay() + 6) % 7)
}

function readRecurrence(rrule: string, dtstart: Date): Recurrence {
  const recurrence = rrulestr(`RRULE:${rrule}`, { dtstart })
  if (!(recurrence instanceof RRule)) throw new ScheduleRuleError('A repeat is one RRULE.')
  return recurrence
}

/** The instant a repeat rule's search starts from: the anchor where it gives the same occurrences (see RuleFrame), else the start. */
function searchStart(rrule: string, frame: RuleFrame, claimedMs: number): number {
  const start = ruleStart(frame.startIso)
  const anchor = frame.anchorIso ? Date.parse(frame.anchorIso) : Number.NaN
  if (!Number.isFinite(anchor) || anchor < start || anchor > claimedMs || /(?:^|;)COUNT=/u.test(rrule)) return start
  // An occurrence's wall-clock time is the rule's own unless a daylight-saving change moved it.
  const offset = (instantMs: number) => wallTimeAt(instantMs, frame.timeZone) - instantMs
  return offset(anchor - DAY_MS) === offset(anchor + DAY_MS) ? anchor : start
}

function occurrencesOf(rule: ScheduleRule, frame: RuleFrame, claimedMs: number): Occurrences {
  if (rule.kind === 'once') {
    const at = Date.parse(rule.atIso)
    return {
      atOrBefore: (instantMs) => (at <= instantMs ? at : null),
      after: (instantMs) => (at > instantMs ? at : null),
    }
  }
  const { timeZone } = frame
  const rrule = parseRrule(rule.rrule)
  const recurrence = readRecurrence(rrule, toFloating(new Date(searchStart(rrule, frame, claimedMs)), timeZone))
  assertSearchable(recurrence)
  const instant = (floating: Date | null) => (floating ? fromFloating(floating, timeZone).getTime() : null)
  return {
    atOrBefore: (instantMs) => instant(recurrence.before(toFloating(new Date(instantMs), timeZone), true)),
    after: (instantMs) => instant(recurrence.after(toFloating(new Date(instantMs), timeZone), false)),
  }
}

/** Occurrences looked at for the one-hour minimum: enough to repeat any rule's pattern. */
const GAP_CHECK_OCCURRENCES = 500
/** How far ahead the one-hour check looks at most, so a rule with few runs is checked quickly too. */
const GAP_CHECK_WINDOW_MS = 5 * 366 * DAY_MS
const RRULE_TEXT = /^[A-Z0-9=;,+-]+$/u

function checkRepeatRule(value: unknown, timeZone: string, now: Date): ScheduleRule {
  const text = typeof value === 'string' ? value.trim().replace(/^RRULE:/iu, '').toUpperCase() : ''
  // No line breaks or colons: a second line could set its own DTSTART.
  if (!RRULE_TEXT.test(text)) throw new ScheduleRuleError('A repeat needs an RRULE such as FREQ=DAILY;BYHOUR=9;BYMINUTE=0.')
  if (!/(?:^|;)FREQ=/u.test(text)) throw new ScheduleRuleError('The RRULE needs a FREQ, such as FREQ=DAILY.')
  let recurrence: Recurrence
  try {
    recurrence = readRecurrence(text, toFloating(new Date(ruleStart(now.toISOString())), timeZone))
  } catch (error) {
    throw new ScheduleRuleError(`The RRULE does not parse: ${error instanceof Error ? error.message : String(error)}.`)
  }
  assertSearchable(recurrence)
  if (!someDayMatches(recurrence) || !weekdayReached(recurrence)) throw new ScheduleRuleError('The rule never runs again.')
  // Wall-clock gaps: a daylight-saving change can stretch or shrink one run's gap by its hour.
  const { dtstart } = recurrence.options
  const windowEnd = new Date(dtstart.getTime() + GAP_CHECK_WINDOW_MS)
  let previous: number | null = null
  let tooClose = false
  const occurrences = recurrence.between(dtstart, windowEnd, true, (date, index) => {
    const at = date.getTime()
    tooClose = previous !== null && at - previous < MIN_RULE_GAP_MS
    previous = at
    return !tooClose && index < GAP_CHECK_OCCURRENCES
  })
  if (tooClose) throw new ScheduleRuleError('Runs must be at least an hour apart.')
  if (occurrences.length === 0 && recurrence.after(windowEnd, true) === null) throw new ScheduleRuleError('The rule never runs again.')
  return { kind: 'repeat', rrule: text }
}

/**
 * A rule as Jo or a chat asked for it, checked for the scheduler: a once rule's time in the future,
 * as ISO; a repeat rule normalized, that runs again and never less than an hour apart on the wall
 * clock of `timeZone`, and that the scheduler can search quickly. Throws ScheduleRuleError. Legacy
 * scheduled tasks never come through here.
 */
export function checkNewRule(value: unknown, timeZone: string, now: Date): ScheduleRule {
  const record = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  if (record.kind === 'repeat') return checkRepeatRule(record.rrule, timeZone, now)
  if (record.kind !== 'once') throw new ScheduleRuleError('A rule is { kind: "once", atIso } or { kind: "repeat", rrule }.')
  const at = typeof record.atIso === 'string' ? Date.parse(record.atIso) : Number.NaN
  if (!Number.isFinite(at)) throw new ScheduleRuleError('A one-time run needs a date and time, such as 2026-12-24T09:00:00+08:00.')
  if (at <= now.getTime()) throw new ScheduleRuleError('That time has passed.')
  return { kind: 'once', atIso: new Date(at).toISOString() }
}

// ── Due runs ────────────────────────────────────────────────────────────

export type DueOccurrence =
  /** Run this occurrence: the newest unclaimed one, late by less than the grace; a run not started by `deadlineIso` is too late. */
  | { kind: 'run'; occurrenceIso: string; deadlineIso: string }
  /** The newest unclaimed occurrence is too late to run: record it, once, as missed. */
  | { kind: 'missed'; occurrenceIso: string }
  /** Nothing is due; the next occurrence, or null when the rule has none. */
  | { kind: 'none'; nextIso: string | null }

/**
 * What a schedule should do at `now`. Only the newest occurrence since the last claimed one counts,
 * so a server that was off runs a rule at most once, or records one miss. It runs when late by less
 * than `graceMs` (CHECK_IN_GRACE_MS, TASK_GRACE_MS) and by less than half the gap to the following
 * occurrence, which gives hourly rules 30 minutes. Throws ScheduleRuleError for a rule the scheduler
 * cannot search, such as a stored rule a new time zone left unable to reach its BYHOUR.
 */
export function dueOccurrence(
  rule: ScheduleRule,
  now: Date,
  lastClaimedIso: string | null,
  graceMs: number,
  frame: RuleFrame,
): DueOccurrence {
  const nowMs = now.getTime()
  const claimed = lastClaimedIso ? Date.parse(lastClaimedIso) : Number.NEGATIVE_INFINITY
  const occurrences = occurrencesOf(rule, frame, claimed)
  const latest = occurrences.atOrBefore(nowMs)
  if (latest === null || latest <= claimed) {
    const next = occurrences.after(Math.max(nowMs, claimed))
    return { kind: 'none', nextIso: next === null ? null : new Date(next).toISOString() }
  }
  const following = occurrences.after(latest)
  const grace = following === null ? graceMs : Math.min(graceMs, (following - latest) / 2)
  const occurrenceIso = new Date(latest).toISOString()
  return nowMs - latest < grace
    ? { kind: 'run', occurrenceIso, deadlineIso: new Date(latest + grace).toISOString() }
    : { kind: 'missed', occurrenceIso }
}
