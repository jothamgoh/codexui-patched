import { isHandoverMessage, isTaskHandover } from './channelChats'
import { clockWords, formatDay, formatWhen } from './relativeTime'

/**
 * The messages CodexUI sends a chat by itself to carry its work on, and the quiet line a chat page
 * shows in place of each, and in place of Claude's own notice that it stopped at a usage limit:
 * they are not Jo's words or a reply. The senders (restartResume, claudeBackend and the Continue
 * button), the watch and the page all read the texts here, so none of them can drift apart.
 */

/**
 * What a usage limit did to a chat, and what to do about it: the limit retires the chat's process,
 * which stops its background tasks and helpers, and nothing else brings them back.
 */
const AFTER_LIMIT = 'A usage limit stopped this session; restart any background task or helper that is still needed. Do not redo work that is already done.'

/** Sent to a Claude chat once its usage limit resets, by CodexUI or by Jo's Continue button. */
export const LIMIT_CONTINUE_TEXT = `Continue where you left off. ${AFTER_LIMIT}`

/** Sent to a Claude chat that stopped at a usage limit, once another Claude account has taken over. */
export const SWITCH_CONTINUE_TEXT = `Continue where you left off on another Claude account. ${AFTER_LIMIT}`

/**
 * Sent to each chat a restart interrupted. Names no app: the chat is usually working in another
 * project, so "CodexUI" would mislead it.
 */
export const RESTART_CONTINUE_TEXT = 'Continue where you left off. A restart interrupted this session; restart any background task that is still needed.'

/**
 * Where a chat condensed: the agent summed up the conversation so far and goes on from the summary,
 * whether CodexUI asked for it (chatCondenser.ts) or the agent did it by itself near the end of its
 * window. Never a "/compact" bubble.
 */
export const CONDENSED_NOTE = 'Earlier messages condensed'

/**
 * Where a channel's new chat picked up its conversation: the handover it was opened with
 * (channelHandover.ts), never a bubble that looks like the user wrote it.
 */
export const HANDED_OVER_NOTE = 'Picked up from earlier in this channel'

/** Where a task's new chat picked up its conversation, when the task moved to another model (taskMoves.ts). */
export const TASK_HANDED_OVER_NOTE = 'Picked up from this task’s earlier chat'

export const CONTINUED_AFTER_LIMIT = 'Continued when the limit reset'
export const CONTINUED_AFTER_SWITCH = 'Switched to another Claude account and continued'
export const CONTINUED_AFTER_RESTART = 'Continued after a restart'
/** The switch line as the second half of "Hit the 5-hour limit · switched to another Claude account and continued". */
const SWITCHED_AND_CONTINUED = `${CONTINUED_AFTER_SWITCH.charAt(0).toLowerCase()}${CONTINUED_AFTER_SWITCH.slice(1)}`

/**
 * Earlier wordings, still in older chats. The first limit text was sent after a switch and after
 * a reset alike, so it keeps the line it always had.
 */
const EARLIER_LIMIT_TEXTS = [
  'Continue where you left off. Do not redo work that is already done.',
]
const EARLIER_SWITCH_TEXTS = [
  'Continue where you left off on another Claude account. Do not redo work that is already done.',
  'Continue where you left off. The previous Claude account reached its session limit, so CodexUI switched to another saved account. Do not repeat work that is already complete.',
  'Continue where you left off. The previous session hit its usage limit, so it switched to another account. Do not redo work that is already done.',
]
const EARLIER_RESTART_TEXTS = [
  'CodexUI restarted while you were working, which stopped your last reply. Continue where you left off.',
  'CodexUI restarted while you were working, which stopped your last reply or background tasks. Continue where you left off, and restart any background task that was still needed.',
  'Your session was interrupted by a restart, which stopped your last reply or any background tasks. Continue where you left off, and restart any background task that was still needed.',
]
/** The restart text up to its first clause, which a continue message after a restart starts with. */
const RESTART_HEAD = RESTART_CONTINUE_TEXT.slice(0, RESTART_CONTINUE_TEXT.indexOf(';'))

