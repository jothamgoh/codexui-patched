import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ReasoningEffort } from '../types/codex'
import type { MailDelivery } from '../types/mailbox'
import {
  SCHEDULE_CHAT_MODES,
  type Schedule,
  type ScheduleChatMode,
  type ScheduleOwner,
  type ScheduleRule,
  type ScheduleRun,
  type ScheduleRunStatus,
  type ScheduleSettings,
  type SchedulesData,
} from '../types/schedules'
import { RUN_NOTIFY_SETTINGS, type RunNotify } from '../utils/turnAlerts'
import { checkNewRule, dueOccurrence, ScheduleRuleError, TASK_GRACE_MS } from './scheduleRules'

/**
 * The scheduler's state: schedules, their run log and the settings, in one JSON file in CODEX_HOME
 * (mode 600), written atomically and read on every call. Changes go through one queue; a damaged
 * file is never overwritten. Only the process holding the scheduler's lease writes it (scheduler.ts).
 */

export const SCHEDULES_STATE_FILENAME = 'codexui-schedules.json'
const STATE_VERSION = 1
/** Settled runs kept besides the open ones and each schedule's latest claims. */
export const MAX_SETTLED_RUNS = 200
export const MAX_SCHEDULE_PROMPT_LENGTH = 4000
const MAX_REASON_LENGTH = 500

const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const satisfies readonly ReasoningEffort[]
const RUN_STATUSES = ['waiting', 'started', 'finished', 'failed', 'skipped', 'missed', 'interrupted'] as const satisfies readonly ScheduleRunStatus[]

/** Runs the scheduler started on one day of the home time zone, and whether Jo heard it hit the daily limit. */
export type DailyRuns = { date: string; runs: number; alerted: boolean }

/**
 * The state as the file keeps it: besides what pages read, the day's run count, and the one-time
 * defaults already applied, by name, such as the morning brief's (BRIEF_DEFAULT_NAME), so turning
 * one off later sticks.
 */
export type SchedulesState = SchedulesData & { daily: DailyRuns; defaultsApplied: string[] }

/** What a change reads and writes: the state, and what the caller wants back. */
export type StateChange<T> = { state: SchedulesState; result: T }

