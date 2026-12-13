import { TODO_STEP_STATUSES, type TodoStep, type TodoStepStatus } from '../api/chatTasks'

/**
 * A task's steps as Duet keeps them live: each with where it stands and, once done, what came of
 * it. The server and the page share these rules, kept free of Vue and Node so the tests load them.
 */

/** A step as a change gives it, once read: its words, and its status and result only where given. */
export type TodoStepDraft = { text: string; status?: TodoStepStatus; result?: string | null }

export function isStepStatus(value: unknown): value is TodoStepStatus {
  return typeof value === 'string' && (TODO_STEP_STATUSES as readonly string[]).includes(value)
}

/** Two steps are the same step when their words are, whatever the case and spacing. */
export function stepKey(text: string): string {
  return text.toLocaleLowerCase().replace(/\s+/gu, ' ').trim()
}

/** A step with a draft's status and result over it; an empty result clears the one it had. */
function applied(step: TodoStep, draft: TodoStepDraft, text: string): TodoStep {
  const status = draft.status ?? step.status
  const result = draft.result === undefined ? step.result : draft.result?.trim() || undefined
  return { text, status, ...(result ? { result } : {}) }
}

/**
 * A task's steps after a change. When every step given is one the task has (by its words), only
 * those steps change, so a chat can tick one off without repeating the rest. Any other list
 * replaces the steps, each keeping the status and result of the step with its words, else still
 * to do. An empty list clears them.
 */
export function mergeSteps(current: readonly TodoStep[], given: readonly TodoStepDraft[]): TodoStep[] {
  const byKey = new Map(current.map((step) => [stepKey(step.text), step]))
  const onlyKnown = given.length > 0 && given.every((draft) => byKey.has(stepKey(draft.text)))
  if (onlyKnown) {
    const changes = new Map(given.map((draft) => [stepKey(draft.text), draft]))
    return current.map((step) => {
      const draft = changes.get(stepKey(step.text))
      return draft ? applied(step, draft, step.text) : step
    })
  }
  return given.map((draft) => applied(byKey.get(stepKey(draft.text)) ?? { text: draft.text, status: 'todo' }, draft, draft.text))
}

/**
 * Steps as the server sends them. An older server sends their words alone, and a step saved before
 * steps had a status is still to do; anything else is left out.
 */
export function readSteps(value: unknown): TodoStep[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): TodoStep[] => {
    if (typeof entry === 'string') return entry.trim() ? [{ text: entry.trim(), status: 'todo' }] : []
    const record = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : null
    const text = typeof record?.text === 'string' ? record.text.trim() : ''
    if (!text) return []
    const result = typeof record?.result === 'string' ? record.result.trim() : ''
    return [{ text, status: isStepStatus(record?.status) ? record.status : 'todo', ...(result ? { result } : {}) }]
  })
}
