import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { NOTIFICATION_SCHEDULE_PATH, type NotificationSchedule } from '../api/notificationSettings'
import { activityThreadTitle } from '../utils/notificationActivity'
import type { MorningBriefLink } from './checkIns'
import { composeAwaySummary, type HeldPush } from './notificationDigests'
import { applySchedulePatch, isQuietAt, minuteOfDay, NOTIFICATION_SCHEDULE_STATE_FILE, readStoredSchedule, ScheduleInputError } from './notificationSchedule'
import { flagThreads } from './voice/voiceContext'
import { collectVoiceSnapshot, type VoiceBridgeSources, type VoicePushSink } from './voice/voiceRoutes'
import type { CustomNotification } from './webPushTurnNotifier'

/**
 * Runs quiet hours. A timer checks the wall clock at the start of every minute and, once quiet
 * hours are over, sends what they held as one summary. The settings and the held pushes live in
 * one state file next to the other CodexUI state, so a restart loses neither.
 */

const STATE_VERSION = 1
const MAX_HELD_PUSHES = 200
const MAX_BODY_BYTES = 16 * 1024
const MINUTE_MS = 60_000
/** Checks land just after each minute starts, so 08:00 is seen at 08:00:00. */
const MINUTE_SLACK_MS = 50
/** The first check waits for the chat backends to start, so a summary sent then names chats by their current titles. */
const DEFAULT_START_DELAY_MS = 30_000
/** How long quiet hours' summary waits for the morning brief that takes it over before it goes out anyway. */
export const BRIEF_WAIT_MS = 15 * MINUTE_MS
const HELD_KINDS: ReadonlySet<string> = new Set<HeldPush['kind']>(['finished', 'failed', 'alert'])

type ScheduleState = {
  schedule: NotificationSchedule
  held: HeldPush[]
}

type Timers = { setTimeout: (callback: () => void, delayMs: number) => { unref?: () => unknown }; clearTimeout: (timer: never) => void }

export type NotificationSchedulerOptions = {
  stateFilePath: string
  /** The chats' current titles by thread id, to name held chats in the summary. */
  readChatTitles: () => Promise<Record<string, string>>
  /** Delivers a push through every channel a finished chat uses, with their own settings. */
  send: (push: CustomNotification) => Promise<void>
  now?: () => number
  startDelayMs?: number
  timers?: Timers
  log?: (line: string) => void
  /**
   * The morning brief. When it sends its message just as quiet hours end, it tells what they held
   * back (it takes the summary with takeAwaySummary), so there is one push, not two; the summary
   * waits up to BRIEF_WAIT_MS for it. It also hears quiet hours change, since it comes when they end.
   */
  brief?: { takesAway: () => Promise<boolean>; quietHoursChanged: () => Promise<void> }
}

