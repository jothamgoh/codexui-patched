import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { ThreadDoneState, TodoItem } from '../api/chatTasks'
import { NOTIFICATION_SCHEDULE_PATH, type NotificationSchedule } from '../api/notificationSettings'
import { buildInbox, type InboxSectionId } from '../utils/notificationActivity'
import { composeMorningBrief, type BriefInputs } from './notificationDigests'
import { applySchedulePatch, briefDue, readStoredSchedule, ScheduleInputError, zonedClock } from './notificationSchedule'
import { selectSnapshotActivity, type VoiceSourceSnapshot } from './voice/voiceContext'
import { collectVoiceSnapshot, type VoiceBridgeSources, type VoicePushSink } from './voice/voiceRoutes'
import type { CustomNotification } from './webPushTurnNotifier'

/**
 * Sends the morning brief. A timer checks the wall clock at the start of every minute; the
 * settings and the last brief's date live in one state file next to the other CodexUI state, so
 * a restart never repeats a brief.
 */

const STATE_FILE_NAME = 'codexui-notification-schedule.json'
const STATE_VERSION = 1
const MAX_BODY_BYTES = 16 * 1024
const MINUTE_MS = 60_000
/** Checks land just after each minute starts, so 08:00 is seen at 08:00:00. */
const MINUTE_SLACK_MS = 50
/** The first check waits for the chat backends to start, so the brief counts their chats. */
const DEFAULT_START_DELAY_MS = 30_000
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u

type ScheduleState = {
  schedule: NotificationSchedule
  /** The date, in the schedule's zone, of the last morning brief: sent, or with nothing to say. */
  lastBriefDate: string | null
}

type Timers = { setTimeout: (callback: () => void, delayMs: number) => { unref?: () => unknown }; clearTimeout: (timer: never) => void }

export type NotificationSchedulerOptions = {
  stateFilePath: string
  readBriefInputs: () => Promise<BriefInputs>
  /** Delivers a push through every channel a finished chat uses, with their own settings. */
  send: (push: CustomNotification) => Promise<void>
  now?: () => number
  startDelayMs?: number
  timers?: Timers
  log?: (line: string) => void
}

export type NotificationScheduler = {
  /** GET and PUT /codex-api/notifications/schedule. */
  handleRequest: (req: IncomingMessage, res: ServerResponse, next: () => void) => void
  /** One check of the clock; the timer runs it every minute. */
  check: () => Promise<void>
  dispose: () => void
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The saved state, or the defaults when there is none; a damaged file is replaced on the next save. */
function readState(path: string, log: (line: string) => void): ScheduleState {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (asRecord(error)?.code !== 'ENOENT') log(`[notification-schedule] Could not read ${basename(path)}, so the defaults apply: ${errorMessage(error)}`)
    return { schedule: readStoredSchedule(null), lastBriefDate: null }
  }
  let record: Record<string, unknown> | null = null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    record = null
  }
  if (!record) log(`[notification-schedule] ${basename(path)} is not valid JSON, so the defaults apply.`)
  const lastBriefDate = record?.lastBriefDate
  return {
    schedule: readStoredSchedule(record?.schedule),
    lastBriefDate: typeof lastBriefDate === 'string' && CALENDAR_DATE.test(lastBriefDate) ? lastBriefDate : null,
  }
}

async function writeState(path: string, state: ScheduleState): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid.toString()}-${randomUUID()}`
  try {
    await writeFile(temporaryPath, `${JSON.stringify({ version: STATE_VERSION, ...state }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporaryPath, path)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new ScheduleInputError('The request body is too large.')
    chunks.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new ScheduleInputError('Expected a JSON object.')
  }
}

