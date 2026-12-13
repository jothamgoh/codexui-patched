import type { TodoStep } from '../../../api/chatTasks'
import type { InboxTone } from '../../../utils/notificationActivity'
import type { TaskState } from '../../../utils/tasksView'
import { planProgress, type ChatPlan } from '../chat/plan'

/**
 * A task's steps on its page, as Duet draws them: "Suggested steps" before it starts, "What Claude
 * is doing" while it runs, and "What Claude did" once it is over, each step ticked with a grey
 * result line as it finishes and the one at work spinning blue. Steps nobody ticked on a task that
 * is over never read as done: they fold into "What Claude was asked" (stepsFolded). Kept free of
 * Vue so the tests load it.
 */

/** Where the task's steps stand as a whole, which their heading says. */
export type StepsPhase = 'suggested' | 'doing' | 'did'

/**
 * How one step shows: still to do (a dotted ring), at work while its chat works (spinning blue),
 * waiting on Jo (amber), next while the chat rests (a ring), done (a grey tick), or skipped.
 */
export type StepState = 'todo' | 'working' | 'waiting' | 'current' | 'done' | 'skipped'

export type StepView = { key: string; text: string; result: string; state: StepState }

/**
 * Before the task starts, or for one ticked off without starting, its steps are suggestions. Once
 * started they say what its chat is doing while it works or waits on Jo, and what it did once it
 * is over: ready for review, idle, failed or done.
 */
export function stepsPhase(input: { started: boolean; done: boolean; state: TaskState | null }): StepsPhase {
  if (!input.started) return 'suggested'
  if (input.done) return 'did'
  return input.state === null || input.state === 'started' || input.state === 'working' || input.state === 'needs_ok' || input.state === 'needs_answer' ? 'doing' : 'did'
}

export function stepsHeading(phase: StepsPhase, agent = 'Claude'): string {
  if (phase === 'suggested') return 'Suggested steps'
  return phase === 'doing' ? `What ${agent} is doing` : `What ${agent} did`
}

/**
 * Each step as the page draws it:
 * - the task's own steps, once its chat ticks them with todo_update, each with its result;
 * - failing that, once started, its chat's plan (TodoWrite): mapped onto the task's steps, in the
 *   words Jo reads, when it has as many; else the plan's own steps;
 * - else the task's steps, still to do.
 * The step at work spins while the chat works (`tone`), waits amber while it waits on Jo, and
 * rests as next otherwise.
 */
export function stepViews(input: { steps: readonly TodoStep[]; plan: ChatPlan | null; phase: StepsPhase; tone: InboxTone | null }): StepView[] {
  const current: StepState = input.tone === 'working' ? 'working' : input.tone === 'attention' ? 'waiting' : 'current'
  const own = (state: (step: TodoStep, index: number) => StepState) => input.steps.map((step, index) => ({
    key: `step:${index.toString()}`,
    text: step.text,
    result: state(step, index) === 'done' ? step.result ?? '' : '',
    state: state(step, index),
  }))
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
  }))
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
