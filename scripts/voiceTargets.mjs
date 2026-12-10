// The voice router's routing and latency targets, checked against a scripts/voice-eval.mjs run.
// Each row is one routed phrase: { journey, problems, wrongChat, wrongAuto, misstart, ms, trace: { path } }.

export function percentile(values, p) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

const accuracy = (rows) => rows.filter((row) => row.problems.length === 0).length / rows.length

/** Phrase-set accuracy floors: the hard set holds long, rambling, slipped, and compound dictation. */
const SET_ACCURACY = { tuning: 0.95, holdout: 0.95, fresh: 0.95, hard: 0.85 }
const JOURNEY_ACCURACY = { 7: ['compound requests split into the right steps', 0.85], 8: ['tasks and questions that start a new chat', 0.9] }
const P95_MS = { jev: 800, 'jev+llm': 3000, llm: 3000 }
const NEVER = [
  ['wrongChat', 'chats opened or sends readied for a chat the phrase did not name'],
  ['wrongAuto', 'auto-sends to a wrong chat or project'],
  ['misstart', 'commands that are not new chats started as a new chat'],
]

/** Every target the run missed, as readable lines; empty when the run meets all of them. */
export function missedTargets(rows, set) {
  const misses = []
  const floor = SET_ACCURACY[set]
  if (floor && rows.length && accuracy(rows) < floor) {
    misses.push(`${set} set: ${Math.round(accuracy(rows) * 100)}% correct, target ${floor * 100}%`)
  }
  for (const [journey, [label, target]] of Object.entries(JOURNEY_ACCURACY)) {
    const taken = rows.filter((row) => String(row.journey) === journey)
    if (taken.length && accuracy(taken) < target) misses.push(`${label}: ${Math.round(accuracy(taken) * 100)}%, target ${target * 100}%`)
  }
  for (const [field, label] of NEVER) {
    const count = rows.filter((row) => row[field]).length
    if (count) misses.push(`${label}: ${count}, target 0`)
  }
  for (const [path, limit] of Object.entries(P95_MS)) {
    const ms = rows.filter((row) => (row.trace?.path ?? 'none') === path).map((row) => row.ms)
    if (ms.length && percentile(ms, 95) >= limit) misses.push(`${path} p95 ${percentile(ms, 95)} ms, target under ${limit} ms`)
  }
  return misses
}
