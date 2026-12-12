import type { InboxItem, InboxKind } from '../types/inbox'
import { inboxCardLink } from '../utils/inbox'
import type { CustomNotification } from './webPushTurnNotifier.js'

/** Published by the inbox service with `{ item }` for a new card that should reach the user's devices. */
export const INBOX_ALERT_METHOD = 'codexui/inbox/alert'

const HEADLINE: Record<InboxKind, string> = {
  decision: 'Decision needed',
  review: 'Ready for review',
  fyi: 'FYI',
}

/** FYIs and low-priority cards wait in the inbox without a push. */
export function shouldAlertInboxItem(item: Pick<InboxItem, 'kind' | 'priority'>): boolean {
  return item.kind !== 'fyi' && item.priority !== 'low'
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
