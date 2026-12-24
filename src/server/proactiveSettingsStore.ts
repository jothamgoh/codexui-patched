import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  DEFAULT_PROACTIVE_SETTINGS,
  dollars,
  MAX_BACKUP_MODELS,
  MAX_CONDENSE_AT_TOKENS,
  MAX_COVER_CAP_USD,
  MIN_CONDENSE_AT_TOKENS,
  MIN_COVER_CAP_USD,
  type ProactiveSettings,
} from '../types/proactive'
import { readReasoningEffort } from './chatMailbox'

/** A save the user can fix; the message is shown on the Settings page as is. */
export class ProactiveSettingsRequestError extends Error {
  readonly status = 400
}

type Settings = Omit<ProactiveSettings, 'updatedAtIso'>
type StoredState = Settings & { version: number; updatedAtIso: string | null }

const FIELDS = ['condenseAtTokens', 'mainModel', 'taskModel', 'mainEffort', 'taskEffort', 'backupModels', 'coverPausedChannels', 'coverDailyCapUsd'] as const satisfies ReadonlyArray<keyof Settings>
const tokens = (value: number) => value.toLocaleString('en-US')

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isSetPoint(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_CONDENSE_AT_TOKENS && value <= MAX_CONDENSE_AT_TOKENS
}

/** A daily cap in US dollars, to the cent, in range. */
function isCap(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_COVER_CAP_USD && value <= MAX_COVER_CAP_USD
    && Math.abs(Math.round(value * 100) - value * 100) < 1e-6
}

/** Model names in order, trimmed, with empty ones and repeats left out. */
function tidyModels(models: string[]): string[] {
  return [...new Set(models.map((model) => model.trim()).filter(Boolean))]
}

/**
 * The fields a PUT body changes, each checked; a field it leaves out keeps its value. Each error
 * says how to fix the save. `updatedAtIso`, which a page may send back, is ignored.
 */
export function parseProactiveSettingsPatch(body: unknown): Partial<Settings> {
  const record = asRecord(body)
  if (!record) throw new ProactiveSettingsRequestError('Send the settings as an object, such as { "condenseAtTokens": 200000 }.')
  const unknown = Object.keys(record).find((key) => key !== 'updatedAtIso' && !(FIELDS as readonly string[]).includes(key))
  if (unknown) throw new ProactiveSettingsRequestError(`Proactive settings have no "${unknown}". Change condenseAtTokens, mainModel, taskModel, mainEffort, taskEffort, backupModels, coverPausedChannels or coverDailyCapUsd.`)
  const patch: Partial<Settings> = {}
  if ('condenseAtTokens' in record) {
    if (!isSetPoint(record.condenseAtTokens)) {
      throw new ProactiveSettingsRequestError(`Set condenseAtTokens to a whole number of tokens from ${tokens(MIN_CONDENSE_AT_TOKENS)} to ${tokens(MAX_CONDENSE_AT_TOKENS)}.`)
    }
    patch.condenseAtTokens = record.condenseAtTokens
  }
  if ('mainModel' in record) {
    if (typeof record.mainModel !== 'string') throw new ProactiveSettingsRequestError('Set mainModel to a model name, or "" for each chat\'s own model.')
    patch.mainModel = record.mainModel.trim()
  }
  if ('taskModel' in record) {
    if (typeof record.taskModel !== 'string') throw new ProactiveSettingsRequestError('Set taskModel to a model name, or "" for the main model.')
    patch.taskModel = record.taskModel.trim()
  }
  for (const field of ['mainEffort', 'taskEffort'] as const) {
    if (!(field in record)) continue
    const effort = readReasoningEffort(record[field])
    if (!effort && record[field] !== '') {
      throw new ProactiveSettingsRequestError(`Set ${field} to an effort such as "high", or "" for ${field === 'mainEffort' ? 'the default' : 'the main model\'s effort'}.`)
    }
    patch[field] = effort ?? ''
  }
  if ('backupModels' in record) {
    const models = record.backupModels
    if (!Array.isArray(models) || models.some((model) => typeof model !== 'string')) {
      throw new ProactiveSettingsRequestError('Send backupModels as a list of model names.')
    }
    const kept = tidyModels(models as string[])
    if (kept.length > MAX_BACKUP_MODELS) throw new ProactiveSettingsRequestError(`Keep it to ${String(MAX_BACKUP_MODELS)} backup models.`)
    patch.backupModels = kept
  }
  if ('coverPausedChannels' in record) {
    if (typeof record.coverPausedChannels !== 'boolean') throw new ProactiveSettingsRequestError('Set coverPausedChannels to true or false.')
    patch.coverPausedChannels = record.coverPausedChannels
  }
  if ('coverDailyCapUsd' in record) {
    if (!isCap(record.coverDailyCapUsd)) {
      throw new ProactiveSettingsRequestError(`Set coverDailyCapUsd to an amount in US dollars from ${dollars(MIN_COVER_CAP_USD)} to ${dollars(MAX_COVER_CAP_USD)}, to the cent.`)
    }
    patch.coverDailyCapUsd = record.coverDailyCapUsd
  }
  return patch
}

