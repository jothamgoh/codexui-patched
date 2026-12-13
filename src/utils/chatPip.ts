import { isClaudeThreadId } from './chatProvider'
import type { InboxPriority } from '../types/inbox'
import type { RequestAttentionItem } from './notificationActivity'

/**
 * Claude Duet's floating card, shown only while a chat waits on Jo: for an approval, an answer or
 * a decision on its inbox card, whichever chat it is. While Jo is on the home screen or in another
 * chat, the newest request or card has it, and the open chat never does. A decision's floating
 * card opens the inbox card, not the chat, and names the chat that posted it, since it may float
 * over another chat. A low-priority card waits on Tasks without floating, as it alerts nowhere
 * else. A chat at work, or one that just finished, gets none.
 *
 * ✕ quiets the card until there is news: the chat it showed, and any queued behind it, stay hidden
 * until what they ask changes. useChatPip feeds this the inbox's live state; ChatPip.vue draws it.
 */

export type ChatPipInput = {
  /** Every chat waiting on Jo's approval or answer, as the inbox's Needs you lists them. */
  waiting: readonly Pick<RequestAttentionItem, 'threadId' | 'requestId' | 'label' | 'title' | 'receivedAtIso'>[]
  /** Open decision cards in the inbox: chats waiting on Jo's choice, with the chat that posted each. */
  decisions?: readonly { id: string; threadId: string; title: string; createdAtIso: string; priority?: InboxPriority; threadTitle?: string }[]
}

export type ChatPip = {
  threadId: string
  /** Changes whenever the chat's ask does: a dismissal holds while the key stays the same. */
  key: string
  title: string
  /**
   * "Claude needs you" or "Codex needs you" for a chat's request, whose title names the chat; for a
   * decision card, the chat that posted it ("Everything"), since the card's title is its question.
   */
  lead: string
  /** What Jo is to do: "Give your OK" or "Answer a question". */
  detail: string
  /** The inbox card a waiting decision stands for, opened instead of the chat; '' otherwise. */
  cardId: string
}

function timestamp(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Every chat waiting on Jo, newest request or card first, each once. The open chat is included. */
export function chatPipCandidates(input: ChatPipInput): ChatPip[] {
  const needsYou = (threadId: string) => `${isClaudeThreadId(threadId) ? 'Claude' : 'Codex'} needs you`
  const waiting = [
    ...input.waiting.map((item) => {
      const pip: ChatPip = {
        threadId: item.threadId,
        key: `needs:${item.requestId.toString()}`,
        title: item.title,
        lead: needsYou(item.threadId),
        detail: item.label === 'Approval needed' ? 'Give your OK' : 'Answer a question',
        cardId: '',
      }
      return { pip, at: item.receivedAtIso }
    }),
    ...(input.decisions ?? []).filter((card) => card.priority !== 'low').map((card) => {
      const pip: ChatPip = {
        threadId: card.threadId,
        key: `card:${card.id}`,
        title: card.title,
        lead: card.threadTitle?.trim() || needsYou(card.threadId),
        detail: 'Answer a question',
        cardId: card.id,
      }
      return { pip, at: card.createdAtIso }
    }),
  ]
    .sort((left, right) => timestamp(right.at) - timestamp(left.at))
    .map(({ pip }) => pip)

  const seen = new Set<string>()
  return waiting.filter((pip) => {
    if (!pip.threadId || seen.has(pip.threadId)) return false
    seen.add(pip.threadId)
    return true
  })
}

/** The card to show: the newest ask that is not the open chat's and not dismissed as it stands. */
export function pickChatPip(
  candidates: readonly ChatPip[],
  options: { activeThreadId: string; dismissed: Readonly<Record<string, string>> },
): ChatPip | null {
  return candidates.find((pip) => pip.threadId !== options.activeThreadId && options.dismissed[pip.threadId] !== pip.key) ?? null
}

/**
 * ✕ on the card: every chat that could have it now (all but the open one) is hidden with its
 * current ask, so the next card is news rather than the one queued behind.
 */
export function dismissChatPips(
  dismissed: Readonly<Record<string, string>>,
  candidates: readonly ChatPip[],
  activeThreadId: string,
): Record<string, string> {
  const next = { ...dismissed }
  for (const pip of candidates) if (pip.threadId !== activeThreadId) next[pip.threadId] = pip.key
  return next
}

/** The dismissals still in force: a chat's ✕ holds only while the chat still asks what it hid. */
export function keepDismissals(
  dismissed: Readonly<Record<string, string>>,
  candidates: readonly ChatPip[],
): Record<string, string> {
  const keys = new Map(candidates.map((pip) => [pip.threadId, pip.key]))
  return Object.fromEntries(Object.entries(dismissed).filter(([threadId, key]) => keys.get(threadId) === key))
}

/** Space kept between the card and the composer, and the card's margin from the chat area's right edge. */
export const PIP_COMPOSER_GAP = 12
export const PIP_EDGE = 20
/** The card stays under the header's height. */
export const PIP_MIN_TOP = 72

export type PipPlacementInput = {
  phone: boolean
  viewportWidth: number
  viewportHeight: number
  /** The chat area's right edge: the content beside the sidebar, less any side panel; null when unknown. */
  chatRight: number | null
  /** The top of the composer (with anything stacked on it); null when there is none. */
  composerTop: number | null
  /** Where the card was last drawn: its top (phones place it under the header) and height. */
  cardTop: number
  cardHeight: number
}

/** Desktop: offsets from the window's right and bottom edges. Phones: placed by CSS, so none. */
export type PipPlacement = { visible: boolean; right: number | null; bottom: number | null }

/**
 * Where the card goes. Phones: top-right under the header, hidden rather than reach the
 * composer (a short window, or a raised keyboard). Desktop: bottom-right of the chat area,
 * just above the composer, hidden when the window is too short to fit it under the header.
 */
export function pipPlacement(input: PipPlacementInput): PipPlacement {
  if (input.phone) {
    const clear = input.composerTop === null || input.cardTop + input.cardHeight + PIP_COMPOSER_GAP <= input.composerTop
    return { visible: clear, right: null, bottom: null }
  }
  const right = input.chatRight === null ? PIP_EDGE : Math.max(PIP_EDGE, input.viewportWidth - input.chatRight + PIP_EDGE)
  if (input.composerTop === null) return { visible: true, right, bottom: null }
  const bottom = Math.max(PIP_EDGE, input.viewportHeight - input.composerTop + PIP_COMPOSER_GAP)
  return { visible: input.viewportHeight - bottom - input.cardHeight >= PIP_MIN_TOP, right, bottom }
}
