import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dayNumber } from '../utils/relativeTime'

/**
 * What backups that charge per use spent today covering paused channels (channelCover.ts), so
 * covering stops for the day at Jo's cap (coverDailyCapUsd). OpenCode reports each chat's cost so far
 * (`costUsd` on `thread/tokenUsage/updated`, and the session's own `cost`): what a covering chat's
 * cost grew by while it covered counts towards the day it grew on. Claude and Codex chats run on a
 * plan and report none. Kept in one small file in CODEX_HOME, so a restart keeps the day's total.
 */

type SpendState = {
  /** The day the total is for (dayNumber in Jo's time zone); null before anything was spent. */
  day: number | null
  usd: number
  /** The day Jo was told covering stopped at the cap; null when never. */
  toldDay: number | null
  /** Each covering chat's cost when last seen, by chat: what it spent past this counts. */
  chats: Record<string, number>
}

const EMPTY: SpendState = { day: null, usd: 0, toldDay: null, chats: {} }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseState(raw: string): SpendState {
  let record: Record<string, unknown> | null = null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    record = null
  }
  if (!record) return { ...EMPTY, chats: {} }
  const chats: Record<string, number> = {}
  for (const [threadId, cost] of Object.entries(asRecord(record.chats) ?? {})) {
    const value = finite(cost)
    if (threadId && value !== null && value >= 0) chats[threadId] = value
  }
  return { day: finite(record.day), usd: Math.max(0, finite(record.usd) ?? 0), toldDay: finite(record.toldDay), chats }
}

export type CoverSpendOptions = {
  stateFilePath: string
  /** Whether the chat's agent charges per use and reports its cost (OpenCode); others are never counted. */
  charges: (threadId: string) => boolean
  /** A chat's cost so far in US dollars as its agent reads it now; null when it can't tell. */
  costOf: (threadId: string) => Promise<number | null>
  timeZone: () => string
  now?: () => number
}

export class CoverSpend {
  private readonly stateFilePath: string
  private readonly charges: CoverSpendOptions['charges']
  private readonly costOf: CoverSpendOptions['costOf']
  private readonly timeZone: () => string
  private readonly now: () => number
  private queue: Promise<void> = Promise.resolve()
  /** The file as last read or written: this is its only writer, and usage updates come often. */
  private cached: SpendState | null = null

  constructor(options: CoverSpendOptions) {
    this.stateFilePath = options.stateFilePath
    this.charges = options.charges
    this.costOf = options.costOf
    this.timeZone = options.timeZone
    this.now = options.now ?? Date.now
  }

  /** What covering chats spent today, in US dollars. */
  today(): Promise<number> {
    return this.enqueue(async () => {
      const state = await this.load()
      return state.day === this.day() ? state.usd : 0
    })
  }

  /**
   * Counts what the chat spends from now on, while it covers: a new chat from nothing, one that
   * covered before from what it has cost so far.
   */
  track(threadId: string, fresh: boolean): Promise<void> {
    if (!this.charges(threadId)) return Promise.resolve()
    return this.enqueue(async () => {
      const state = await this.load()
      if (threadId in state.chats) return
      const cost = fresh ? 0 : await this.costOf(threadId).catch(() => null)
      if (!fresh && cost === null) return
      await this.write({ ...state, chats: { ...state.chats, [threadId]: cost ?? 0 } })
    })
  }

  /** Stops counting the chat, once it covers no more, after counting what it spent until now. */
  async untrack(threadId: string): Promise<void> {
    await this.settle(threadId)
    await this.enqueue(async () => {
      const state = await this.load()
      if (!(threadId in state.chats)) return
      const chats = { ...state.chats }
      delete chats[threadId]
      await this.write({ ...state, chats })
    })
  }

  /** The chat's cost so far as its agent reports it: what it grew by since last seen counts today. */
  observe(threadId: string, costUsd: number): Promise<void> {
    return this.enqueue(async () => {
      const state = await this.load()
      const last = state.chats[threadId]
      if (last === undefined || !Number.isFinite(costUsd)) return
      const grew = Math.max(0, costUsd - last)
      if (grew === 0) return
      const day = this.day()
      const usd = (state.day === day ? state.usd : 0) + grew
      await this.write({ ...state, day, usd, chats: { ...state.chats, [threadId]: Math.max(costUsd, last) } })
    })
  }

  /** Reads a counted chat's cost from its agent now, as after its reply ends. */
  async settle(threadId: string): Promise<void> {
    const counted = await this.enqueue(async () => threadId in (await this.load()).chats)
    if (!counted) return
    const cost = await this.costOf(threadId).catch(() => null)
    if (cost !== null) await this.observe(threadId, cost)
  }

  /** Whether Jo is to be told today that covering stopped at the cap: true once a day, then false. */
  tellOnce(): Promise<boolean> {
    return this.enqueue(async () => {
      const state = await this.load()
      const day = this.day()
      if (state.toldDay === day) return false
      await this.write({ ...state, toldDay: day })
      return true
    })
  }

  private day(): number | null {
    return dayNumber(this.now(), this.timeZone())
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.queue.then(operation)
    this.queue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<SpendState> {
    if (this.cached) return this.cached
    try {
      this.cached = parseState(await readFile(this.stateFilePath, 'utf8'))
    } catch (error) {
      if (asRecord(error)?.code !== 'ENOENT') throw error
      this.cached = { ...EMPTY, chats: {} }
    }
    return this.cached
  }

  private async write(state: SpendState): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
      this.cached = state
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
