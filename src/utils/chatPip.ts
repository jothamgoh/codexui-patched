import { isClaudeThreadId } from './chatProvider'
import type { InboxState, RequestAttentionItem } from './notificationActivity'

/**
 * Claude Duet's floating mini-window for a running chat. While Jo is on the home screen or in
 * another chat, one card follows the most urgent of these, and the open chat never gets it:
 *
 * 1. A chat waiting on Jo for an approval, an answer or a decision on its inbox card, whichever
 *    chat it is, as the "needs you" pill before it showed: the chats he followed first, then the
 *    newest request or card. A card's floating card opens the inbox card, not the chat.
 * 2. A followed chat that just finished: "Ready for review" (or "Failed") for PIP_FINISHED_MS,
 *    then the card fades.
 * 3. A followed chat at work: the one he opened last.
 *
 * Followed chats are the ones Jo started or opened in this session. ✕ quiets the card until there
 * is news: the chat it showed, and any queued behind it, stay hidden until their state changes.
 * useChatPip feeds this the inbox's live state; ChatPip.vue draws it.
 */

/** How long a finished chat's card says so before it fades. */
export const PIP_FINISHED_MS = 5000

/** Followed chats remembered, most recently opened last. */
export const MAX_FOLLOWED_CHATS = 30

/** The card's state, drawn with the inbox's glyph and colour for it. */
export type ChatPipState = Extract<InboxState, 'needs_ok' | 'needs_answer' | 'working' | 'ready' | 'failed'>

/** A followed chat that stopped lately, as it was named then. */
export type PipFinish = { atMs: number; failed: boolean; title: string }

export type ChatPipInput = {
  /** The chats Jo started or opened in this session, most recently opened last. */
  followed: readonly string[]
  /** Every chat waiting on Jo, as the inbox's Needs you lists them. */
  waiting: readonly Pick<RequestAttentionItem, 'threadId' | 'requestId' | 'label' | 'title' | 'receivedAtIso'>[]
  /** Open decision cards in the inbox: chats waiting on Jo's choice. */
  decisions?: readonly { id: string; threadId: string; title: string; createdAtIso: string }[]
  /** The chats at work (none of them waiting), as the inbox's Working lists them. */
  running: readonly { threadId: string; title: string }[]
  finished: Readonly<Record<string, PipFinish>>
  /** What each running chat is doing now: "Reading App.vue". */
  steps?: Readonly<Record<string, string>>
  /** Each running chat's plan step, when its plan is known: "Step 2 of 5 · Run the tests". */
  plans?: Readonly<Record<string, string>>
}

export type ChatPip = {
  threadId: string
  state: ChatPipState
  /** Changes whenever the chat's state does: a dismissal holds while the key stays the same. */
  key: string
  title: string
  /** The coloured words: "Claude needs you", "Working", "Ready for review" or "Failed". */
  lead: string
  /** "Approve a request" or "Answer a question", or the step a working chat is on. */
  detail: string
  /** A working chat's plan step; '' when no plan is known. */
  plan: string
  /** The inbox card a waiting decision stands for, opened instead of the chat; '' otherwise. */
  cardId: string
}

