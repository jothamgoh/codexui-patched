import type { TodoItem } from '../api/chatTasks'
import { sortOpenTodos } from '../utils/inboxTasks'
import { zonedClock } from './notificationSchedule'
import type { CustomNotification } from './webPushTurnNotifier'

/**
 * What the scheduled pushes say: the morning brief, and the one summary that quiet hours fold
 * their held pushes into. Both are a title and segments joined by " · ", which fit the push body
 * (webPushTurnNotifier cuts it at 180 characters) by naming fewer things, never by losing a count.
 */

const MAX_BODY_LENGTH = 180
const MAX_NAME_LENGTH = 48
const SEPARATOR = ' · '

export const MORNING_BRIEF_TAG = 'codexui-morning-brief'
export const AWAY_SUMMARY_TAG = 'codexui-away-summary'

/** What the brief counts: open to-dos, and the inbox's Needs you and unread totals. */
export type BriefInputs = { todos: TodoItem[]; needsYou: number; unread: number }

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

/** A count that may name what it counts: "2 to-dos due today: A, B". */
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
 * "Good morning · 2 to-dos due today: Renew the JetKVM warranty, Check backups · 1 chat needs
 * you · 5 unread", keeping only the segments that apply; null when there is nothing to say.
 * Due dates are read as calendar days in `timeZone`; overdue to-dos lead their names.
 */
export function composeMorningBrief(input: BriefInputs & { now: number; timeZone: string }): CustomNotification | null {
  const today = zonedClock(input.now, input.timeZone).date
  const overdue: string[] = []
  const dueToday: string[] = []
  for (const todo of sortOpenTodos(input.todos.filter((item) => !item.completedAtIso))) {
    const dueAt = Date.parse(todo.dueAtIso ?? '')
    if (!Number.isFinite(dueAt)) continue
    const day = zonedClock(dueAt, input.timeZone).date
    if (day < today) overdue.push(todo.text)
    else if (day === today) dueToday.push(todo.text)
  }

  const segments: Segment[] = []
  const todoLead = [
    dueToday.length > 0 ? `${count(dueToday.length, 'to-do')} due today` : '',
    overdue.length > 0 ? (dueToday.length > 0 ? `${overdue.length.toString()} overdue` : `${count(overdue.length, 'to-do')} overdue`) : '',
  ].filter(Boolean).join(', ')
  if (todoLead) segments.push({ lead: todoLead, names: [...overdue, ...dueToday] })
  if (input.needsYou > 0) segments.push({ lead: `${count(input.needsYou, 'chat needs', 'chats need')} you` })
  if (input.unread > 0) segments.push({ lead: `${input.unread.toString()} unread` })
  if (segments.length === 0) return null

  return {
    title: 'Good morning',
    body: bodyOf(segments),
    // The inbox, on its To do group when to-dos lead the brief.
    url: todoLead ? '/#/?activity=todos' : '/#/?activity=all',
    tag: MORNING_BRIEF_TAG,
  }
}

/** The held pushes the morning brief stands for: its unread count covers chats and board updates. */
export function isCoveredByBrief(push: HeldPush): boolean {
  return push.kind !== 'alert'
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
