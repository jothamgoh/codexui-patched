import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  INBOX_KINDS,
  INBOX_PRIORITIES,
  INBOX_VERDICTS,
  INBOX_VERDICTS_BY_KIND,
  type ClosedInboxItem,
  type InboxAnswer,
  type InboxDelivery,
  type InboxEvidence,
  type InboxItem,
  type InboxItemFields,
  type InboxResolution,
  type InboxSnapshot,
  type OpenInboxItem,
  type ResolvedInboxItem,
} from '../types/inbox'
import { deliveryAfterSend } from './chatMailbox'

/** Answered, replaced and closed cards kept as history, besides every open card and every answer still on its way. */
export const MAX_CLOSED_ITEMS = 50
/** Stops a looping agent from flooding the inbox. */
export const MAX_OPEN_ITEMS_PER_CHAT = 20
const MAX_COMMENT_LENGTH = 8_000
const MAX_SNOOZE_MS = 30 * 24 * 60 * 60_000

/** A request the user or an agent can fix; `status` is the HTTP status to answer with. */
export class InboxRequestError extends Error {
  readonly status: 400 | 403 | 404 | 409

  constructor(message: string, status: 400 | 403 | 404 | 409) {
    super(message)
    this.status = status
  }
}

export type InboxPostDraft = Omit<InboxItemFields, 'id' | 'createdAtIso' | 'updatedAtIso'> & {
  /** An open card from the same chat that this one replaces, or ''. */
  replacesItemId: string
}

/**
 * What closing a card did: closed it, or found it no longer open (answered, replaced or closed
 * already) and left it as it was, with nothing written.
 */
export type InboxCloseResult =
  | { closed: true; snapshot: InboxSnapshot; item: ClosedInboxItem }
  | { closed: false; item: Exclude<InboxItem, OpenInboxItem> }

type InboxStoreOptions = {
  stateFilePath: string
  now?: () => Date
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function isMissingFileError(error: unknown): boolean {
  return asRecord(error)?.code === 'ENOENT'
}

/** `ibx_` and 12 hex digits, the shape parseInboxReply looks for. */
function newItemId(): string {
  return `ibx_${randomUUID().replace(/-/gu, '').slice(0, 12)}`
}

function itemFields(item: InboxItem): InboxItemFields {
  const { id, kind, priority, title, summary, recommendation, options, evidence, threadId, threadTitle, cwd, createdAtIso, updatedAtIso } = item
  return { id, kind, priority, title, summary, recommendation, options, evidence, threadId, threadTitle, cwd, createdAtIso, updatedAtIso }
}

function readEvidence(value: unknown): InboxEvidence | null {
  const record = asRecord(value)
  const label = readString(record?.label)
  if (typeof record?.path === 'string' && record.path) return { label, path: record.path }
  if (typeof record?.url === 'string' && record.url) return { label, url: record.url }
  return null
}

function readDelivery(value: unknown): InboxDelivery | null {
  const record = asRecord(value)
  const attempts = typeof record?.attempts === 'number' && Number.isInteger(record.attempts) ? record.attempts : 0
  switch (record?.state) {
    case 'none': return { state: 'none' }
    case 'waiting': return { state: 'waiting', attempts, lastError: readString(record.lastError) }
    case 'delivered': return { state: 'delivered', deliveredAtIso: readString(record.deliveredAtIso) }
    case 'failed': return { state: 'failed', attempts, lastError: readString(record.lastError) }
    default: return null
  }
}

/** One stored card; a card that does not fit the current shape is dropped. */
function readStoredItem(value: unknown): InboxItem | null {
  const record = asRecord(value)
  if (!record || !isOneOf(INBOX_KINDS, record.kind) || !isOneOf(INBOX_PRIORITIES, record.priority)) return null
  const fields: InboxItemFields = {
    id: readString(record.id),
    kind: record.kind,
    priority: record.priority,
    title: readString(record.title),
    summary: readString(record.summary),
    recommendation: readString(record.recommendation),
    options: Array.isArray(record.options) ? record.options.filter((option): option is string => typeof option === 'string') : [],
    evidence: Array.isArray(record.evidence) ? record.evidence.map(readEvidence).filter((entry) => entry !== null) : [],
    threadId: readString(record.threadId),
    threadTitle: readString(record.threadTitle),
    cwd: readString(record.cwd),
    createdAtIso: readString(record.createdAtIso),
    updatedAtIso: readString(record.updatedAtIso),
  }
  if (!fields.id || !fields.threadId) return null
  if (record.status === 'open') return { ...fields, status: 'open', snoozedUntilIso: readString(record.snoozedUntilIso) }
  if (record.status === 'withdrawn') {
    return { ...fields, status: 'withdrawn', withdrawnAtIso: readString(record.withdrawnAtIso), replacedById: readString(record.replacedById) }
  }
  if (record.status === 'closed') return { ...fields, status: 'closed', closedAtIso: readString(record.closedAtIso), reason: readString(record.reason) }
  const resolution = asRecord(record.resolution)
  const delivery = readDelivery(record.delivery)
  if (record.status !== 'resolved' || !resolution || !isOneOf(INBOX_VERDICTS, resolution.verdict) || !delivery) return null
  return {
    ...fields,
    status: 'resolved',
    resolution: {
      verdict: resolution.verdict,
      choice: readString(resolution.choice),
      comment: readString(resolution.comment),
      resolvedAtIso: readString(resolution.resolvedAtIso),
    },
    delivery,
  }
}

/** Null when the text is not inbox state at all. */
function parseState(raw: string): InboxSnapshot | null {
  let record: Record<string, unknown> | null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!record || !Array.isArray(record.items)) return null
  return {
    schemaVersion: 1,
    version: typeof record.version === 'number' ? record.version : 0,
    updatedAtIso: readString(record.updatedAtIso),
    items: record.items.map(readStoredItem).filter((item) => item !== null),
  }
}

