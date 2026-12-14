import { TODO_STEP_STATUSES, type TodoStep, type TodoStepStatus } from '../api/chatTasks'

/**
 * A task's steps as Duet keeps them live: each with where it stands and, once done, what came of
 * it and when it landed; on Jo's own to-do, his checklist, each item with its date. The server and
 * the page share these rules, kept free of Vue and Node so the tests load them.
 */

/**
 * A step as a change gives it, once read: its words, and its status, result and date only where
 * given. Never when it landed: that is stamped as it turns done (mergeSteps).
 */
export type TodoStepDraft = { text: string; status?: TodoStepStatus; result?: string | null; dueAtIso?: string | null }

export function isStepStatus(value: unknown): value is TodoStepStatus {
  return typeof value === 'string' && (TODO_STEP_STATUSES as readonly string[]).includes(value)
}

/** Two steps are the same step when their words are, whatever the case and spacing. */
export function stepKey(text: string): string {
  return text.toLocaleLowerCase().replace(/\s+/gu, ' ').trim()
}

/**
 * A step with a draft's status, result and date over it; an empty result or a null date clears the
 * one it had. When it landed is the store's to say, never the draft's: stamped `nowIso` as it turns
 * done, kept while it stays done, gone once it is anything else.
 */
function applied(step: TodoStep, draft: TodoStepDraft, text: string, nowIso: string): TodoStep {
  const status = draft.status ?? step.status
  const result = draft.result === undefined ? step.result : draft.result?.trim() || undefined
  const dueAtIso = draft.dueAtIso === undefined ? step.dueAtIso : draft.dueAtIso || undefined
  const doneAtIso = status !== 'done' ? undefined : step.status === 'done' ? step.doneAtIso : nowIso
  return { text, status, ...(result ? { result } : {}), ...(dueAtIso ? { dueAtIso } : {}), ...(doneAtIso ? { doneAtIso } : {}) }
}

/**
 * A task's steps after a change made at `nowIso`:
 * - the same steps in the same order (by their words) change in place, one by one, as when a page
 *   ticks one item of a list that has two with the same words;
 * - when every step given is one the task has, only those steps change, so a chat can tick one off
 *   without repeating the rest;
 * - any other list replaces the steps, each keeping the status, result and dates of the step with
 *   its words, else still to do. An empty list clears them.
 * A step that turns done is stamped as landed at `nowIso` (doneAtIso).
 */
export function mergeSteps(current: readonly TodoStep[], given: readonly TodoStepDraft[], nowIso: string): TodoStep[] {
  if (given.length > 0 && given.length === current.length && given.every((draft, index) => stepKey(draft.text) === stepKey(current[index]!.text))) {
    return current.map((step, index) => applied(step, given[index]!, step.text, nowIso))
  }
  const byKey = new Map(current.map((step) => [stepKey(step.text), step]))
  const onlyKnown = given.length > 0 && given.every((draft) => byKey.has(stepKey(draft.text)))
  if (onlyKnown) {
    const changes = new Map(given.map((draft) => [stepKey(draft.text), draft]))
    return current.map((step) => {
      const draft = changes.get(stepKey(step.text))
      return draft ? applied(step, draft, step.text, nowIso) : step
    })
  }
  return given.map((draft) => applied(byKey.get(stepKey(draft.text)) ?? { text: draft.text, status: 'todo' }, draft, draft.text, nowIso))
}

/**
 * A checklist with its item at `index` ticked (done) or unticked (still to do), every other item as
 * it was; the same steps when there is no such item. An item unticked no longer says when it landed.
 */
export function tickedSteps(steps: readonly TodoStep[], index: number, done: boolean): TodoStep[] {
  return steps.map((step, at) => {
    if (at !== index) return step
    const { doneAtIso: _landed, ...rest } = step
    return done ? { ...step, status: 'done' } : { ...rest, status: 'todo' }
  })
}

/** A stored or sent date as an ISO instant; '' for anything that isn't one. */
function readDate(value: unknown): string {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : ''
}

/**
 * Steps as the server sends them, and as the store reads them back. An older server sends their
 * words alone, a step saved before steps had a status is still to do, and one saved before they had
 * dates has none; when a step landed is kept only on a done step, as an instant; anything else is
 * left out.
 */
export function readSteps(value: unknown): TodoStep[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): TodoStep[] => {
    if (typeof entry === 'string') return entry.trim() ? [{ text: entry.trim(), status: 'todo' }] : []
    const record = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : null
    const text = typeof record?.text === 'string' ? record.text.trim() : ''
    if (!text) return []
    const status = isStepStatus(record?.status) ? record.status : 'todo'
    const result = typeof record?.result === 'string' ? record.result.trim() : ''
    const dueAtIso = readDate(record?.dueAtIso)
    const doneAtIso = status === 'done' ? readDate(record?.doneAtIso) : ''
    return [{ text, status, ...(result ? { result } : {}), ...(dueAtIso ? { dueAtIso } : {}), ...(doneAtIso ? { doneAtIso } : {}) }]
  })
}
