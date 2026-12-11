import type { UiMessage } from '../../../types/codex'

/**
 * Marks between conversation rows, as in Claude Duet: a muted time label
 * ("Today 6:48 pm") where the chat picks up after a pause or on a new day, and
 * an orange "New" line above what arrived since Jo last read the chat.
 */

export type TurnTimes = { startedAtMs: number; completedAtMs: number | null }

/** Rows further apart than this get a time label between them. */
const PAUSE_MS = 60 * 60 * 1000

/** Each turn's start and end, from the messages that carry them. */
export function turnTimesFrom(messages: readonly UiMessage[]): Map<string, TurnTimes> {
  const times = new Map<string, TurnTimes>()
  for (const message of messages) {
    if (!message.turnId || !message.turnStartedAtMs || times.has(message.turnId)) continue
    times.set(message.turnId, { startedAtMs: message.turnStartedAtMs, completedAtMs: message.turnCompletedAtMs ?? null })
  }
  return times
}

function dayStart(ms: number): number {
  const date = new Date(ms)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function clockTime(date: Date): string {
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${String(hours % 12 || 12)}:${minutes} ${hours < 12 ? 'am' : 'pm'}`
}

/** "Today 6:48 pm", "Yesterday 10:14 am", "Tue 8 Dec 9:05 am", or "8 Dec 2025 9:05 am" in another year. */
export function formatStreamTime(ms: number, now = Date.now()): string {
  const date = new Date(ms)
  const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000)
  if (days === 0) return `Today ${clockTime(date)}`
  if (days === 1) return `Yesterday ${clockTime(date)}`
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  const day = sameYear
    ? date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${day.replace(',', '')} ${clockTime(date)}`
}

/**
 * Time labels by row id: before the first timed row, and before the first row of a
 * turn that starts on another day or more than an hour after the turn before ended.
 */
export function timeLabelsByRowId(rows: readonly UiMessage[], times: ReadonlyMap<string, TurnTimes>, now = Date.now()): Map<string, string> {
  const labels = new Map<string, string>()
  let previous: TurnTimes | null = null
  let previousTurnId: string | null = null
  for (const row of rows) {
    if (!row.turnId || row.turnId === previousTurnId) continue
    const turn = times.get(row.turnId)
    if (!turn) continue
    const lastSeenMs = previous ? previous.completedAtMs ?? previous.startedAtMs : null
    if (lastSeenMs === null || dayStart(lastSeenMs) !== dayStart(turn.startedAtMs) || turn.startedAtMs - lastSeenMs > PAUSE_MS) {
      labels.set(row.id, formatStreamTime(turn.startedAtMs, now))
    }
    previous = turn
    previousTurnId = row.turnId
  }
  return labels
}

/**
 * The row the "New" line goes above: the first of Claude's rows in the first turn
 * that went on after Jo last read the chat. Jo's own messages are never new to him.
 * Without a read time, the newest turn's reply is what is new.
 */
export function firstNewRowId(rows: readonly UiMessage[], times: ReadonlyMap<string, TurnTimes>, readAtIso: string | null): string | null {
  const readAtMs = readAtIso ? Date.parse(readAtIso) : Number.NaN
  let newTurnId: string | null = null
  if (Number.isFinite(readAtMs)) {
    for (const row of rows) {
      const turn = row.turnId ? times.get(row.turnId) : undefined
      if (turn && (turn.completedAtMs === null || turn.completedAtMs > readAtMs)) {
        newTurnId = row.turnId!
        break
      }
    }
  } else {
    newTurnId = [...rows].reverse().find((row) => row.turnId && row.role !== 'user')?.turnId ?? null
  }
  if (!newTurnId) return null
  return rows.find((row) => row.turnId === newTurnId && row.role !== 'user')?.id ?? null
}