/**
 * Checks an answer against the card it answers. A decision is answered with one of its options, in
 * the user's own words, or both: words alone (a question back, or an answer the options miss) are
 * its comment.
 */
function readResolution(item: OpenInboxItem, answer: InboxAnswer, resolvedAtIso: string): InboxResolution {
  const { verdict } = answer
  if (!INBOX_VERDICTS_BY_KIND[item.kind].includes(verdict)) {
    throw new InboxRequestError(`A ${item.kind} card can't be answered with "${verdict}".`, 400)
  }
  const comment = (answer.comment ?? '').trim().slice(0, MAX_COMMENT_LENGTH)
  let choice = ''
  if (verdict === 'choose') {
    if (item.options.length > 0) choice = (answer.choice ?? '').trim()
    if (choice && !item.options.includes(choice)) throw new InboxRequestError("Pick one of the card's options.", 400)
    if (!choice && !comment) throw new InboxRequestError(item.options.length > 0 ? 'Pick an option or type your answer first.' : 'Type an answer first.', 400)
  }
  if (verdict === 'changes' && !comment) throw new InboxRequestError('Say what should change first.', 400)
  return { verdict, choice, comment, resolvedAtIso }
}

function isWaitingAnswer(item: InboxItem): boolean {
  return item.status === 'resolved' && item.delivery.state === 'waiting'
}

/** Keeps every open card, every answer still on its way, and the newest of the rest. */
function prune(items: InboxItem[]): InboxItem[] {
  const closed = items
    .filter((item) => item.status !== 'open' && !isWaitingAnswer(item))
    .sort((left, right) => right.updatedAtIso.localeCompare(left.updatedAtIso))
    .slice(0, MAX_CLOSED_ITEMS)
  const kept = new Set(closed)
  return items.filter((item) => item.status === 'open' || isWaitingAnswer(item) || kept.has(item))
}

function findItem(items: InboxItem[], id: string): InboxItem {
  const item = items.find((entry) => entry.id === id)
  if (!item) throw new InboxRequestError('That inbox card no longer exists.', 404)
  return item
}

function replaceItem(items: InboxItem[], current: InboxItem, next: InboxItem): InboxItem[] {
  return items.map((entry) => entry === current ? next : entry)
}

/**
 * The inbox, one JSON file written atomically and read on every call. Every change goes through
 * one queue; a damaged file is never overwritten.
 */
export class InboxStore {
  private readonly stateFilePath: string
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: InboxStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  read(): Promise<InboxSnapshot> {
    return this.enqueue(() => this.load())
  }

  async post(draft: InboxPostDraft): Promise<{ snapshot: InboxSnapshot; item: OpenInboxItem; replacedId: string }> {
    const { snapshot, result } = await this.mutate((items, nowIso) => {
      const replaced = draft.replacesItemId
        ? items.find((entry) => entry.id === draft.replacesItemId && entry.threadId === draft.threadId && entry.status === 'open')
        : undefined
      const openForChat = items.filter((entry) => entry.status === 'open' && entry.threadId === draft.threadId && entry !== replaced)
      if (openForChat.length >= MAX_OPEN_ITEMS_PER_CHAT) {
        throw new InboxRequestError(
          `This chat already has ${String(MAX_OPEN_ITEMS_PER_CHAT)} open inbox cards. Wait for answers, or replace one with replacesItemId.`,
          409,
        )
      }
      const { replacesItemId: _replacesItemId, ...fields } = draft
      const item: OpenInboxItem = { ...fields, id: newItemId(), createdAtIso: nowIso, updatedAtIso: nowIso, status: 'open', snoozedUntilIso: '' }
      const next = items.map((entry): InboxItem => entry === replaced
        ? { ...itemFields(entry), updatedAtIso: nowIso, status: 'withdrawn', withdrawnAtIso: nowIso, replacedById: item.id }
        : entry)
      return { items: [item, ...next], result: { item, replacedId: replaced?.id ?? '' } }
    })
    return { snapshot, ...result }
  }

