import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { TodoItem, TodoPatch } from '../api/chatTasks'

/** Adding past this drops the to-dos completed longest ago, then the oldest open ones. */
export const MAX_TODOS = 500
export const MAX_TODO_TEXT_LENGTH = 2000
export const MAX_TODO_NOTE_LENGTH = 500

export type NewTodo = Pick<TodoItem, 'text' | 'note' | 'cwd' | 'dueAtIso'>
export type TodoChange = { todo: TodoItem; todos: TodoItem[] }

/** Input the caller has to fix; the message says what is wrong. */
export class TodoInputError extends Error {}

type TodoStoreOptions = {
  stateFilePath: string
  now?: () => Date
}

const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function isMissingFileError(error: unknown): boolean {
  return asRecord(error)?.code === 'ENOENT'
}

function readText(value: unknown): string {
  if (typeof value !== 'string') throw new TodoInputError('text must be a string.')
  const text = value.trim()
  if (!text) throw new TodoInputError('text is empty.')
  if (text.length > MAX_TODO_TEXT_LENGTH) throw new TodoInputError(`text is longer than ${MAX_TODO_TEXT_LENGTH} characters.`)
  return text
}

/** Trimmed; null for null, a missing value or a blank string. */
function readOptionalString(value: unknown, name: string, maxLength = Number.POSITIVE_INFINITY): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError(`${name} must be a string or null.`)
  const text = value.trim()
  if (text.length > maxLength) throw new TodoInputError(`${name} is longer than ${maxLength} characters.`)
  return text || null
}

/** An ISO 8601 date-time with an offset, returned in UTC; null like readOptionalString. */
function readDueAt(value: unknown): string | null {
  const text = readOptionalString(value, 'dueAtIso')
  if (text === null) return null
  const match = ISO_DATE_TIME.exec(text)
  const [year, month, day, hour] = (match?.slice(1, 5) ?? []).map(Number)
  const time = Date.parse(text)
  // Date.parse rolls 31 February over into March and accepts 24:00.
  const calendarDay = new Date(Date.UTC(year, month - 1, day))
  if (!match || Number.isNaN(time) || calendarDay.getUTCDate() !== day || hour > 23) {
    throw new TodoInputError('dueAtIso must be an ISO 8601 date-time with an offset, such as 2026-12-14T09:00:00+08:00.')
  }
  return new Date(time).toISOString()
}

/** A new to-do's fields, from a request body or a chat's tool call. */
export function parseNewTodo(value: unknown): NewTodo {
  const record = asRecord(value)
  if (!record) throw new TodoInputError('Expected a JSON object with text.')
  return {
    text: readText(record.text),
    note: readOptionalString(record.note, 'note', MAX_TODO_NOTE_LENGTH),
    cwd: readOptionalString(record.cwd, 'cwd'),
    dueAtIso: readDueAt(record.dueAtIso),
  }
}

/** The fields a patch sets; fields it leaves out stay as they are. */
export function parseTodoPatch(value: unknown): TodoPatch {
  const record = asRecord(value)
  if (!record) throw new TodoInputError('Expected a JSON object.')
  const completed = record.completed
  if (completed !== undefined && typeof completed !== 'boolean') throw new TodoInputError('completed must be true or false.')
  return {
    ...(record.text === undefined ? {} : { text: readText(record.text) }),
    ...(record.note === undefined ? {} : { note: readOptionalString(record.note, 'note', MAX_TODO_NOTE_LENGTH) }),
    ...(completed === undefined ? {} : { completed }),
    ...(record.threadId === undefined ? {} : { threadId: readOptionalString(record.threadId, 'threadId') }),
    ...(record.cwd === undefined ? {} : { cwd: readOptionalString(record.cwd, 'cwd') }),
    ...(record.dueAtIso === undefined ? {} : { dueAtIso: readDueAt(record.dueAtIso) }),
  }
}

function storedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function normalizeTodo(value: unknown): TodoItem | null {
  const record = asRecord(value)
  const id = storedString(record?.id)
  const text = storedString(record?.text)
  const createdAtIso = storedString(record?.createdAtIso)
  if (!record || !id || !text || !createdAtIso) return null
  return {
    id,
    text,
    note: storedString(record.note),
    createdAtIso,
    updatedAtIso: storedString(record.updatedAtIso) ?? createdAtIso,
    completedAtIso: storedString(record.completedAtIso),
    threadId: storedString(record.threadId),
    cwd: storedString(record.cwd),
    dueAtIso: storedString(record.dueAtIso),
  }
}

