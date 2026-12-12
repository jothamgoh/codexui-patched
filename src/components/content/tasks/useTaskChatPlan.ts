import { computed, inject, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { getThreadMessagesWithStatus, subscribeCodexInPageNotifications } from '../../../api/codexGateway'
import { readPlanUpdate } from '../../../api/normalizers/taskTools'
import { CODEX_PLAN_STORAGE_KEY } from '../../../composables/useDesktopState'
import {
  OPEN_CHAT_CONTEXT_KEY,
  THREAD_MESSAGES_KEY,
  readCodexPlanUpdate,
  type CodexPlanUpdate,
} from '../../../utils/conversationMessages'
import { claudePlanFromMessages, codexPlan, type ChatPlan } from '../chat/plan'

/** A chat's plan sits near its end, so a chat not on screen is read this many turns back. */
const RECENT_TURNS = 6
const REREAD_DELAY_MS = 1500

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function storedCodexPlan(threadId: string): CodexPlanUpdate | null {
  try {
    const plans = asRecord(JSON.parse(window.localStorage.getItem(CODEX_PLAN_STORAGE_KEY) ?? '{}'))
    return (plans?.[threadId] as CodexPlanUpdate | undefined) ?? null
  } catch {
    return null
  }
}

/**
 * "What Claude is doing" for a started task: its chat's plan, as the chat details sheet reads it.
 * The open chat's plan comes from its loaded messages; another chat's from its last turns (Claude
 * keeps its plan in tool calls) or the Codex plan the page last heard, and follows live updates
 * while the page shows it. Null while the chat has published no plan.
 */
export function useTaskChatPlan(threadId: Readonly<Ref<string>>) {
  const openChat = inject(OPEN_CHAT_CONTEXT_KEY, null)
  const openMessages = inject(THREAD_MESSAGES_KEY, null)
  const read = ref<{ threadId: string; plan: ChatPlan | null } | null>(null)
  const heardCodex = ref<{ threadId: string; plan: CodexPlanUpdate } | null>(null)
  let rereadTimer: ReturnType<typeof setTimeout> | null = null
  let readCount = 0

  const isOpenChat = computed(() => Boolean(threadId.value) && openChat?.value.thread?.id === threadId.value)

  async function readPlan(id: string): Promise<void> {
    const count = ++readCount
    try {
      const page = await getThreadMessagesWithStatus(id, { limit: RECENT_TURNS })
      if (count === readCount) read.value = { threadId: id, plan: claudePlanFromMessages(page.messages) }
    } catch {
      if (count === readCount) read.value = { threadId: id, plan: null }
    }
  }

  function rereadSoon(id: string): void {
    if (rereadTimer) clearTimeout(rereadTimer)
    rereadTimer = setTimeout(() => {
      rereadTimer = null
      if (threadId.value === id && !isOpenChat.value) void readPlan(id)
    }, REREAD_DELAY_MS)
  }

  watch([threadId, isOpenChat], ([id, open]) => {
    if (rereadTimer) clearTimeout(rereadTimer)
    heardCodex.value = null
    if (!id || open) return
    const stored = storedCodexPlan(id)
    if (stored) heardCodex.value = { threadId: id, plan: stored }
    if (id.startsWith('claude-')) void readPlan(id)
  }, { immediate: true })

  const unsubscribe = subscribeCodexInPageNotifications((notification) => {
    const id = threadId.value
    if (!id || isOpenChat.value) return
    if (notification.method === 'turn/plan/updated') {
      const codex = readCodexPlanUpdate(notification.params)
      if (codex?.threadId === id) heardCodex.value = { threadId: id, plan: codex }
      return
    }
    const params = asRecord(notification.params)
    if (notification.method !== 'item/completed' || params?.threadId !== id) return
    const item = asRecord(params.item)
    if (item && readPlanUpdate(item)) rereadSoon(id)
  })

  onBeforeUnmount(() => {
    unsubscribe()
    if (rereadTimer) clearTimeout(rereadTimer)
  })

  return computed<ChatPlan | null>(() => {
    const id = threadId.value
    if (!id) return null
    if (isOpenChat.value) return claudePlanFromMessages(openMessages?.value ?? []) ?? codexPlan(openChat?.value.codexPlan ?? null)
    const claude = read.value?.threadId === id ? read.value.plan : null
    return claude ?? (heardCodex.value?.threadId === id ? codexPlan(heardCodex.value.plan) : null)
  })
}
