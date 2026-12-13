import type { Schedule, ScheduleChatMode, ScheduleRule, ScheduleRun, SchedulesSnapshot } from '../types/schedules'
import type { InboxTone } from './notificationActivity'
import { plainErrorText } from './plainErrors'
import { dayClockWords, ruleWords } from './scheduleParts'

/**
 * How pages show schedules (types/schedules.ts): a task's repeat and a channel's check-in as their
 * choices show them and back as the server takes them, and each run as a run list says it. Kept
 * free of Vue so the tests can load it.
 */

export const WEEK_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const
export type WeekDay = (typeof WEEK_DAYS)[number]
const WORK_DAYS: readonly WeekDay[] = ['MO', 'TU', 'WE', 'TH', 'FR']

/** A day's one-letter name for a day picker, and its full name to read aloud. */
export const WEEK_DAY_NAMES: Record<WeekDay, { letter: string; name: string }> = {
  MO: { letter: 'M', name: 'Monday' },
  TU: { letter: 'T', name: 'Tuesday' },
  WE: { letter: 'W', name: 'Wednesday' },
  TH: { letter: 'T', name: 'Thursday' },
  FR: { letter: 'F', name: 'Friday' },
  SA: { letter: 'S', name: 'Saturday' },
  SU: { letter: 'S', name: 'Sunday' },
}

/** How often a task repeats, as todo_update repeat's `every` takes it. */
export const REPEAT_EVERY = ['day', 'weekday', 'week', 'hour'] as const
export type RepeatEvery = (typeof REPEAT_EVERY)[number]

/**
 * A task's repeat as the task page's choices show it: how often; the days, for every week; the time
 * as a time field holds it ("08:45"); and the minutes past, for every hour. `every` is null for a
 * rule the choices can't show (one a chat set, such as monthly), which stays until one is picked.
 */
export type RepeatForm = { every: RepeatEvery | null; days: WeekDay[]; time: string; minute: number }

type RuleFields = Map<string, string>

function fieldsOf(rule: ScheduleRule | null): RuleFields | null {
  if (rule?.kind !== 'repeat') return null
  return new Map(rule.rrule.replace(/^RRULE:/iu, '').toUpperCase().split(';').map((field) => {
    const [name = '', value = ''] = field.split('=')
    return [name, value] as const
  }))
}

/** A whole number a rule field holds alone, such as BYHOUR=8; null for none, or for a list. */
function single(fields: RuleFields, name: string): number | null {
  const value = fields.get(name) ?? ''
  return /^\d{1,2}$/u.test(value) ? Number(value) : null
}

function twoDigits(value: number): string {
  return value.toString().padStart(2, '0')
}

/** "08:45", as a time field holds it. */
export function timeFieldValue(hour: number, minute: number): string {
  return `${twoDigits(hour)}:${twoDigits(minute)}`
}

/** The days a BYDAY lists, Monday first; [] for none, or for anything else, such as "1MO". */
function daysOf(fields: RuleFields): WeekDay[] {
  const listed = (fields.get('BYDAY') ?? '').split(',').filter(Boolean)
  return listed.every((day) => (WEEK_DAYS as readonly string[]).includes(day)) ? WEEK_DAYS.filter((day) => listed.includes(day)) : []
}

/** Whether a rule holds only what the choices can say: FREQ, BYDAY, one BYHOUR and one BYMINUTE. */
function simpleRule(fields: RuleFields): boolean {
  return [...fields].every(([name, value]) => (
    ['FREQ', 'BYDAY', 'BYHOUR', 'BYMINUTE', 'WKST'].includes(name) || (name === 'INTERVAL' && value === '1') || (name === 'BYSECOND' && value === '0')
  ))
}

