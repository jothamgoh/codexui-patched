import { computed, ref } from 'vue'
import { subscribeInPageRpcNotifications } from '../api/codexRpcClient'
import { getWebPushHistory, markWebPushHistoryRead, type WebPushHistory, type WebPushHistoryItem, type WebPushLatestReply } from '../api/webPush'
import type { UiThread } from '../types/codex'
import { readLiveStep } from '../utils/notificationActivity'

/**
 * What the app knows about chat activity beyond the chat list, one copy for the page: the push
 * history (each chat's notifications and newest reply), what Jo dismissed, the read and unread
 * marks he just set (shown before the server agrees), and what each running reply is doing now.
 * Chats reads which chats have news from it; the Tasks screen and the chats that follow tasks read how a
 * started task's chat is doing from it.
 */

export type ManualThreadUnreadOverride = { unread: boolean; activityAt: string }

const history = ref<WebPushHistoryItem[]>([])
/** Each chat's newest reply, from servers that send it with the history. */
const latestByThreadId = ref<Record<string, WebPushLatestReply>>({})
const dismissedActivityByThreadId = ref<Record<string, string>>({})
const manualUnreadByThreadId = ref<Record<string, ManualThreadUnreadOverride>>({})
/** What each running reply is doing now, from live notifications. */
const liveSteps = ref<Record<string, string>>({})
const historyBusy = ref(false)
const historyError = ref('')
/** Set once the first history load has settled, so its outcomes are known before any lookup. */
const historyLoaded = ref(false)
let started = false

function applyHistoryResult(result: WebPushHistory): void {
  history.value = result.items
  dismissedActivityByThreadId.value = Object.fromEntries((result.dismissals ?? []).map((item) => [item.threadId, item.activityAt]))
  // Older servers send no latest replies; keep the last ones known rather than lose the lines.
  if (result.latestByThreadId) latestByThreadId.value = result.latestByThreadId
}

async function refreshHistory(): Promise<void> {
  historyBusy.value = true
  historyError.value = ''
  try {
    applyHistoryResult(await getWebPushHistory())
  } catch (error) {
    historyError.value = error instanceof Error ? error.message : 'Couldn’t load recent notifications'
  } finally {
    historyBusy.value = false
    historyLoaded.value = true
  }
}

async function markThreadHistoryRead(threadId: string): Promise<void> {
  try {
    applyHistoryResult(await markWebPushHistoryRead({ threadId }))
  } catch {
    // Navigation should still work if the activity read marker cannot be saved.
  }
}

function isThreadUnread(thread: UiThread): boolean {
  const override = manualUnreadByThreadId.value[thread.id]
  if (override && override.activityAt === thread.updatedAtIso) return override.unread
  return thread.unread
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  subscribeInPageRpcNotifications((notification) => {
    const live = readLiveStep(notification)
    if (!live || (liveSteps.value[live.threadId] ?? '') === live.step) return
    const next = { ...liveSteps.value }
    if (live.step) next[live.threadId] = live.step
    else delete next[live.threadId]
    liveSteps.value = next
  })
  void refreshHistory()
}

export function useChatActivityFeed() {
  start()
  return {
    history,
    latestByThreadId,
    dismissedActivityByThreadId,
    manualUnreadByThreadId,
    liveSteps: computed(() => liveSteps.value),
    historyBusy,
    historyError,
    historyLoaded: computed(() => historyLoaded.value),
    refreshHistory,
    markThreadHistoryRead,
    applyHistoryResult,
    isThreadUnread,
  }
}
