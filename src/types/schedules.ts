import type { ReasoningEffort } from './codex'
import type { MailDelivery } from './mailbox'
import type { RunNotify } from '../utils/turnAlerts'

/**
 * Schedules: work CodexUI starts by itself. A task's repeat messages the task's chat or starts a new
 * chat for it; a channel's check-in messages the channel's chat. One scheduler runs them all, in
 * the server holding codexui-scheduler.lock, and logs each run. GET /codex-api/schedules answers
 * `{ data: SchedulesSnapshot }`; GET and PUT /codex-api/schedules/settings read and change the
 * settings, `{ data: ScheduleSettings }`.
 */

/** The home time zone until the quiet-hours setting names another: the clock schedules run on and dates are read on. */
export const DEFAULT_HOME_TIME_ZONE = 'Asia/Singapore'

/** When a schedule runs: once at an instant, or by an RRULE on the home time zone's clock, at least an hour apart. */
export type ScheduleRule = { kind: 'once'; atIso: string } | { kind: 'repeat'; rrule: string }

/** What a schedule belongs to; deleting the task or the channel deletes the schedule. */
export type ScheduleOwner = { kind: 'task'; todoId: string } | { kind: 'checkIn'; channelId: string }

export const SCHEDULE_CHAT_MODES = ['same', 'fresh'] as const
/** same: message the owner's chat; fresh: start a new Claude chat for every run (task repeats only). */
export type ScheduleChatMode = (typeof SCHEDULE_CHAT_MODES)[number]

export type Schedule = {
  id: string
  owner: ScheduleOwner
  rule: ScheduleRule
  /** When the rule took effect: its DTSTART, from which COUNT counts and INTERVAL steps. */
  ruleStartIso: string
  /** Check-ins start switched off. */
  enabled: boolean
  /** When it was last switched on; occurrences before then never run, so switching on starts no stale run. */
  enabledAtIso: string
  chat: ScheduleChatMode
  /**
   * What a run says; null for the owner's own: the task's text and brief. A check-in always sends
   * its digest, which passes this on as the user's own wishes for it ("Include my calendar").
   */
  prompt: string | null
  /**
   * A check-in that comes when quiet hours end: CodexUI keeps its rule's time with them, and at
   * 8:00 AM while they are off. False for every task repeat.
   */
  atQuietHoursEnd: boolean
  /** For fresh chats only; never sent to a chat that exists. */
  effort: ReasoningEffort | null
  /** When a run's reply alerts Jo's devices. */
  notify: RunNotify
  createdAtIso: string
  updatedAtIso: string
}

/**
 * waiting: claimed, its message not yet taken by its chat (or its new chat still starting);
 * started: its reply is running; then finished, failed, or interrupted (a restart, or Jo stopped
 * the reply). skipped: not run (the previous run was still going, its chat stayed busy, or the
 * daily limit). missed: due while CodexUI was not running, and too late to start.
 */
export type ScheduleRunStatus = 'waiting' | 'started' | 'finished' | 'failed' | 'skipped' | 'missed' | 'interrupted'

export type ScheduleRun = {
  id: string
  scheduleId: string
  /** The occurrence it runs; with scheduleId, the claim: no occurrence runs twice. A run started by hand has the time Jo asked. */
  occurrenceIso: string
  trigger: 'schedule' | 'manual'
  /**
   * Its place among its schedule's runs, from 1: each claim takes the next, whatever came of it. A
   * schedule's latest claim outlives pruning, so the count carries on; 0 for runs from before it.
   */
  number: number
  status: ScheduleRunStatus
  /** Why it was skipped, missed, failed or interrupted; '' otherwise. */
  reason: string
  /** The chat it runs in, once known. */
  threadId: string | null
  /** The reply it started there, once started. */
  turnId: string | null
  /** For a run that messages a chat that exists: its message's way through the chat mailbox. */
  delivery: MailDelivery | null
  /** A run still waiting for its chat at this time is skipped. */
  deadlineIso: string
  createdAtIso: string
  startedAtIso: string | null
  finishedAtIso: string | null
}

export type ScheduleSettings = {
  /** Whether chats may offer to schedule work ("8 or 9 AM?"); off until Jo turns it on. */
  chatOffers: boolean
}

/** What the state file keeps: the settings, the schedules and their run log. */
export type SchedulesData = {
  settings: ScheduleSettings
  schedules: Schedule[]
  /** The run log, oldest first: every open run, the newest settled ones, and each schedule's latest claims. */
  runs: ScheduleRun[]
}

/** The schedules as pages read them: what is saved, the clock it runs on, and when each runs next. */
export type SchedulesSnapshot = SchedulesData & {
  /** The home time zone (the quiet-hours setting's): rules run on its clock, and pages show times on it. */
  timeZone: string
  /**
   * When each switched-on schedule runs next, as ISO, by schedule id, as of the snapshot: the first
   * occurrence after then. A schedule that is off, or never runs again, has none.
   */
  nextRuns: Record<string, string>
}

/**
 * A task's repeat, as GET and PUT /codex-api/todos/:id/repeat answer it `{ data }`. PUT takes what
 * todo_update's repeat takes: `{ every, at?, on?, chat?, prompt? }`, an RRULE, `{ rule, chat?,
 * prompt? }`, or null to stop it. POST /codex-api/todos/:id/repeat/run runs it now and answers
 * `{ data: { run, repeat } }`. Its runs are in GET /codex-api/schedules, under its schedule's id.
 */
export type TaskRepeat = {
  todoId: string
  /** null when the task doesn't repeat. */
  schedule: Schedule | null
  /** When it runs, in plain words on the home clock: "daily at 8:45 AM"; '' when it doesn't repeat. */
  when: string
  /** Its next run, as ISO; null when it doesn't repeat, is off, or never runs again. */
  nextIso: string | null
}

/** How a run's message to a chat begins, by owner, as the scheduler sends it through the chat mailbox. */
export const RUN_PART_HEADS = { task: '[Repeat]', checkIn: '[Check-in]' } as const satisfies Record<ScheduleOwner['kind'], string>

/** Published with `{ snapshot: SchedulesSnapshot }` after every change to schedules, runs or settings. */
export const SCHEDULES_UPDATED_METHOD = 'codexui/schedules/updated'
