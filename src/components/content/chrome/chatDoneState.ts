import { readonly, ref } from 'vue'
import { getThreadDoneState, setThreadDone, THREAD_DONE_UPDATED_METHOD, type ThreadDoneState } from '../../../api/chatTasks'
import { subscribeCodexInPageNotifications } from '../../../api/codexGateway'

/**
 * Which chats are marked done, for the chat header's ✓ button and status line. `null` until the
 * server answers, so the header can tell "not done" from "not known".
 */
const doneAtByThreadId = ref<Record<string, string> | null>(null)
let subscribed = false
let loading = false

function apply(state: ThreadDoneState): void {
  doneAtByThreadId.value = { ...state.doneAtByThreadId }
}

/** Loads the marks once, retrying on a later call if the server didn't answer, and follows updates. */
function start(): void {
  if (!subscribed) {
    subscribed = true
    subscribeCodexInPageNotifications((notification) => {
      if (notification.method !== THREAD_DONE_UPDATED_METHOD) return
      const params = notification.params as Partial<ThreadDoneState> | null
      if (params?.doneAtByThreadId && typeof params.doneAtByThreadId === 'object') apply(params as ThreadDoneState)
    })
  }
  if (doneAtByThreadId.value || loading) return
  loading = true
  void getThreadDoneState().then(apply).catch(() => {}).finally(() => { loading = false })
}

/** Marks a chat done or not, showing the change at once and undoing it if the server refuses. */
async function markDone(threadId: string, done: boolean): Promise<void> {
  const before = doneAtByThreadId.value
  const next = { ...(before ?? {}) }
  if (done) next[threadId] = new Date().toISOString()
  else delete next[threadId]
  doneAtByThreadId.value = next
  try {
    apply(await setThreadDone(threadId, done))
  } catch (error) {
    doneAtByThreadId.value = before
    throw error
  }
}

export function useChatDoneState() {
  start()
  return { doneAtByThreadId: readonly(doneAtByThreadId), markDone }
}