/** The task page's choices for a repeat: its own rule's, or for a task that doesn't repeat, every day at 9:00 AM. */
export function repeatFormOf(rule: ScheduleRule | null, today: WeekDay): RepeatForm {
  const fields = fieldsOf(rule)
  const fallback: RepeatForm = { every: 'day', days: [today], time: '09:00', minute: 0 }
  if (!fields) return rule ? { ...fallback, every: null } : fallback
  const hour = single(fields, 'BYHOUR')
  const minute = single(fields, 'BYMINUTE')
  const days = daysOf(fields)
  const freq = fields.get('FREQ')
  const custom: RepeatForm = { ...fallback, every: null, ...(hour !== null && minute !== null ? { time: timeFieldValue(hour, minute) } : {}) }
  if (!simpleRule(fields) || minute === null) return custom
  if (freq === 'HOURLY') return !fields.has('BYHOUR') && days.length === 0 ? { ...fallback, every: 'hour', minute } : custom
  if (hour === null) return custom
  const at = { time: timeFieldValue(hour, minute), minute }
  if (freq === 'DAILY' && !fields.has('BYDAY')) return { ...fallback, ...at, every: 'day' }
  if ((freq === 'DAILY' || freq === 'WEEKLY') && days.length === WORK_DAYS.length && WORK_DAYS.every((day) => days.includes(day))) {
    return { ...fallback, ...at, every: 'weekday', days }
  }
  if (freq === 'WEEKLY' && days.length > 0) return { ...fallback, ...at, every: 'week', days }
  return custom
}

/**
 * What PUT /codex-api/todos/:id/repeat takes for the choices, as todo_update repeat does:
 * `{ every, at, on?, chat, prompt }`; an empty prompt goes back to the task's brief.
 */
export function repeatRequestOf(form: RepeatForm & { every: RepeatEvery }, chat: ScheduleChatMode, prompt: string): Record<string, string> {
  const at = form.every === 'hour' ? `:${twoDigits(form.minute)}` : form.time
  return {
    every: form.every,
    at,
    ...(form.every === 'week' ? { on: form.days.map((day) => day.toLowerCase()).join(', ') } : {}),
    chat,
    prompt: prompt.trim(),
  }
}

/** A channel's check-in as its choices show it: the days it runs, Monday first, and its time as a time field holds it. */
export type CheckInForm = { days: WeekDay[]; time: string }

/** A check-in's choices, or null for a rule they can't show, which stays until one is changed. */
export function checkInFormOf(rule: ScheduleRule): CheckInForm | null {
  const fields = fieldsOf(rule)
  if (!fields || !simpleRule(fields)) return null
  const hour = single(fields, 'BYHOUR')
  const minute = single(fields, 'BYMINUTE')
  if (hour === null || minute === null) return null
  const freq = fields.get('FREQ')
  const days = daysOf(fields)
  if (freq === 'DAILY' && !fields.has('BYDAY')) return { days: [...WEEK_DAYS], time: timeFieldValue(hour, minute) }
  if ((freq === 'DAILY' || freq === 'WEEKLY') && days.length > 0) return { days, time: timeFieldValue(hour, minute) }
  return null
}

/** The rule a check-in's choices make: daily when every day is picked, else weekly on the days picked. */
export function checkInRuleOf(form: CheckInForm): ScheduleRule {
  const [hour = 8, minute = 0] = form.time.split(':').map(Number)
  const at = `BYHOUR=${hour.toString()};BYMINUTE=${minute.toString()}`
  const days = WEEK_DAYS.filter((day) => form.days.includes(day))
  return { kind: 'repeat', rrule: days.length === WEEK_DAYS.length ? `FREQ=DAILY;${at}` : `FREQ=WEEKLY;BYDAY=${days.join(',')};${at}` }
}

/** The weekday it is at `nowMs` on the clock of `timeZone`, as a rule names it. */
export function weekDayAt(nowMs: number, timeZone: string): WeekDay {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(nowMs).slice(0, 2).toUpperCase()
  return (WEEK_DAYS as readonly string[]).includes(name) ? name as WeekDay : 'MO'
}

// ── Runs ────────────────────────────────────────────────────────────────