/** Null when the text is not proactive settings at all; a field it lacks or can't use takes its default. */
function parseState(raw: string): StoredState | null {
  let record: Record<string, unknown> | null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!record) return null
  const defaults = DEFAULT_PROACTIVE_SETTINGS
  const models = Array.isArray(record.backupModels) ? record.backupModels.filter((model): model is string => typeof model === 'string') : defaults.backupModels
  return {
    version: typeof record.version === 'number' ? record.version : 0,
    condenseAtTokens: isSetPoint(record.condenseAtTokens) ? record.condenseAtTokens : defaults.condenseAtTokens,
    mainModel: typeof record.mainModel === 'string' ? record.mainModel.trim() : defaults.mainModel,
    taskModel: typeof record.taskModel === 'string' ? record.taskModel.trim() : defaults.taskModel,
    mainEffort: readReasoningEffort(record.mainEffort) ?? defaults.mainEffort,
    taskEffort: readReasoningEffort(record.taskEffort) ?? defaults.taskEffort,
    backupModels: tidyModels(models).slice(0, MAX_BACKUP_MODELS),
    coverPausedChannels: typeof record.coverPausedChannels === 'boolean' ? record.coverPausedChannels : defaults.coverPausedChannels,
    coverDailyCapUsd: isCap(record.coverDailyCapUsd) ? record.coverDailyCapUsd : defaults.coverDailyCapUsd,
    updatedAtIso: typeof record.updatedAtIso === 'string' ? record.updatedAtIso : null,
  }
}

function sameSettings(a: Settings, b: Settings): boolean {
  return FIELDS.every((field) => JSON.stringify(a[field]) === JSON.stringify(b[field]))
}

/**
 * Proactive work's settings (types/proactive.ts): one JSON file in CODEX_HOME, written atomically
 * and read on every call, so the next reply follows the latest. Every change goes through one
 * queue; a damaged file is reported and never overwritten.
 */
export class ProactiveSettingsStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: { stateFilePath: string; now?: () => Date }) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  read(): Promise<ProactiveSettings> {
    return this.enqueue(async () => this.view(await this.load()))
  }

  /** Saves the fields a PUT body changes (parseProactiveSettingsPatch); `changed` is false when they already had those values. */
  save(body: unknown): Promise<{ settings: ProactiveSettings; changed: boolean }> {
    const patch = parseProactiveSettingsPatch(body)
    return this.enqueue(async () => {
      const state = await this.load()
      const merged = { ...state, ...patch }
      if (sameSettings(merged, state)) return { settings: this.view(state), changed: false }
      const next: StoredState = { ...merged, version: state.version + 1, updatedAtIso: this.now().toISOString() }
      await this.write(next)
      return { settings: this.view(next), changed: true }
    })
  }

  private view(state: StoredState): ProactiveSettings {
    return {
      condenseAtTokens: state.condenseAtTokens,
      mainModel: state.mainModel,
      taskModel: state.taskModel,
      mainEffort: state.mainEffort,
      taskEffort: state.taskEffort,
      backupModels: state.backupModels,
      coverPausedChannels: state.coverPausedChannels,
      coverDailyCapUsd: state.coverDailyCapUsd,
      updatedAtIso: state.updatedAtIso,
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<StoredState> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (asRecord(error)?.code === 'ENOENT') return { ...DEFAULT_PROACTIVE_SETTINGS, version: 0 }
      throw error
    }
    const state = parseState(raw)
    if (!state) throw new Error(`${basename(this.stateFilePath)} is not valid proactive settings; fix it or move it aside.`)
    return state
  }

  private async write(state: StoredState): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
