import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ThreadDoneState } from '../api/chatTasks'

/** Marking a chat done past this drops the chat marked done longest ago. */
export const MAX_DONE_THREADS = 1000

type ThreadDoneStoreOptions = {
  stateFilePath: string
  now?: () => Date
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function isMissingFileError(error: unknown): boolean {
  return asRecord(error)?.code === 'ENOENT'
}

/** Newest first, capped. */
function toState(entries: Array<[string, string]>): ThreadDoneState {
  const newestFirst = [...entries].sort(([, a], [, b]) => Date.parse(b) - Date.parse(a))
  return { doneAtByThreadId: Object.fromEntries(newestFirst.slice(0, MAX_DONE_THREADS)) }
}

function normalizeState(value: unknown): ThreadDoneState | null {
  const doneAtByThreadId = asRecord(asRecord(value)?.doneAtByThreadId)
  if (!doneAtByThreadId) return null
  return toState(Object.entries(doneAtByThreadId).filter(
    (entry): entry is [string, string] =>
      entry[0].length > 0 && typeof entry[1] === 'string' && !Number.isNaN(Date.parse(entry[1])),
  ))
}

function parseState(raw: string): ThreadDoneState | null {
  try {
    return normalizeState(JSON.parse(raw))
  } catch {
    return null
  }
}

/** Which chats were marked done and when. Reads the file on every call; a corrupt file is never overwritten. */
export class ThreadDoneStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: ThreadDoneStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  read(): Promise<ThreadDoneState> {
    return this.enqueue(() => this.load())
  }

  /**
   * Marks the chats done as of now (again if they already were), or clears their marks, in one
   * write. Clearing chats that carry no mark writes nothing.
   */
  setDone(threadIds: readonly string[], done: boolean): Promise<ThreadDoneState> {
    return this.enqueue(async () => {
      const current = await this.load()
      const ids = new Set(threadIds)
      const entries = Object.entries(current.doneAtByThreadId)
      const others = entries.filter(([id]) => !ids.has(id))
      if (ids.size === 0 || (!done && others.length === entries.length)) return current
      const doneAt = this.now().toISOString()
      const next = toState(done ? [...[...ids].map((id): [string, string] => [id, doneAt]), ...others] : others)
      await this.write(next)
      return next
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<ThreadDoneState> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (isMissingFileError(error)) return { doneAtByThreadId: {} }
      throw error
    }
    const state = parseState(raw)
    if (!state) throw new Error(`${basename(this.stateFilePath)} is not valid done-chat state; fix it or move it aside.`)
    return state
  }

  private async write(state: ThreadDoneState): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${process.pid}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