/** The quiet line for a message CodexUI sent to continue a chat; null for anything Jo wrote. */
export function continueNote(text: string): string | null {
  const said = text.trim()
  if (isHandoverMessage(said)) return isTaskHandover(said) ? TASK_HANDED_OVER_NOTE : HANDED_OVER_NOTE
  if (said === SWITCH_CONTINUE_TEXT || EARLIER_SWITCH_TEXTS.includes(said)) return CONTINUED_AFTER_SWITCH
  if (said === LIMIT_CONTINUE_TEXT || EARLIER_LIMIT_TEXTS.includes(said)) return CONTINUED_AFTER_LIMIT
  if (said.startsWith(RESTART_HEAD) || EARLIER_RESTART_TEXTS.includes(said)) return CONTINUED_AFTER_RESTART
  return null
}

// ── Claude's limit notice ─────────────────────────────────────────────────────

const SEPARATOR = /\s+[·∙•]\s+/u
/** Window words Claude Code writes with a capital at the start of its line, read in lower case after "the". */
const COMMON_WINDOWS = new Set(['session', 'usage', 'weekly', 'daily', 'monthly'])
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

export type LimitNoteOptions = {
  /** When the notice came, for the year of a reset day it names without one. */
  nowMs?: number
  /** The reader's time zone: a reset in another zone keeps its zone's name. */
  timeZone?: string
}

function limitName(words: string): string {
  const name = words.trim().replace(/\s+/gu, ' ')
  if (name.toLowerCase() === 'limit') return 'usage limit'
  const [first = '', ...rest] = name.split(' ')
  return [COMMON_WINDOWS.has(first.toLowerCase()) ? first.toLowerCase() : first, ...rest].join(' ')
}

/** "4:10pm" as "4:10 PM", "8am" as "8:00 AM", leaving any other words as they are. */
function clocksIn(text: string): string {
  return text.replace(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/giu, (_, hour: string, minute: string | undefined, half: string) => {
    const twelve = Number(hour) % 12
    return clockWords(half.toLowerCase() === 'p' ? twelve + 12 : twelve, Number(minute ?? 0))
  })
}

/** "Dec 14, 8am" as "Mon 14 Dec, 8:00 AM"; a day without its year is the one nearest the notice. */
function resetWords(raw: string, nowMs: number): string {
  const dated = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?:, (\d{4}))?, (.+)$/u.exec(raw)
  const month = dated ? MONTHS.indexOf((dated[1] ?? '').toLowerCase()) : -1
  if (!dated || month < 0) return clocksIn(raw)
  const day = Number(dated[2])
  const now = new Date(nowMs)
  const year = dated[3] ? Number(dated[3]) : [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]
    .reduce((best, candidate) => Math.abs(new Date(candidate, month, day).getTime() - nowMs) < Math.abs(new Date(best, month, day).getTime() - nowMs) ? candidate : best)
  return `${formatDay(new Date(year, month, day, 12), { nowMs })}, ${clocksIn(dated[4] ?? '')}`
}

/** "Asia/Singapore" as "Singapore time", when the reader is in another zone. */
function zoneWords(zone: string, readerZone: string | undefined): string {
  if (!zone || zone === readerZone) return ''
  return ` ${(zone.split('/').at(-1) ?? zone).replace(/_/gu, ' ')} time`
}

/** The notice's parts after its limit name, as one reset, or null when it says anything more. */
function resetPart(parts: string[], options: LimitNoteOptions): string | null {
  let reset = ''
  for (const part of parts) {
    if (/^progress saved$/iu.test(part)) continue
    const match = /^resets (.+?)(?: \(([\w/+-]+)\))?\.?$/iu.exec(part)
    if (!match || reset) return null
    const readerZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    reset = ` · resets ${resetWords(match[1] ?? '', options.nowMs ?? Date.now())}${zoneWords(match[2] ?? '', readerZone)}`
  }
  return reset
}

