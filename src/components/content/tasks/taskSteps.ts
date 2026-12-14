import type { TodoStep } from '../../../api/chatTasks'
import { dueDateLabel, todoDue, type ChecklistProgress } from '../../../utils/inboxTasks'
import type { InboxTone } from '../../../utils/notificationActivity'
import { formatDay } from '../../../utils/relativeTime'
import type { TaskState } from '../../../utils/taskStates'
import { planProgress, type ChatPlan } from '../chat/plan'

/**
 * A task's steps on its page, as Duet draws them: "Suggested steps" before it starts, "What Claude
 * is doing" while it runs, and "What Claude did" once it is over, each step ticked with a grey
 * result line as it finishes, with the day it landed beside it, and the one at work spinning blue.
 * Steps nobody ticked on a task that is over never read as done: they fold into "What Claude was
 * asked" (stepsFolded). A long project's milestones keep the page calm (calmSteps). Kept free of
 * Vue so the tests load it.
 */

/** Where the task's steps stand as a whole, which their heading says. */
export type StepsPhase = 'suggested' | 'doing' | 'did'

/**
 * How one step shows: still to do (a dotted ring), at work while its chat works (spinning blue),
 * waiting on Jo (amber), next while the chat rests (a ring), done (a grey tick), or skipped.
 */
export type StepState = 'todo' | 'working' | 'waiting' | 'current' | 'done' | 'skipped'

/** `landedAtIso`: when a done step of the task's own landed (TodoStep.doneAtIso); '' for any other. */
export type StepView = { key: string; text: string; result: string; state: StepState; landedAtIso: string }

/**
 * Before the task starts, or for one ticked off without starting, its steps are suggestions. Once
 * started they say what its chat is doing while it works, is paused or needs Jo's input, and what
 * it did once it is over: ready for review, idle, failed or done.
 */
export function stepsPhase(input: { started: boolean; done: boolean; state: TaskState | null }): StepsPhase {
  if (!input.started) return 'suggested'
  if (input.done) return 'did'
  return input.state === null || input.state === 'working' || input.state === 'paused' || input.state === 'needs_input' ? 'doing' : 'did'
}

export function stepsHeading(phase: StepsPhase, agent = 'Claude'): string {
  if (phase === 'suggested') return 'Suggested steps'
  return phase === 'doing' ? `What ${agent} is doing` : `What ${agent} did`
}

/**
 * Each step as the page draws it:
 * - the task's own steps, once its chat ticks them with todo_update, each with its result and,
 *   done, when it landed;
 * - failing that, once started, its chat's plan (TodoWrite): mapped onto the task's steps, in the
 *   words Jo reads, when it has as many; else the plan's own steps;
 * - else the task's steps, still to do.
 * The step at work spins while the chat works (`tone`), waits amber while it waits on Jo, and
 * rests as next otherwise.
 */
export function stepViews(input: { steps: readonly TodoStep[]; plan: ChatPlan | null; phase: StepsPhase; tone: InboxTone | null }): StepView[] {
  const current: StepState = input.tone === 'working' ? 'working' : input.tone === 'attention' ? 'waiting' : 'current'
  const own = (state: (step: TodoStep, index: number) => StepState) => input.steps.map((step, index) => {
    const done = state(step, index) === 'done'
    return {
      key: `step:${index.toString()}`,
      text: step.text,
      result: done ? step.result ?? '' : '',
      state: state(step, index),
      landedAtIso: done && step.status === 'done' ? step.doneAtIso ?? '' : '',
    }
  })
  if (input.phase === 'suggested') return own(() => 'todo')
  if (input.steps.some((step) => step.status !== 'todo')) return own((step) => (step.status === 'doing' ? current : step.status))
  const plan = input.plan?.steps.length ? input.plan : null
  if (!plan) return own(() => 'todo')
  const at = planProgress(plan).number - 1
  const planState = (index: number): StepState => (plan.steps[index]?.status === 'completed' ? 'done' : index === at ? current : 'todo')
  if (plan.steps.length === input.steps.length) return own((_step, index) => planState(index))
  return plan.steps.map((step, index) => ({
    key: `plan:${index.toString()}`,
    text: step.status === 'inProgress' && step.activeText ? step.activeText : step.text,
    result: '',
    state: planState(index),
    landedAtIso: '',
  }))
}

