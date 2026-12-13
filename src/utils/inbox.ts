import type { InboxItem, InboxKind, InboxPriority, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'

const PRIORITY_RANK: Record<InboxPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 }
const KIND_RANK: Record<InboxKind, number> = { decision: 0, review: 1, fyi: 2 }

/** An open card that is not snoozed past `nowMs`. */
export function isInboxItemWaiting(item: InboxItem, nowMs: number): item is OpenInboxItem {
  if (item.status !== 'open') return false
  const until = Date.parse(item.snoozedUntilIso)
  return !Number.isFinite(until) || until <= nowMs
}

/** Most pressing first: priority, then decisions, reviews and FYIs, then the card that has waited longest. */
export function compareInboxItems(left: InboxItem, right: InboxItem): number {
  return PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority]
    || KIND_RANK[left.kind] - KIND_RANK[right.kind]
    || left.createdAtIso.localeCompare(right.createdAtIso)
}

/** The queue to clear, in order. */
export function waitingInboxItems(items: readonly InboxItem[], nowMs: number): OpenInboxItem[] {
  return items.filter((item) => isInboxItemWaiting(item, nowMs)).sort(compareInboxItems)
}

/** Snoozed cards, the one returning soonest first. */
export function snoozedInboxItems(items: readonly InboxItem[], nowMs: number): OpenInboxItem[] {
  return items
    .filter((item): item is OpenInboxItem => item.status === 'open' && !isInboxItemWaiting(item, nowMs))
    .sort((left, right) => left.snoozedUntilIso.localeCompare(right.snoozedUntilIso))
}

/** Snooze choices in the browser's local time. "This evening" is offered until 4:30 PM. */
export function inboxSnoozeChoices(now: Date): Array<{ label: string; untilIso: string }> {
  const evening = new Date(now)
  evening.setHours(18, 0, 0, 0)
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)
  return [
    { label: 'In 1 hour', untilIso: new Date(now.getTime() + 60 * 60_000).toISOString() },
    ...(evening.getTime() - now.getTime() >= 90 * 60_000 ? [{ label: 'This evening', untilIso: evening.toISOString() }] : []),
    { label: 'Tomorrow morning', untilIso: tomorrow.toISOString() },
  ]
}

/**
 * Not yet's choices, as Duet's task ⋯ offers them, in the browser's local time: In 1 hour, This
 * evening (6:00 PM, offered until 4:30 PM), Tomorrow morning (9:00 AM), This weekend (Saturday 9:00
 * AM, on a weekday) and Next week (Monday 9:00 AM). "Pick a date" (notYetFromDate) comes last.
 */
export function notYetChoices(now: Date): Array<{ label: string; untilIso: string }> {
  const at9 = (daysAhead: number) => {
    const day = new Date(now)
    day.setDate(day.getDate() + daysAhead)
    day.setHours(9, 0, 0, 0)
    return day.toISOString()
  }
  const weekday = now.getDay()
  const toSaturday = 6 - weekday
  const toMonday = ((8 - weekday) % 7) || 7
  return [
    ...inboxSnoozeChoices(now),
    ...(weekday >= 1 && weekday <= 5 ? [{ label: 'This weekend', untilIso: at9(toSaturday) }] : []),
    { label: 'Next week', untilIso: at9(toMonday) },
  ]
}

/** A date picked for Not yet (`<input type="date">`, "2026-12-21") as 9:00 AM that day; null when it is no date. */
export function notYetFromDate(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value.trim())
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  const date = new Date(year, month, day, 9, 0, 0, 0)
  return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day ? date.toISOString() : null
}

/**
 * The link a card's push notification opens: the Tasks tab with that card's sheet open. Pushes
 * sent before cards moved to Tasks say `/#/?activity=all&card=<id>`; the app still opens those
 * on the card (see landingRoute).
 */
export function inboxCardLink(id: string): string {
  return `/#/tasks?card=${encodeURIComponent(id)}`
}

/** What each card is, as the answer message and an answered card's sheet name it. */
export const INBOX_KIND_NOUNS: Record<InboxKind, string> = { decision: 'question', review: 'review', fyi: 'note' }

/**
 * What an open card needs from Jo, as its row, its sheet and its push say it: Duet's words, not the
 * card's kind, the same as its state's on Tasks (taskStates.ts cardState; tests/taskStates.test.mjs
 * checks they agree). Written out, as this file imports nothing at run time.
 */
export const INBOX_NEED_LABELS: Record<InboxKind, string> = { decision: 'Needs input', review: 'Ready for review', fyi: 'No reply needed' }

/**
 * The message that brings the user's answer back to the chat that posted the card. The server
 * sends it; the chat shows it as an inbox answer instead of plain text (see parseChatMail).
 */
export function inboxReplyText(item: ResolvedInboxItem): string {
  const { verdict, choice, comment } = item.resolution
  const card = `your ${INBOX_KIND_NOUNS[item.kind]} “${item.title}” (card ${item.id})`
  const head = (() => {
    switch (verdict) {
      case 'approve': return `Approved ${card}.`
      case 'changes': return `Changes requested on ${card}:`
      case 'reject': return item.kind === 'decision' ? `None of the options in ${card}.` : `Rejected ${card}.`
      case 'choose': return choice ? `Answered ${card}: ${choice}` : `Answered ${card}:`
      case 'ack': return `Read ${card}.`
    }
  })()
  return comment ? `[Inbox] ${head}\n${comment}` : `[Inbox] ${head}`
}

export type InboxReply = {
  /** The first line without the `[Inbox] ` prefix, such as `Approved your review “…” (card ibx_…).` */
  headline: string
  /** The card the answer is for; '' when the line names none. */
  cardId: string
  /** What the user wrote, from the second line on; '' when they wrote nothing. */
  comment: string
}

/** Reads one answer inboxReplyText wrote, a part starting with `[Inbox] ` (see parseChatMail). */
export function parseInboxReply(part: string): InboxReply {
  const [first = '', ...rest] = part.replace(/^\[Inbox\] /u, '').split('\n')
  return {
    headline: first.trim(),
    cardId: /\(card (ibx_[a-z0-9]+)\)/u.exec(first)?.[1] ?? '',
    comment: rest.join('\n').trim(),
  }
}
