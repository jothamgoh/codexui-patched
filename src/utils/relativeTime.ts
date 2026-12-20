export function formatCompactRelativeTime(value: string, nowMs: number): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return 'n/a'

  const diffMs = Math.max(0, nowMs - timestamp)
  if (diffMs < 60000) return 'now'

  const minutes = Math.floor(diffMs / 60000)
  if (minutes < 60) return `${minutes.toString()}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours.toString()}h`

  return `${Math.floor(hours / 24).toString()}d`
}

/** How long ago, in Duet's words: "just now", "12 min ago", "2 h ago", "yesterday", "3 days ago", "on 4 Dec". */
export function formatTimeAgo(value: string, nowMs: number): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return ''

  const minutes = Math.floor(Math.max(0, nowMs - timestamp) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes.toString()} min ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours.toString()} h ago`

  const days = Math.floor(hours / 24)
  if (days < 2) return 'yesterday'
  if (days < 7) return `${days.toString()} days ago`
  return `on ${new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
}

// ── Days and times, as documentation/WRITING.md writes them ─────────────────────────────────

/**
 * Every screen and message that names a day or a time of day writes it here, so all of them read
 * "Mon 14 Dec" and "9:30 AM": tests/timeWords.test.mjs refuses toLocaleTimeString, hour12 and
 * hand-written AM/PM anywhere else. `timeZone` reads the moment on that zone's clock, such as the
 * home zone schedules run on; left out, on this device's.
 */
export type Moment = number | string | Date

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 86_400_000

type WallClock = { year: number; month: number; day: number; weekday: string; hour: number; minute: number; dayNumber: number }

const wallReaders = new Map<string, Intl.DateTimeFormat>()

/** A moment on the wall clock of `timeZone` (this device's when left out); null for no moment. */
function wallClock(at: Moment, timeZone?: string): WallClock | null {
  const ms = at instanceof Date ? at.getTime() : typeof at === 'string' ? Date.parse(at) : at
  if (!Number.isFinite(ms)) return null
  let reader = wallReaders.get(timeZone ?? '')
  if (!reader) {
    // The Gregorian calendar, Latin digits and a 24-hour clock, whatever the device's language.
    reader = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    })
    wallReaders.set(timeZone ?? '', reader)
  }
  const parts = Object.fromEntries(reader.formatToParts(ms).map((part) => [part.type, part.value]))
  const year = Number(parts.year)
  const month = Number(parts.month)
  const day = Number(parts.day)
  const dayNumber = Math.round(Date.UTC(year, month - 1, day) / DAY_MS)
  return {
    year, month, day, dayNumber,
    weekday: WEEKDAYS[new Date(dayNumber * DAY_MS).getUTCDay()] ?? '',
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  }
}

/** A time of day as people write it: "9:30 AM", "12:00 PM", "12:05 AM". */
export function clockWords(hour: number, minute: number): string {
  return `${(hour % 12 || 12).toString()}:${minute.toString().padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}

/** A moment's time of day: "9:30 AM"; '' for no moment. */
export function formatClock(at: Moment, timeZone?: string): string {
  const wall = wallClock(at, timeZone)
  return wall ? clockWords(wall.hour, wall.minute) : ''
}

export type DayOptions = {
  /** Now, for the year: a day in another year reads "Sun 14 Dec 2025". Left out, the year never shows. */
  nowMs?: number
  timeZone?: string
}

function dayOf(wall: WallClock, options: DayOptions): string {
  const day = `${wall.weekday} ${wall.day.toString()} ${MONTHS[wall.month - 1] ?? ''}`
  const otherYear = options.nowMs !== undefined && wallClock(options.nowMs, options.timeZone)?.year !== wall.year
  return otherYear ? `${day} ${wall.year.toString()}` : day
}

/** A moment's day: "Mon 14 Dec", or "Sun 14 Dec 2025" in a year other than now's; '' for no moment. */
export function formatDay(at: Moment, options: DayOptions = {}): string {
  const wall = wallClock(at, options.timeZone)
  return wall ? dayOf(wall, options) : ''
}

/** A moment's day and time: "Mon 14 Dec, 9:30 AM", or "Sun 14 Dec 2025, 9:30 AM" in another year. */
export function formatDayTime(at: Moment, options: DayOptions = {}): string {
  const wall = wallClock(at, options.timeZone)
  return wall ? `${dayOf(wall, options)}, ${clockWords(wall.hour, wall.minute)}` : ''
}

/** The day a moment falls on in the zone, as a number that goes up by one each day there; null for no moment. */
export function dayNumber(at: Moment, timeZone?: string): number | null {
  return wallClock(at, timeZone)?.dayNumber ?? null
}

/** Days from the day `nowMs` falls on to the moment's day: 0 today, 1 tomorrow, -1 yesterday; null for no moment. */
export function daysFromNow(at: Moment, nowMs: number, timeZone?: string): number | null {
  const wall = wallClock(at, timeZone)
  const now = wallClock(nowMs, timeZone)
  return wall && now ? wall.dayNumber - now.dayNumber : null
}

/**
 * A moment as a line says it, from where `nowMs` is: "9:30 AM" today ("today 9:30 AM" with
 * `sayToday`), "yesterday 9:30 AM", "tomorrow 9:30 AM", "Mon 9:30 AM" within six days either side,
 * else "Mon 14 Dec, 9:30 AM" ("Sun 14 Dec 2025, 9:30 AM" in another year). Lower case: a line that
 * starts with it capitalises it. '' for no moment.
 */
export function formatWhen(at: Moment, nowMs: number, options: { timeZone?: string; sayToday?: boolean } = {}): string {
  const wall = wallClock(at, options.timeZone)
  const days = daysFromNow(at, nowMs, options.timeZone)
  if (!wall || days === null) return ''
  const clock = clockWords(wall.hour, wall.minute)
  if (days === 0) return options.sayToday ? `today ${clock}` : clock
  if (days === 1) return `tomorrow ${clock}`
  if (days === -1) return `yesterday ${clock}`
  if (Math.abs(days) < 7) return `${wall.weekday} ${clock}`
  return `${dayOf(wall, { nowMs, timeZone: options.timeZone })}, ${clock}`
}

/** A line's first letter in capitals: "Yesterday 9:30 AM". */
export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