/** A request the caller can fix, or one this server can't take; the message is shown as is. */
export class ScheduleRequestError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function shortId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/gu, '').slice(0, 12)}`
}

/** Waiting for its chat, or with its reply running. */
export function isOpenRun(run: Pick<ScheduleRun, 'status'>): boolean {
  return run.status === 'waiting' || run.status === 'started'
}

/** What a state keeps for pages, without the day's run count. */
export function snapshotOf(state: SchedulesData): SchedulesData {
  return { settings: state.settings, schedules: state.schedules, runs: state.runs }
}

// ── Requests ────────────────────────────────────────────────────────────

/** Where a rule is read and when: the home time zone, and now. */
export type ScheduleContext = { timeZone: string; now: Date }

function readOwner(value: unknown): ScheduleOwner {
  const record = asRecord(value)
  const id = (field: string) => (typeof record?.[field] === 'string' ? (record[field] as string).trim() : '')
  if (record?.kind === 'task' && id('todoId')) return { kind: 'task', todoId: id('todoId') }
  if (record?.kind === 'checkIn' && id('channelId')) return { kind: 'checkIn', channelId: id('channelId') }
  throw new ScheduleRequestError('owner is { kind: "task", todoId } or { kind: "checkIn", channelId }.')
}

function readRule(value: unknown, context: ScheduleContext): ScheduleRule {
  try {
    return checkNewRule(value, context.timeZone, context.now)
  } catch (error) {
    if (error instanceof ScheduleRuleError) throw new ScheduleRequestError(error.message)
    throw error
  }
}

function readEnabled(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ScheduleRequestError('enabled is true or false.')
  return value
}

function readChat(value: unknown): ScheduleChatMode {
  if (!isOneOf(SCHEDULE_CHAT_MODES, value)) throw new ScheduleRequestError('chat is "same" or "fresh".')
  return value
}

function readPrompt(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ScheduleRequestError('prompt is text, or null for the default.')
  const prompt = value.trim()
  if (prompt.length > MAX_SCHEDULE_PROMPT_LENGTH) throw new ScheduleRequestError(`prompt is longer than ${MAX_SCHEDULE_PROMPT_LENGTH.toString()} characters.`)
  return prompt || null
}

function readEffort(value: unknown): ReasoningEffort | null {
  if (value === undefined || value === null) return null
  if (!isOneOf(REASONING_EFFORTS, value)) throw new ScheduleRequestError(`effort is one of ${REASONING_EFFORTS.join(', ')}, or null.`)
  return value
}

function readNotify(value: unknown): RunNotify {
  if (!isOneOf(RUN_NOTIFY_SETTINGS, value)) throw new ScheduleRequestError(`notify is one of ${RUN_NOTIFY_SETTINGS.join(', ')}.`)
  return value
}

function readAtQuietHoursEnd(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ScheduleRequestError('atQuietHoursEnd is true or false.')
  return value
}

/** Throws for fields that don't go together. */
function checkConsistent(schedule: Schedule): Schedule {
  if (schedule.owner.kind === 'checkIn' && schedule.chat !== 'same') {
    throw new ScheduleRequestError('A check-in runs in its channel\'s chat: chat is "same".')
  }
  if (schedule.atQuietHoursEnd && schedule.owner.kind !== 'checkIn') {
    throw new ScheduleRequestError('Only a check-in comes when quiet hours end: atQuietHoursEnd is for check-ins.')
  }
  if (schedule.effort && schedule.chat !== 'fresh') {
    throw new ScheduleRequestError('effort is for fresh chats only: a chat that exists keeps its own.')
  }
  return schedule
}

/**
 * A new schedule from a request: { owner, rule, enabled?, chat?, prompt?, effort?, notify?,
 * atQuietHoursEnd? }. Its rule is checked (checkNewRule) and takes effect now. Check-ins start
 * switched off, task repeats on; chat defaults to "same", notify to "always". Throws
 * ScheduleRequestError.
 */
export function parseNewSchedule(value: unknown, context: ScheduleContext): Schedule {
  const record = asRecord(value)
  if (!record) throw new ScheduleRequestError('Send the schedule as a JSON object.')
  const owner = readOwner(record.owner)
  const nowIso = context.now.toISOString()
  return checkConsistent({
    id: shortId('sch'),
    owner,
    rule: readRule(record.rule, context),
    ruleStartIso: nowIso,
    enabled: record.enabled === undefined ? owner.kind === 'task' : readEnabled(record.enabled),
    enabledAtIso: nowIso,
    chat: record.chat === undefined ? 'same' : readChat(record.chat),
    prompt: readPrompt(record.prompt),
    effort: readEffort(record.effort),
    notify: record.notify === undefined ? 'always' : readNotify(record.notify),
    atQuietHoursEnd: record.atQuietHoursEnd === undefined ? false : readAtQuietHoursEnd(record.atQuietHoursEnd),
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  })
}

/**
 * A schedule with a request's changes; fields left out stay. A new rule takes effect now; switching
 * on counts from now, so occurrences while it was off never run. The same schedule back when
 * nothing changed. Throws ScheduleRequestError.
 */
export function applySchedulePatch(current: Schedule, value: unknown, context: ScheduleContext): Schedule {
  const record = asRecord(value)
  if (!record) throw new ScheduleRequestError('Send the changes as a JSON object.')
  if (record.owner !== undefined && JSON.stringify(readOwner(record.owner)) !== JSON.stringify(current.owner)) {
    throw new ScheduleRequestError("A schedule's owner can't change.")
  }
  const nowIso = context.now.toISOString()
  const next: Schedule = { ...current }
  if (record.rule !== undefined) {
    const rule = readRule(record.rule, context)
    if (JSON.stringify(rule) !== JSON.stringify(current.rule)) Object.assign(next, { rule, ruleStartIso: nowIso })
  }
  if (record.enabled !== undefined) {
    next.enabled = readEnabled(record.enabled)
    if (next.enabled && !current.enabled) next.enabledAtIso = nowIso
  }
  if (record.chat !== undefined) next.chat = readChat(record.chat)
  if (record.prompt !== undefined) next.prompt = readPrompt(record.prompt)
  if (record.effort !== undefined) next.effort = readEffort(record.effort)
  if (record.notify !== undefined) next.notify = readNotify(record.notify)
  if (record.atQuietHoursEnd !== undefined) next.atQuietHoursEnd = readAtQuietHoursEnd(record.atQuietHoursEnd)
  checkConsistent(next)
  return JSON.stringify(next) === JSON.stringify(current) ? current : { ...next, updatedAtIso: nowIso }
}

export function applySettingsPatch(current: ScheduleSettings, value: unknown): ScheduleSettings {
  const record = asRecord(value)
  if (!record) throw new ScheduleRequestError('Send the settings as a JSON object.')
  if (record.chatOffers !== undefined && typeof record.chatOffers !== 'boolean') throw new ScheduleRequestError('chatOffers is true or false.')
  return { chatOffers: typeof record.chatOffers === 'boolean' ? record.chatOffers : current.chatOffers }
}

// ── State changes ───────────────────────────────────────────────────────

/** Adds a schedule; an owner has one schedule at most. */
export function addSchedule(state: SchedulesState, schedule: Schedule): SchedulesState {
  const taken = state.schedules.find((entry) => JSON.stringify(entry.owner) === JSON.stringify(schedule.owner))
  if (taken) throw new ScheduleRequestError(`This ${schedule.owner.kind === 'task' ? 'task' : 'channel'} already has a schedule, ${taken.id}: change that one.`, 409)
  return { ...state, schedules: [...state.schedules, schedule] }
}

/**
 * Applies a one-time default named `name`: adds `schedule` unless its owner has one already, and
 * either way marks `name` applied, so it never applies again, whatever the user changes later.
 * Null, and nothing changes, once `name` is marked. The result is the schedule added, or null.
 */
export function applyDefaultOnce(state: SchedulesState, name: string, schedule: Schedule): StateChange<Schedule | null> | null {
  if (state.defaultsApplied.includes(name)) return null
  const marked = { ...state, defaultsApplied: [...state.defaultsApplied, name] }
  const taken = state.schedules.some((entry) => JSON.stringify(entry.owner) === JSON.stringify(schedule.owner))
  return taken ? { state: marked, result: null } : { state: addSchedule(marked, schedule), result: schedule }
}

/** Drops schedules and every run of theirs. */
export function removeSchedules(state: SchedulesState, ids: ReadonlySet<string>): SchedulesState {
  return {
    ...state,
    schedules: state.schedules.filter((schedule) => !ids.has(schedule.id)),
    runs: state.runs.filter((run) => !ids.has(run.scheduleId)),
  }
}

/** A run as the scheduler claims it: open (waiting), or settled at once (skipped, missed). */
export type RunDraft = Pick<ScheduleRun, 'scheduleId' | 'occurrenceIso' | 'trigger' | 'status' | 'reason' | 'deadlineIso'>

/** Adds a run, numbered after its schedule's last, unless one already claims its occurrence: null then, and nothing changes. */
export function claimRun(state: SchedulesState, draft: RunDraft, nowIso: string): StateChange<ScheduleRun> | null {
  if (state.runs.some((run) => run.scheduleId === draft.scheduleId && run.occurrenceIso === draft.occurrenceIso)) return null
  const last = state.runs.reduce((highest, run) => (run.scheduleId === draft.scheduleId ? Math.max(highest, run.number) : highest), 0)
  const run: ScheduleRun = {
    ...draft,
    id: shortId('run'),
    number: last + 1,
    reason: draft.reason.slice(0, MAX_REASON_LENGTH),
    threadId: null,
    turnId: null,
    delivery: null,
    createdAtIso: nowIso,
    startedAtIso: null,
    finishedAtIso: isOpenRun(draft) ? null : nowIso,
  }
  return { state: { ...state, runs: [...state.runs, run] }, result: run }
}

/** Changes one run; null when there is no such run, or `change` changes nothing. */
export function changeRun(state: SchedulesState, id: string, change: (run: ScheduleRun) => Partial<ScheduleRun>): StateChange<ScheduleRun> | null {
  const current = state.runs.find((run) => run.id === id)
  if (!current) return null
  const patch = change(current)
  if (Object.keys(patch).length === 0) return null
  const run = { ...current, ...patch, ...(patch.reason === undefined ? {} : { reason: patch.reason.slice(0, MAX_REASON_LENGTH) }) }
  return { state: { ...state, runs: state.runs.map((entry) => (entry === current ? run : entry)) }, result: run }
}

/** A schedule's latest claims: its newest occurrence, by any trigger, and the newest its rule produced. */
export function latestClaims(runs: readonly ScheduleRun[], scheduleId: string): { lastIso: string | null; ruleIso: string | null } {
  let lastIso: string | null = null
  let ruleIso: string | null = null
  for (const run of runs) {
    if (run.scheduleId !== scheduleId) continue
    if (!lastIso || run.occurrenceIso > lastIso) lastIso = run.occurrenceIso
    if (run.trigger === 'schedule' && (!ruleIso || run.occurrenceIso > ruleIso)) ruleIso = run.occurrenceIso
  }
  return { lastIso, ruleIso }
}

/**
 * A schedule's next run after now, as ISO: the first occurrence of its rule after now, on the clock
 * of `timeZone`, searched from its latest claim. Null when its rule has no more, or can't be searched.
 * Whether it is switched on is the caller's to ask.
 */
export function nextRunIso(schedule: Schedule, runs: readonly ScheduleRun[], nowMs: number, timeZone: string): string | null {
  const { ruleIso } = latestClaims(runs, schedule.id)
  try {
    // With everything up to now counted as claimed, what is left is the first occurrence after now.
    const due = dueOccurrence(schedule.rule, new Date(nowMs), new Date(nowMs).toISOString(), TASK_GRACE_MS, {
      timeZone,
      startIso: schedule.ruleStartIso,
      anchorIso: ruleIso && ruleIso >= schedule.ruleStartIso ? ruleIso : null,
    })
    return due.kind === 'none' ? due.nextIso : null
  } catch {
    return null
  }
}

/**
 * Keeps every open run, the newest settled ones, and each schedule's latest claims, which stop an
 * occurrence from running twice however many runs other schedules log after it.
 */
export function pruneRuns(runs: readonly ScheduleRun[]): ScheduleRun[] {
  const keep = new Set<ScheduleRun>(runs.filter(isOpenRun))
  for (const run of runs.filter((entry) => !isOpenRun(entry)).slice(-MAX_SETTLED_RUNS)) keep.add(run)
  const latest = new Map<string, ScheduleRun>()
  for (const run of runs) {
    for (const key of [run.scheduleId, ...(run.trigger === 'schedule' ? [`${run.scheduleId}\nrule`] : [])]) {
      const kept = latest.get(key)
      if (!kept || run.occurrenceIso > kept.occurrenceIso) latest.set(key, run)
    }
  }
  for (const run of latest.values()) keep.add(run)
  return runs.filter((run) => keep.has(run))
}

// ── The file ────────────────────────────────────────────────────────────

function storedString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function storedIso(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null
}

function readStoredRule(value: unknown): ScheduleRule | null {
  const record = asRecord(value)
  if (record?.kind === 'once' && storedIso(record.atIso)) return { kind: 'once', atIso: storedString(record.atIso) }
  if (record?.kind === 'repeat' && storedString(record.rrule)) return { kind: 'repeat', rrule: storedString(record.rrule) }
  return null
}

function readStoredSchedule(value: unknown): Schedule | null {
  const record = asRecord(value)
  let owner: ScheduleOwner
  try {
    owner = readOwner(record?.owner)
  } catch {
    return null
  }
  const rule = readStoredRule(record?.rule)
  const id = storedString(record?.id)
  const createdAtIso = storedIso(record?.createdAtIso)
  if (!record || !rule || !id || !createdAtIso) return null
  return {
    id,
    owner,
    rule,
    ruleStartIso: storedIso(record.ruleStartIso) ?? createdAtIso,
    enabled: record.enabled === true,
    enabledAtIso: storedIso(record.enabledAtIso) ?? createdAtIso,
    chat: isOneOf(SCHEDULE_CHAT_MODES, record.chat) ? record.chat : 'same',
    prompt: storedString(record.prompt) || null,
    effort: isOneOf(REASONING_EFFORTS, record.effort) ? record.effort : null,
    notify: isOneOf(RUN_NOTIFY_SETTINGS, record.notify) ? record.notify : 'always',
    atQuietHoursEnd: record.atQuietHoursEnd === true && owner.kind === 'checkIn',
    createdAtIso,
    updatedAtIso: storedIso(record.updatedAtIso) ?? createdAtIso,
  }
}

function readStoredDelivery(value: unknown): MailDelivery | null {
  const record = asRecord(value)
  const attempts = typeof record?.attempts === 'number' && Number.isInteger(record.attempts) ? record.attempts : 0
  switch (record?.state) {
    case 'waiting': return { state: 'waiting', attempts, lastError: storedString(record.lastError) }
    case 'delivered': return { state: 'delivered', deliveredAtIso: storedString(record.deliveredAtIso) }
    case 'failed': return { state: 'failed', attempts, lastError: storedString(record.lastError) }
    default: return null
  }
}

function readStoredRun(value: unknown): ScheduleRun | null {
  const record = asRecord(value)
  const id = storedString(record?.id)
  const scheduleId = storedString(record?.scheduleId)
  const occurrenceIso = storedIso(record?.occurrenceIso)
  const createdAtIso = storedIso(record?.createdAtIso)
  if (!record || !id || !scheduleId || !occurrenceIso || !createdAtIso || !isOneOf(RUN_STATUSES, record.status)) return null
  return {
    id,
    scheduleId,
    occurrenceIso,
    trigger: record.trigger === 'manual' ? 'manual' : 'schedule',
    number: typeof record.number === 'number' && Number.isInteger(record.number) && record.number > 0 ? record.number : 0,
    status: record.status,
    reason: storedString(record.reason),
    threadId: storedString(record.threadId) || null,
    turnId: storedString(record.turnId) || null,
    delivery: readStoredDelivery(record.delivery),
    deadlineIso: storedIso(record.deadlineIso) ?? occurrenceIso,
    createdAtIso,
    startedAtIso: storedIso(record.startedAtIso),
    finishedAtIso: storedIso(record.finishedAtIso),
  }
}

function readStoredDaily(value: unknown): DailyRuns {
  const record = asRecord(value)
  return {
    date: storedString(record?.date),
    runs: typeof record?.runs === 'number' && Number.isInteger(record.runs) && record.runs > 0 ? record.runs : 0,
    alerted: record?.alerted === true,
  }
}

/** Each schedule and run that still reads; null when the text is not schedule state at all. */
function parseState(raw: string): SchedulesState | null {
  let record: Record<string, unknown> | null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!record || !Array.isArray(record.schedules) || !Array.isArray(record.runs)) return null
  /** Each entry that reads, the first one of each id. */
  const unique = <T extends { id: string }>(entries: Array<T | null>): T[] => {
    const byId = new Map<string, T>()
    for (const entry of entries) if (entry && !byId.has(entry.id)) byId.set(entry.id, entry)
    return [...byId.values()]
  }
  return {
    settings: { chatOffers: asRecord(record.settings)?.chatOffers === true },
    schedules: unique(record.schedules.map(readStoredSchedule)),
    runs: unique(record.runs.map(readStoredRun)),
    daily: readStoredDaily(record.daily),
    defaultsApplied: Array.isArray(record.defaultsApplied) ? [...new Set(record.defaultsApplied.filter((name): name is string => typeof name === 'string' && name !== ''))] : [],
  }
}

export function emptySchedulesState(): SchedulesState {
  return { settings: { chatOffers: false }, schedules: [], runs: [], daily: { date: '', runs: 0, alerted: false }, defaultsApplied: [] }
}

export class ScheduleStore {
  private readonly stateFilePath: string
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: { stateFilePath: string }) {
    this.stateFilePath = options.stateFilePath
  }

  read(): Promise<SchedulesState> {
    return this.enqueue(() => this.load())
  }

  /**
   * Applies `apply` to the state as it is now and saves what it returns, runs pruned. A change that
   * returns null saves nothing, and the call answers null.
   */
  change<T>(apply: (state: SchedulesState) => StateChange<T> | null): Promise<StateChange<T> | null> {
    return this.enqueue(async () => {
      const changed = apply(await this.load())
      if (!changed) return null
      const state = { ...changed.state, runs: pruneRuns(changed.state.runs) }
      await this.write(state)
      return { state, result: changed.result }
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<SchedulesState> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (asRecord(error)?.code === 'ENOENT') return emptySchedulesState()
      throw error
    }
    const state = parseState(raw)
    if (!state) throw new Error(`${basename(this.stateFilePath)} is not valid schedule state; fix it or move it aside.`)
    return state
  }

  private async write(state: SchedulesState): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify({ version: STATE_VERSION, ...state }), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
