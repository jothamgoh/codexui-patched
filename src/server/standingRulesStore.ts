import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { MAX_STANDING_RULE_LENGTH, MAX_STANDING_RULES, type StandingRules } from '../types/standingRules'

/** A save the user can fix; the message is shown on the Settings page as is. */
export class StandingRulesRequestError extends Error {
  readonly status = 400
}

type StoredState = { version: number; rules: string[]; updatedAtIso: string | null }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** One rule as a line: runs of spaces and line breaks become one space. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/** The rules as a list, in order, with empty ones and repeats (in any case) left out. */
function tidy(rules: string[]): string[] {
  const seen = new Set<string>()
  return rules.map(oneLine).filter((rule) => {
    const key = rule.toLowerCase()
    if (!rule || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The rules a PUT body `{ rules: string[] }` sets; each error says how to fix the save. */
export function parseStandingRules(body: unknown): string[] {
  const rules = asRecord(body)?.rules
  if (!Array.isArray(rules)) throw new StandingRulesRequestError('Send the rules as { rules: [...] }, each a sentence.')
  if (rules.some((rule) => typeof rule !== 'string')) throw new StandingRulesRequestError('Write each rule as text.')
  const kept = tidy(rules as string[])
  if (kept.some((rule) => rule.length > MAX_STANDING_RULE_LENGTH)) throw new StandingRulesRequestError(`Keep each rule to ${String(MAX_STANDING_RULE_LENGTH)} characters.`)
  if (kept.length > MAX_STANDING_RULES) throw new StandingRulesRequestError(`Keep it to ${String(MAX_STANDING_RULES)} rules.`)
  return kept
}

/** Null when the text is not standing rules at all. */
function parseState(raw: string): StoredState | null {
  let record: Record<string, unknown> | null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!record || !Array.isArray(record.rules)) return null
  return {
    version: typeof record.version === 'number' ? record.version : 0,
    rules: tidy(record.rules.filter((rule): rule is string => typeof rule === 'string')),
    updatedAtIso: typeof record.updatedAtIso === 'string' ? record.updatedAtIso : null,
  }
}

/**
 * The user's standing rules (types/standingRules.ts): one JSON file in CODEX_HOME, written
 * atomically and read on every call, so a channel's next reply follows the latest. Every change
 * goes through one queue; a damaged file is never overwritten.
 */
export class StandingRulesStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: { stateFilePath: string; now?: () => Date }) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  read(): Promise<StandingRules> {
    return this.enqueue(async () => this.view(await this.load()))
  }

  /** Saves the rules a PUT body sets (parseStandingRules); `changed` is false when they were already those. */
  save(body: unknown): Promise<{ standingRules: StandingRules; changed: boolean }> {
    const rules = parseStandingRules(body)
    return this.enqueue(async () => {
      const state = await this.load()
      if (rules.join('\n') === state.rules.join('\n')) return { standingRules: this.view(state), changed: false }
      const next: StoredState = { version: state.version + 1, rules, updatedAtIso: this.now().toISOString() }
      await this.write(next)
      return { standingRules: this.view(next), changed: true }
    })
  }

  private view(state: StoredState): StandingRules {
    return { rules: state.rules, updatedAtIso: state.updatedAtIso }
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
      if (asRecord(error)?.code === 'ENOENT') return { version: 0, rules: [], updatedAtIso: null }
      throw error
    }
    const state = parseState(raw)
    if (!state) throw new Error(`${basename(this.stateFilePath)} is not valid standing rules; fix it or move it aside.`)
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