/** A run as a run list says it: "Run 3 · Today 8:45 AM", its state in its colour, and why when it didn't go. */
export type RunView = {
  id: string
  number: number
  /** "Run 3", or "A run" for one from before runs were numbered. */
  label: string
  /** When it was due, or asked for: "Today 8:45 AM". */
  when: string
  /** Started by hand, with Run now. */
  manual: boolean
  state: string
  tone: InboxTone
  /** Why it failed, was skipped, missed or stopped; '' otherwise. */
  reason: string
  /** The chat it ran in, once known. */
  threadId: string | null
  open: boolean
}

/** A run's state in the app's words, and its colour. */
export function runState(run: Pick<ScheduleRun, 'status' | 'delivery'>): { state: string; tone: InboxTone } {
  switch (run.status) {
    case 'waiting': return run.delivery ? { state: 'Waiting for its chat', tone: 'attention' } : { state: 'Starting', tone: 'working' }
    case 'started': return { state: 'Working', tone: 'working' }
    case 'finished': return { state: 'Finished', tone: 'ready' }
    case 'failed': return { state: 'Failed', tone: 'danger' }
    case 'skipped': return { state: 'Skipped', tone: 'quiet' }
    case 'missed': return { state: 'Missed', tone: 'quiet' }
    case 'interrupted': return { state: 'Stopped', tone: 'quiet' }
  }
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A schedule's runs as its run list shows them, newest first, at most `limit`. */
export function runViews(runs: readonly ScheduleRun[], scheduleId: string, nowMs: number, timeZone: string, limit = 5): RunView[] {
  return runs
    .filter((run) => run.scheduleId === scheduleId)
    .sort((left, right) => (right.number - left.number) || right.occurrenceIso.localeCompare(left.occurrenceIso))
    .slice(0, limit)
    .map((run) => ({
      id: run.id,
      number: run.number,
      label: run.number > 0 ? `Run ${run.number.toString()}` : 'A run',
      when: capitalized(dayClockWords(run.occurrenceIso, nowMs, timeZone)),
      manual: run.trigger === 'manual',
      ...runState(run),
      reason: run.status === 'finished' ? '' : run.reason,
      threadId: run.threadId,
      open: run.status === 'waiting' || run.status === 'started',
    }))
}

/** The newest run of a schedule, by the run log's count; null before its first. */
export function latestRun(runs: readonly ScheduleRun[], scheduleId: string): ScheduleRun | null {
  return runs.reduce<ScheduleRun | null>((latest, run) => (
    run.scheduleId === scheduleId && (!latest || run.number > latest.number || (run.number === latest.number && run.occurrenceIso > latest.occurrenceIso)) ? run : latest
  ), null)
}

// ── Tasks ───────────────────────────────────────────────────────────────

/** A task's switched-on repeat as the Tasks screen reads it (tasksView.ts). */
export type RepeatTiming = {
  /** "daily at 8:45 AM". */
  when: string
  nextAtIso: string
  /** When its newest run ran, or was due; null before its first. */
  lastRunAtIso: string | null
  /** When its newest run that finished came back with its result; null before one has. */
  lastResultAtIso: string | null
  /** Why its newest run failed, in plain words, such as a chat that couldn't start; null unless it failed. */
  failure: string | null
}

/** A task's schedule, if it has one. */
export function taskSchedule(snapshot: Pick<SchedulesSnapshot, 'schedules'> | null, todoId: string): Schedule | null {
  return snapshot?.schedules.find((schedule) => schedule.owner.kind === 'task' && schedule.owner.todoId === todoId) ?? null
}

/** A channel's check-in schedule, if it has one. */
export function checkInSchedule(snapshot: Pick<SchedulesSnapshot, 'schedules'> | null, channelId: string): Schedule | null {
  return snapshot?.schedules.find((schedule) => schedule.owner.kind === 'checkIn' && schedule.owner.channelId === channelId) ?? null
}

/** Each task that repeats, switched on with a run to come, by to-do id. */
export function repeatTimings(snapshot: SchedulesSnapshot | null): Map<string, RepeatTiming> {
  const timings = new Map<string, RepeatTiming>()
  for (const schedule of snapshot?.schedules ?? []) {
    const nextAtIso = snapshot?.nextRuns[schedule.id]
    if (schedule.owner.kind !== 'task' || !schedule.enabled || !nextAtIso) continue
    const latest = latestRun(snapshot.runs, schedule.id)
    const result = latestRun(snapshot.runs.filter((run) => run.status === 'finished'), schedule.id)
    timings.set(schedule.owner.todoId, {
      when: ruleWords(schedule.rule, snapshot.timeZone),
      nextAtIso,
      lastRunAtIso: latest ? latest.startedAtIso ?? latest.occurrenceIso : null,
      lastResultAtIso: result ? result.finishedAtIso ?? result.startedAtIso ?? result.occurrenceIso : null,
      failure: latest?.status === 'failed' ? plainErrorText(latest.reason) || 'it stopped with an error.' : null,
    })
  }
  return timings
}

// ── The task page ───────────────────────────────────────────────────────

/** Waiting for its chat, or with its reply running. */
function isLive(run: Pick<ScheduleRun, 'status'> | null): boolean {
  return run?.status === 'waiting' || run?.status === 'started'
}

/** Whether a task's newest run is still going: waiting for its chat, or replying. */
export function taskRunGoing(snapshot: Pick<SchedulesSnapshot, 'schedules' | 'runs'> | null, todoId: string): boolean {
  const schedule = taskSchedule(snapshot, todoId)
  return schedule !== null && isLive(latestRun(snapshot?.runs ?? [], schedule.id))
}

/**
 * What a task page's wide button does. A task that repeats runs now as its repeat does, with the
 * repeat's own prompt, effort and chat (`runNow`); while a run is live it opens that run's chat
 * (`openChat`), or waits while a new chat starts for it (`runStarting`). Any other task starts as a
 * chat (`start`, or `startNow` for one a chat queued), and once started opens its chat.
 */
export type TaskPageAction = 'start' | 'startNow' | 'openChat' | 'runNow' | 'runStarting'

export function taskPageAction(
  todo: { threadId: string | null; queued?: unknown },
  schedule: Pick<Schedule, 'id' | 'chat'> | null,
  runs: readonly ScheduleRun[],
): TaskPageAction {
  if (schedule) {
    const latest = latestRun(runs, schedule.id)
    if (!latest || !isLive(latest)) return 'runNow'
    // A run in the task's own chat runs there; a new chat is known once it starts.
    const chat = latest.threadId ?? (schedule.chat === 'same' ? todo.threadId : null)
    return chat ? 'openChat' : 'runStarting'
  }
  if (todo.threadId) return 'openChat'
  return todo.queued ? 'startNow' : 'start'
}

/** How a task repeats, in one line: "Repeats every Monday at 9:00 AM", "Repeat is off", or '' for a task that doesn't. */
export function taskRepeatWords(schedule: Pick<Schedule, 'enabled' | 'rule'> | null, timeZone: string): string {
  if (!schedule) return ''
  return schedule.enabled ? `Repeats ${ruleWords(schedule.rule, timeZone)}` : 'Repeat is off'
}

/**
 * The repeat's line on a task's page, under "Noticed", once it has one: never on a done task, and
 * not while the page's header already says how it repeats, as it does between runs ("Repeats daily
 * at 8:45 AM · next tomorrow", restingRepeatLine).
 */
export function taskRepeatLine(input: { schedule: Pick<Schedule, 'enabled' | 'rule'> | null; timeZone: string; done: boolean; headerSaysIt: boolean }): string {
  return input.done || input.headerSaysIt ? '' : taskRepeatWords(input.schedule, input.timeZone)
}

/** The line by a repeating task's Run now: "Next run tomorrow 8:45 AM", or why none is coming. */
export function nextRunLine(schedule: Pick<Schedule, 'enabled'>, nextIso: string | null, nowMs: number, timeZone: string): string {
  if (!schedule.enabled) return 'Repeat is off'
  if (!nextIso) return 'No more runs to come'
  return `Next run ${dayClockWords(nextIso, nowMs, timeZone)}`
}

/** What a page says when Run now is refused because the task's last run is still going. */
export const RUN_STILL_GOING = 'The last run is still going, so this one didn’t start. Try again once it finishes.'
