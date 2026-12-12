import { RUN_PART_HEADS } from '../types/schedules'
import { compactNotificationText, markdownToNotificationText, removeWritingBlockMarkers } from './notificationText'

/**
 * Check-ins, as in Claude Duet: at a set time CodexUI sends a channel's chat a [Check-in] message,
 * a digest of what the channel has and how to answer, and the chat replies with what needs the
 * user. The push is titled "Check-in · <channel>" and says the reply's first line; a reply that
 * nothing needs the user sends none. The server writes these words and the page reads them back.
 */

/** The reply a check-in gives when nothing needs the user; it sends no push. */
export const CHECK_IN_NOTHING_REPLY = 'Nothing needs you right now.'

/** How much of a reply's first line a check-in's push says. */
const PUSH_LINE_LENGTH = 180

/** "Check-in · Work": what a check-in's push, and any alert about it, is titled. */
export function checkInTitle(channelName: string): string {
  const name = channelName.replace(/\s+/gu, ' ').trim()
  return name ? `Check-in · ${name}` : 'Check-in'
}

const formats = new Map<string, { day: Intl.DateTimeFormat; clock: Intl.DateTimeFormat }>()

function formatsFor(timeZone: string): { day: Intl.DateTimeFormat; clock: Intl.DateTimeFormat } {
  let found = formats.get(timeZone)
  if (!found) {
    found = {
      day: new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }),
      clock: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }),
    }
    formats.set(timeZone, found)
  }
  return found
}

/** "Sat 12 Dec" on the calendar of `timeZone`. */
export function checkInDay(instantMs: number, timeZone: string): string {
  return formatsFor(timeZone).day.format(instantMs)
}

/** "Sat 12 Dec, 8:00 AM" on the clock of `timeZone`, or "8:00 AM" without the day. */
export function checkInWhen(instantMs: number, timeZone: string, withDay = true): string {
  // Some ICU versions put a narrow no-break space before AM.
  const time = formatsFor(timeZone).clock.format(instantMs).replace(/\s/gu, ' ')
  return withDay ? `${checkInDay(instantMs, timeZone)}, ${time}` : time
}

/** A check-in as its message's first part reads: when it was due, the time alone, and the digest after. */
export type CheckInPart = { when: string; time: string; text: string }

const HEAD = new RegExp(`^${RUN_PART_HEADS.checkIn.replace(/[[\]]/gu, '\\$&')} ([A-Z][a-z]{2} \\d{1,2} [A-Z][a-z]{2}, (\\d{1,2}:\\d{2} [AP]M))$`, 'u')

/**
 * Reads a [Check-in] part as the scheduler sent it: its head, then checkInWhen on the same line.
 * Null for anything else, such as a "[Check-in]" the user typed, which shows as they wrote it.
 */
export function parseCheckIn(part: string): CheckInPart | null {
  const [first = '', ...rest] = part.split('\n')
  const match = HEAD.exec(first)
  if (!match) return null
  return { when: match[1] ?? '', time: match[2] ?? '', text: rest.join('\n').trim() }
}

/** What a check-in's push says: the first line of its reply, as plain text. */
export function checkInPushBody(reply: string): string {
  const line = removeWritingBlockMarkers(reply).split('\n').find((entry) => entry.trim()) ?? ''
  return compactNotificationText(line, '', PUSH_LINE_LENGTH)
}

function comparable(text: string): string {
  return markdownToNotificationText(text).toLowerCase().replace(/^["'“”‘’\s]+|["'“”‘’.!…\s]+$/gu, '')
}

const NOTHING = comparable(CHECK_IN_NOTHING_REPLY)

/** Whether a check-in's reply says only that nothing needs the user, give or take case, quotes and the full stop. */
export function isNothingReply(reply: string): boolean {
  return comparable(reply) === NOTHING
}
