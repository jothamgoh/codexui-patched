import type { InboxItem, InboxKind, InboxPriority, OpenInboxItem, ResolvedInboxItem } from '../types/inbox'

const PRIORITY_RANK: Record<InboxPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 }
const KIND_RANK: Record<InboxKind, number> = { decision: 0, review: 1, idea: 2, fyi: 3 }

/** An open card that is not snoozed past `nowMs`. */
export function isInboxItemWaiting(item: InboxItem, nowMs: number): item is OpenInboxItem {
  if (item.status !== 'open') return false
  const until = Date.parse(item.snoozedUntilIso)
  return !Number.isFinite(until) || until <= nowMs
}

/** Most pressing first: priority, then decisions, reviews, ideas and FYIs, then the card that has waited longest. */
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

/** The link a card's push notification opens: the inbox with that card's sheet open. */
export function inboxCardLink(id: string): string {
  return `/#/?activity=all&card=${encodeURIComponent(id)}`
}

const KIND_NOUN: Record<InboxKind, string> = { decision: 'question', review: 'review', idea: 'idea', fyi: 'note' }

/**
 * The message that brings the user's answer back to the chat that posted the card. The server
 * sends it; the chat shows it as an inbox answer instead of plain text (see parseInboxReply).
 */
export function inboxReplyText(item: ResolvedInboxItem): string {
  const { verdict, choice, comment } = item.resolution
  const card = `your ${KIND_NOUN[item.kind]} “${item.title}” (card ${item.id})`
  const head = (() => {
    switch (verdict) {
      case 'approve': return item.kind === 'idea' ? `Approved ${card}. Go ahead.` : `Approved ${card}.`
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

/**
 * Reads a message inboxReplyText wrote. Several answers for one chat arrive as one message, joined
 * by a blank line, so this returns every answer in it. Returns [] for any other message.
 */
export function parseInboxReplies(text: string): InboxReply[] {
  if (!text.startsWith('[Inbox] ')) return []
  return text.split(/\n\n(?=\[Inbox\] )/u).map((part) => {
    const [first = '', ...rest] = part.slice('[Inbox] '.length).split('\n')
    return {
      headline: first.trim(),
      cardId: /\(card (ibx_[a-z0-9]+)\)/u.exec(first)?.[1] ?? '',
      comment: rest.join('\n').trim(),
    }
  })
}
