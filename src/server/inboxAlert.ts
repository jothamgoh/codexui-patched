import type { InboxItem, InboxKind } from '../types/inbox'
import { inboxCardLink } from '../utils/inbox'
import type { CustomNotification } from './webPushTurnNotifier.js'

/** Published by the inbox service with `{ item }` for a new card that should reach the user's devices. */
export const INBOX_ALERT_METHOD = 'codexui/inbox/alert'

type AlertingCard = Pick<InboxItem, 'kind' | 'priority'>

const HEADLINE: Record<InboxKind, string> = {
  decision: 'Decision needed',
  review: 'Ready for review',
  idea: 'New idea',
  fyi: 'FYI',
}

/** FYIs and low-priority cards wait in the inbox without a push. */
export function shouldAlertInboxItem(item: AlertingCard): boolean {
  return item.kind !== 'fyi' && item.priority !== 'low'
}

/**
 * Decisions and reviews ask for an answer, so like questions and approvals they alert during quiet
 * hours. An idea waits for the summary when quiet hours end.
 */
export function inboxCardWaitsOutQuietHours(item: AlertingCard): boolean {
  return item.kind !== 'decision' && item.kind !== 'review'
}

/** "Decision needed · <chat>", with the card's title as the body; it opens the card in the inbox. */
export function inboxCardPush(item: InboxItem): CustomNotification {
  const chat = item.threadTitle.trim()
  return {
    title: chat ? `${HEADLINE[item.kind]} · ${chat}` : HEADLINE[item.kind],
    body: item.title,
    url: inboxCardLink(item.id),
    tag: `inbox:${item.id}`,
  }
}

/** How the quiet-hours summary names a held card: "New idea: <card title>". */
export function inboxCardSummaryLine(item: InboxItem): string {
  return `${HEADLINE[item.kind]}: ${item.title}`
}
