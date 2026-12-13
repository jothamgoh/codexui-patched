import type { ChannelCheckIn, ChannelCheckInPatch } from '../types/checkIns'
import type { ScheduleRun, ScheduleSettings, SchedulesSnapshot, TaskRepeat } from '../types/schedules'

/**
 * The schedules on the server (types/schedules.ts): the snapshot pages show, kept live by
 * SCHEDULES_UPDATED_METHOD, each task's repeat, each channel's check-in, and the settings.
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** A request the server refused, with its message and status: 409 when a task's last run is still going, say. */
export class ScheduleRequestFailed extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/** Errors carry the server's message, such as "Runs must be at least an hour apart.", for the page to show as is. */
async function request<T>(path: string, init: RequestInit | undefined, read: (data: unknown) => T | null, action: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch {
    throw new Error(`Couldn’t ${action}: this device can’t reach CodexUI. Check the connection and try again.`)
  }
  const payload = asRecord(await response.json().catch(() => null))
  if (!response.ok) {
    const message = payload?.error
    throw new ScheduleRequestFailed(typeof message === 'string' && message ? message : `Couldn’t ${action} (error ${String(response.status)}).`, response.status)
  }
  const value = read(payload?.data)
  if (value === null) throw new Error(`Couldn’t ${action}: CodexUI sent back something this page can’t read.`)
  return value
}

function json(method: string, body?: unknown): RequestInit {
  return body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

/** A snapshot as the server sends it; null for anything else. */
export function readSchedulesSnapshot(value: unknown): SchedulesSnapshot | null {
  const data = asRecord(value)
  return data && Array.isArray(data.schedules) && Array.isArray(data.runs) && asRecord(data.settings) && typeof data.timeZone === 'string' && asRecord(data.nextRuns)
    ? data as unknown as SchedulesSnapshot
    : null
}

function readTaskRepeat(value: unknown): TaskRepeat | null {
  const data = asRecord(value)
  return data && typeof data.todoId === 'string' && 'schedule' in data ? data as unknown as TaskRepeat : null
}

function readCheckIn(value: unknown): ChannelCheckIn | null {
  const data = asRecord(value)
  return data && typeof data.channelId === 'string' && typeof data.enabled === 'boolean' && asRecord(data.rule) ? data as unknown as ChannelCheckIn : null
}

function readRun(value: unknown): ScheduleRun | null {
  const data = asRecord(value)
  return data && typeof data.id === 'string' && typeof data.status === 'string' ? data as unknown as ScheduleRun : null
}

function todoRepeatPath(todoId: string): string {
  return `/codex-api/todos/${encodeURIComponent(todoId)}/repeat`
}

function checkInPath(channelId: string): string {
  return `/codex-api/channels/${encodeURIComponent(channelId)}/check-in`
}

/** GET /codex-api/schedules → `{ data: SchedulesSnapshot }`. */
export function getSchedules(): Promise<SchedulesSnapshot> {
  return request('/codex-api/schedules', undefined, readSchedulesSnapshot, 'load the repeats and check-ins')
}

/** PUT /codex-api/todos/:id/repeat with what todo_update repeat takes, or null to stop it → `{ data: TaskRepeat }`. */
export function setTaskRepeat(todoId: string, repeat: Record<string, unknown> | null): Promise<TaskRepeat> {
  return request(todoRepeatPath(todoId), json('PUT', repeat), readTaskRepeat, repeat ? 'save the repeat' : 'stop the repeat')
}

/** POST /codex-api/todos/:id/repeat/run → `{ data: { run, repeat } }`. */
export function runTaskRepeat(todoId: string): Promise<{ run: ScheduleRun; repeat: TaskRepeat }> {
  return request(`${todoRepeatPath(todoId)}/run`, json('POST'), (value) => {
    const data = asRecord(value)
    const run = readRun(data?.run)
    const repeat = readTaskRepeat(data?.repeat)
    return run && repeat ? { run, repeat } : null
  }, 'start the run')
}

/** GET /codex-api/channels/:id/check-in → `{ data: ChannelCheckIn }`; one never set is off, at the default time. */
export function getChannelCheckIn(channelId: string): Promise<ChannelCheckIn> {
  return request(checkInPath(channelId), undefined, readCheckIn, 'load the check-in')
}

/** PUT /codex-api/channels/:id/check-in `{ enabled?, rule?, prompt?, atQuietHoursEnd? }` → `{ data: ChannelCheckIn }`. */
export function setChannelCheckIn(channelId: string, patch: ChannelCheckInPatch): Promise<ChannelCheckIn> {
  return request(checkInPath(channelId), json('PUT', patch), readCheckIn, 'save the check-in')
}

/** POST /codex-api/channels/:id/check-in/run → `{ data: { run, checkIn } }`. */
export function runChannelCheckIn(channelId: string): Promise<{ run: ScheduleRun; checkIn: ChannelCheckIn }> {
  return request(`${checkInPath(channelId)}/run`, json('POST'), (value) => {
    const data = asRecord(value)
    const run = readRun(data?.run)
    const checkIn = readCheckIn(data?.checkIn)
    return run && checkIn ? { run, checkIn } : null
  }, 'start the check-in')
}

/** PUT /codex-api/schedules/settings `{ chatOffers }` → `{ data: ScheduleSettings }`. */
export function saveScheduleSettings(patch: Partial<ScheduleSettings>): Promise<ScheduleSettings> {
  return request('/codex-api/schedules/settings', json('PUT', patch), (value) => {
    const data = asRecord(value)
    return data && typeof data.chatOffers === 'boolean' ? { chatOffers: data.chatOffers } : null
  }, 'save the setting')
}