function timeOf(iso: string | null): number {
  return Date.parse(iso ?? '') || 0
}

function capTodos(todos: TodoItem[]): TodoItem[] {
  const excess = todos.length - MAX_TODOS
  if (excess <= 0) return todos
  const completedLongestAgo = todos.filter((todo) => todo.completedAtIso)
    .sort((a, b) => timeOf(a.completedAtIso) - timeOf(b.completedAtIso))
  const openOldest = todos.filter((todo) => !todo.completedAtIso)
    .sort((a, b) => timeOf(a.createdAtIso) - timeOf(b.createdAtIso))
  const dropped = new Set([...completedLongestAgo, ...openOldest].slice(0, excess))
  return todos.filter((todo) => !dropped.has(todo))
}

/** Valid entries, newest first, each id once; null when the file is not to-do state at all. */
function parseState(raw: string): TodoItem[] | null {
  let todos: unknown
  try {
    todos = asRecord(JSON.parse(raw))?.todos
  } catch {
    return null
  }
  if (!Array.isArray(todos)) return null
  const seen = new Set<string>()
  const valid = todos.map(normalizeTodo).filter((todo): todo is TodoItem => {
    if (!todo || seen.has(todo.id)) return false
    seen.add(todo.id)
    return true
  })
  return capTodos(valid.sort((a, b) => timeOf(b.createdAtIso) - timeOf(a.createdAtIso)))
}

/** The user's to-dos, newest first. Reads the file on every call; a corrupt file is never overwritten. */
export class TodoStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: TodoStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  list(): Promise<TodoItem[]> {
    return this.enqueue(() => this.load())
  }

  create(input: NewTodo): Promise<TodoChange> {
    return this.enqueue(async () => {
      const current = await this.load()
      const nowIso = this.now().toISOString()
      const todo: TodoItem = {
        id: randomUUID(),
        text: input.text,
        note: input.note,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        completedAtIso: null,
        threadId: null,
        cwd: input.cwd,
        dueAtIso: input.dueAtIso,
      }
      const todos = capTodos([todo, ...current])
      await this.write(todos)
      return { todo, todos }
    })
  }

  /**
   * Null when no to-do has the id. Completing keeps an earlier completion time; a patch that
   * changes nothing saves nothing.
   */
  update(id: string, patch: TodoPatch): Promise<TodoChange | null> {
    return this.enqueue(async () => {
      const current = await this.load()
      const existing = current.find((todo) => todo.id === id)
      if (!existing) return null
      const nowIso = this.now().toISOString()
      const patched: TodoItem = {
        ...existing,
        ...(patch.text === undefined ? {} : { text: patch.text }),
        ...(patch.note === undefined ? {} : { note: patch.note }),
        ...(patch.threadId === undefined ? {} : { threadId: patch.threadId }),
        ...(patch.cwd === undefined ? {} : { cwd: patch.cwd }),
        ...(patch.dueAtIso === undefined ? {} : { dueAtIso: patch.dueAtIso }),
        ...(patch.completed === undefined ? {} : { completedAtIso: patch.completed ? existing.completedAtIso ?? nowIso : null }),
      }
      if ((Object.keys(patched) as Array<keyof TodoItem>).every((key) => patched[key] === existing[key])) {
        return { todo: existing, todos: current }
      }
      const todo = { ...patched, updatedAtIso: nowIso }
      const todos = current.map((entry) => (entry.id === id ? todo : entry))
      await this.write(todos)
      return { todo, todos }
    })
  }

  /** Null when no to-do has the id. */
  delete(id: string): Promise<TodoChange | null> {
    return this.enqueue(async () => {
      const current = await this.load()
      const todo = current.find((entry) => entry.id === id)
      if (!todo) return null
      const todos = current.filter((entry) => entry !== todo)
      await this.write(todos)
      return { todo, todos }
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<TodoItem[]> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (isMissingFileError(error)) return []
      throw error
    }
    const todos = parseState(raw)
    if (!todos) throw new Error(`${basename(this.stateFilePath)} is not valid to-do state; fix it or move it aside.`)
    return todos
  }

  private async write(todos: TodoItem[]): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${process.pid}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify({ todos }), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
