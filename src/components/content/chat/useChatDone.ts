import { computed, ref, type Ref } from 'vue'
import { useThreadDone } from '../../../composables/useThreadDone'

/** One chat's done mark and the Mark done / Mark as not done action, for its details sheet. */
export function useChatDone(threadId: Ref<string>) {
  const threadDone = useThreadDone()
  const busy = ref(false)
  const error = ref('')
  const doneAtIso = computed(() => threadDone.doneAtByThreadId.value[threadId.value] ?? null)

  async function setDone(done: boolean): Promise<void> {
    if (busy.value || !threadId.value) return
    busy.value = true
    error.value = ''
    try {
      await threadDone.setDone(threadId.value, done)
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not save. Try again.'
    } finally {
      busy.value = false
    }
  }

  return { doneAtIso, busy, error, refresh: threadDone.refresh, setDone }
}
