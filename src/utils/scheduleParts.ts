import { RUN_PART_HEADS, type ScheduleRule } from '../types/schedules'

/**
 * [Repeat] parts: what a task's scheduled run tells the chat that runs it. The scheduler sends one
 * to the task's chat through the chat mailbox, or opens a new chat's first message with one, before
 * the task's brief. The chat page shows it as a small marker ("Repeats daily at 8:45 AM · run 3")
 * instead of as the user's message (see parseChatMail).
 */

export type RepeatNote = {
  todoId: string
  /** The task's text on one line, cut short (taskNoteTitle). */
  title: string
  /** When the task repeats, in plain words (ruleWords): "daily at 8:45 AM". */
  when: string
  /** Which run this is, counting from 1. */
  run: number
  /** What the chat is asked to do; '' when only the brief that follows says. */
  text: string
}

/** `“<title>” repeats <when>; this is run <n> (task <id>):`, after the [Repeat] head. */
const HEAD = /^\[Repeat\] “(.+)” repeats (.+); this is run ([1-9]\d*) \(task ([^\s,()]+)\):$/u

/** The part without its [Repeat] head, as a scheduler owner hands it over: the scheduler adds the head. */
export function repeatPartBody(note: RepeatNote): string {
  const head = `“${note.title}” repeats ${note.when}; this is run ${note.run.toString()} (task ${note.todoId}):`
  return note.text ? `${head}\n${note.text}` : head
}

/** The whole part, for a run's first message in a new chat, which the mailbox doesn't send. */
export function repeatPartText(note: RepeatNote): string {
  return `${RUN_PART_HEADS.task} ${repeatPartBody(note)}`
}

/** Reads one part repeatPartText wrote; null for anything else. */
export function parseRepeatPart(part: string): RepeatNote | null {
  const [first = '', ...rest] = part.split('\n')
  const match = HEAD.exec(first)
  if (!match) return null
  return { todoId: match[4] ?? '', title: match[1] ?? '', when: match[2] ?? '', run: Number(match[3]), text: rest.join('\n').trim() }
}

// ── Rules in plain words ────────────────────────────────────────────────

const DAY_NAMES: Record<string, string> = {
  MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday',
}
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR']

function twoDigits(value: number): string {
  return value.toString().padStart(2, '0')
}

/** A wall-clock time as people write it: "8:45 AM", "12:00 PM". */
export function clockWords(hour: number, minute: number): string {
  return `${(hour % 12 || 12).toString()}:${twoDigits(minute)} ${hour < 12 ? 'AM' : 'PM'}`
}

type WallFormats = { day: Intl.DateTimeFormat; date: Intl.DateTimeFormat; clock: Intl.DateTimeFormat }
const wallFormats = new Map<string, WallFormats>()
const DAY_MS = 24 * 60 * 60 * 1000

/** An instant on the wall clock of `timeZone`: its day ("Mon 14 Dec"), weekday, time ("8:45 AM"), and its date as a day count. */
function wallWords(iso: string, timeZone: string): { day: string; weekday: string; time: string; dayNumber: number } {
  let formats = wallFormats.get(timeZone)
  if (!formats) {
    formats = {
      day: new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }),
      // Gregorian calendar and Latin digits whatever the host locale: YYYY-MM-DD.
      date: new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }),
      clock: new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }),
    }
    wallFormats.set(timeZone, formats)
  }
  const at = new Date(iso)
  const clock = Object.fromEntries(formats.clock.formatToParts(at).map((part) => [part.type, part.value]))
  const [year = 0, month = 1, day = 1] = formats.date.format(at).split('-').map(Number)
  return {
    day: formats.day.format(at).replace(',', ''),
    weekday: formats.day.formatToParts(at).find((part) => part.type === 'weekday')?.value ?? '',
    time: clockWords(Number(clock.hour), Number(clock.minute)),
    dayNumber: Math.round(Date.UTC(year, month - 1, day) / DAY_MS),
  }
}

/** An instant on the wall clock of `timeZone`: "Mon 14 Dec, 8:45 AM". */
export function dayTimeWords(iso: string, timeZone: string): string {
  const { day, time } = wallWords(iso, timeZone)
  return `${day}, ${time}`
}

/**
 * An instant as a list says it, on the wall clock of `timeZone` from where `nowMs` is: "today
 * 8:45 AM", "tomorrow 8:45 AM", "yesterday 8:45 AM", "Mon 9:00 AM" within six days either side,
 * else "Mon 21 Dec, 9:00 AM". A row's "next today 8:45 AM", a run list's "Yesterday 8:45 AM".
 */