  /** An acknowledged FYI without a comment has nothing to send; every other answer waits to go to its chat. */
  async resolve(id: string, answer: InboxAnswer): Promise<{ snapshot: InboxSnapshot; item: ResolvedInboxItem }> {
    const { snapshot, result } = await this.mutate((items, nowIso) => {
      const current = findItem(items, id)
      if (current.status === 'closed') throw new InboxRequestError(`Its chat already closed this card (${current.reason}).`, 409)
      if (current.status !== 'open') throw new InboxRequestError('That inbox card was already answered.', 409)
      const resolution = readResolution(current, answer, nowIso)
      const silent = resolution.verdict === 'ack' && !resolution.comment
      const item: ResolvedInboxItem = {
        ...itemFields(current),
        updatedAtIso: nowIso,
        status: 'resolved',
        resolution,
        delivery: silent ? { state: 'none' } : { state: 'waiting', attempts: 0, lastError: '' },
      }
      return { items: replaceItem(items, current, item), result: item }
    })
    return { snapshot, item: result }
  }

  /**
   * The chat `threadId` closes a card it posted, open or snoozed, saying why (`reason`, one line). A
   * card no longer open stays as it was: closing is done once, and an answer is never undone.
   */
  async close(id: string, threadId: string, reason: string): Promise<InboxCloseResult> {
    return this.enqueue(async () => {
      const current = await this.load()
      const item = findItem(current.items, id)
      if (item.threadId !== threadId) throw new InboxRequestError('Only the chat that posted a card can close it, and another chat posted this one.', 403)
      if (item.status !== 'open') return { closed: false, item }
      const nowIso = this.now().toISOString()
      const closed: ClosedInboxItem = { ...itemFields(item), updatedAtIso: nowIso, status: 'closed', closedAtIso: nowIso, reason }
      return { closed: true, snapshot: await this.save(current, replaceItem(current.items, item, closed), nowIso), item: closed }
    })
  }

  /** Hides an open card until `untilIso`; '' brings it back now. */
  async snooze(id: string, untilIso: string): Promise<InboxSnapshot> {
    const { snapshot } = await this.mutate((items, nowIso) => {
      const current = findItem(items, id)
      if (current.status !== 'open') throw new InboxRequestError('Only an open card can be snoozed.', 409)
      let snoozedUntilIso = ''
      if (untilIso) {
        const untilMs = Date.parse(untilIso)
        const nowMs = Date.parse(nowIso)
        if (!Number.isFinite(untilMs) || untilMs <= nowMs) throw new InboxRequestError('Snooze until a time in the future.', 400)
        if (untilMs - nowMs > MAX_SNOOZE_MS) throw new InboxRequestError('Snooze for at most 30 days.', 400)
        snoozedUntilIso = new Date(untilMs).toISOString()
      }
      return { items: replaceItem(items, current, { ...current, updatedAtIso: nowIso, snoozedUntilIso }), result: null }
    })
    return snapshot
  }

  /**
   * Records one send of the answers waiting for a chat: an empty `error` means it went out. After
   * MAX_DELIVERY_ATTEMPTS failures an answer stops retrying until the user asks.
   */
  async recordDelivery(ids: readonly string[], error: string): Promise<InboxSnapshot> {
    const { snapshot } = await this.mutate((items, nowIso) => ({
      items: items.map((entry): InboxItem => {
        if (!ids.includes(entry.id) || entry.status !== 'resolved' || entry.delivery.state !== 'waiting') return entry
        return { ...entry, updatedAtIso: nowIso, delivery: deliveryAfterSend(entry.delivery, error, nowIso) }
      }),
      result: null,
    }))
    return snapshot
  }

  async retryDelivery(id: string): Promise<{ snapshot: InboxSnapshot; item: ResolvedInboxItem }> {
    const { snapshot, result } = await this.mutate((items, nowIso) => {
      const current = findItem(items, id)
      if (current.status !== 'resolved' || current.delivery.state !== 'failed') {
        throw new InboxRequestError('Only an answer that could not be delivered can be retried.', 409)
      }
      const item: ResolvedInboxItem = { ...current, updatedAtIso: nowIso, delivery: { state: 'waiting', attempts: 0, lastError: '' } }
      return { items: replaceItem(items, current, item), result: item }
    })
    return { snapshot, item: result }
  }

  private async mutate<T>(
    mutator: (items: InboxItem[], nowIso: string) => { items: InboxItem[]; result: T },
  ): Promise<{ snapshot: InboxSnapshot; result: T }> {
    return this.enqueue(async () => {
      const current = await this.load()
      const nowIso = this.now().toISOString()
      const { items, result } = mutator(current.items, nowIso)
      return { snapshot: await this.save(current, items, nowIso), result }
    })
  }

  /** Writes `items` as the next version after `current`. */
  private async save(current: InboxSnapshot, items: InboxItem[], nowIso: string): Promise<InboxSnapshot> {
    const snapshot: InboxSnapshot = { schemaVersion: 1, version: current.version + 1, updatedAtIso: nowIso, items: prune(items) }
    await this.write(snapshot)
    return snapshot
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<InboxSnapshot> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (isMissingFileError(error)) return { schemaVersion: 1, version: 0, updatedAtIso: '', items: [] }
      throw error
    }
    const snapshot = parseState(raw)
    if (!snapshot) throw new Error(`${basename(this.stateFilePath)} is not valid inbox state; fix it or move it aside.`)
    return snapshot
  }

  private async write(snapshot: InboxSnapshot): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify(snapshot), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