/** The day a done step landed, as the page writes it beside its result: "Mon 14 Dec"; '' for none. */
export function stepLandedLabel(landedAtIso: string, now: number): string {
  return landedAtIso ? formatDay(landedAtIso, { nowMs: now }) : ''
}

/** A list of steps up to this long always shows whole. */
export const STEPS_SHOWN_WHOLE = 8
/** A longer one shows its open steps and this many of the latest done ones, then "Show all N". */
export const LATEST_DONE_SHOWN = 3

/**
 * A long project's milestones as the page first shows them, calm: every step still open (to do,
 * at work, next) and the latest few done or skipped ones, by when they landed, else by their place,
 * in the list's order. `hidden` is how many wait behind "Show all N"; a list of up to
 * STEPS_SHOWN_WHOLE steps, or one that would hide only one, shows whole.
 */
export function calmSteps(views: readonly StepView[]): { shown: StepView[]; hidden: number } {
  const over = (view: StepView) => view.state === 'done' || view.state === 'skipped'
  const latest = views
    .map((view, index) => ({ view, index }))
    .filter(({ view }) => over(view))
    .sort((left, right) => ((Date.parse(left.view.landedAtIso) || 0) - (Date.parse(right.view.landedAtIso) || 0)) || left.index - right.index)
    .slice(-LATEST_DONE_SHOWN)
  const kept = new Set(latest.map(({ index }) => index))
  const shown = views.filter((view, index) => !over(view) || kept.has(index))
  const hidden = views.length - shown.length
  return views.length <= STEPS_SHOWN_WHOLE || hidden < 2 ? { shown: [...views], hidden: 0 } : { shown, hidden }
}

/**
 * Whether a task's steps fold into "What Claude was asked" instead of showing as a section: it is
 * over ("What Claude did"), and neither its chat's ticks nor its plan say any step started. The page
 * never writes "What Claude did" over steps nobody ticked; they stay one tap away as what Claude was
 * asked to do, since a done task's dotted "Suggested steps" would read as work left undone.
 */
export function stepsFolded(phase: StepsPhase, views: readonly StepView[]): boolean {
  return phase === 'did' && views.length > 0 && views.every((view) => view.state === 'todo')
}

/**
 * One item of Jo's checklist as his to-do's page draws it, under "Your checklist": its words, a box
 * he ticks, and its date in words: "Due Sun 20 Dec", "Due today", or "Was due Sun 20 Dec" in amber
 * once it has passed. Done items are quiet; a skipped one says so. `index` is its place in the list,
 * which a tick names.
 */
export type ChecklistItemView = { key: string; index: number; text: string; done: boolean; skipped: boolean; due: string; overdue: boolean }

export function checklistItemViews(steps: readonly TodoStep[], now: Date): ChecklistItemView[] {
  return steps.map((step, index) => {
    const done = step.status === 'done'
    const skipped = step.status === 'skipped'
    const due = todoDue(step.dueAtIso, now)
    const day = step.dueAtIso ? dueDateLabel(new Date(Date.parse(step.dueAtIso)), now) : ''
    const open = !done && !skipped
    const words = skipped ? 'Skipped'
      : !due ? ''
        : !open ? day
          : due.overdue ? `Was due ${day}`
            : due.inDays <= 1 ? `Due ${due.label.toLocaleLowerCase()}` : `Due ${day}`
    return { key: `item:${index.toString()}:${step.text}`, index, text: step.text, done, skipped, due: words, overdue: open && Boolean(due?.overdue) }
  })
}

/** How far a checklist has got, after its heading: "1 of 8 done", or "All 8 done" once every item is. */
export function checklistCountWords(progress: ChecklistProgress): string {
  if (progress.next || progress.total === 0) return `${progress.done.toString()} of ${progress.total.toString()} done`
  return progress.total === 1 ? '1 of 1 done' : `All ${progress.total.toString()} done`
}