export type NotificationScheduler = {
  /** True while quiet hours hold back pushes that ask nothing of the user. */
  isQuiet: () => boolean
  /** Keeps a push quiet hours held back, for the one summary when they end. */
  hold: (push: HeldPush) => void
  /**
   * Once quiet hours are over, takes what they held back as their one summary, which then never
   * goes out: the morning brief tells it instead. Null while quiet, or when nothing was held.
   */
  takeAwaySummary: () => Promise<CustomNotification | null>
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

function readHeldPush(value: unknown): HeldPush | null {
  const record = asRecord(value)
  const text = (field: string) => (typeof record?.[field] === 'string' ? (record[field] as string).trim() : '')
  const url = text('url')
  if (!text('id') || !HELD_KINDS.has(text('kind')) || !url.startsWith('/#/') || !text('atIso')) return null
  return {
    id: text('id'),
    kind: text('kind') as HeldPush['kind'],
    title: text('title'),
    url,
    atIso: text('atIso'),
    ...(text('threadId') ? { threadId: text('threadId') } : {}),
  }
}

/** The saved state, or the defaults when there is none; a damaged file is replaced on the next save. */
function readState(path: string, log: (line: string) => void): ScheduleState {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (asRecord(error)?.code !== 'ENOENT') log(`[notification-schedule] Could not read ${basename(path)}, so the defaults apply: ${errorMessage(error)}`)
    return { schedule: readStoredSchedule(null), held: [] }
  }
  let record: Record<string, unknown> | null = null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    record = null
  }
  if (!record) log(`[notification-schedule] ${basename(path)} is not valid JSON, so the defaults apply.`)
  return {
    schedule: readStoredSchedule(record?.schedule),
    held: Array.isArray(record?.held)
      ? record.held.flatMap((value) => readHeldPush(value) ?? []).slice(-MAX_HELD_PUSHES)
      : [],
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

  /** Takes every held push, saved as taken, and words them as one summary; null when none were held. */
  const takeHeld = async (): Promise<{ count: number; summary: CustomNotification | null }> => {
    const held = state.held
    if (held.length === 0) return { count: 0, summary: null }
    state.held = []
    try {
      await persist()
    } catch (error) {
      // Kept for the next check, so the summary goes out once it can be saved as sent.
      state.held = [...held, ...state.held].slice(-MAX_HELD_PUSHES)
      throw error
    }
    const titles = await options.readChatTitles().catch(() => ({}))
    return { count: held.length, summary: composeAwaySummary(held, titles) }
  }

  const pushes = (count: number): string => `${count.toString()} held push${count === 1 ? '' : 'es'}`

  const sendAwaySummary = async (): Promise<void> => {
    const { count, summary } = await takeHeld()
    if (count === 0) return
    if (summary) await options.send(summary)
    log(`[quiet-hours] Sent one summary for ${pushes(count)}.`)
  }

  const isQuiet = (): boolean => isQuietAt(minuteOfDay(now(), state.schedule.timeZone), state.schedule.quietHours)

  /** Since when the summary has waited for the morning brief to take it; null while it isn't waiting. */
  let briefWaitSince: number | null = null

  /** Whether the morning brief takes the summary over now; after BRIEF_WAIT_MS of waiting, never. */
  const briefTakesOver = async (): Promise<boolean> => {
    if (!options.brief) return false
    const nowMs = now()
    if (briefWaitSince !== null && nowMs - briefWaitSince >= BRIEF_WAIT_MS) return false
    const takes = await options.brief.takesAway().catch(() => false)
    if (takes) briefWaitSince ??= nowMs
    return takes
  }

  const runCheck = async (): Promise<void> => {
    if (disposed || state.held.length === 0 || isQuiet()) {
      briefWaitSince = null
      return
    }
    if (await briefTakesOver()) return
    await sendAwaySummary().catch((error: unknown) => log(`[quiet-hours] Could not send the summary: ${errorMessage(error)}`))
  }

  const takeAwaySummary = async (): Promise<CustomNotification | null> => {
    if (disposed || isQuiet()) return null
    const { count, summary } = await takeHeld()
    if (count > 0) log(`[quiet-hours] The morning brief tells ${pushes(count)} in place of the summary.`)
    return summary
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

  const hold = (push: HeldPush): void => {
    if (disposed || state.held.some((item) => item.id === push.id)) return
    state.held = [...state.held, push].slice(-MAX_HELD_PUSHES)
    void persist().catch((error: unknown) => log(`[quiet-hours] Could not save a held push: ${errorMessage(error)}`))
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
        // The morning brief comes when quiet hours end, so it moves with them.
        await options.brief?.quietHoursChanged().catch((error: unknown) => log(`[quiet-hours] Could not move the morning brief: ${errorMessage(error)}`))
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
    isQuiet,
    hold,
    takeAwaySummary,
    handleRequest,
    check,
    dispose: () => {
      disposed = true
      if (timer) timers.clearTimeout(timer as never)
      timer = null
    },
  }
}

export type ServerNotificationSchedulerSources = {
  bridge: { voice: VoiceBridgeSources; morningBrief: MorningBriefLink }
  webPush: Pick<VoicePushSink, 'readHistory'> & { sendScheduledNotification: (push: CustomNotification) => Promise<void> }
  telegram: { sendScheduledMessage: (text: string, path: string) => Promise<void> }
}

/** The scheduler as the production and Vite dev servers run it, on the server's own state and channels. */
export function createServerNotificationScheduler({ bridge, webPush, telegram }: ServerNotificationSchedulerSources): NotificationScheduler {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  const warn = (label: string) => (error: unknown) => console.warn(`${label}: ${errorMessage(error)}`)
  const scheduler = createNotificationScheduler({
    stateFilePath: join(codexHome, NOTIFICATION_SCHEDULE_STATE_FILE),
    brief: bridge.morningBrief,
    readChatTitles: async () => {
      const snapshot = await collectVoiceSnapshot(bridge.voice, webPush)
      return Object.fromEntries(flagThreads(snapshot).map((thread) => [thread.id, activityThreadTitle(thread)]))
    },
    send: async (push) => {
      await Promise.all([
        webPush.sendScheduledNotification(push).catch(warn('[web-push] Could not send a scheduled push')),
        telegram.sendScheduledMessage(`${push.title} · ${push.body}`, push.url).catch(warn('[telegram] Could not send a scheduled message')),
      ])
    },
  })
  bridge.morningBrief.useQuietHours(scheduler)
  return scheduler
}
