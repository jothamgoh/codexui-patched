import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import { THREAD_DONE_UPDATED_METHOD, getThreadDoneState, setThreadDone, type ThreadDoneState } from '../../../api/chatTasks'
import { subscribeCodexInPageNotifications } from '../../../api/codexGateway'

/** Which chats are done, shared by every details sheet and kept current by the server's broadcasts. */
const doneAtByThreadId = ref<Record<string, string>>({})
let loading: Promise<void> | null = null
let subscribers = 0
let unsubscribe: (() => void) | null = null

function apply(state: ThreadDoneState): void {
  doneAtByThreadId.value = { ...state.doneAtByThreadId }
}

function load(): Promise<void> {
  loading ??= getThreadDoneState().then(apply).catch(() => {
    // Without the done list the button still works; the first change brings the state.
  }).finally(() => { loading = null })
  return loading
}

/** A chat's done state and the Mark done / Mark as not done action. */
export function useChatDone(threadId: Ref<string>) {
  const busy = ref(false)
  const error = ref('')
  subscribers += 1
  if (!unsubscribe) {
    unsubscribe = subscribeCodexInPageNotifications((notification) => {
      if (notification.method !== THREAD_DONE_UPDATED_METHOD) return
      const params = notification.params as Partial<ThreadDoneState> | null
      if (params?.doneAtByThreadId) apply({ doneAtByThreadId: params.doneAtByThreadId })
    })
  }
  onBeforeUnmount(() => {
    subscribers -= 1
    if (subscribers === 0) {
      unsubscribe?.()
      unsubscribe = null
    }
  })

  const doneAtIso = computed(() => doneAtByThreadId.value[threadId.value] ?? null)

  async function setDone(done: boolean): Promise<void> {
    if (busy.value || !threadId.value) return
    busy.value = true
    error.value = ''
    try {
      apply(await setThreadDone(threadId.value, done))
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not save. Try again.'
    } finally {
      busy.value = false
    }
  }

  return { doneAtIso, busy, error, refresh: load, setDone }
}
