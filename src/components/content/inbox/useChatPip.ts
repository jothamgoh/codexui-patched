import { computed, ref, watch, type Ref } from 'vue'
import type { OpenInboxItem } from '../../../types/inbox'
import { chatPipCandidates, dismissChatPips, keepDismissals, pickChatPip, type ChatPip } from '../../../utils/chatPip'
import type { NotificationActivity } from '../../../utils/notificationActivity'

/**
 * The floating card's chat (see utils/chatPip.ts), from what the inbox already knows: the
 * requests waiting on Jo and the open decision cards. Nothing is fetched.
 */
export function useChatPip(options: {
  activity: Readonly<Ref<NotificationActivity>>
  activeThreadId: Readonly<Ref<string>>
  /** Open decision cards in the inbox, which need Jo as a waiting request does. */
  decisionCards?: Readonly<Ref<readonly Pick<OpenInboxItem, 'id' | 'threadId' | 'title' | 'createdAtIso' | 'priority' | 'threadTitle'>[]>>
}) {
  /** Thread id -> the ask Jo hid with ✕. */
  const dismissed = ref<Record<string, string>>({})

  const candidates = computed(() => chatPipCandidates({
    waiting: options.activity.value.requestAttention,
    decisions: options.decisionCards?.value ?? [],
  }))

  const card = computed<ChatPip | null>(() => pickChatPip(candidates.value, {
    activeThreadId: options.activeThreadId.value,
    dismissed: dismissed.value,
  }))

  // A ✕ holds until the chat's ask changes; then the chat may have the card again.
  watch(candidates, (list) => {
    const kept = keepDismissals(dismissed.value, list)
    if (Object.keys(kept).length !== Object.keys(dismissed.value).length) dismissed.value = kept
  })

  /** ✕: hides the card until a chat's ask changes (see dismissChatPips). */
  function dismiss(): void {
    dismissed.value = dismissChatPips(dismissed.value, candidates.value, options.activeThreadId.value)
  }

  return { card, dismiss }
}
