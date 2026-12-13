import { computed, readonly, ref, shallowRef } from 'vue'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import {
  answerInboxItem,
  getInbox,
  INBOX_UPDATED_METHOD,
  isInboxSnapshot,
  retryInboxDelivery,
  snoozeInboxItem,
} from '../api/inbox'
import type { InboxAnswer, InboxItem, InboxSnapshot } from '../types/inbox'
import { createDeferredSender, INLINE_ANSWER_UNDO_MS, type DeferredSend } from '../utils/inboxCards'
import { cardBackKey } from '../utils/tasksView'
import { useTaskSeen } from './useTaskSeen'

/**
 * The cards chats post to Jo's inbox, one copy for the page: the server's snapshot kept live by
 * `codexui/inbox/updated`, which cards he has opened here, the card whose sheet is open, and the
 * answer tapped in the list that waits five seconds for an Undo before it is sent.
 */

const OPENED_KEY = 'codexui.inbox.openedCards.v1'
/** Opened ids remembered; the oldest are forgotten first. */
const MAX_OPENED = 400

type InlineAnswer = { answer: InboxAnswer; title: string; message: string }

const snapshot = shallowRef<InboxSnapshot | null>(null)
const loaded = ref(false)
const openedIds = ref<string[]>(readOpenedIds())
const sheetCardId = ref('')
/** Answers on their way to the server. */
const sendingIds = ref<string[]>([])
const waitingAnswer = shallowRef<DeferredSend<InlineAnswer> | null>(null)
/** Why the last answer tapped in the list did not go through. */
const inlineError = ref('')
let started = false

function readOpenedIds(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const value = JSON.parse(window.localStorage.getItem(OPENED_KEY) ?? '[]') as unknown
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function saveOpenedIds(ids: string[]): void {
  openedIds.value = ids.slice(-MAX_OPENED)
  try {
    window.localStorage.setItem(OPENED_KEY, JSON.stringify(openedIds.value))
  } catch {
    // Private browsing: the dots come back after a reload, nothing worse.
  }
}

function markOpened(ids: string[]): void {
  const known = new Set(openedIds.value)
  const fresh = ids.filter((id) => id && !known.has(id))
  if (fresh.length > 0) saveOpenedIds([...openedIds.value, ...fresh])
}

/** A newer snapshot replaces the one shown; an older one, arriving late, is ignored. */
function apply(next: InboxSnapshot): void {
  const current = snapshot.value
  if (current && next.version < current.version) return
  snapshot.value = next
}

async function refresh(): Promise<void> {
  try {
    apply(await getInbox())
  } catch {
    // A server without the inbox, or a blip: the cards stay as they were.
  } finally {
    loaded.value = true
  }
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  subscribeCodexInPageNotifications((notification) => {
    if (notification.method !== INBOX_UPDATED_METHOD) return
    const params = notification.params as { snapshot?: unknown } | null
    const next = isInboxSnapshot(params?.snapshot) ? params.snapshot : isInboxSnapshot(params) ? params : null
    if (next) apply(next)
  })
  // An answer still waiting when the page goes away is sent rather than lost.
  const sendNow = () => deferred.flush()
  window.addEventListener('pagehide', sendNow)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendNow()
  })
  void refresh()
}

async function send(id: string, run: () => Promise<InboxSnapshot>): Promise<void> {
  sendingIds.value = [...sendingIds.value, id]
  try {
    apply(await run())
  } finally {
    sendingIds.value = sendingIds.value.filter((entry) => entry !== id)
  }
}

const deferred = createDeferredSender<InlineAnswer>({
  delayMs: INLINE_ANSWER_UNDO_MS,
  onChange: (pending) => { waitingAnswer.value = pending },
  send: ({ key, value }) => {
    void send(key, () => answerInboxItem(key, value.answer)).catch((error: unknown) => {
      inlineError.value = `Couldn't send your answer to “${value.title}”: ${error instanceof Error ? error.message : 'try again.'}`
    })
  },
})

/** Answers a card now. Errors carry the server's words, such as "Say what should change first." */
function answer(id: string, value: InboxAnswer): Promise<void> {
  deferred.cancel(id)
  markOpened([id])
  return send(id, () => answerInboxItem(id, value))
}

function snooze(id: string, untilIso: string): Promise<void> {
  return send(id, () => snoozeInboxItem(id, untilIso))
}

function retry(id: string): Promise<void> {
  return send(id, () => retryInboxDelivery(id))
}

/** Chooses a decision's option from its row: it is sent after INLINE_ANSWER_UNDO_MS unless undone. */
function chooseLater(item: Pick<InboxItem, 'id' | 'title'>, option: string): void {
  inlineError.value = ''
  markOpened([item.id])
  deferred.schedule(item.id, { answer: { verdict: 'choose', choice: option }, title: item.title, message: `Chose “${option}”` })
}

export function useInboxCards() {
  start()
  return {
    snapshot: computed(() => snapshot.value),
    items: computed<InboxItem[]>(() => snapshot.value?.items ?? []),
    /** The first load has settled, so a card not in the snapshot really is not there. */
    loaded: computed(() => loaded.value),
    refresh,
    itemById: (id: string): InboxItem | undefined => snapshot.value?.items.find((item) => item.id === id),
    openedIds: computed(() => new Set(openedIds.value)),
    markOpened,
    /** Cards leaving the list: an answer waiting out its Undo, or on its way to the server. */
    answeringIds: computed(() => new Set([...sendingIds.value, ...(waitingAnswer.value ? [waitingAnswer.value.key] : [])])),
    answer,
    snooze,
    retry,
    chooseLater,
    /** The answer tapped in the list that Undo can still take back. */
    waitingAnswer: computed(() => waitingAnswer.value ? { id: waitingAnswer.value.id, cardId: waitingAnswer.value.key, message: waitingAnswer.value.value.message } : null),
    undoWaitingAnswer: (id: number): boolean => deferred.undo(id),
    sendWaitingAnswer: (): void => deferred.flush(),
    inlineError: readonly(inlineError),
    clearInlineError: (): void => { inlineError.value = '' },
    /** The card whose sheet is open, by id; '' when none is. */
    sheetCardId: readonly(sheetCardId),
    openCard(id: string): void {
      sheetCardId.value = id.trim()
      if (!sheetCardId.value) return
      markOpened([sheetCardId.value])
      // Back from Not yet, its dot goes once it is opened again.
      const card = snapshot.value?.items.find((item) => item.id === sheetCardId.value)
      const back = card?.status === 'open' ? cardBackKey(card, Date.now()) : null
      if (back) useTaskSeen().markSeen([back])
    },
    closeCard(): void {
      sheetCardId.value = ''
    },
  }
}