export function dayClockWords(iso: string, nowMs: number, timeZone: string): string {
  const at = wallWords(iso, timeZone)
  const days = at.dayNumber - wallWords(new Date(nowMs).toISOString(), timeZone).dayNumber
  if (days === 0) return `today ${at.time}`
  if (days === 1) return `tomorrow ${at.time}`
  if (days === -1) return `yesterday ${at.time}`
  return Math.abs(days) < 7 ? `${at.weekday} ${at.time}` : `${at.day}, ${at.time}`
}

/**
 * When a repeat runs next, as its row says it after "next", with nothing `when` (its ruleWords)
 * says already: its day unless that is today ("tomorrow", "Mon" within the week, else "Mon 21
 * Dec"), and its time unless `when` names it. "Repeats daily at 8:45 AM · next tomorrow", "Repeats
 * every hour at :30 · next 11:30 PM"; "today" when neither is left to say.
 */
export function nextRunWords(iso: string, nowMs: number, timeZone: string, when: string): string {
  const at = wallWords(iso, timeZone)
  const days = daysFromToday(iso, nowMs, timeZone)
  const withinWeek = days >= 1 && days < 7
  const day = days === 0 ? '' : days === 1 ? 'tomorrow' : withinWeek ? at.weekday : at.day
  const time = when.includes(`at ${at.time}`) ? '' : at.time
  if (!day) return time || 'today'
  if (!time) return day
  return withinWeek ? `${day} ${time}` : `${day}, ${time}`
}

/** Days from the day `nowMs` falls on to the day of `iso`, on the calendar of `timeZone`: 0 today, 1 tomorrow, -1 yesterday. */
export function daysFromToday(iso: string, nowMs: number, timeZone: string): number {
  return wallWords(iso, timeZone).dayNumber - wallWords(new Date(nowMs).toISOString(), timeZone).dayNumber
}

function listWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`
}

/** One number per entry of a BYHOUR or BYMINUTE list; [] when it holds anything else. */
function numbers(value: string | undefined): number[] {
  const entries = (value ?? '').split(',').filter(Boolean)
  return entries.every((entry) => /^\d{1,2}$/u.test(entry)) ? entries.map(Number) : []
}

/**
 * When a rule runs, in plain words, read on the home time zone's clock: "daily at 8:45 AM", "every
 * weekday at 9:00 AM", "every Monday and Thursday at 9:00 AM", "every hour at :30", "once, on Mon
 * 14 Dec, 9:00 AM". A rule these don't cover is named as it is: "by the rule FREQ=MONTHLY;…".
 */
export function ruleWords(rule: ScheduleRule, timeZone: string): string {
  if (rule.kind === 'once') return `once, on ${dayTimeWords(rule.atIso, timeZone)}`
  const rrule = rule.rrule.replace(/^RRULE:/iu, '').toUpperCase()
  const byRule = `by the rule ${rrule}`
  const fields = new Map(rrule.split(';').map((field) => {
    const [name = '', value = ''] = field.split('=')
    return [name, value] as const
  }))
  const simple = [...fields].every(([name, value]) => (
    ['FREQ', 'BYDAY', 'BYHOUR', 'BYMINUTE', 'WKST'].includes(name) || (name === 'INTERVAL' && value === '1') || (name === 'BYSECOND' && value === '0')
  ))
  if (!simple) return byRule
  const freq = fields.get('FREQ')
  const hours = numbers(fields.get('BYHOUR'))
  const minutes = numbers(fields.get('BYMINUTE'))
  const days = (fields.get('BYDAY') ?? '').split(',').filter(Boolean)
  if (freq === 'HOURLY') return !fields.has('BYHOUR') && days.length === 0 && minutes.length === 1 ? `every hour at :${twoDigits(minutes[0] ?? 0)}` : byRule
  if (hours.length !== 1 || minutes.length !== 1) return byRule
  const at = clockWords(hours[0] ?? 0, minutes[0] ?? 0)
  if (freq === 'DAILY' && days.length === 0) return `daily at ${at}`
  if ((freq === 'DAILY' || freq === 'WEEKLY') && days.length === WEEKDAYS.length && WEEKDAYS.every((day) => days.includes(day))) return `every weekday at ${at}`
  if (freq === 'WEEKLY' && days.length > 0 && days.every((day) => day in DAY_NAMES)) {
    const ordered = Object.keys(DAY_NAMES).filter((day) => days.includes(day))
    return `every ${listWords(ordered.map((day) => DAY_NAMES[day] ?? day))} at ${at}`
  }
  return byRule
}
