import type { InboxItem } from '../types/inbox'
import { inboxCardLink, INBOX_NEED_LABELS } from '../utils/inbox'
import type { CustomNotification } from './webPushTurnNotifier.js'

/** Published by the inbox service with `{ item }` for a new card that should reach the user's devices. */
export const INBOX_ALERT_METHOD = 'codexui/inbox/alert'

/** FYIs and low-priority cards wait in the inbox without a push. */
export function shouldAlertInboxItem(item: Pick<InboxItem, 'kind' | 'priority'>): boolean {
  return item.kind !== 'fyi' && item.priority !== 'low'
}

/** "Needs your answer · <chat>", with the card's title as the body; it opens the card in Tasks. */
export function inboxCardPush(item: InboxItem): CustomNotification {
  const chat = item.threadTitle.trim()
  return {
    title: chat ? `${INBOX_NEED_LABELS[item.kind]} · ${chat}` : INBOX_NEED_LABELS[item.kind],
    body: item.title,
    url: inboxCardLink(item.id),
    tag: `inbox:${item.id}`,
  }
}
