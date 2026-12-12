import type { CustomNotification } from './webPushTurnNotifier'

/**
 * The one summary quiet hours fold their held pushes into: a title and segments joined by " · ",
 * which fit the push body (webPushTurnNotifier cuts it at 180 characters) by naming fewer things,
 * never by losing a count.
 */

const MAX_BODY_LENGTH = 180
const MAX_NAME_LENGTH = 48
const SEPARATOR = ' · '

export const AWAY_SUMMARY_TAG = 'codexui-away-summary'

/** A push quiet hours held back, kept for the summary when they end. */
export type HeldPush = {
  /** Keeps each push once: "<threadId>:<turnId>", a board event's id, or an alert's tag. */
  id: string
  kind: 'finished' | 'failed' | 'board' | 'alert'
  /** The push's title: the chat's, the board event's, or the alert's. */
  title: string
  url: string
  atIso: string
  /** The chat it is about, so the summary can use the chat's current title. */
  threadId?: string
}

/** A count that may name what it counts: "2 chats finished: A, B". */
type Segment = { lead: string; names?: string[] }

function count(amount: number, one: string, many = `${one}s`): string {
  return `${amount.toString()} ${amount === 1 ? one : many}`
}

function shortName(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > MAX_NAME_LENGTH ? `${line.slice(0, MAX_NAME_LENGTH - 1).trimEnd()}…` : line
}

/** "lead: A, B and 3 more" with as many names as fit in `budget` characters; the lead alone if none do. */
function named(lead: string, names: string[], budget: number): string {
  const shown = names.map(shortName).filter(Boolean)
  for (let fits = shown.length; fits > 0; fits -= 1) {
    const more = shown.length - fits
    const text = `${lead}: ${shown.slice(0, fits).join(', ')}${more > 0 ? ` and ${more.toString()} more` : ''}`
    if (text.length <= budget) return text
  }
  return lead
}

/** The segments joined, the room the counts leave going to names, first segment first. */
function bodyOf(segments: Segment[]): string {
  let spare = MAX_BODY_LENGTH - SEPARATOR.length * (segments.length - 1) -
    segments.reduce((total, segment) => total + segment.lead.length, 0)
  return segments.map((segment) => {
    if (!segment.names?.length || spare <= 0) return segment.lead
    const text = named(segment.lead, segment.names, segment.lead.length + spare)
    spare -= text.length - segment.lead.length
    return text
  }).join(SEPARATOR)
}

/**
 * "While you were away · 3 chats finished: A, B, C · 1 chat failed: D · 2 board updates · Claude
 * sign-in expired" for everything quiet hours held back, or null when nothing was. A chat counts
 * once, by its newest outcome; `titles` gives chats their current names. One held push opens
 * where it would have; more open the inbox.
 */
export function composeAwaySummary(held: HeldPush[], titles: Record<string, string> = {}): CustomNotification | null {
  const newestFirst = [...held].sort((left, right) => (Date.parse(right.atIso) || 0) - (Date.parse(left.atIso) || 0))
  const byChat = new Map<string, HeldPush>()
  for (const push of newestFirst) {
    const key = push.threadId ? `chat:${push.threadId}` : push.id
    if (!byChat.has(key)) byChat.set(key, push)
  }
  const pushes = [...byChat.values()]
  if (pushes.length === 0) return null

  const nameOf = (push: HeldPush) => (push.threadId ? titles[push.threadId] : '') || push.title
  const ofKind = (kind: HeldPush['kind']) => pushes.filter((push) => push.kind === kind)
  const finished = ofKind('finished')
  const failed = ofKind('failed')
  const board = ofKind('board')
  const segments: Segment[] = []
  if (finished.length > 0) segments.push({ lead: `${count(finished.length, 'chat')} finished`, names: finished.map(nameOf) })
  if (failed.length > 0) segments.push({ lead: `${count(failed.length, 'chat')} failed`, names: failed.map(nameOf) })
  if (board.length > 0) segments.push({ lead: count(board.length, 'board update') })
  for (const alert of ofKind('alert')) segments.push({ lead: alert.title })

  return {
    title: 'While you were away',
    body: bodyOf(segments),
    url: pushes.length === 1 ? pushes[0].url : '/#/?activity=all',
    tag: AWAY_SUMMARY_TAG,
  }
}