export function createNotificationScheduler(options: NotificationSchedulerOptions): NotificationScheduler {
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.log(line))
  const timers = options.timers ?? (globalThis as unknown as Timers)
  const state = readState(options.stateFilePath, log)
  let previousCheckAt: number | null = null
  let timer: ReturnType<Timers['setTimeout']> | null = null
  let disposed = false
  let writes: Promise<void> = Promise.resolve()
  let checks: Promise<void> = Promise.resolve()

  /** Saves the state as it stands when the write runs, after any earlier write. */
  const persist = (): Promise<void> => {
    const write = writes.then(() => writeState(options.stateFilePath, state))
    writes = write.catch(() => undefined)
    return write
  }

  const sendBrief = async (at: number, date: string): Promise<void> => {
    // Saved before anything is sent, so a restart cannot send a second brief the same day.
    state.lastBriefDate = date
    await persist()
    const brief = composeMorningBrief({ ...(await options.readBriefInputs()), now: at, timeZone: state.schedule.timeZone })
    if (!brief) {
      log('[morning-brief] Nothing to say this morning, so no brief.')
      return
    }
    await options.send(brief)
    log('[morning-brief] Sent.')
  }

  const runCheck = async (): Promise<void> => {
    if (disposed) return
    const at = now()
    const { schedule } = state
    const clock = zonedClock(at, schedule.timeZone)
    const previous = previousCheckAt === null ? null : zonedClock(previousCheckAt, schedule.timeZone)
    previousCheckAt = at
    if (briefDue({ schedule, lastBriefDate: state.lastBriefDate, now: clock, previous })) {
      await sendBrief(at, clock.date).catch((error: unknown) => log(`[morning-brief] Failed: ${errorMessage(error)}`))
    }
  }

  const check = (): Promise<void> => {
    checks = checks.then(runCheck).catch((error: unknown) => log(`[notification-schedule] Check failed: ${errorMessage(error)}`))
    return checks
  }

  const arm = (delayMs: number): void => {
    if (disposed) return
    timer = timers.setTimeout(() => {
      timer = null
      void check().then(() => arm(MINUTE_MS - (now() % MINUTE_MS) + MINUTE_SLACK_MS))
    }, delayMs)
    timer.unref?.()
  }

  const handleRequest = (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    if ((req.url ?? '').split('?')[0] !== NOTIFICATION_SCHEDULE_PATH) {
      next()
      return
    }
    void (async () => {
      if (req.method === 'GET') {
        sendJson(res, 200, { data: state.schedule })
        return
      }
      if (req.method === 'PUT') {
        const schedule = applySchedulePatch(state.schedule, await readJsonBody(req))
        state.schedule = schedule
        await persist()
        sendJson(res, 200, { data: schedule })
        return
      }
      res.setHeader('Allow', 'GET, PUT')
      sendJson(res, 405, { error: 'Use GET or PUT.' })
    })().catch((error: unknown) => {
      if (error instanceof ScheduleInputError) sendJson(res, 400, { error: error.message })
      else sendJson(res, 500, { error: errorMessage(error) })
    })
  }

  arm(options.startDelayMs ?? DEFAULT_START_DELAY_MS)

  return {
    handleRequest,
    check,
    dispose: () => {
      disposed = true
      if (timer) timers.clearTimeout(timer as never)
      timer = null
    },
  }
}

/** The inbox's Needs you and unread totals, as its Unread tab counts them. */
export function inboxCounts(snapshot: VoiceSourceSnapshot, doneAtByThreadId: Record<string, string>): Pick<BriefInputs, 'needsYou' | 'unread'> {
  const { threads, board, selection } = selectSnapshotActivity(snapshot)
  const sections = buildInbox({
    activity: selection,
    filter: 'unread',
    threads,
    boardActivity: board.boardActivity,
    boardAttention: board.boardAttention,
    pinned: [],
    earlierLimit: 0,
    now: snapshot.nowMs,
    doneAtByThreadId,
  })
  const total = (id: InboxSectionId) => sections.find((section) => section.id === id)?.total ?? 0
  return { needsYou: total('needs_you'), unread: total('ready') }
}

export type ServerNotificationSchedulerSources = {
  bridge: {
    voice: VoiceBridgeSources
    listTodos: () => Promise<TodoItem[]>
    readThreadDone: () => Promise<ThreadDoneState>
  }
  webPush: Pick<VoicePushSink, 'readHistory'> & { sendScheduledNotification: (push: CustomNotification) => Promise<void> }
  telegram: { sendScheduledMessage: (text: string, path: string) => Promise<void> }
}

/** The scheduler as the production and Vite dev servers run it, on the server's own state and channels. */
export function createServerNotificationScheduler({ bridge, webPush, telegram }: ServerNotificationSchedulerSources): NotificationScheduler {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  const warn = (label: string) => (error: unknown) => console.warn(`${label}: ${errorMessage(error)}`)
  return createNotificationScheduler({
    stateFilePath: join(codexHome, STATE_FILE_NAME),
    readBriefInputs: async () => {
      const [snapshot, todos, done] = await Promise.all([
        collectVoiceSnapshot(bridge.voice, webPush),
        bridge.listTodos().catch((error: unknown) => {
          warn('[morning-brief] Could not read the to-dos')(error)
          return [] as TodoItem[]
        }),
        bridge.readThreadDone().catch((): ThreadDoneState => ({ doneAtByThreadId: {} })),
      ])
      return { todos, ...inboxCounts(snapshot, done.doneAtByThreadId) }
    },
    send: async (push) => {
      await Promise.all([
        webPush.sendScheduledNotification(push).catch(warn('[web-push] Could not send a scheduled push')),
        telegram.sendScheduledMessage(`${push.title} · ${push.body}`, push.url).catch(warn('[telegram] Could not send a scheduled message')),
      ])
    },
  })
}
