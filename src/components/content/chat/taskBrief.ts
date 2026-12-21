import type { UiMessage } from '../../../types/codex'
import { isHandoverMessage } from '../../../utils/channelChats'
import { parseChatMail } from '../../../utils/chatMail'

/**
 * The message that carried a task's brief into its own chat: the chat's first message, which
 * CodexUI sends as the task starts (todoChatMessage, after a [Repeat] part for a run in a new chat).
 * Only a task's own chat has one (`isTaskChat`, from taskOfChat), and only while its first reply
 * (turn 0) is loaded, so a message the user typed, later or in any other chat, is never taken for
 * it. A chat the task moved to opens with its handover instead, which shows as its quiet line.
 * Null for every other chat.
 */
export function taskBriefMessage(messages: readonly UiMessage[], isTaskChat: boolean): UiMessage | null {
  if (!isTaskChat) return null
  const first = messages.find((message) => message.role === 'user' && message.turnIndex === 0) ?? null
  return first && !isHandoverMessage(first.text) ? first : null
}

/**
 * Where a task chat's brief shows: `above` when the page draws the task's brief above the
 * conversation (a started task's page), so the message leaves the feed; `run` when a scheduled run's
 * [Repeat] part leads it, so it stays that run's marker; else `marker`, a small "Task brief" marker
 * in place of a bubble that would look like the user wrote it.
 */
export type TaskBriefView = { message: UiMessage; shown: 'above' | 'run' | 'marker' }

export function taskBriefView(messages: readonly UiMessage[], chat: { isTaskChat: boolean; briefAbove: boolean }): TaskBriefView | null {
  const message = taskBriefMessage(messages, chat.isTaskChat)
  if (!message) return null
  if (chat.briefAbove) return { message, shown: 'above' }
  return { message, shown: parseChatMail(message.text).some((part) => part.kind === 'repeat') ? 'run' : 'marker' }
}
