import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { subscribeInPageRpcNotifications, type RpcNotification } from '../../../api/codexRpcClient'
import { readPlanUpdate } from '../../../api/normalizers/taskTools'
import type { UiPlanUpdate, UiThread } from '../../../types/codex'
import type { OpenInboxItem } from '../../../types/inbox'
import {
  chatPipCandidates,
  dismissChatPips,
  followChat,
  keepDismissals,
  liveFollowedChats,
  pickChatPip,
  PIP_FINISHED_MS,
  readFollowedChats,
  trackFinishes,
  type ChatPip,
  type PipFinish,
} from '../../../utils/chatPip'
import { readCodexPlanUpdate } from '../../../utils/conversationMessages'
import { quietRunningStep, readLiveStep, type NotificationActivity } from '../../../utils/notificationActivity'
import { claudePlanFromMessages, codexPlan, isPlanCurrent, planPillLabel, type ChatPlan } from '../chat/plan'

/** Kept per tab, so a reload (an iPhone home-screen app reloads often) still knows what Jo follows. */
const FOLLOWED_STORAGE_KEY = 'codex-web-local.followed-chats.v1'

type PlanCall = { planUpdate: UiPlanUpdate; turnId: string }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** A `turn/started` or `turn/completed` notification's chat, turn and status. */
function readTurn(notification: RpcNotification): { threadId: string; turnId: string; status: string } | null {
  if (notification.method !== 'turn/started' && notification.method !== 'turn/completed') return null
  const params = asRecord(notification.params)
  const turn = asRecord(params?.turn)
  const threadId = readString(params?.threadId) || readString(turn?.threadId)
  if (!threadId) return null
  return { threadId, turnId: readString(turn?.id) || readString(params?.turnId), status: readString(turn?.status) || readString(params?.status) }
}

function loadFollowed(): string[] {
  try {
    return readFollowedChats(window.sessionStorage.getItem(FOLLOWED_STORAGE_KEY))
  } catch {
    return []
  }
}

function saveFollowed(followed: string[]): void {
  try {
    window.sessionStorage.setItem(FOLLOWED_STORAGE_KEY, JSON.stringify(followed))
  } catch {
    // Private windows may refuse storage; the card still follows chats until a reload.
  }
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record }
  delete next[key]
  return next
}

/**
 * The floating card's chat (see utils/chatPip.ts), from what the inbox already knows: its
 * activity, plus the steps, plans and turn outcomes that live notifications carry. Nothing
 * is fetched.
 */
