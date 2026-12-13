import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { MailDelivery } from '../types/mailbox'
import { deliveryAfterSend, type MailSource } from './chatMailbox'

/** A message on its way to a task's chat, or recently sent (see src/utils/taskMessages.ts). */
export type StoredTaskMessage = {
  id: string
  /** The task's chat it goes to. */
  threadId: string
  todoId: string
  /** The chat that sent it. */
  fromThreadId: string
  /** The whole part, `[From …]` head included. */
  text: string
  createdAtIso: string
  delivery: MailDelivery
}

export type NewTaskMessage = Pick<StoredTaskMessage, 'threadId' | 'todoId' | 'fromThreadId' | 'text'>

/** Sent and failed messages kept besides every message still on its way. */
export const MAX_SETTLED_TASK_MESSAGES = 50

type TaskMessageStoreOptions = {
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

function readMessage(value: unknown): StoredTaskMessage | null {
  const record = asRecord(value)
  const delivery = readDelivery(record?.delivery)
  const message = {
    id: readString(record?.id),
    threadId: readString(record?.threadId),
    todoId: readString(record?.todoId),
    fromThreadId: readString(record?.fromThreadId),
    text: readString(record?.text),
    createdAtIso: readString(record?.createdAtIso),
  }
  return delivery && message.id && message.threadId && message.text ? { ...message, delivery } : null
}

const isOnItsWay = (message: StoredTaskMessage): boolean => message.delivery.state === 'waiting'

/** Keeps every message on its way, and the newest of the rest. */
function prune(messages: StoredTaskMessage[]): StoredTaskMessage[] {
  const settled = new Set(messages.filter((message) => !isOnItsWay(message)).slice(-MAX_SETTLED_TASK_MESSAGES))
  return messages.filter((message) => isOnItsWay(message) || settled.has(message))
}

/**
 * The messages chats send tasks' chats, one JSON file written atomically and read on every call,
 * oldest first, so they survive a restart until the mailbox delivers them. Every change goes
 * through one queue; a damaged file is never overwritten.
 */
export class TaskMessageStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: TaskMessageStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  async waiting(): Promise<StoredTaskMessage[]> {
    return (await this.enqueue(() => this.load())).filter(isOnItsWay)
  }

  async add(draft: NewTaskMessage): Promise<StoredTaskMessage> {
    return this.mutate((messages, nowIso) => {
      const message: StoredTaskMessage = {
        ...draft,
        id: `tm_${randomUUID().replace(/-/gu, '').slice(0, 12)}`,
        createdAtIso: nowIso,
        delivery: { state: 'waiting', attempts: 0, lastError: '' },
      }
      return { messages: [...messages, message], result: message }
    })
  }

  /** Records one send of these messages: '' when it went out. Returns the messages it changed. */
  async recordDelivery(ids: readonly string[], error: string): Promise<StoredTaskMessage[]> {
    return this.mutate((messages, nowIso) => {
      const changed: StoredTaskMessage[] = []
      const next = messages.map((message) => {
        if (!ids.includes(message.id) || message.delivery.state !== 'waiting') return message
        const updated = { ...message, delivery: deliveryAfterSend(message.delivery, error, nowIso) }
        changed.push(updated)
        return updated
      })
      return { messages: next, result: changed }
    })
  }

  private async mutate<T>(mutator: (messages: StoredTaskMessage[], nowIso: string) => { messages: StoredTaskMessage[]; result: T }): Promise<T> {
    return this.enqueue(async () => {
      const { messages, result } = mutator(await this.load(), this.now().toISOString())
      await this.write(prune(messages))
      return result
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<StoredTaskMessage[]> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (asRecord(error)?.code === 'ENOENT') return []
      throw error
    }
    let messages: unknown
    try {
      messages = asRecord(JSON.parse(raw))?.messages
    } catch {
      messages = undefined
    }
    if (!Array.isArray(messages)) throw new Error(`${basename(this.stateFilePath)} is not valid task message state; fix it or move it aside.`)
    return messages.map(readMessage).filter((message) => message !== null)
  }

  private async write(messages: StoredTaskMessage[]): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify({ messages }), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}

/**
 * The messages as a mailbox source. Not quiet: the task's reply is news the user asked for, so it
 * alerts as usual, and the chat that follows the task hears it as a [Task] note: `delivered` hears
 * of each message the chat took (TaskFollower.answerAwaited).
 */
export function taskMessageMail(store: TaskMessageStore, delivered?: (message: StoredTaskMessage) => void): MailSource {
  return {
    waiting: async () => (await store.waiting()).map((message) => ({
      id: message.id,
      threadId: message.threadId,
      text: message.text,
      atIso: message.createdAtIso,
    })),
    record: async (parts, error) => {
      for (const message of await store.recordDelivery(parts.map((part) => part.id), error)) {
        if (message.delivery.state === 'delivered') delivered?.(message)
        if (message.delivery.state === 'failed') {
          console.warn(`[task-messages] Gave up sending ${message.id} to chat ${message.threadId} (task ${message.todoId}): ${message.delivery.lastError}`)
        }
      }
    },
  }
}
