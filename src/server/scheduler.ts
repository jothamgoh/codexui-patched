import type { ReasoningEffort } from '../types/codex'
import { RUN_PART_HEADS, SCHEDULES_UPDATED_METHOD, type Schedule, type ScheduleOwner, type ScheduleRun, type SchedulesData, type SchedulesSnapshot } from '../types/schedules'
import { failedReplyTitle } from '../utils/notificationText'
import { plainErrorText } from '../utils/plainErrors'
import { RUN_TURN_TAG, type RunTurnTag } from '../utils/turnAlerts'
import { deliveryAfterSend, type ChatMailbox, type MailPart, type MailSource, type MailTurn } from './chatMailbox'
import type { ProcessLease } from './processLease'
import { SCHEDULE_ALERT_METHOD, type ScheduleAlert } from './scheduleAlert'
import { dueOccurrence, ScheduleRuleError } from './scheduleRules'
import {
  addSchedule,
  applyDefaultOnce,
  applySchedulePatch,
  applySettingsPatch,
  changeRun,
  claimRun,
  isOpenRun,
  latestClaims,
  nextRunIso,
  parseNewSchedule,
  removeSchedules,
  ScheduleRequestError,
  snapshotOf,
  type RunDraft,
  type ScheduleStore,
  type SchedulesState,
  type StateChange,
} from './schedules'
import type { StartedTask, StartTaskInput } from './todoTool'
import type { TodoStore, TodoStoreChange } from './todoStore'

/**
 * Runs schedules (see types/schedules.ts). A timer checks the clock at the start of every minute, in
 * the one process holding the scheduler's lease. A due occurrence is claimed, written to the run log,
 * before anything runs, so no occurrence runs twice, restart or not. A run either messages a chat that
 * exists, through the chat mailbox, which waits for the chat to be idle and starts the reply on the
 * chat's own model and effort, or at its owner's effort when that is more (a check-in's); or starts
 * the task in a new chat. The reply is followed by its turn
 * id: its completion alone carries the run's tag (codexuiRun), so the reply alerts under the run's
 * title and notify setting. A run with no reply to alert for, a failed start, alerts on its own.
 */

export const DAILY_RUN_LIMIT = 48
/** A started run with no end after this has failed. */
export const RUN_TIMEOUT_MS = 6 * 60 * 60_000

const MINUTE_MS = 60_000
/** Checks land just after each minute starts. */
const MINUTE_SLACK_MS = 50
/** The first check waits for the chat backends to start. */
const DEFAULT_START_DELAY_MS = 30_000
const REMEMBERED_COMPLETIONS = 200
const FALLBACK_LABEL: RunLabel = { title: 'Scheduled run', url: '/#/' }

const REASONS = {
  missed: "CodexUI wasn't running in time to start it.",
  overlap: 'The previous run was still going.',
  busy: 'Its chat stayed busy until it was too late to start.',
  switchedOff: 'Its schedule was switched off before it started.',
  limit: `${DAILY_RUN_LIMIT.toString()} runs had started today, the daily limit.`,
  restartedRunning: 'CodexUI restarted while it ran.',
  restartedStarting: 'CodexUI restarted before its chat started.',
  timedOut: 'Its reply had not ended after 6 hours.',
  neverStarted: 'Its chat had not started after 6 hours.',
  noTurn: 'Its chat took the message but named no reply to follow.',
  stopped: 'The reply was stopped.',
} as const

/** Where a run goes. */
export type RunTarget =
  /** A chat that exists: the run's message waits in the chat mailbox until the chat is idle. */
  | { kind: 'chat'; threadId: string }
  /** A new chat for the task, through todoTool.startTask. */
  | { kind: 'newChat'; start: StartTaskInput }

/** The title a run alerts under, such as "Check-in · Work", and the page its alerts open (a /#/ route). */
export type RunLabel = { title: string; url: string }

/**
 * What one kind of owner, task repeats or check-ins, decides about its schedules' runs; the scheduler
 * does the rest. Each kind has one adapter (Scheduler.addOwner); a schedule whose kind has none waits.
 */
export type ScheduleOwnerAdapter = {
  kind: ScheduleOwner['kind']
  /** How late a run may start (TASK_GRACE_MS, CHECK_IN_GRACE_MS); later, it is missed, or skipped while waiting. */
  graceMs: number
  /**
   * At least this effort for a run's reply in a chat that exists, as the chat mailbox applies it: the
   * chat's next message brings its own effort back. Left out, the reply runs on the chat's own.
   */
  effort?: ReasoningEffort
  describe: (schedule: Schedule) => Promise<RunLabel>
  /** Where a due run goes. Throws, with a message for Jo, when it can't go: the run fails and alerts. */
  target: (schedule: Schedule, run: ScheduleRun) => Promise<RunTarget>
  /**
   * A run's message to its chat, after the [Repeat] or [Check-in] head, built each time the mailbox
   * is about to send it; null holds it back for now, until its deadline.
   */
  message: (schedule: Schedule, run: ScheduleRun) => Promise<string | null>
  /**
   * Called once a run's message has started a reply in its chat, and only then: a task's run opens
   * its task again here, so a run that never starts leaves the task as it was.
   */
  started?: (schedule: Schedule, run: ScheduleRun) => Promise<void>
  /**
   * The tag a run's own reply alerts under, from the reply's last message and how the reply ended
   * (its turn's status); the run's own tag when left out. A check-in alerts with its reply's first
   * line, and not at all for "nothing".
   */
  replyTag?: (tag: RunTurnTag, reply: string, run: { runId: string; status: string }) => RunTurnTag
}

