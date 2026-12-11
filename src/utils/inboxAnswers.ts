import { readRequestQuestions } from '../api/requestUserInput'
import { quickRepliesForRequest, type QuickReplyOption } from '../components/content/chat/quickReplies'
import type { UiServerRequest, UiServerRequestReply } from '../types/codex'
import { isClaudeThreadId } from './chatProvider'

/**
 * What the inbox can answer without opening the chat: a command approval (Decline or
 * Allow once) and a short question with a few options (quick-reply chips). Anything else
 * opens the chat. The replies are the ones the chat's own cards send.
 */

export type InboxApproval = {
  kind: 'approval'
  requestId: number
  agent: 'Claude' | 'Codex'
  command: string
  /** What the command is for, when the agent said. */
  reason: string
  /** The folder it runs in, by name. */
  folder: string
  /** The outline button: Decline, or Cancel when the request offers no plain decline. */
  refusal: 'decline' | 'cancel' | null
}

export type InboxChoice = {
  kind: 'choice'
  requestId: number
  questionId: string
  question: string
  options: QuickReplyOption[]
}

export type InboxAnswer = InboxApproval | InboxChoice

type AnswerableRequest = Pick<UiServerRequest, 'id' | 'method' | 'threadId' | 'params'>

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Older servers list no decisions; then every plain decision is offered, as in the chat. */
function allows(params: Record<string, unknown>, decision: string): boolean {
  const available = params.availableDecisions
  return !Array.isArray(available) || available.includes(decision)
}

export function inboxAnswerFor(request: AnswerableRequest): InboxAnswer | null {
  const params = record(request.params)
  if (request.method === 'item/commandExecution/requestApproval') {
    const command = typeof params.command === 'string' ? params.command.trim() : ''
    if (!command || !allows(params, 'accept')) return null
    return {
      kind: 'approval',
      requestId: request.id,
      agent: isClaudeThreadId(request.threadId) ? 'Claude' : 'Codex',
      command,
      reason: text(params.reason),
      folder: text(params.cwd).replace(/\/+$/u, '').split('/').at(-1) ?? '',
      refusal: allows(params, 'decline') ? 'decline' : allows(params, 'cancel') ? 'cancel' : null,
    }
  }
  if (request.method === 'item/tool/requestUserInput') {
    const question = quickRepliesForRequest(readRequestQuestions(request.params))
    if (!question) return null
    return { kind: 'choice', requestId: request.id, questionId: question.questionId, question: question.text, options: question.options }
  }
  return null
}

export function approvalReply(answer: InboxApproval, decision: 'accept' | 'decline' | 'cancel'): UiServerRequestReply {
  return { id: answer.requestId, result: { decision } }
}

export function choiceReply(answer: InboxChoice, value: string): UiServerRequestReply {
  return { id: answer.requestId, result: { answers: { [answer.questionId]: { answers: [value] } } } }
}
