import { clockWords, formatDay, formatWhen } from './relativeTime'

/**
 * The messages CodexUI sends a chat by itself to carry its work on, and the quiet line a chat page
 * shows in place of each, and in place of Claude's own notice that it stopped at a usage limit:
 * they are not Jo's words or a reply. The senders (restartResume, claudeBackend and the Continue
 * button), the watch and the page all read the texts here, so none of them can drift apart.
 */

/** Sent to a Claude chat once its usage limit resets, by CodexUI or by Jo's Continue button. */
export const LIMIT_CONTINUE_TEXT = 'Continue where you left off. Do not redo work that is already done.'

/**
 * Sent to each chat a restart interrupted. Names no app: the chat is usually working in another
 * project, so "CodexUI" would mislead it.
 */
export const RESTART_CONTINUE_TEXT = 'Continue where you left off. A restart interrupted this session; restart any background task that is still needed.'

export const CONTINUED_AFTER_LIMIT = 'Continued when the limit reset'
export const CONTINUED_AFTER_RESTART = 'Continued after a restart'

/** Earlier wordings, still in older chats. */
const EARLIER_LIMIT_TEXTS = [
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

/**
 * Claude Code's own words when a chat stops at a usage limit, "You've hit your 5-hour limit ·
 * resets 4:10pm (Asia/Singapore)", as one quiet line: "Stopped at the 5-hour limit · resets
 * 4:10 PM". Null for any other reply, and for a notice that says more, such as where to raise a
 * spend limit: that stays a reply, since it asks something of Jo.
 */
export function limitStopNote(text: string, options: LimitNoteOptions = {}): string | null {
  const said = text.trim().replace(/[’‘]/gu, "'").replace(/\s+/gu, ' ')
  if (said.length > 200) return null
  const oldest = /^Claude AI usage limit reached\|(\d{9,11})$/u.exec(said)
  if (oldest) {
    const resetMs = Number(oldest[1]) * 1000
    return `Stopped at the usage limit · resets ${formatWhen(resetMs, options.nowMs ?? Date.now(), { timeZone: options.timeZone })}`
  }
  const older = /^Claude usage limit reached\. Your limit will reset at (.+?)\.?$/u.exec(said)
  if (older) {
    const reset = resetPart([`resets ${older[1] ?? ''}`], options)
    return reset === null ? null : `Stopped at the usage limit${reset}`
  }
  const [head = '', ...parts] = said.split(SEPARATOR)
  const name = /^You've hit your ((?:[\w'-]+ ){0,3}?limit)$/u.exec(head)?.[1]
    ?? /^((?:[\w-]+ ){0,2}?)limit reached$/iu.exec(head)?.[1]?.concat('limit')
  if (!name) return null
  const reset = resetPart(parts, options)
  return reset === null ? null : `Stopped at the ${limitName(name)}${reset}`
}