/** A run whose reply runs now, in this process. */
export type ActiveRun = { runId: string; scheduleId: string; owner: ScheduleOwner['kind'] }

type Timers = { setTimeout: (callback: () => void, delayMs: number) => { unref?: () => unknown }; clearTimeout: (timer: never) => void }

export type SchedulerOptions = {
  store: ScheduleStore
  /** codexui-scheduler.lock: only its holder runs schedules or changes them. */
  lease: ProcessLease
  /** Sends runs' messages to chats that exist; the scheduler is one of its sources. */
  mailbox: Pick<ChatMailbox, 'addSource' | 'wake'>
  /** A task's schedule needs the task; a deleted task's schedules are deleted. */
  todos: Pick<TodoStore, 'list' | 'subscribe'>
  startTask: (input: StartTaskInput) => Promise<StartedTask>
  /** Tells open pages, and the notification router, what changed. */
  publish: (method: string, params: unknown) => void
  /** The home time zone: the quiet-hours setting's. */
  timeZone: () => string
  now?: () => number
  timers?: Timers
  startDelayMs?: number
  log?: (line: string) => void
}

/** How a reply ended, from its `turn/completed`. */
type Ending = { status: string; error: string }

/** A started run's reply, matched by its turn id; `shared` when the reply answers more than the run. */
type LiveRun = ActiveRun & { threadId: string; turnId: string; shared: boolean; tag: RunTurnTag }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The last message a finished reply carries (Claude chats send it with the completion); '' when none. */
function lastReplyText(turn: Record<string, unknown> | null): string {
  const items = Array.isArray(turn?.items) ? turn.items : []
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = asRecord(items[index])
    if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) return item.text
  }
  return ''
}

const dayFormats = new Map<string, Intl.DateTimeFormat>()

/** The calendar day, YYYY-MM-DD, in `timeZone`. */
function dayOf(instantMs: number, timeZone: string): string {
  let format = dayFormats.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dayFormats.set(timeZone, format)
  }
  return format.format(instantMs)
}

/** A finished reply's run status. */
function endingPatch(ending: Ending, nowIso: string): Partial<ScheduleRun> {
  if (ending.status === 'failed') return { status: 'failed', reason: ending.error || 'The reply failed.', finishedAtIso: nowIso }
  if (ending.status === 'interrupted') return { status: 'interrupted', reason: REASONS.stopped, finishedAtIso: nowIso }
  return { status: 'finished', reason: '', finishedAtIso: nowIso }
}

export class Scheduler {
  private readonly store: ScheduleStore
  private readonly lease: ProcessLease
  private readonly mailbox: Pick<ChatMailbox, 'wake'>
  private readonly todos: SchedulerOptions['todos']
  private readonly startTask: SchedulerOptions['startTask']
  private readonly publish: SchedulerOptions['publish']
  private readonly timeZone: () => string
  private readonly now: () => number
  private readonly timers: Timers
  private readonly startDelayMs: number
  private readonly log: (line: string) => void
  private readonly owners = new Map<ScheduleOwner['kind'], ScheduleOwnerAdapter>()
  /** Runs whose reply runs now, by run id. */
  private readonly live = new Map<string, LiveRun>()
  /** Runs being started by this process: claimed, their chat not yet known. */
  private readonly starting = new Set<string>()
  /** Each run's title and link, once asked for. */
  private readonly labels = new Map<string, RunLabel>()
  /** Runs whose message the mailbox may be sending, with their schedule as it was. */
  private readonly sending = new Map<string, Schedule>()
  /** Replies that ended lately, by chat and turn, for a run that learns its turn id after its reply ended. */
  private readonly endings = new Map<string, Ending>()
  /** Each schedule's next occurrence, while its claims and settings stay as they were, so a check costs nothing. */
  private readonly nextDue = new Map<string, { key: string; atMs: number }>()
  private readonly background = new Set<Promise<unknown>>()
  private readonly logged = new Set<string>()
  private holding = false
  private disposed = false
  private timer: ReturnType<Timers['setTimeout']> | null = null
  private checks: Promise<void> = Promise.resolve()
  private unsubscribeTodos: (() => void) | null = null

  constructor(options: SchedulerOptions) {
    this.store = options.store
    this.lease = options.lease
    this.mailbox = options.mailbox
    this.todos = options.todos
    this.startTask = options.startTask
    this.publish = options.publish
    this.timeZone = options.timeZone
    this.now = options.now ?? Date.now
    this.timers = options.timers ?? (globalThis as unknown as Timers)
    this.startDelayMs = options.startDelayMs ?? DEFAULT_START_DELAY_MS
    this.log = options.log ?? ((line: string) => console.log(line))
    options.mailbox.addSource(this.mail)
  }

