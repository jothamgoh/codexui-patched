/**
 * The inbox: one queue of cards that agents post for the user to decide or
 * review, cleared in batches. Each card links back to the chat that posted it,
 * and the user's answer goes back to that chat as a message. A card stays open
 * until someone closes it on purpose: the user, by answering it, or the chat
 * that posted it, which says why.
 */
import type { MailDelivery } from './mailbox'

/** Proposed new work is not a card: chats add it to the user's Tasks list as an idea with `todo_update`. */
export const INBOX_KINDS = ['decision', 'review', 'fyi'] as const
export type InboxKind = (typeof INBOX_KINDS)[number]

export const INBOX_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const
export type InboxPriority = (typeof INBOX_PRIORITIES)[number]

export const INBOX_VERDICTS = ['approve', 'changes', 'reject', 'choose', 'ack'] as const
export type InboxVerdict = (typeof INBOX_VERDICTS)[number]

/** The answers each kind of card offers. */
export const INBOX_VERDICTS_BY_KIND: Readonly<Record<InboxKind, readonly InboxVerdict[]>> = {
  decision: ['choose', 'reject'],
  review: ['approve', 'changes', 'reject'],
  fyi: ['ack'],
}

/** Proof attached to a card: a file on the CodexUI computer, or a web link. */
export type InboxEvidence =
  | { label: string; path: string }
  | { label: string; url: string }

export type InboxResolution = {
  verdict: InboxVerdict
  /** The option picked for a decision; '' for every other answer. */
  choice: string
  comment: string
  resolvedAtIso: string
}

/** Getting the answer back to the chat that posted the card; nothing to send for an acknowledged FYI. */
export type InboxDelivery = { state: 'none' } | MailDelivery

export type InboxItemFields = {
  id: string
  kind: InboxKind
  priority: InboxPriority
  title: string
  /** Markdown, written so the user can decide from the card alone. */
  summary: string
  recommendation: string
  /** A decision's choices; empty for other kinds. */
  options: string[]
  evidence: InboxEvidence[]
  /** The chat that posted the card and receives the answer. */
  threadId: string
  threadTitle: string
  cwd: string
  createdAtIso: string
  updatedAtIso: string
}

export type InboxItem = InboxItemFields & (
  /** `snoozedUntilIso` is '' unless the user snoozed the card. */
  | { status: 'open'; snoozedUntilIso: string }
  | { status: 'resolved'; resolution: InboxResolution; delivery: InboxDelivery }
  /** The posting chat replaced the card with a newer one. */
  | { status: 'withdrawn'; withdrawnAtIso: string; replacedById: string }
  /**
   * The posting chat closed the card without an answer, and said why in a few words, as the user
   * reads them: "You answered in chat", "No longer needed: the trip is cancelled".
   */
  | { status: 'closed'; closedAtIso: string; reason: string }
)

export type OpenInboxItem = Extract<InboxItem, { status: 'open' }>
export type ResolvedInboxItem = Extract<InboxItem, { status: 'resolved' }>
export type ClosedInboxItem = Extract<InboxItem, { status: 'closed' }>

export type InboxSnapshot = {
  schemaVersion: 1
  version: number
  updatedAtIso: string
  items: InboxItem[]
}

export type InboxAnswer = {
  verdict: InboxVerdict
  /** Required for a decision that lists options and is answered with `choose`. */
  choice?: string
  comment?: string
}
