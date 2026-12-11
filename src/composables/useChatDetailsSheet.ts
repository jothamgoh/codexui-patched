import { readonly, ref } from 'vue'

/**
 * Which chat's details sheet is open (goal, steps, decisions, changes, session info), shared by
 * the header that opens it and the conversation that renders it.
 */
const detailsThreadId = ref<string | null>(null)

export function useChatDetailsSheet() {
  return {
    detailsThreadId: readonly(detailsThreadId),
    openChatDetails(threadId: string): void {
      detailsThreadId.value = threadId.trim() || null
    },
    closeChatDetails(): void {
      detailsThreadId.value = null
    },
  }
}
