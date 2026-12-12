import type { UiMessage, UiPlanStep, UiPlanStepStatus } from '../../../types/codex'
import type { CodexPlanUpdate } from '../../../utils/conversationMessages'

/**
 * "What Claude is doing": the chat's plan, from Claude's latest TodoWrite list
 * (or its TaskCreate and TaskUpdate calls) or Codex's latest plan update.
 */

export type ChatPlanStep = { text: string; activeText: string; status: UiPlanStepStatus }

export type ChatPlan = {
  steps: ChatPlanStep[]
  /** Codex's note on why the plan changed. */
  explanation: string
  /** The turn that last changed the plan. */
  turnId: string | null
}

export type PlanProgress = {
  /** The step being worked on: the first in progress, else the first not started. */
  current: ChatPlanStep | null
  /** 1-based number of the current step. */
  number: number
  total: number
  done: number
}

function toStep(step: UiPlanStep): ChatPlanStep {
  return { text: step.text, activeText: step.activeText ?? '', status: step.status }
}

/**
 * Claude's plan as its plan tool calls left it, or null when it never made one. The calls can be
 * a chat's messages or, for a chat not on screen, its live notifications.
 */
export function claudePlanFromMessages(messages: readonly Pick<UiMessage, 'planUpdate' | 'toolCall' | 'turnId'>[]): ChatPlan | null {
  let tasks = new Map<string, ChatPlanStep>()
  let turnId: string | null = null
  let seen = false
  for (const message of messages) {
    const update = message.planUpdate
    if (!update || message.toolCall?.status === 'failed') continue
    seen = true
    turnId = message.turnId ?? turnId
    if (update.kind === 'replace') {
      tasks = new Map(update.steps.map((step, index) => [`todo:${String(index)}`, toStep(step)]))
    } else if (update.kind === 'create') {
      // Task ids count up from 1; a result without one gets the next number.
      const numbers = [...tasks.keys()].map(Number).filter(Number.isFinite)
      const id = update.taskId || String(Math.max(0, ...numbers) + 1)
      tasks.set(id, toStep(update.step))
    } else {
      const task = tasks.get(update.taskId)
      if (!task) continue
      if (update.status === 'deleted') {
        tasks.delete(update.taskId)
        continue
      }
      tasks.set(update.taskId, {
        text: update.text ?? task.text,
        activeText: update.activeText ?? task.activeText,
        status: update.status ?? task.status,
      })
    }
  }
  return seen ? { steps: [...tasks.values()], explanation: '', turnId } : null
}

export function codexPlan(update: CodexPlanUpdate | null): ChatPlan | null {
  if (!update || update.steps.length === 0) return null
  return {
    steps: update.steps.map((step) => ({ text: step.text, activeText: '', status: step.status })),
    explanation: update.explanation,
    turnId: update.turnId || null,
  }
}

export function planProgress(plan: ChatPlan): PlanProgress {
  const total = plan.steps.length
  const done = plan.steps.filter((step) => step.status === 'completed').length
  let index = plan.steps.findIndex((step) => step.status === 'inProgress')
  if (index < 0) index = plan.steps.findIndex((step) => step.status === 'pending')
  return { current: index >= 0 ? plan.steps[index]! : null, number: index + 1, total, done }
}

/**
 * Whether a running turn shows the plan pill: the plan still has steps to do,
 * or this turn wrote it. A finished plan from an earlier turn is history.
 */
export function isPlanCurrent(plan: ChatPlan | null, liveTurnId: string | null): plan is ChatPlan {
  if (!plan || plan.steps.length === 0) return false
  if (liveTurnId && plan.turnId === liveTurnId) return true
  return plan.steps.some((step) => step.status !== 'completed')
}

/** The pill's words: "Step 2 of 5 · Run the tests", or "All 5 steps done" once every step is ticked. */
export function planPillLabel(plan: ChatPlan): string {
  const progress = planProgress(plan)
  if (!progress.current) return progress.total === 1 ? `Done · ${plan.steps[0]!.text}` : `All ${String(progress.total)} steps done`
  const step = progress.current
  const words = step.status === 'inProgress' && step.activeText ? step.activeText : step.text
  return `Step ${String(progress.number)} of ${String(progress.total)} · ${words}`
}
