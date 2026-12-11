import type { InjectionKey, Ref } from 'vue'
import type { UiMessage, UiPlanStepStatus, UiThread } from '../types/codex'

/**
 * Every message of the open chat, including the finished steps the page does
 * not show by themselves. The conversation folds them into phone work logs.
 */
export const THREAD_MESSAGES_KEY: InjectionKey<Readonly<Ref<UiMessage[]>>> = Symbol('threadMessages')

/** A Codex plan as its last `turn/plan/updated` notification left it. Codex keeps plans out of the chat history. */
export type CodexPlanUpdate = {
  turnId: string
  explanation: string
  steps: Array<{ text: string; status: UiPlanStepStatus }>
  updatedAtIso: string
}

/** What the open chat's dividers, plan pill and details sheet need besides its messages. */
export type OpenChatContext = {
  thread: UiThread | null
  /** What Jo had read up to when this visit began, when the chat had something new; null when it was read. */
  unreadSince: { threadId: string; readAtIso: string | null } | null
  codexPlan: CodexPlanUpdate | null
  model: string
  reasoningEffort: string
  backgroundTasks: Array<{ id: string; type: string; description: string }>
}

export const OPEN_CHAT_CONTEXT_KEY: InjectionKey<Readonly<Ref<OpenChatContext>>> = Symbol('openChatContext')

/** Reads a `turn/plan/updated` notification's params, or null for anything else. */
export function readCodexPlanUpdate(params: unknown, nowIso = new Date().toISOString()): (CodexPlanUpdate & { threadId: string }) | null {
  const record = params !== null && typeof params === 'object' ? params as Record<string, unknown> : null
  const threadId = typeof record?.threadId === 'string' ? record.threadId : ''
  if (!threadId || !Array.isArray(record?.plan)) return null
  const steps = record.plan.flatMap((entry) => {
    const step = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : null
    const text = typeof step?.step === 'string' ? step.step.trim() : ''
    if (!text) return []
    const status: UiPlanStepStatus = step?.status === 'completed' ? 'completed'
      : step?.status === 'inProgress' || step?.status === 'in_progress' ? 'inProgress' : 'pending'
    return [{ text, status }]
  })
  return {
    threadId,
    turnId: typeof record.turnId === 'string' ? record.turnId : '',
    explanation: typeof record.explanation === 'string' ? record.explanation.trim() : '',
    steps,
    updatedAtIso: nowIso,
  }
}

/** Keep the native final-answer phase after work in its own turn, even when
 * late tool events and a history refresh arrive in a different order. */
export function sortMessagesByOrder(messages: UiMessage[]): UiMessage[] {
  const compareOrder = (first: UiMessage, second: UiMessage) =>
    (first.orderKey ?? '').localeCompare(second.orderKey ?? '')
  const groups = new Map<string, UiMessage[]>()
  for (const message of [...messages].sort(compareOrder)) {
    const key = message.turnId ? `turn:${message.turnId}` : `message:${message.id}`
    const group = groups.get(key)
    if (group) group.push(message)
    else groups.set(key, [message])
  }
  // Group before applying phase order: comparing phase only for same-turn
  // pairs can produce a circular comparator when a late live key is stale.
  const rank = (message: UiMessage) => message.messageType === 'turnDiff' ? 2
    : message.phase === 'final_answer' ? 1 : 0
  const next = [...groups.values()].flatMap((group) =>
    group.sort((first, second) => rank(first) - rank(second) || compareOrder(first, second)),
  )
  return next.every((message, index) => message === messages[index]) ? messages : next
}

export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '<1s'
  const seconds = Math.max(1, Math.round(durationMs / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return [hours ? `${hours}h` : '', minutes || hours ? `${minutes}m` : '', `${seconds % 60}s`]
    .filter(Boolean).join(' ')
}

export function insertTurnSummaryMessages(
  messages: UiMessage[],
  summaries: Array<{ turnId: string; durationMs: number }>,
): UiMessage[] {
  if (!summaries.length) return messages
  const summaryByTurn = new Map(summaries.map((summary) => [summary.turnId, summary]))
  const anchorByTurn = new Map<string, string>()
  for (const message of messages) {
    if (!message.turnId || message.role !== 'assistant') continue
    // Old runtimes have no phase. Explicit commentary must never look like a final answer.
    if (message.phase === 'commentary') continue
    anchorByTurn.set(message.turnId, message.id)
  }
  return messages.flatMap((message) => {
    if (message.messageType === 'worked') return []
    const summary = message.turnId ? summaryByTurn.get(message.turnId) : undefined
    if (!summary || anchorByTurn.get(summary.turnId) !== message.id) return [message]
    return [{
      id: `turn-summary:${summary.turnId}`,
      role: 'system' as const,
      text: `Worked for ${formatDuration(summary.durationMs)}`,
      messageType: 'worked',
      turnId: summary.turnId,
      turnIndex: message.turnIndex,
    }, message]
  })
}