export function useChatPip(options: {
  activity: Readonly<Ref<NotificationActivity>>
  threads: Readonly<Ref<readonly UiThread[]>>
  activeThreadId: Readonly<Ref<string>>
  /** Open decision cards in the inbox, which need Jo as a waiting request does. */
  decisionCards?: Readonly<Ref<readonly Pick<OpenInboxItem, 'id' | 'threadId' | 'title' | 'createdAtIso'>[]>>
}) {
  const followed = ref<string[]>(loadFollowed())
  /** Thread id -> the card state Jo hid with ✕. */
  const dismissed = ref<Record<string, string>>({})
  const finished = ref<Record<string, PipFinish>>({})
  /** What each running reply is doing now, from live notifications. */
  const steps = ref<Record<string, string>>({})
  const plans = ref<Record<string, ChatPlan>>({})
  const turnIds = ref<Record<string, string>>({})
  /** Chats whose last reply failed: read when a chat finishes, so not reactive. */
  const failedThreadIds = new Set<string>()
  const claudePlanCalls = new Map<string, PlanCall[]>()
  let expiryTimer: ReturnType<typeof setTimeout> | null = null

  const threadById = computed(() => new Map(options.threads.value.map((thread) => [thread.id, thread])))
  const running = computed(() => options.activity.value.runningActivity
    .filter((item) => item.threadId)
    .map((item) => ({ threadId: item.threadId, title: item.title })))

  /** Each running chat's step: the live one while its reply runs, else what the inbox's Working row says. */
  const stepLabels = computed(() => Object.fromEntries(running.value.flatMap(({ threadId }) => {
    const thread = threadById.value.get(threadId)
    const liveStep = thread?.inProgress === false ? '' : steps.value[threadId] ?? ''
    const step = liveStep || (thread ? quietRunningStep(options.activity.value, thread) : '')
    return step ? [[threadId, step]] : []
  })))

  const planLabels = computed(() => Object.fromEntries(Object.entries(plans.value).flatMap(([threadId, plan]) =>
    isPlanCurrent(plan, turnIds.value[threadId] ?? null) ? [[threadId, planPillLabel(plan)]] : [])))

  const candidates = computed(() => chatPipCandidates({
    followed: followed.value,
    waiting: options.activity.value.requestAttention,
    decisions: options.decisionCards?.value ?? [],
    running: running.value,
    finished: finished.value,
    steps: stepLabels.value,
    plans: planLabels.value,
  }))

  const card = computed<ChatPip | null>(() => pickChatPip(candidates.value, {
    activeThreadId: options.activeThreadId.value,
    dismissed: dismissed.value,
  }))

  // A ✕ holds until the chat's state changes; then the chat may have the card again.
  watch(candidates, (list) => {
    const kept = keepDismissals(dismissed.value, list)
    if (Object.keys(kept).length !== Object.keys(dismissed.value).length) dismissed.value = kept
  })

  const live = computed(() => liveFollowedChats({
    followed: followed.value,
    waiting: options.activity.value.requestAttention,
    running: running.value,
  }))

  function updateFinishes(before: Record<string, string>, after: Record<string, string>): void {
    finished.value = trackFinishes({
      before,
      after,
      finished: finished.value,
      activeThreadId: options.activeThreadId.value,
      listedThreadIds: new Set(threadById.value.keys()),
      failedThreadIds,
      now: Date.now(),
    })
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
    const ends = Object.values(finished.value).map((finish) => finish.atMs + PIP_FINISHED_MS)
    if (ends.length > 0) {
      expiryTimer = setTimeout(() => updateFinishes(live.value, live.value), Math.max(0, Math.min(...ends) - Date.now()) + 20)
    }
  }

  watch(live, (after, before) => updateFinishes(before ?? {}, after))

  // Opening a chat follows it, and shows its outcome better than a card could.
  watch(options.activeThreadId, (threadId) => {
    if (!threadId) return
    followed.value = followChat(followed.value, threadId)
    saveFollowed(followed.value)
    if (finished.value[threadId]) finished.value = without(finished.value, threadId)
  }, { immediate: true })

  function setStep(threadId: string, step: string): void {
    if ((steps.value[threadId] ?? '') === step) return
    steps.value = step ? { ...steps.value, [threadId]: step } : without(steps.value, threadId)
  }

  function rememberTurn(notification: RpcNotification): void {
    const turn = readTurn(notification)
    if (!turn) return
    if (notification.method === 'turn/started') {
      failedThreadIds.delete(turn.threadId)
      if (turn.turnId) turnIds.value = { ...turnIds.value, [turn.threadId]: turn.turnId }
      return
    }
    if (turn.status !== 'failed') {
      failedThreadIds.delete(turn.threadId)
      return
    }
    failedThreadIds.add(turn.threadId)
    // The chat may have been seen to stop just before its turn's outcome arrived.
    const finish = finished.value[turn.threadId]
    if (finish && !finish.failed) finished.value = { ...finished.value, [turn.threadId]: { ...finish, failed: true } }
  }

  /** Codex sends its whole plan; Claude's plan tools arrive as finished "Update plan" calls. */
  function rememberPlan(notification: RpcNotification): void {
    if (notification.method === 'turn/plan/updated') {
      const update = readCodexPlanUpdate(notification.params)
      const plan = update ? codexPlan(update) : null
      if (update && plan) plans.value = { ...plans.value, [update.threadId]: plan }
      return
    }
    if (notification.method !== 'item/completed') return
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    const threadId = readString(params?.threadId)
    const planUpdate = item && threadId ? readPlanUpdate(item) : undefined
    if (!planUpdate) return
    const call = { planUpdate, turnId: readString(params?.turnId) }
    // A new list replaces every call before it.
    const calls = planUpdate.kind === 'replace' ? [call] : [...(claudePlanCalls.get(threadId) ?? []), call]
    claudePlanCalls.set(threadId, calls)
    const plan = claudePlanFromMessages(calls)
    if (plan) plans.value = { ...plans.value, [threadId]: plan }
  }

  const unsubscribe = subscribeInPageRpcNotifications((notification) => {
    const liveStep = readLiveStep(notification)
    if (liveStep) setStep(liveStep.threadId, liveStep.step)
    rememberTurn(notification)
    rememberPlan(notification)
  })

  onBeforeUnmount(() => {
    unsubscribe()
    if (expiryTimer) clearTimeout(expiryTimer)
  })

  /** ✕: hides the card until a chat's state changes (see dismissChatPips). */
  function dismiss(): void {
    dismissed.value = dismissChatPips(dismissed.value, candidates.value, options.activeThreadId.value)
  }

  return { card, dismiss }
}