function timestamp(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Every chat that may have the card, most urgent first, each once. The open chat is included. */
export function chatPipCandidates(input: ChatPipInput): ChatPip[] {
  const followedAt = new Map(input.followed.map((threadId, index) => [threadId, index]))
  const followedRank = (threadId: string) => followedAt.get(threadId) ?? -1

  const needsYou = (threadId: string) => `${isClaudeThreadId(threadId) ? 'Claude' : 'Codex'} needs you`
  const waiting = [
    ...input.waiting.map((item) => {
      const approval = item.label === 'Approval needed'
      const pip: ChatPip = {
        threadId: item.threadId,
        state: approval ? 'needs_ok' : 'needs_answer',
        key: `needs:${item.requestId.toString()}`,
        title: item.title,
        lead: needsYou(item.threadId),
        detail: approval ? 'Approve a request' : 'Answer a question',
        plan: '',
        cardId: '',
      }
      return { pip, at: item.receivedAtIso }
    }),
    ...(input.decisions ?? []).map((card) => {
      const pip: ChatPip = {
        threadId: card.threadId,
        state: 'needs_answer',
        key: `card:${card.id}`,
        title: card.title,
        lead: needsYou(card.threadId),
        detail: 'Make a decision',
        plan: '',
        cardId: card.id,
      }
      return { pip, at: card.createdAtIso }
    }),
  ]
    .sort((left, right) => Number(followedAt.has(right.pip.threadId)) - Number(followedAt.has(left.pip.threadId))
      || timestamp(right.at) - timestamp(left.at))
    .map(({ pip }) => pip)

  const finished = Object.entries(input.finished)
    .filter(([threadId]) => followedAt.has(threadId))
    .sort(([, left], [, right]) => right.atMs - left.atMs)
    .map(([threadId, finish]): ChatPip => ({
      threadId,
      state: finish.failed ? 'failed' : 'ready',
      key: `${finish.failed ? 'failed' : 'ready'}:${finish.atMs.toString()}`,
      title: finish.title,
      lead: finish.failed ? 'Failed' : 'Ready for review',
      detail: '',
      plan: '',
      cardId: '',
    }))

  const running = input.running
    .filter((item) => followedAt.has(item.threadId))
    .sort((left, right) => followedRank(right.threadId) - followedRank(left.threadId))
    .map((item): ChatPip => ({
      threadId: item.threadId,
      state: 'working',
      key: 'working',
      title: item.title,
      lead: 'Working',
      detail: input.steps?.[item.threadId] ?? '',
      plan: input.plans?.[item.threadId] ?? '',
      cardId: '',
    }))

  const seen = new Set<string>()
  return [...waiting, ...finished, ...running].filter((pip) => {
    if (!pip.threadId || seen.has(pip.threadId)) return false
    seen.add(pip.threadId)
    return true
  })
}

/** The card to show: the most urgent candidate that is not the open chat and not dismissed as it stands. */
export function pickChatPip(
  candidates: readonly ChatPip[],
  options: { activeThreadId: string; dismissed: Readonly<Record<string, string>> },
): ChatPip | null {
  return candidates.find((pip) => pip.threadId !== options.activeThreadId && options.dismissed[pip.threadId] !== pip.key) ?? null
}

/**
 * ✕ on the card: every chat that could have it now (all but the open one) is hidden in its
 * current state, so the next card is news rather than the one queued behind.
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

/** The dismissals still in force: a chat's ✕ holds only while the chat is in the state it hid. */
export function keepDismissals(
  dismissed: Readonly<Record<string, string>>,
  candidates: readonly ChatPip[],
): Record<string, string> {
  const keys = new Map(candidates.map((pip) => [pip.threadId, pip.key]))
  return Object.fromEntries(Object.entries(dismissed).filter(([threadId, key]) => keys.get(threadId) === key))
}

/** The followed chats live now (waiting on Jo or at work), each with its title. */
export function liveFollowedChats(input: Pick<ChatPipInput, 'followed' | 'waiting' | 'running'>): Record<string, string> {
  const followed = new Set(input.followed)
  const live = new Map<string, string>()
  for (const item of [...input.waiting, ...input.running]) {
    if (followed.has(item.threadId) && !live.has(item.threadId)) live.set(item.threadId, item.title)
  }
  return Object.fromEntries(live)
}

/**
 * The finishes to show once the followed chats live went from `before` to `after`. A chat live
 * before and not now has finished, unless it is the open chat (Jo watched it end) or has left the
 * chat list. A finish ends when the chat is live again, is opened, or is PIP_FINISHED_MS old.
 */
export function trackFinishes(input: {
  before: Readonly<Record<string, string>>
  after: Readonly<Record<string, string>>
  finished: Readonly<Record<string, PipFinish>>
  activeThreadId: string
  listedThreadIds: ReadonlySet<string>
  /** Chats whose last reply failed. */
  failedThreadIds: ReadonlySet<string>
  now: number
}): Record<string, PipFinish> {
  const liveNow = new Set(Object.keys(input.after))
  const next: Record<string, PipFinish> = {}
  for (const [threadId, finish] of Object.entries(input.finished)) {
    if (liveNow.has(threadId) || threadId === input.activeThreadId) continue
    if (input.now - finish.atMs >= PIP_FINISHED_MS) continue
    next[threadId] = finish
  }
  for (const [threadId, title] of Object.entries(input.before)) {
    if (liveNow.has(threadId) || threadId === input.activeThreadId) continue
    if (!input.listedThreadIds.has(threadId)) continue
    next[threadId] = { atMs: input.now, failed: input.failedThreadIds.has(threadId), title }
  }
  return next
}

/** The followed chats once `threadId` is opened: it moves to the end, and the oldest drop off. */
export function followChat(followed: readonly string[], threadId: string): string[] {
  if (!threadId) return [...followed]
  return [...followed.filter((id) => id !== threadId), threadId].slice(-MAX_FOLLOWED_CHATS)
}

/** Reads the followed chats kept for this session, ignoring anything malformed. */
export function readFollowedChats(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(-MAX_FOLLOWED_CHATS)
  } catch {
    return []
  }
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
