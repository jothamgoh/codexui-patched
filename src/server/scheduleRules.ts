import rrulePackage from 'rrule'

/**
 * The calendar maths behind scheduled runs: RFC 5545 rules (RRULE) read on the wall clock of a time
 * zone, and which occurrence of a rule is due. rrule computes in "floating" time, Dates whose UTC
 * fields hold the zone's wall-clock time; toFloating and fromFloating convert to and from instants.
 */

const { rrulestr } = rrulePackage

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** When a schedule runs: once at an instant, or repeating by an RRULE on the home time zone's clock. */
export type ScheduleRule = { kind: 'once'; atIso: string } | { kind: 'repeat'; rrule: string }

/** Where a rule is read: the time zone of its wall clock, and when it starts (DTSTART; COUNT counts from here). */
export type RuleFrame = { timeZone: string; startIso: string }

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
  const next = rrulestr(`RRULE:${parseRrule(rrule)}`, { dtstart }).after(toFloating(after, timeZone), false)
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

function occurrencesOf(rule: ScheduleRule, frame: RuleFrame): Occurrences {
  if (rule.kind === 'once') {
    const at = Date.parse(rule.atIso)
    return {
      atOrBefore: (instantMs) => (at <= instantMs ? at : null),
      after: (instantMs) => (at > instantMs ? at : null),
    }
  }
  const { timeZone } = frame
  const dtstart = toFloating(new Date(ruleStart(frame.startIso)), timeZone)
  const recurrence = rrulestr(`RRULE:${parseRrule(rule.rrule)}`, { dtstart })
  const instant = (floating: Date | null) => (floating ? fromFloating(floating, timeZone).getTime() : null)
  return {
    atOrBefore: (instantMs) => instant(recurrence.before(toFloating(new Date(instantMs), timeZone), true)),
    after: (instantMs) => instant(recurrence.after(toFloating(new Date(instantMs), timeZone), false)),
  }
}

/** Occurrences looked at for the one-hour minimum: enough to repeat any rule's pattern. */
const GAP_CHECK_OCCURRENCES = 500
const RRULE_TEXT = /^[A-Z0-9=;,+-]+$/u

function checkRepeatRule(value: unknown, timeZone: string, now: Date): ScheduleRule {
  const text = typeof value === 'string' ? value.trim().replace(/^RRULE:/iu, '').toUpperCase() : ''
  // No line breaks or colons: a second line could set its own DTSTART.
  if (!RRULE_TEXT.test(text)) throw new ScheduleRuleError('A repeat needs an RRULE such as FREQ=DAILY;BYHOUR=9;BYMINUTE=0.')
  if (!/(?:^|;)FREQ=/u.test(text)) throw new ScheduleRuleError('The RRULE needs a FREQ, such as FREQ=DAILY.')
  let recurrence: ReturnType<typeof rrulestr>
  try {
    recurrence = rrulestr(`RRULE:${text}`, { dtstart: toFloating(new Date(ruleStart(now.toISOString())), timeZone) })
  } catch (error) {
    throw new ScheduleRuleError(`The RRULE does not parse: ${error instanceof Error ? error.message : String(error)}.`)
  }
  // Wall-clock gaps: a daylight-saving change can stretch or shrink one run's gap by its hour.
  let previous: number | null = null
  let tooClose = false
  const occurrences = recurrence.all((date, index) => {
    const at = date.getTime()
    tooClose = previous !== null && at - previous < MIN_RULE_GAP_MS
    previous = at
    return !tooClose && index < GAP_CHECK_OCCURRENCES
  })
  if (tooClose) throw new ScheduleRuleError('Runs must be at least an hour apart.')
  if (occurrences.length === 0) throw new ScheduleRuleError('The rule never runs again.')
  return { kind: 'repeat', rrule: text }
}

/**
 * A rule as Jo or a chat asked for it, checked for the scheduler: a once rule's time in the future,
 * as ISO; a repeat rule normalized, that runs again and never less than an hour apart on the wall
 * clock of `timeZone`. Throws ScheduleRuleError. Legacy scheduled tasks never come through here.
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
  /** Run this occurrence: the newest unclaimed one, late by less than the grace. */
  | { kind: 'run'; occurrenceIso: string }
  /** The newest unclaimed occurrence is too late to run: record it, once, as missed. */
  | { kind: 'missed'; occurrenceIso: string }
  /** Nothing is due; the next occurrence, or null when the rule has none. */
  | { kind: 'none'; nextIso: string | null }

/**
 * What a schedule should do at `now`. Only the newest occurrence since the last claimed one counts,
 * so a server that was off runs a rule at most once, or records one miss. It runs when late by less
 * than `graceMs` (CHECK_IN_GRACE_MS, TASK_GRACE_MS) and by less than half the gap to the following
 * occurrence, which gives hourly rules 30 minutes.
 */
export function dueOccurrence(
  rule: ScheduleRule,
  now: Date,
  lastClaimedIso: string | null,
  graceMs: number,
  frame: RuleFrame,
): DueOccurrence {
  const occurrences = occurrencesOf(rule, frame)
  const nowMs = now.getTime()
  const claimed = lastClaimedIso ? Date.parse(lastClaimedIso) : Number.NEGATIVE_INFINITY
  const latest = occurrences.atOrBefore(nowMs)
  if (latest === null || latest <= claimed) {
    const next = occurrences.after(Math.max(nowMs, claimed))
    return { kind: 'none', nextIso: next === null ? null : new Date(next).toISOString() }
  }
  const following = occurrences.after(latest)
  const grace = following === null ? graceMs : Math.min(graceMs, (following - latest) / 2)
  const occurrenceIso = new Date(latest).toISOString()
  return nowMs - latest < grace ? { kind: 'run', occurrenceIso } : { kind: 'missed', occurrenceIso }
}