type LimitStop = { limit: string; reset: string }

/** The limit a notice names and its reset, in the page's words; null when it is no plain limit notice. */
function limitStop(text: string, options: LimitNoteOptions): LimitStop | null {
  const said = text.trim().replace(/[’‘]/gu, "'").replace(/\s+/gu, ' ')
  if (said.length > 200) return null
  const oldest = /^Claude AI usage limit reached\|(\d{9,11})$/u.exec(said)
  if (oldest) {
    const resetMs = Number(oldest[1]) * 1000
    return { limit: 'usage limit', reset: ` · resets ${formatWhen(resetMs, options.nowMs ?? Date.now(), { timeZone: options.timeZone })}` }
  }
  const older = /^Claude usage limit reached\. Your limit will reset at (.+?)\.?$/u.exec(said)
  if (older) {
    const reset = resetPart([`resets ${older[1] ?? ''}`], options)
    return reset === null ? null : { limit: 'usage limit', reset }
  }
  const [head = '', ...parts] = said.split(SEPARATOR)
  const name = /^You've hit your ((?:[\w'-]+ ){0,3}?limit)$/u.exec(head)?.[1]
    ?? /^((?:[\w-]+ ){0,2}?)limit reached$/iu.exec(head)?.[1]?.concat('limit')
  if (!name) return null
  const reset = resetPart(parts, options)
  return reset === null ? null : { limit: limitName(name), reset }
}

/**
 * Claude Code's own words when a chat stops at a usage limit, "You've hit your 5-hour limit ·
 * resets 4:10pm (Asia/Singapore)", as one quiet line: "Stopped at the 5-hour limit · resets
 * 4:10 PM". Null for any other reply, and for a notice that says more, such as where to raise a
 * spend limit: that stays a reply, since it asks something of Jo.
 */
export function limitStopNote(text: string, options: LimitNoteOptions = {}): string | null {
  const stop = limitStop(text, options)
  return stop ? `Stopped at the ${stop.limit}${stop.reset}` : null
}

// ── A chat's quiet lines ──────────────────────────────────────────────────────

export type QuietRow = { id: string; role: string; text: string; messageType?: string; turnStartedAtMs?: number | null }

/**
 * Which of a chat's rows read as a quiet line, and which show nothing. Where the chat condensed
 * reads as CONDENSED_NOTE. A limit notice and the
 * message that continued the chat on another Claude account are one event, so they read as one
 * line on the notice's row, "Hit the 5-hour limit · switched to another Claude account and
 * continued", with no reset time, since nothing waited for it; the message's own row is folded.
 */
export function quietNotesFor(rows: readonly QuietRow[], options: LimitNoteOptions = {}): { notes: Map<string, string>; folded: Set<string> } {
  const notes = new Map<string, string>()
  const folded = new Set<string>()
  let stopped: { id: string; limit: string } | null = null
  for (const row of rows) {
    if (row.messageType === 'contextCompaction') {
      notes.set(row.id, CONDENSED_NOTE)
      continue
    }
    if (row.role === 'user') {
      const note = continueNote(row.text)
      if (note === CONTINUED_AFTER_SWITCH && stopped) {
        notes.set(stopped.id, `Hit the ${stopped.limit} · ${SWITCHED_AND_CONTINUED}`)
        folded.add(row.id)
      } else if (note) notes.set(row.id, note)
      stopped = null
    } else if (row.role === 'assistant') {
      const nowMs = options.nowMs ?? row.turnStartedAtMs ?? Date.now()
      const stop = limitStop(row.text, { ...options, nowMs })
      if (stop) notes.set(row.id, `Stopped at the ${stop.limit}${stop.reset}`)
      stopped = stop ? { id: row.id, limit: stop.limit } : null
    }
  }
  return { notes, folded }
}
