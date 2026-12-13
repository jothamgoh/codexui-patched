import { access, readFile, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { TodoItem, TodoResource } from '../api/chatTasks'
import type { ReasoningEffort } from '../types/codex'
import type { ScheduleChatMode, ScheduleRule } from '../types/schedules'
import { clipAtWord } from '../utils/clipText'
import { dayTimeWords, ruleWords } from '../utils/scheduleParts'
import { RUN_NOTIFY_SETTINGS, type RunNotify } from '../utils/turnAlerts'
import { readHomeTimeZone } from './notificationSchedule'
import type { Scheduler } from './scheduler'
import { parseNewSchedule, ScheduleRequestError } from './schedules'
import type { ImportedTodo, TodoStore } from './todoStore'

/**
 * Moves the jobs of the old Scheduled tasks screen, kept in $CODEX_HOME/codexui-automations.json,
 * onto tasks, once. The server does it as it starts, before the scheduler starts, while that file is
 * there; `codexui migrate-automations --dry-run` prints what it would do and writes nothing.
 *
 * - A job that still runs becomes a task in Everything with its schedule: its own rule, prompt and
 *   notify setting, a new chat for each run (its chat, for a job that ran in one), its effort, and
 *   switched on as it was. It counts from the move, so nothing it "missed" runs.
 * - A one-off that ran, or that was paused, becomes a done to-do: its note says when it last ran,
 *   then the start of its prompt, and the chat of its last run is linked.
 * - A job whose schedule the scheduler refuses, such as one running every minute, becomes an open
 *   to-do saying why, with its prompt, for Jo to set a repeat on.
 * - Proposals waiting for an answer, and the run history, stay behind.
 *
 * Then the file is renamed codexui-automations.migrated.json; rolling back is renaming it back and
 * running the build before. Every step can run again: a task keeps its job's id, and a schedule is
 * added only once, so a move cut short finishes at the next start.
 */

export const AUTOMATIONS_STATE_FILENAME = 'codexui-automations.json'
export const MIGRATED_AUTOMATIONS_FILENAME = 'codexui-automations.migrated.json'
/** How much of a job's prompt a to-do's note keeps, after the note's own line. */
export const NOTE_PROMPT_LENGTH = 1000

const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const satisfies readonly ReasoningEffort[]

/** A job as the old screen saved it, with what the move needs. */
type OldJob = {
  id: string
  name: string
  prompt: string
  active: boolean
  /** The chat it ran in each time, for a job that ran in a chat that exists; '' for one that started a new chat each time. */
  chatId: string
  /** Runs once: at runAtIso, or by an RRULE with COUNT=1. */
  oneOff: boolean
  rrule: string
  runAtIso: string
  /** Its next run as the old screen worked it out; '' when it had none. */
  nextRunAtIso: string
  lastRunAtIso: string
  cwd: string
  effort: ReasoningEffort
  notify: RunNotify
  createdAtIso: string
  updatedAtIso: string
}

/** A run of a job, as far as the move needs one: the chat it ran in. */
type OldRun = { jobId: string; threadId: string; startedAtIso: string; finishedAtIso: string }

export type OldScheduledTasks = { jobs: OldJob[]; runs: OldRun[]; pendingProposals: number }

/** What the old file holds: nothing to move, or what it says; `damaged` when it isn't the old screen's state. */
export type OldScheduledTasksFile =
  | { kind: 'missing' }
  | { kind: 'damaged'; error: string }
  | { kind: 'read'; tasks: OldScheduledTasks }

/** A moved job's schedule, as scheduler.create takes it besides its owner. */
export type MovedSchedule = { rule: ScheduleRule; enabled: boolean; chat: ScheduleChatMode; prompt: string | null; effort: ReasoningEffort | null; notify: RunNotify }

/** What one job becomes. */
export type MovedJob = {
  name: string
  /** repeats: a task with a schedule; done: a done to-do; refused: an open to-do whose schedule the scheduler refuses, for `reason`. */
  outcome: 'repeats' | 'done' | 'refused'
  todo: ImportedTodo
  /** The schedule of a job that repeats; null otherwise. */
  schedule: MovedSchedule | null
  /** When it runs, in plain words: "daily at 8:45 AM"; '' for a done one. */
  when: string
  reason: string
}

export type AutomationMigrationPlan = { jobs: MovedJob[]; pendingProposals: number; runs: number }

type Context = { timeZone: string; now: Date }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isoOrEmpty(value: unknown): string {
  const time = Date.parse(text(value))
  return Number.isFinite(time) ? new Date(time).toISOString() : ''
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readJob(value: unknown): OldJob | null {
  const record = asRecord(value)
  const id = text(record?.id)
  if (!record || !id) return null
  const rrule = text(record.rrule).replace(/^RRULE:/iu, '').toUpperCase()
  const effort = REASONING_EFFORTS.find((entry) => entry === record.reasoningEffort)
  const notify = RUN_NOTIFY_SETTINGS.find((entry) => entry === record.notificationPolicy)
  return {
    id,
    name: text(record.name) || 'Scheduled task',
    prompt: text(record.prompt),
    active: record.status !== 'PAUSED',
    chatId: record.kind === 'heartbeat' ? text(record.targetThreadId) : '',
    oneOff: record.scheduleType === 'once' || /(?:^|;)COUNT=1(?:;|$)/u.test(rrule),
    rrule,
    runAtIso: isoOrEmpty(record.runAtIso),
    nextRunAtIso: isoOrEmpty(record.nextRunAtIso),
    lastRunAtIso: isoOrEmpty(record.lastRunAtIso),
    cwd: text(record.cwd),
    // As the old screen read them: xhigh and always unless set.
    effort: effort ?? 'xhigh',
    notify: notify ?? 'always',
    createdAtIso: isoOrEmpty(record.createdAtIso),
    updatedAtIso: isoOrEmpty(record.updatedAtIso),
  }
}

function readRun(value: unknown): OldRun | null {
  const record = asRecord(value)
  const jobId = text(record?.automationId)
  if (!record || !jobId) return null
  return { jobId, threadId: text(record.threadId), startedAtIso: isoOrEmpty(record.startedAtIso), finishedAtIso: isoOrEmpty(record.finishedAtIso) }
}

/** The old state from its file's text; null when it isn't the old screen's state at all. */
export function parseOldScheduledTasks(raw: string): OldScheduledTasks | null {
  let record: Record<string, unknown> | null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!record) return null
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  const seen = new Set<string>()
  return {
    jobs: list(record.tasks).map(readJob).filter((job): job is OldJob => job !== null && !seen.has(job.id) && Boolean(seen.add(job.id))),
    runs: list(record.runs).map(readRun).filter((run): run is OldRun => run !== null),
    pendingProposals: list(record.proposals).filter((proposal) => asRecord(proposal)?.status === 'pending').length,
  }
}

export async function readOldScheduledTasks(codexHome: string): Promise<OldScheduledTasksFile> {
  let raw: string
  try {
    raw = await readFile(join(codexHome, AUTOMATIONS_STATE_FILENAME), 'utf8')
  } catch (error) {
    if (asRecord(error)?.code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'damaged', error: errorMessage(error) }
  }
  const tasks = parseOldScheduledTasks(raw)
  return tasks ? { kind: 'read', tasks } : { kind: 'damaged', error: 'it is not JSON the Scheduled tasks screen wrote' }
}

/** A prompt as a to-do's note keeps it, after `line`: what its runs were asked to do. */
function noteWithPrompt(line: string, prompt: string): string {
  return prompt ? `${line} Each run was asked:\n\n${clipAtWord(prompt, NOTE_PROMPT_LENGTH)}` : line
}

/** Where a task's runs go, in the words its note uses. */
function chatWords(chat: ScheduleChatMode, rule: ScheduleRule): string {
  if (chat === 'same') return 'in its own chat'
  return rule.kind === 'once' ? 'in a new chat' : 'in a new chat each time'
}

/** What one job becomes, as of `context.now`. */
function moveJob(job: OldJob, runs: readonly OldRun[], context: Context): MovedJob {
  const nowIso = context.now.toISOString()
  const base = { text: job.name, cwd: job.cwd || null, dueAtIso: null, follow: false, id: job.id, createdAtIso: job.createdAtIso || nowIso }
  if (job.oneOff && (job.lastRunAtIso || !job.active)) {
    const last = runs.filter((run) => run.jobId === job.id).sort((left, right) => right.startedAtIso.localeCompare(left.startedAtIso))[0]
    const ranAtIso = job.lastRunAtIso || last?.startedAtIso || ''
    const line = ranAtIso ? `It last ran ${dayTimeWords(ranAtIso, context.timeZone)}, before it moved here from Scheduled tasks.` : 'It never ran before it moved here from Scheduled tasks.'
    const resources: TodoResource[] = last?.threadId
      ? [{ label: null, detail: last.startedAtIso ? `Its last run, ${dayTimeWords(last.startedAtIso, context.timeZone)}` : 'Its last run', link: { kind: 'chat', target: last.threadId } }]
      : []
    return {
      name: job.name,
      outcome: 'done',
      todo: { ...base, note: noteWithPrompt(line, job.prompt), resources, threadId: null, completedAtIso: last?.finishedAtIso || ranAtIso || job.updatedAtIso || nowIso },
      schedule: null,
      when: '',
      reason: '',
    }
  }
  const chat: ScheduleChatMode = job.chatId ? 'same' : 'fresh'
  const rule: ScheduleRule = job.oneOff ? { kind: 'once', atIso: job.nextRunAtIso || job.runAtIso } : { kind: 'repeat', rrule: job.rrule }
  const schedule: MovedSchedule = {
    rule,
    enabled: job.active,
    chat,
    prompt: job.prompt || null,
    // A chat that exists keeps its own effort.
    effort: chat === 'fresh' ? job.effort : null,
    notify: job.notify,
  }
  try {
    parseNewSchedule({ owner: { kind: 'task', todoId: job.id }, ...schedule }, context)
  } catch (error) {
    if (!(error instanceof ScheduleRequestError)) throw error
    const line = `Its schedule couldn't move here from Scheduled tasks: ${error.message} Setting a repeat that runs it again is yours to do.`
    return {
      name: job.name,
      outcome: 'refused',
      todo: { ...base, note: noteWithPrompt(line, job.prompt), threadId: null, completedAtIso: null },
      schedule: null,
      when: '',
      reason: error.message,
    }
  }
  const when = ruleWords(rule, context.timeZone)
  const paused = job.active ? '' : ' Its repeat is off, as the job was paused.'
  return {
    name: job.name,
    outcome: 'repeats',
    // A job that ran in a chat of its own runs there still: the task rests done between runs, as a run with nothing new leaves it.
    todo: { ...base, note: `It runs ${when}, ${chatWords(chat, rule)}, and each run's result waits here for you to look over. It moved here from Scheduled tasks.${paused}`, threadId: job.chatId || null, completedAtIso: job.chatId ? nowIso : null },
    schedule,
    when,
    reason: '',
  }
}

/** What moving the old scheduled tasks would do, as of `context.now`; writes nothing. */
export function planAutomationMigration(tasks: OldScheduledTasks, context: Context): AutomationMigrationPlan {
  return { jobs: tasks.jobs.map((job) => moveJob(job, tasks.runs, context)), pendingProposals: tasks.pendingProposals, runs: tasks.runs.length }
}

function quoted(jobs: readonly MovedJob[]): string {
  return jobs.map((job) => `"${job.name}"`).join(', ')
}

/** "1 run", "8 runs". */
function count(amount: number, thing: string): string {
  return `${amount.toString()} ${thing}${amount === 1 ? '' : 's'}`
}

/** The plan in a few lines, names and counts only: never a prompt or a folder. */
export function describeAutomationMigration(plan: AutomationMigrationPlan): string[] {
  const lines = [`${count(plan.jobs.length, 'scheduled task')} to move:`]
  for (const job of plan.jobs) {
    const { schedule } = job
    if (schedule) {
      lines.push(`- "${job.name}": a task in Everything that repeats ${job.when}${schedule.enabled ? '' : ' (switched off)'}, ${schedule.chat === 'fresh' ? 'a new chat each run' : 'in its own chat'}${schedule.effort ? `, effort ${schedule.effort}` : ''}, alerts ${schedule.notify}, its prompt kept, ${job.todo.cwd ? 'in its folder' : 'no folder'}, no chat following it.`)
    } else if (job.outcome === 'done') {
      lines.push(`- "${job.name}": a done to-do in Resolved, ${job.todo.resources?.length ? 'its last run\'s chat linked' : 'no run to link'}.`)
    } else {
      lines.push(`- "${job.name}": an open to-do; its schedule can't come too: ${job.reason}`)
    }
  }
  lines.push(`Left behind: ${count(plan.pendingProposals, 'pending proposal')} and ${count(plan.runs, 'past run')}, in ${MIGRATED_AUTOMATIONS_FILENAME}.`)
  return lines
}

/** What `codexui migrate-automations --dry-run` prints for `codexHome`: the plan, read and never written. */
export async function dryRunAutomationMigration(codexHome: string, now = new Date()): Promise<string> {
  const file = await readOldScheduledTasks(codexHome)
  if (file.kind === 'missing') return `No ${AUTOMATIONS_STATE_FILENAME} in ${codexHome}: nothing to move.`
  if (file.kind === 'damaged') return `${AUTOMATIONS_STATE_FILENAME} in ${codexHome} can't be read, so nothing would move: ${file.error}.`
  const timeZone = readHomeTimeZone(codexHome)
  const plan = planAutomationMigration(file.tasks, { timeZone, now })
  return [`Dry run on ${codexHome}, on ${timeZone} time; nothing was written.`, ...describeAutomationMigration(plan)].join('\n')
}

type MigrationOptions = {
  codexHome: string
  todos: Pick<TodoStore, 'importTodo'>
  scheduler: Pick<Scheduler, 'ownsSchedules' | 'read' | 'create'>
  /** Tells open pages the to-dos changed. */
  publishTodos: (todos: TodoItem[]) => void
  /** The home time zone, whose clock the schedules run on. */
  timeZone: string
  now?: () => Date
  log?: (line: string) => void
}

/**
 * Moves the old scheduled tasks, if their file is there: the server's start does this before the
 * scheduler starts. A damaged file is reported and left alone; so is everything while another
 * CodexUI process runs the schedules, which moves them itself. Answers what moved; null when nothing did.
 */
export async function migrateAutomations(options: MigrationOptions): Promise<AutomationMigrationPlan | null> {
  const { codexHome, todos, scheduler, publishTodos, timeZone } = options
  const log = options.log ?? ((line: string) => console.log(line))
  const file = await readOldScheduledTasks(codexHome)
  if (file.kind === 'missing') return null
  if (file.kind === 'damaged') {
    log(`[schedules] ${AUTOMATIONS_STATE_FILENAME} can't be read, so its scheduled tasks weren't moved: ${file.error}. Fix it or move it aside.`)
    return null
  }
  if (!(await scheduler.ownsSchedules())) {
    log('[schedules] Another CodexUI process runs the schedules here; it moves the old scheduled tasks.')
    return null
  }
  const plan = planAutomationMigration(file.tasks, { timeZone, now: (options.now ?? (() => new Date()))() })
  const owned = new Set((await scheduler.read()).schedules.flatMap((schedule) => schedule.owner.kind === 'task' ? [schedule.owner.todoId] : []))
  let added: TodoItem[] | null = null
  for (const job of plan.jobs) {
    const imported = await todos.importTodo(job.todo)
    if (imported.added) added = imported.todos
    if (job.schedule && !owned.has(job.todo.id)) await scheduler.create({ owner: { kind: 'task', todoId: job.todo.id }, ...job.schedule })
  }
  if (added) publishTodos(added)
  const target = join(codexHome, MIGRATED_AUTOMATIONS_FILENAME)
  // A file moved before, then put back by hand, is kept: the newer one takes another name.
  const taken = await access(target).then(() => true, () => false)
  const moved = taken ? join(codexHome, `codexui-automations.migrated-${Date.now().toString()}.json`) : target
  await rename(join(codexHome, AUTOMATIONS_STATE_FILENAME), moved)
  const of = (outcome: MovedJob['outcome']) => plan.jobs.filter((job) => job.outcome === outcome)
  const parts = [
    ...of('repeats').map((job) => `"${job.name}" repeats ${job.when}`),
    ...(of('done').length > 0 ? [`done: ${quoted(of('done'))}`] : []),
    ...(of('refused').length > 0 ? [`to-dos whose schedule couldn't come: ${quoted(of('refused'))}`] : []),
  ]
  log(`[schedules] Moved ${count(plan.jobs.length, 'scheduled task')} onto tasks${parts.length > 0 ? `: ${parts.join('; ')}` : ''}. Left ${count(plan.pendingProposals, 'pending proposal')} and ${count(plan.runs, 'run')} in ${basename(moved)}.`)
  return plan
}
