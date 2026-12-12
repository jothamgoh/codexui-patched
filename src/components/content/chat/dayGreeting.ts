import type { UiMessage } from '../../../types/codex'
import type { TurnTimes } from './streamMarks'

/**
 * A channel's first reply of each day opens with a greeting and a small drawing, as Duet's
 * morning message does ("Jotham, hello!" under a doodle). The greeting follows the time the
 * reply's turn started.
 */

export function greetingAt(ms: number): string {
  const hour = new Date(ms).getHours()
  if (hour >= 5 && hour < 12) return 'Good morning'
  if (hour >= 12 && hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function dayOf(ms: number): number {
  const date = new Date(ms)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** The greeting by row id, for the first of Claude's replies on each day. */
export function greetingsByRowId(rows: readonly UiMessage[], times: ReadonlyMap<string, TurnTimes>): Map<string, string> {
  const greetings = new Map<string, string>()
  let lastDay: number | null = null
  for (const row of rows) {
    if (row.role !== 'assistant' || !row.text.trim() || !row.turnId) continue
    const startedAtMs = times.get(row.turnId)?.startedAtMs
    if (!startedAtMs) continue
    const day = dayOf(startedAtMs)
    if (day !== lastDay) greetings.set(row.id, greetingAt(startedAtMs))
    lastDay = day
  }
  return greetings
}
