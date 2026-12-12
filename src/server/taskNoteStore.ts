import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { MailDelivery } from '../types/mailbox'
import { TASK_NOTE_EVENTS, type TaskNote, type TaskNoteEvent } from '../utils/taskNotes'
import { deliveryAfterSend } from './chatMailbox'

/** A [Task] note on its way to the chat that follows the task, or recently sent. */
export type StoredTaskNote = TaskNote & {
  id: string
  /** The chat it goes to: the one that suggested the task. */
  threadId: string
  createdAtIso: string
  /**
   * The task's own chat, when this done or deleted note waits for that chat to finish its reply,
   * so the reply's note goes first; '' when it may go.
   */
  heldForChatId: string
  delivery: MailDelivery
}

export type NewTaskNote = Omit<StoredTaskNote, 'id' | 'createdAtIso' | 'delivery'>

/** Sent and failed notes kept besides every note still on its way. */
export const MAX_SETTLED_TASK_NOTES = 50

type TaskNoteStoreOptions = {
  stateFilePath: string
  now?: () => Date
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readDelivery(value: unknown): MailDelivery | null {
  const record = asRecord(value)
  const attempts = typeof record?.attempts === 'number' && Number.isInteger(record.attempts) ? record.attempts : 0
  switch (record?.state) {
    case 'waiting': return { state: 'waiting', attempts, lastError: readString(record.lastError) }
    case 'delivered': return { state: 'delivered', deliveredAtIso: readString(record.deliveredAtIso) }
    case 'failed': return { state: 'failed', attempts, lastError: readString(record.lastError) }
    default: return null
  }
}

function readNote(value: unknown): StoredTaskNote | null {
  const record = asRecord(value)
  const event = (TASK_NOTE_EVENTS as readonly string[]).includes(readString(record?.event)) ? readString(record?.event) as TaskNoteEvent : null
  const delivery = readDelivery(record?.delivery)
  const note = {
    id: readString(record?.id),
    threadId: readString(record?.threadId),
    todoId: readString(record?.todoId),
    title: readString(record?.title),
    chatId: readString(record?.chatId),
    excerpt: readString(record?.excerpt),
    createdAtIso: readString(record?.createdAtIso),
    heldForChatId: readString(record?.heldForChatId),
  }
  return event && delivery && note.id && note.threadId && note.todoId ? { ...note, event, delivery } : null
}

const isOnItsWay = (note: StoredTaskNote): boolean => note.delivery.state === 'waiting'

/** Keeps every note on its way, and the newest of the rest. */
function prune(notes: StoredTaskNote[]): StoredTaskNote[] {
  const settled = new Set(notes.filter((note) => !isOnItsWay(note)).slice(-MAX_SETTLED_TASK_NOTES))
  return notes.filter((note) => isOnItsWay(note) || settled.has(note))
}

/**
 * The [Task] notes the follower writes, one JSON file written atomically and read on every call,
 * oldest first. Every change goes through one queue; a damaged file is never overwritten.
 */
export class TaskNoteStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: TaskNoteStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  /** Notes that may go out now, oldest first. */
  async ready(): Promise<StoredTaskNote[]> {
    return (await this.enqueue(() => this.load())).filter((note) => isOnItsWay(note) && !note.heldForChatId)
  }

  /** Done and deleted notes waiting for this chat to finish its reply. */
  async heldFor(chatId: string): Promise<StoredTaskNote[]> {
    return (await this.enqueue(() => this.load())).filter((note) => isOnItsWay(note) && note.heldForChatId === chatId)
  }

  async add(drafts: readonly NewTaskNote[]): Promise<StoredTaskNote[]> {
    if (drafts.length === 0) return []
    return this.mutate((notes, nowIso) => {
      const added = drafts.map((draft): StoredTaskNote => ({
        ...draft,
        id: `tn_${randomUUID().replace(/-/gu, '').slice(0, 12)}`,
        createdAtIso: nowIso,
        delivery: { state: 'waiting', attempts: 0, lastError: '' },
      }))
      return { notes: [...notes, ...added], result: added }
    })
  }

  /**
   * Lets held notes go: those held for `chatId`, or all of them when it is ''. They move to the end,
   * after any note added before this call, and take the time they were let go.
   */
  async release(chatId = ''): Promise<StoredTaskNote[]> {
    return this.mutate((notes, nowIso) => {
      const released = notes
        .filter((note) => isOnItsWay(note) && note.heldForChatId && (!chatId || note.heldForChatId === chatId))
        .map((note) => ({ ...note, heldForChatId: '', createdAtIso: nowIso }))
      const ids = new Set(released.map((note) => note.id))
      return { notes: [...notes.filter((note) => !ids.has(note.id)), ...released], result: released }
    })
  }

  /** Takes back notes that must not go after all, such as a done note for a task open again. */
  async drop(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return
    await this.mutate((notes) => ({ notes: notes.filter((note) => !ids.includes(note.id)), result: undefined }))
  }

  /** Records one send of these notes: '' when it went out. Returns the notes it changed. */
  async recordDelivery(ids: readonly string[], error: string): Promise<StoredTaskNote[]> {
    return this.mutate((notes, nowIso) => {
      const changed: StoredTaskNote[] = []
      const next = notes.map((note) => {
        if (!ids.includes(note.id) || note.delivery.state !== 'waiting') return note
        const updated = { ...note, delivery: deliveryAfterSend(note.delivery, error, nowIso) }
        changed.push(updated)
        return updated
      })
      return { notes: next, result: changed }
    })
  }

  private async mutate<T>(mutator: (notes: StoredTaskNote[], nowIso: string) => { notes: StoredTaskNote[]; result: T }): Promise<T> {
    return this.enqueue(async () => {
      const { notes, result } = mutator(await this.load(), this.now().toISOString())
      await this.write(prune(notes))
      return result
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<StoredTaskNote[]> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (asRecord(error)?.code === 'ENOENT') return []
      throw error
    }
    let notes: unknown
    try {
      notes = asRecord(JSON.parse(raw))?.notes
    } catch {
      notes = undefined
    }
    if (!Array.isArray(notes)) throw new Error(`${basename(this.stateFilePath)} is not valid task note state; fix it or move it aside.`)
    return notes.map(readNote).filter((note) => note !== null)
  }

  private async write(notes: StoredTaskNote[]): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify({ notes }), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
