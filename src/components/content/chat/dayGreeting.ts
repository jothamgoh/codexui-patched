import type { UiMessage } from '../../../types/codex'
import { parseChatMail } from '../../../utils/chatMail'
import { greetingForHour } from '../../../utils/morningBrief'

/**
 * A check-in's reply opens with a greeting and a small drawing, as Duet's morning brief does
 * ("Jotham, hello!" under a doodle). The greeting follows the hour the check-in was due, as its
 * push does, so the phone's alert and the chat say the same. Any other reply has none: no
 * check-in, no greeting.
 */

/** 8 for "8:00 AM", 14 for "2:30 PM"; null for anything else. */
function hourOf(time: string): number | null {
  const match = /^(\d{1,2}):\d{2} ([AP])M$/u.exec(time)
  if (!match) return null
  const hour = Number(match[1]) % 12
  return match[2] === 'P' ? hour + 12 : hour
}

/** The greeting by row id: the first of Claude's replies after each check-in CodexUI sent. */
export function checkInGreetings(rows: readonly Pick<UiMessage, 'id' | 'role' | 'text'>[]): Map<string, string> {
  const greetings = new Map<string, string>()
  let pending = ''
  for (const row of rows) {
    if (row.role === 'user') {
      const part = parseChatMail(row.text).find((entry) => entry.kind === 'checkIn')
      const hour = part?.kind === 'checkIn' ? hourOf(part.checkIn.time) : null
      pending = hour === null ? '' : greetingForHour(hour)
      continue
    }
    if (!pending || row.role !== 'assistant' || !row.text.trim()) continue
    greetings.set(row.id, pending)
    pending = ''
  }
  return greetings
}
