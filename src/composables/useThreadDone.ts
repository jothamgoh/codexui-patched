import { computed, ref } from 'vue'
import {
  getThreadDoneState,
  setThreadDone,
  THREAD_DONE_UPDATED_METHOD,
  type ThreadDoneState,
} from '../api/chatTasks'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import { isMarkedDone } from '../utils/inboxTasks'

/**
 * Which chats Jo marked done, shared by everything that shows or sets it (the inbox, the chat
 * details sheet). One copy for the page: the server's state, kept live by
 * `codexui/threadDone/updated`, with Jo's own changes applied at once.
 */

const doneAtByThreadId = ref<Record<string, string>>({})
const loaded = ref(false)
/** Changes in flight; a broadcast arriving meanwhile could undo the newer local state. */
let pendingChanges = 0
let started = false

function readDoneState(value: unknown): ThreadDoneState | null {
  if (!value || typeof value !== 'object') return null
  const map = (value as { doneAtByThreadId?: unknown }).doneAtByThreadId
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null
  const doneAt: Record<string, string> = {}
  for (const [threadId, at] of Object.entries(map)) if (typeof at === 'string' && at) doneAt[threadId] = at
  return { doneAtByThreadId: doneAt }
}

async function refreshThreadDone(): Promise<void> {
  try {
    const state = readDoneState(await getThreadDoneState())
    if (state && pendingChanges === 0) doneAtByThreadId.value = state.doneAtByThreadId
    loaded.value = true
  } catch {
    // Without the server's list nothing shows as done; the next update or refresh fills it in.
  }
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  subscribeCodexInPageNotifications((notification) => {
    if (notification.method !== THREAD_DONE_UPDATED_METHOD || pendingChanges > 0) return
    const state = readDoneState(notification.params)
    if (state) doneAtByThreadId.value = state.doneAtByThreadId
  })
  void refreshThreadDone()
}

/** Marks a chat done (or not) at once, then settles on the server's answer; rejects if it failed. */
async function setDone(threadId: string, done: boolean): Promise<void> {
  const id = threadId.trim()
  if (!id) return
  const before = doneAtByThreadId.value[id]
  const next = { ...doneAtByThreadId.value }
  if (done) next[id] = new Date().toISOString()
  else delete next[id]
  doneAtByThreadId.value = next
  pendingChanges += 1
  try {
    const state = readDoneState(await setThreadDone(id, done))
    if (state && pendingChanges === 1) doneAtByThreadId.value = state.doneAtByThreadId
  } catch (error) {
    const restored = { ...doneAtByThreadId.value }
    if (before) restored[id] = before
    else delete restored[id]
    doneAtByThreadId.value = restored
    throw error
  } finally {
    pendingChanges -= 1
  }
}

export function useThreadDone() {
  start()
  return {
    /** ISO time each chat was marked done, by thread id. */
    doneAtByThreadId: computed(() => doneAtByThreadId.value),
    loaded: computed(() => loaded.value),
    /** Done, with no activity after `activityAtIso` (the chat's last reply or update). */
    isDone: (threadId: string, activityAtIso: string) => isMarkedDone(doneAtByThreadId.value[threadId], activityAtIso),
    setDone,
    refresh: refreshThreadDone,
  }
}