  /** Lets schedules of the adapter's kind run. */
  addOwner(adapter: ScheduleOwnerAdapter): void {
    this.owners.set(adapter.kind, adapter)
  }

  /**
   * Whether this process runs the schedules, taking the lease when it is free: what a one-time
   * change made before start() asks first, such as moving the old scheduled tasks.
   */
  ownsSchedules(): Promise<boolean> {
    return this.holdLease()
  }

  /** Takes the lease if it is free, follows task deletions, and checks the clock every minute from then on. */
  async start(): Promise<void> {
    this.unsubscribeTodos ??= this.todos.subscribe((change) => this.todoChanged(change))
    await this.holdLease()
    this.arm(this.startDelayMs)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) this.timers.clearTimeout(this.timer as never)
    this.timer = null
    this.unsubscribeTodos?.()
    this.unsubscribeTodos = null
    this.lease.release()
  }

  /** Waits for the work the scheduler does in the background: runs starting, replies being recorded. */
  async settled(): Promise<void> {
    while (this.background.size > 0) await Promise.all([...this.background])
  }

  // ── Reading and changing schedules ──────────────────────────────────────

  async read(): Promise<SchedulesSnapshot> {
    return this.snapshot(await this.store.read())
  }

  /** Adds a schedule (parseNewSchedule); a task's schedule needs the task. Throws ScheduleRequestError. */
  async create(input: unknown): Promise<{ schedule: Schedule; snapshot: SchedulesSnapshot }> {
    await this.holdLeaseOrRefuse()
    const schedule = parseNewSchedule(input, this.context())
    if (schedule.owner.kind === 'task') {
      const { todoId } = schedule.owner
      if (!(await this.todos.list()).some((todo) => todo.id === todoId)) throw new ScheduleRequestError(`No to-do has the id ${todoId}.`, 404)
    }
    const saved = await this.save((state) => ({ state: addSchedule(state, schedule), result: schedule }))
    return { schedule, snapshot: this.snapshot(saved?.state ?? await this.store.read()) }
  }

  /**
   * Adds a schedule (parseNewSchedule) the first time the default `name` is asked for, unless its
   * owner has one already; either way `name` is applied for good (applyDefaultOnce), so the user
   * switching it off later sticks. Answers the schedule added, or null. Throws ScheduleRequestError.
   */
  async addDefaultOnce(name: string, input: unknown): Promise<Schedule | null> {
    await this.holdLeaseOrRefuse()
    const schedule = parseNewSchedule(input, this.context())
    const saved = await this.save((state) => applyDefaultOnce(state, name, schedule))
    return saved?.result ?? null
  }

  /** Changes a schedule (applySchedulePatch). Throws ScheduleRequestError. */
  async update(id: string, patch: unknown): Promise<{ schedule: Schedule; snapshot: SchedulesSnapshot }> {
    await this.holdLeaseOrRefuse()
    const context = this.context()
    const found: { schedule: Schedule | null } = { schedule: null }
    const saved = await this.save((state) => {
      const current = this.findSchedule(state, id)
      const schedule = applySchedulePatch(current, patch, context)
      found.schedule = schedule
      if (schedule === current) return null
      return { state: { ...state, schedules: state.schedules.map((entry) => (entry === current ? schedule : entry)) }, result: schedule }
    })
    this.nextDue.delete(id)
    if (saved) return { schedule: saved.result, snapshot: this.snapshot(saved.state) }
    return { schedule: found.schedule ?? this.findSchedule(await this.store.read(), id), snapshot: await this.read() }
  }

  /** Deletes a schedule and its runs; a run waiting for its chat goes nowhere. */
  async delete(id: string): Promise<SchedulesSnapshot> {
    await this.holdLeaseOrRefuse()
    const saved = await this.save((state) => {
      this.findSchedule(state, id)
      return { state: removeSchedules(state, new Set([id])), result: null }
    })
    this.forget(new Set([id]))
    return saved ? this.snapshot(saved.state) : this.read()
  }

  /** Deletes the schedules of a task or channel that is gone; null when it had none. */
  async deleteOwnedBy(owner: ScheduleOwner): Promise<SchedulesSnapshot | null> {
    await this.holdLeaseOrRefuse()
    const key = JSON.stringify(owner)
    const saved = await this.save((state) => {
      const ids = new Set(state.schedules.filter((schedule) => JSON.stringify(schedule.owner) === key).map((schedule) => schedule.id))
      return ids.size > 0 ? { state: removeSchedules(state, ids), result: ids } : null
    })
    if (!saved) return null
    this.forget(saved.result)
    return this.snapshot(saved.state)
  }

  async updateSettings(patch: unknown): Promise<SchedulesSnapshot> {
    await this.holdLeaseOrRefuse()
    const saved = await this.save((state) => {
      const settings = applySettingsPatch(state.settings, patch)
      return settings.chatOffers === state.settings.chatOffers ? null : { state: { ...state, settings }, result: null }
    })
    return saved ? this.snapshot(saved.state) : this.read()
  }

  /**
   * Runs a schedule now, by hand, as Jo's "Run now", switched on or not: refused while its last run
   * is still going. It counts toward no daily limit, and the schedule's own times stay as they were.
   */
  async runNow(id: string): Promise<ScheduleRun> {
    await this.holdLeaseOrRefuse()
    const schedule = this.findSchedule(await this.store.read(), id)
    const owner = this.owners.get(schedule.owner.kind)
    if (!owner) throw new ScheduleRequestError(`This CodexUI can't run ${schedule.owner.kind} schedules yet.`, 409)
    const nowMs = this.now()
    const run = await this.claim(schedule, {
      scheduleId: id,
      occurrenceIso: new Date(nowMs).toISOString(),
      trigger: 'manual',
      status: 'waiting',
      reason: '',
      deadlineIso: new Date(nowMs + owner.graceMs).toISOString(),
    })
    if (!run || run.status !== 'waiting') throw new ScheduleRequestError('Its last run is still going.', 409)
    this.dispatch(schedule, owner, run)
    return run
  }

  /**
   * Whether a schedule's run is about to send its message: claimed and still waiting for it to go
   * out, due now and not yet claimed, or due within `soonMs`. False for one switched off, and in a
   * process that doesn't run the schedules. The morning brief asks, to stand in for the summary
   * quiet hours would send at the same moment.
   */
  async runsSoon(scheduleId: string, soonMs: number): Promise<boolean> {
    if (!this.holding) return false
    const state = await this.store.read()
    const schedule = state.schedules.find((entry) => entry.id === scheduleId)
    const owner = schedule ? this.owners.get(schedule.owner.kind) : undefined
    if (!schedule?.enabled || !owner) return false
    if (state.runs.some((run) => run.scheduleId === scheduleId && run.status === 'waiting' && run.delivery?.state !== 'failed')) return true
    const nowMs = this.now()
    const { lastIso, ruleIso } = latestClaims(state.runs, schedule.id)
    const claimedIso = lastIso && lastIso > schedule.enabledAtIso ? lastIso : schedule.enabledAtIso
    try {
      const due = dueOccurrence(schedule.rule, new Date(nowMs), claimedIso, owner.graceMs, {
        timeZone: this.timeZone(),
        startIso: schedule.ruleStartIso,
        anchorIso: ruleIso && ruleIso >= schedule.ruleStartIso ? ruleIso : null,
      })
      if (due.kind === 'run') return true
      return due.kind === 'none' && due.nextIso !== null && Date.parse(due.nextIso) - nowMs <= soonMs
    } catch {
      return false
    }
  }

  /** The scheduled run whose reply runs in this chat now, if any: a check-in, for instance, during which some tools refuse. */
  activeRun(threadId: string): ActiveRun | null {
    for (const live of this.live.values()) {
      if (live.threadId === threadId) return { runId: live.runId, scheduleId: live.scheduleId, owner: live.owner }
    }
    return null
  }

  // ── The clock ────────────────────────────────────────────────────────────

  /** One check of the clock: settles runs that waited or ran too long, then runs what is due. */
  tick(): Promise<void> {
    this.checks = this.checks
      .then(() => this.check())
      .catch((error: unknown) => this.log(`[scheduler] A check failed: ${errorMessage(error)}`))
    return this.checks
  }

  private async check(): Promise<void> {
    if (this.disposed || !(await this.holdLease())) return
    await this.settleOverdue()
    const timeZone = this.timeZone()
    const state = await this.store.read()
    for (const schedule of state.schedules) {
      if (this.disposed) return
      await this.checkSchedule(schedule, state, timeZone).catch(async (error: unknown) => {
        const message = errorMessage(error)
        if (!this.logOnce(`check:${schedule.id}:${message}`, `[scheduler] Could not check schedule ${schedule.id}: ${message}`)) return
        if (error instanceof ScheduleRuleError) {
          const label = await this.labelOf(schedule, null)
          this.alert({ title: `${label.title} can't run`, body: message, url: label.url, tag: `codexui-schedule:${schedule.id}` })
        }
      })
    }
  }

  private arm(delayMs: number): void {
    if (this.disposed) return
    this.timer = this.timers.setTimeout(() => {
      this.timer = null
      void this.tick()
        .then(() => this.arm(MINUTE_MS - (this.now() % MINUTE_MS) + MINUTE_SLACK_MS))
        .catch((error: unknown) => this.log(`[scheduler] Could not set the next check: ${errorMessage(error)}`))
    }, delayMs)
    this.timer.unref?.()
  }

  private async checkSchedule(schedule: Schedule, state: SchedulesState, timeZone: string): Promise<void> {
    if (!schedule.enabled) return
    const owner = this.owners.get(schedule.owner.kind)
    if (!owner) {
      this.logOnce(`owner:${schedule.owner.kind}`, `[scheduler] Nothing runs ${schedule.owner.kind} schedules here yet; they wait.`)
      return
    }
    const nowMs = this.now()
    const { lastIso, ruleIso } = latestClaims(state.runs, schedule.id)
    // Nothing from before the schedule was switched on runs.
    const claimedIso = lastIso && lastIso > schedule.enabledAtIso ? lastIso : schedule.enabledAtIso
    const key = `${schedule.updatedAtIso}|${claimedIso}|${timeZone}`
    const next = this.nextDue.get(schedule.id)
    if (next?.key === key && nowMs < next.atMs) return
    const due = dueOccurrence(schedule.rule, new Date(nowMs), claimedIso, owner.graceMs, {
      timeZone,
      startIso: schedule.ruleStartIso,
      anchorIso: ruleIso && ruleIso >= schedule.ruleStartIso ? ruleIso : null,
    })
    if (due.kind === 'none') {
      this.nextDue.set(schedule.id, { key, atMs: due.nextIso ? Date.parse(due.nextIso) : Number.POSITIVE_INFINITY })
      return
    }
    this.nextDue.delete(schedule.id)
    const draft: RunDraft = { scheduleId: schedule.id, occurrenceIso: due.occurrenceIso, trigger: 'schedule', status: 'missed', reason: REASONS.missed, deadlineIso: due.occurrenceIso }
    if (due.kind === 'missed') {
      await this.save((current) => claimRun(current, draft, this.nowIso()))
      return
    }
    const run = await this.claim(schedule, { ...draft, status: 'waiting', reason: '', deadlineIso: due.deadlineIso })
    if (run?.status === 'waiting') this.dispatch(schedule, owner, run)
  }

  /**
   * Writes the run before anything runs: skipped instead while the schedule's last run is open, or
   * once the day's limit of scheduled runs is reached, which alerts once that day. Null when the
   * occurrence was claimed already.
   */
  private async claim(schedule: Schedule, draft: RunDraft): Promise<ScheduleRun | null> {
    const nowIso = this.nowIso()
    const today = dayOf(this.now(), this.timeZone())
    const limit = { reached: false }
    const saved = await this.save((state) => {
      if (state.runs.some((run) => run.scheduleId === schedule.id && isOpenRun(run))) {
        return draft.trigger === 'manual' ? null : claimRun(state, { ...draft, status: 'skipped', reason: REASONS.overlap }, nowIso)
      }
      if (draft.trigger === 'manual') return claimRun(state, draft, nowIso)
      const daily = state.daily.date === today ? state.daily : { date: today, runs: 0, alerted: false }
      if (daily.runs < DAILY_RUN_LIMIT) {
        const claimed = claimRun(state, draft, nowIso)
        return claimed && { ...claimed, state: { ...claimed.state, daily: { ...daily, runs: daily.runs + 1 } } }
      }
      const skipped = claimRun(state, { ...draft, status: 'skipped', reason: REASONS.limit }, nowIso)
      limit.reached = Boolean(skipped) && !daily.alerted
      return skipped && { ...skipped, state: { ...skipped.state, daily: { ...daily, alerted: true } } }
    })
    if (limit.reached) {
      this.alert({
        title: 'Scheduled runs stopped for today',
        body: `${DAILY_RUN_LIMIT.toString()} runs started today, the most CodexUI starts in a day. The rest of today's runs are skipped.`,
        url: '/#/',
        tag: `codexui-schedule-limit:${today}`,
      })
    }
    return saved?.result ?? null
  }

  /** Settles runs that waited or ran too long: a message its chat never took in time, a reply with no end. */
  private async settleOverdue(): Promise<void> {
    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const settledRuns: ScheduleRun[] = []
    const saved = await this.save((state) => {
      const schedules = new Map(state.schedules.map((schedule) => [schedule.id, schedule]))
      let changed = false
      const runs = state.runs.map((run): ScheduleRun => {
        const settle = (status: ScheduleRun['status'], reason: string): ScheduleRun => {
          changed = true
          const settled = { ...run, status, reason, finishedAtIso: nowIso }
          settledRuns.push(settled)
          return settled
        }
        if (run.status === 'waiting' && run.delivery?.state === 'waiting') {
          // A run Jo asked for goes, switched on or not.
          if (run.trigger === 'schedule' && schedules.get(run.scheduleId)?.enabled === false) return settle('skipped', REASONS.switchedOff)
          if (Date.parse(run.deadlineIso) <= nowMs) return settle('skipped', REASONS.busy)
        }
        if (run.status === 'waiting' && !run.delivery && Date.parse(run.createdAtIso) + RUN_TIMEOUT_MS <= nowMs) return settle('failed', REASONS.neverStarted)
        if (run.status === 'started' && Date.parse(run.startedAtIso ?? run.createdAtIso) + RUN_TIMEOUT_MS <= nowMs) return settle('failed', REASONS.timedOut)
        return run
      })
      return changed ? { state: { ...state, runs }, result: schedules } : null
    })
    for (const run of settledRuns) {
      const schedule = saved?.result.get(run.scheduleId)
      if (schedule && run.status === 'failed') await this.alertFailure(schedule, run)
      this.settledInMemory(run.id)
    }
  }

  // ── Running ──────────────────────────────────────────────────────────────

  private dispatch(schedule: Schedule, owner: ScheduleOwnerAdapter, run: ScheduleRun): void {
    this.starting.add(run.id)
    this.inBackground(`starting run ${run.id}`, this.startRun(schedule, owner, run).finally(() => this.starting.delete(run.id)))
  }

  private async startRun(schedule: Schedule, owner: ScheduleOwnerAdapter, run: ScheduleRun): Promise<void> {
    try {
      await this.labelOf(schedule, run.id)
      const target = await owner.target(schedule, run)
      if (target.kind === 'chat') {
        await this.save((state) => changeRun(state, run.id, (current) => (
          current.status === 'waiting' ? { threadId: target.threadId, delivery: { state: 'waiting', attempts: 0, lastError: '' } } : {}
        )))
        this.mailbox.wake(target.threadId)
        return
      }
      const started = await this.startTask(target.start)
      this.follow(schedule, run.id, started.threadId, started.turnId, false)
      await this.recordStart(run.id, started.threadId, started.turnId)
    } catch (error) {
      await this.failRun(schedule, run.id, errorMessage(error))
    }
  }

  /**
   * Follows a run's reply from now on: called before anything awaits, so its completion can't slip
   * past. A reply that ended already is too late to tag; recordStart records how it ended.
   */
  private follow(schedule: Schedule, runId: string, threadId: string, turnId: string, shared: boolean): void {
    if (!turnId || this.endings.has(`${threadId}\n${turnId}`)) return
    const title = this.labels.get(runId)?.title ?? FALLBACK_LABEL.title
    this.live.set(runId, { runId, scheduleId: schedule.id, owner: schedule.owner.kind, threadId, turnId, shared, tag: { notify: schedule.notify, title } })
  }

  /**
   * Records that the run's message started a reply: started, or settled already when that reply has
   * ended, or when there is no turn id to follow. A run skipped while its message went out started all
   * the same. Answers the run as recorded; null when it was settled before.
   */
  private async recordStart(runId: string, threadId: string, turnId: string): Promise<ScheduleRun | null> {
    const nowIso = this.nowIso()
    const saved = await this.save((state) => changeRun(state, runId, (run) => {
      if (run.status !== 'waiting' && run.status !== 'skipped') return {}
      const started: Partial<ScheduleRun> = {
        threadId,
        turnId: turnId || null,
        delivery: run.delivery ? { state: 'delivered', deliveredAtIso: nowIso } : null,
        startedAtIso: nowIso,
      }
      if (!turnId) return { ...started, status: 'finished', reason: REASONS.noTurn, finishedAtIso: nowIso }
      // Read when the change applies: a completion that came in meanwhile is in `endings` by then.
      const ended = this.endings.get(`${threadId}\n${turnId}`)
      return ended ? { ...started, ...endingPatch(ended, nowIso) } : { ...started, status: 'started', reason: '', finishedAtIso: null }
    }))
    if (saved && !isOpenRun(saved.result)) this.settledInMemory(runId)
    return saved?.result ?? null
  }

  private async finish(runId: string, ending: Ending): Promise<void> {
    const nowIso = this.nowIso()
    this.settledInMemory(runId)
    await this.save((state) => changeRun(state, runId, (run) => (run.status === 'started' ? endingPatch(ending, nowIso) : {})))
  }

  /** The run failed with no reply to alert for it: alerts unless its schedule never notifies. */
  private async failRun(schedule: Schedule, runId: string, reason: string): Promise<void> {
    const nowIso = this.nowIso()
    this.live.delete(runId)
    const saved = await this.save((state) => changeRun(state, runId, (run) => (
      isOpenRun(run) ? { status: 'failed', reason, finishedAtIso: nowIso } : {}
    )))
    if (saved) await this.alertFailure(schedule, saved.result)
    this.settledInMemory(runId)
  }

  private async alertFailure(schedule: Schedule, run: ScheduleRun): Promise<void> {
    const label = await this.labelOf(schedule, run.id)
    if (schedule.notify === 'never') return
    this.alert({ title: failedReplyTitle(label.title), body: plainErrorText(run.reason), url: label.url, tag: `codexui-schedule-run:${run.id}` })
  }

  /** Forgets what the scheduler kept about a run while it was open. */
  private settledInMemory(runId: string): void {
    this.live.delete(runId)
    this.sending.delete(runId)
    this.labels.delete(runId)
  }

  private alert(alert: ScheduleAlert): void {
    this.publish(SCHEDULE_ALERT_METHOD, alert)
  }

  private async labelOf(schedule: Schedule, runId: string | null): Promise<RunLabel> {
    const known = runId ? this.labels.get(runId) : undefined
    if (known) return known
    const owner = this.owners.get(schedule.owner.kind)
    const label = owner ? await owner.describe(schedule).catch(() => FALLBACK_LABEL) : FALLBACK_LABEL
    if (runId) this.labels.set(runId, label)
    return label
  }

  // ── The mailbox ──────────────────────────────────────────────────────────

  /** Runs that message a chat that exists, as the mailbox sends them; it reports how each send went. */
  private readonly mail: MailSource = {
    waiting: async () => {
      if (!this.holding) return []
      let state: SchedulesState
      try {
        state = await this.store.read()
      } catch (error) {
        this.logOnce(`read:${errorMessage(error)}`, `[scheduler] Could not read the schedules: ${errorMessage(error)}`)
        return []
      }
      const nowMs = this.now()
      const parts: MailPart[] = []
      for (const run of state.runs) {
        if (run.status !== 'waiting' || run.delivery?.state !== 'waiting' || !run.threadId || Date.parse(run.deadlineIso) <= nowMs) continue
        const schedule = state.schedules.find((entry) => entry.id === run.scheduleId)
        const owner = schedule && (schedule.enabled || run.trigger === 'manual') ? this.owners.get(schedule.owner.kind) : undefined
        if (!schedule || !owner) continue
        let text: string | null
        try {
          text = await owner.message(schedule, run)
        } catch (error) {
          this.logOnce(`message:${run.id}`, `[scheduler] Could not write run ${run.id}'s message: ${errorMessage(error)}`)
          continue
        }
        if (text === null) continue
        await this.labelOf(schedule, run.id)
        this.sending.set(run.id, schedule)
        parts.push({ id: run.id, threadId: run.threadId, text: `${RUN_PART_HEADS[schedule.owner.kind]} ${text}`, atIso: run.createdAtIso, ...(owner.effort ? { effort: owner.effort } : {}) })
      }
      return parts
    },
    record: (parts: MailPart[], error: string, turn: MailTurn) => this.tracked(this.recordSend(parts, error, turn)),
    userWrote: (threadId: string) => {
      // The user's message joins the run's reply, which now answers them too: it alerts as usual.
      for (const live of this.live.values()) if (live.threadId === threadId) live.shared = true
    },
  }

  /** How one send of runs' messages went: '' when their chat took them, in the reply `turn`. */
  private async recordSend(parts: MailPart[], error: string, turn: MailTurn): Promise<void> {
    // Follow each reply before anything awaits: it may end soon.
    const cached = new Map(parts.map((part) => [part.id, this.sending.get(part.id)]))
    for (const part of parts) {
      this.sending.delete(part.id)
      const schedule = cached.get(part.id)
      if (!error && schedule) this.follow(schedule, part.id, part.threadId, turn.id, turn.shared)
    }
    for (const part of parts) {
      const schedule = cached.get(part.id) ?? await this.scheduleOfRun(part.id)
      if (!error) {
        if (!cached.get(part.id) && schedule) this.follow(schedule, part.id, part.threadId, turn.id, turn.shared)
        const run = await this.recordStart(part.id, part.threadId, turn.id)
        if (run && schedule) await this.ownerHeardStart(schedule, run)
        continue
      }
      const nowIso = this.nowIso()
      const saved = await this.save((state) => changeRun(state, part.id, (run) => {
        if (run.status !== 'waiting' || run.delivery?.state !== 'waiting') return {}
        const delivery = deliveryAfterSend(run.delivery, error, nowIso)
        return delivery.state === 'failed'
          ? { delivery, status: 'failed', reason: `Its chat didn't take the message: ${error}`, finishedAtIso: nowIso }
          : { delivery }
      }))
      if (saved?.result.status !== 'failed') continue
      if (schedule) await this.alertFailure(schedule, saved.result)
      this.settledInMemory(part.id)
    }
  }

  /** Tells a run's owner its reply started (ScheduleOwnerAdapter.started); what goes wrong there is logged, and the run goes on. */
  private async ownerHeardStart(schedule: Schedule, run: ScheduleRun): Promise<void> {
    try {
      await this.owners.get(schedule.owner.kind)?.started?.(schedule, run)
    } catch (error) {
      this.log(`[scheduler] Run ${run.id} started, but its ${schedule.owner.kind} could not hear it: ${errorMessage(error)}`)
    }
  }

  // ── Replies ──────────────────────────────────────────────────────────────

  /**
   * Turn events, before any other listener: the completion of a run's reply, matched by turn id,
   * gets the run's tag, unless the reply also answers Jo or other mail, and settles the run.
   */
  handleNotification(notification: { method: string; params: unknown }): void {
    if (notification.method !== 'turn/completed') return
    const params = asRecord(notification.params)
    const turn = asRecord(params?.turn)
    const threadId = readString(params?.threadId ?? asRecord(params?.thread)?.id)
    const turnId = readString(turn?.id ?? params?.turnId)
    if (!params || !threadId || !turnId) return
    const ending: Ending = { status: readString(turn?.status) || 'completed', error: readString(asRecord(turn?.error)?.message) }
    this.endings.set(`${threadId}\n${turnId}`, ending)
    const oldest = this.endings.keys().next().value
    if (this.endings.size > REMEMBERED_COMPLETIONS && oldest !== undefined) this.endings.delete(oldest)
    for (const live of [...this.live.values()]) {
      if (live.threadId !== threadId || live.turnId !== turnId) continue
      if (!live.shared) params[RUN_TURN_TAG] = this.replyTag(live, turn)
      this.live.delete(live.runId)
      this.inBackground(`recording run ${live.runId}`, this.finish(live.runId, ending))
    }
  }

  /** The tag a run's own reply alerts under: what its owner makes of the reply, else the run's. */
  private replyTag(live: LiveRun, turn: Record<string, unknown> | null): RunTurnTag {
    const shape = this.owners.get(live.owner)?.replyTag
    if (!shape) return live.tag
    try {
      return shape(live.tag, lastReplyText(turn), { runId: live.runId, status: readString(turn?.status) || 'completed' })
    } catch (error) {
      this.log(`[scheduler] Could not word run ${live.runId}'s alert: ${errorMessage(error)}`)
      return live.tag
    }
  }

  // ── The lease ────────────────────────────────────────────────────────────

  /** Whether this process runs the schedules; taking the lease settles the runs the last holder left open. */
  private async holdLease(): Promise<boolean> {
    let held = false
    try {
      held = await this.lease.acquire()
    } catch (error) {
      this.logOnce(`lease:${errorMessage(error)}`, `[scheduler] Could not check the scheduler lease: ${errorMessage(error)}`)
    }
    if (held && !this.holding) {
      this.holding = true
      this.logged.delete('lease-elsewhere')
      this.log('[scheduler] This process runs the schedules.')
      await this.recover()
    } else if (!held && this.holding) {
      this.holding = false
      this.log('[scheduler] Another process took over the schedules.')
    } else if (!held) {
      const holder = await this.lease.holder().catch(() => null)
      this.logOnce('lease-elsewhere', `[scheduler] Another CodexUI process${holder ? ` (pid ${holder.toString()})` : ''} runs the schedules.`)
    }
    return held
  }

  private async holdLeaseOrRefuse(): Promise<void> {
    if (await this.holdLease()) return
    const holder = await this.lease.holder().catch(() => null)
    throw new ScheduleRequestError(`Another CodexUI process${holder ? ` (pid ${holder.toString()})` : ''} runs the schedules on this CODEX_HOME: change them there.`, 409)
  }

  /** The runs a process that ended left open: a reply it followed ended with it; a chat it was starting may or may not have. */
  private async recover(): Promise<void> {
    const nowIso = this.nowIso()
    await this.save((state) => {
      let changed = false
      const runs = state.runs.map((run): ScheduleRun => {
        if (this.live.has(run.id) || this.starting.has(run.id)) return run
        const reason = run.status === 'started' ? REASONS.restartedRunning : run.status === 'waiting' && !run.delivery ? REASONS.restartedStarting : ''
        if (!reason) return run
        changed = true
        return { ...run, status: 'interrupted', reason, finishedAtIso: nowIso }
      })
      return changed ? { state: { ...state, runs }, result: null } : null
    })
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private todoChanged(change: TodoStoreChange): void {
    if (!change.before || change.after) return
    this.inBackground(`deleting the schedules of task ${change.before.id}`, this.deleteOwnedBy({ kind: 'task', todoId: change.before.id }))
  }

  /** The schedule a run belongs to, as saved now; null when either is gone. */
  private async scheduleOfRun(runId: string): Promise<Schedule | null> {
    const state = await this.store.read()
    const run = state.runs.find((entry) => entry.id === runId)
    return (run && state.schedules.find((entry) => entry.id === run.scheduleId)) ?? null
  }

  private findSchedule(state: SchedulesState, id: string): Schedule {
    const schedule = state.schedules.find((entry) => entry.id === id)
    if (!schedule) throw new ScheduleRequestError('This schedule no longer exists.', 404)
    return schedule
  }

  /** Stops following the runs of deleted schedules. */
  private forget(scheduleIds: ReadonlySet<string>): void {
    for (const id of scheduleIds) this.nextDue.delete(id)
    for (const live of [...this.live.values()]) if (scheduleIds.has(live.scheduleId)) this.settledInMemory(live.runId)
    for (const [runId, schedule] of [...this.sending]) if (scheduleIds.has(schedule.id)) this.settledInMemory(runId)
  }

  /** Saves a change and tells open pages; null when there was nothing to save. */
  private async save<T>(apply: (state: SchedulesState) => StateChange<T> | null): Promise<StateChange<T> | null> {
    const saved = await this.store.change(apply)
    if (saved) this.publish(SCHEDULES_UPDATED_METHOD, { snapshot: this.snapshot(saved.state) })
    return saved
  }

  /** The schedules as pages read them: the saved data, the home time zone, and each switched-on schedule's next run as of now. */
  private snapshot(state: SchedulesData): SchedulesSnapshot {
    const timeZone = this.timeZone()
    const nowMs = this.now()
    const nextRuns: Record<string, string> = {}
    for (const schedule of state.schedules) {
      const next = schedule.enabled ? nextRunIso(schedule, state.runs, nowMs, timeZone) : null
      if (next) nextRuns[schedule.id] = next
    }
    return { ...snapshotOf(state), timeZone, nextRuns }
  }

  private inBackground(label: string, work: Promise<unknown>): void {
    void this.tracked(work).catch((error: unknown) => this.log(`[scheduler] Failed ${label}: ${errorMessage(error)}`))
  }

  /** Counts work toward settled() until it ends; the caller still gets its outcome. */
  private tracked<T>(work: Promise<T>): Promise<T> {
    const done: Promise<unknown> = work.then(() => undefined, () => undefined).finally(() => this.background.delete(done))
    this.background.add(done)
    return work
  }

  /** Logs a line once per key; false when it was logged already. */
  private logOnce(key: string, line: string): boolean {
    if (this.logged.has(key)) return false
    this.logged.add(key)
    this.log(line)
    return true
  }

  private context(): { timeZone: string; now: Date } {
    return { timeZone: this.timeZone(), now: new Date(this.now()) }
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }
}
