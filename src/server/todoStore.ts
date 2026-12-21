import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { MAX_TODO_COMMENT_LENGTH, MAX_TODO_COMMENTS, TODO_STEP_STATUSES, type TodoComment, type TodoCompletedBy, type TodoEarlierChat, type TodoHeadline, type TodoItem, type TodoLink, type TodoMade, type TodoMadeDraft, type TodoPatch, type TodoQueue, type TodoResource, type TodoStepStatus, type TodoUpdate, type TodoUpdateDraft } from '../api/chatTasks'
import { isSuggestedTodo } from '../utils/inboxTasks'
import { clipAtWord, type Shortening } from '../utils/clipText'
import { classifyTodoLink } from '../utils/taskLinks'
import { isStepStatus, mergeSteps, readSteps, type TodoStepDraft } from '../utils/taskSteps'

/*
 * Text longer than its limit is cut at a word with "…" and lists longer than theirs keep their
 * first or last entries, each noted in the caller's Shortening list, so a chat's call is never
 * refused for length. Only a link, which can't be shortened, and a runaway list are refused.
 */

/** Adding past this drops the to-dos completed longest ago, then the oldest open ones. */
export const MAX_TODOS = 500
export const MAX_TODO_TEXT_LENGTH = 2000
/** Room for a suggested task's description: why it matters now and what the chat will do. */
export const MAX_TODO_NOTE_LENGTH = 1000
/** Instructions for a task's chat are refused past this rather than cut, which could drop one. */
export const MAX_TODO_INSTRUCTIONS_LENGTH = 4000
/** A task's line for the user is one line on a phone's row: longer ones are cut at a word. */
export const MAX_TODO_HEADLINE_LENGTH = 200
/**
 * A list keeps its first steps past this: room for a checklist of everything one goal needs, such
 * as a trip's bookings, and far more than the 2 to 5 steps a chat's own task takes.
 */
export const MAX_TODO_STEPS = 30
export const MAX_TODO_STEP_LENGTH = 200
/** A done step's result is a short grey line under it: longer ones are cut at a word. */
export const MAX_TODO_STEP_RESULT_LENGTH = 200
/** Past this, adding an update drops the oldest. */
export const MAX_TODO_UPDATES = 20
export const MAX_TODO_UPDATE_LENGTH = 500
export const MAX_TODO_SOURCE_LENGTH = 80
/** Past this, adding a resource drops the oldest. */
export const MAX_TODO_RESOURCES = 12
export const MAX_TODO_LABEL_LENGTH = 200
export const MAX_TODO_DETAIL_LENGTH = 120
/** Past this, listing what a task made drops the oldest. */
export const MAX_TODO_MADE = 24
/** A link can't be cut short, so a longer one is refused; this only stops a runaway. */
export const MAX_TODO_LINK_LENGTH = 8192
/** Lists longer than this in one call are refused, before any entry is read. */
export const MAX_TODO_LIST_INPUT = 100
/** An idea Jo dismissed this recently still counts as on his list: a chat adding it again gets it back, unchanged. */
export const DISMISSED_DUPLICATE_DAYS = 30

export type NewTodo = Pick<TodoItem, 'text' | 'note' | 'cwd' | 'dueAtIso'> & {
  suggestedByThreadId?: string | null
  /** The user's own to-do, though a chat adds it (TodoItem.userDoes). */
  userDoes?: boolean
  /** The channel it belongs to; null or left out for Everything only. */
  channelId?: string | null
  /** Defaults to true for a suggested to-do. */
  follow?: boolean
  /** Queued by the chat that adds it, which starts it itself later. */
  queued?: TodoQueue
  steps?: TodoStepDraft[]
  updates?: TodoUpdateDraft[]
  resources?: TodoResource[]
  /** What it made, from a chat's todo_update only: pages never send paths. */
  made?: TodoMadeDraft[]
  /** Its line for the user from the start (TodoItem.headline), from a chat's todo_update only. */
  headline?: string
  /** Guidance for its chat only (TodoItem.instructions), from a chat's todo_update only. */
  instructions?: string | null
}
/** A to-do moved from elsewhere (TodoStore.importTodo), such as a scheduled task of the old Scheduled tasks screen. */
export type ImportedTodo = NewTodo & Pick<TodoItem, 'id' | 'createdAtIso' | 'completedAtIso' | 'threadId'>
export type TodoChange = { todo: TodoItem; todos: TodoItem[] }
/** One saved change, as subscribers hear it, whoever made it: a chat, the user, the server. */
export type TodoStoreChange = {
  /** The to-do before the change; null when it was just added. */
  before: TodoItem | null
  /** The to-do after the change; null when it was deleted. */
  after: TodoItem | null
  todos: TodoItem[]
  /** The chat whose todo_update call made the change; null for the user's (the page, HTTP) and the server's. */
  actorThreadId: string | null
}
/**
 * A patch as the server applies it. Besides what a page may change, the server moves a task to
 * another channel, makes the chat that starts or messages a task the one that follows it, queues
 * a task for the chat that will start it, marks a task worked on here (with its threadId), and
 * keeps what chats list as made for it (the whole list, which replaces the to-do's own). Chats
 * also write a task's line for the user (headline: text, or null to clear it), mark it ready for
 * review (ready), say it is the user's own to-do (userDoes), and leave instructions for its chat
 * (null clears them).
 */
export type TodoStorePatch = Omit<ParsedTodoPatch, 'userDoes'> & {
  /**
   * The task moves to this new chat, on another model (taskMoves.ts): its chat now, with the one
   * before kept as its earlier chat. Unlike a new threadId, the task stays as it was: its line, its
   * wait for review and Not yet.
   */
  moveChat?: string
  channelId?: string | null
  suggestedByThreadId?: string | null
  queued?: TodoQueue | null
  runHere?: boolean
  made?: TodoMadeDraft[]
  headline?: string | null
  ready?: boolean
  userDoes?: boolean
  instructions?: string | null
}
/** A page's or a chat's patch once read: its steps as drafts, which keep the status of steps with their words. */
export type ParsedTodoPatch = Omit<TodoPatch, 'steps'> & { steps?: TodoStepDraft[] }
/** A patch, or one worked out from the to-do as it is now: how additions append without a race. */
export type TodoPatchInput = TodoStorePatch | ((current: TodoItem) => TodoStorePatch)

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

/** `text` cut at a word to `maxLength` characters, noting the cut in `shortened`. */
function fitText(text: string, name: string, maxLength: number, shortened: Shortening[]): string {
  if (text.length <= maxLength) return text
  shortened.push({ field: name, limit: maxLength })
  return clipAtWord(text, maxLength)
}

function readText(value: unknown, shortened: Shortening[]): string {
  if (typeof value !== 'string') throw new TodoInputError('text must be a string.')
  const text = value.trim()
  if (!text) throw new TodoInputError('text is empty.')
  return fitText(text, 'text', MAX_TODO_TEXT_LENGTH, shortened)
}

/** Trimmed and fitted to `maxLength`; null for null, a missing value or a blank string. */
function readOptionalString(value: unknown, name: string, maxLength = Number.POSITIVE_INFINITY, shortened: Shortening[] = []): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError(`${name} must be a string or null.`)
  const text = value.trim()
  return text ? fitText(text, name, maxLength, shortened) : null
}

/** An ISO 8601 date-time with an offset, returned in UTC; null like readOptionalString. */
function readDueAt(value: unknown, name = 'dueAtIso'): string | null {
  const text = readOptionalString(value, name)
  if (text === null) return null
  const match = ISO_DATE_TIME.exec(text)
  const [year, month, day, hour] = (match?.slice(1, 5) ?? []).map(Number)
  const time = Date.parse(text)
  // Date.parse rolls 31 February over into March and accepts 24:00.
  const calendarDay = new Date(Date.UTC(year, month - 1, day))
  if (!match || Number.isNaN(time) || calendarDay.getUTCDate() !== day || hour > 23) {
    throw new TodoInputError(`${name} must be an ISO 8601 date-time with an offset, such as 2026-12-14T09:00:00+08:00.`)
  }
  return new Date(time).toISOString()
}

function readBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new TodoInputError(`${name} must be true or false.`)
  return value
}

function readFollow(value: unknown): boolean {
  return readBoolean(value, 'follow')
}

/**
 * A task's line for the user (TodoHeadline): one line, cut at a word past MAX_TODO_HEADLINE_LENGTH
 * and noted in `shortened`; null for null or a blank string, which clears it.
 */
export function parseHeadline(value: unknown, shortened: Shortening[] = []): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError('headline must be a string.')
  const line = value.replace(/\s+/gu, ' ').trim()
  return line ? fitText(line, 'headline', MAX_TODO_HEADLINE_LENGTH, shortened) : null
}

/**
 * Instructions for a task's chat (TodoItem.instructions): trimmed, and refused past
 * MAX_TODO_INSTRUCTIONS_LENGTH rather than cut; null for null or a blank string, which clears them.
 */
export function parseInstructions(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new TodoInputError('instructions must be a string.')
  const text = value.trim()
  if (text.length > MAX_TODO_INSTRUCTIONS_LENGTH) {
    throw new TodoInputError(`instructions are longer than ${MAX_TODO_INSTRUCTIONS_LENGTH.toString()} characters; give the task's chat the rest with message once it has started.`)
  }
  return text || null
}

function readList(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new TodoInputError(`${name} must be a list.`)
  if (value.length > MAX_TODO_LIST_INPUT) throw new TodoInputError(`${name} can have at most ${MAX_TODO_LIST_INPUT.toString()} entries.`)
  return value
}

/** At most `max` entries, the first or the last, noting the rest left out in `shortened`. */
function keepAtMost<T>(entries: T[], name: string, max: number, kept: 'first' | 'last', shortened: Shortening[]): T[] {
  if (entries.length <= max) return entries
  shortened.push({ field: name, limit: max, kept })
  return kept === 'first' ? entries.slice(0, max) : entries.slice(-max)
}

/** A step's status as given; left out, the step keeps the status of the step with its words. */
function readStepStatus(value: unknown, name: string): TodoStepStatus | undefined {
  if (value === undefined || value === null) return undefined
  if (!isStepStatus(value)) throw new TodoInputError(`${name} must be one of ${TODO_STEP_STATUSES.join(', ')}.`)
  return value
}

/**
 * Each step one short line, as its words or as { text, status?, result?, dueAtIso? }: blank ones are
 * dropped, and the first MAX_TODO_STEPS kept. A result past MAX_TODO_STEP_RESULT_LENGTH is cut at a
 * word; an empty one clears the step's result, and one left out keeps it. dueAtIso, the date a
 * checklist item is due by, reads as a to-do's does; null or an empty string clears it. When a step
 * landed (doneAtIso) is the store's own stamp: a chat or a page that sends one has it ignored.
 */
export function parseSteps(value: unknown, shortened: Shortening[] = []): TodoStepDraft[] {
  const steps = readList(value, 'steps').flatMap((entry, index): TodoStepDraft[] => {
    const name = `steps[${index.toString()}]`
    const record = typeof entry === 'string' ? null : asRecord(entry)
    if (typeof entry !== 'string' && !record) throw new TodoInputError(`${name} must be the step's words, or an object with text.`)
    const text = readOptionalString(record ? record.text : entry, record ? `${name}.text` : name, MAX_TODO_STEP_LENGTH, shortened)
    if (!text) return []
    if (!record) return [{ text }]
    const status = readStepStatus(record.status, `${name}.status`)
    const result = record.result === undefined ? undefined : readOptionalString(record.result, `${name}.result`, MAX_TODO_STEP_RESULT_LENGTH, shortened)
    const dueAtIso = record.dueAtIso === undefined ? undefined : readDueAt(record.dueAtIso, `${name}.dueAtIso`)
    return [{ text, ...(status ? { status } : {}), ...(result === undefined ? {} : { result }), ...(dueAtIso === undefined ? {} : { dueAtIso }) }]
  })
  return keepAtMost(steps, 'steps', MAX_TODO_STEPS, 'first', shortened)
}

/** What a link may be, as an error names it: any of the three, or a file or a page for a made item. */
const ANY_LINK = 'an http(s) URL, an absolute file path or a chat id'
const MADE_LINK = 'an absolute file path or an http(s) URL'

/**
 * A link as a chat gives it (a URL, an absolute file path or a chat id), or as the store keeps it.
 * `chats: false` refuses a chat, for what a task made.
 */
function readLink(value: unknown, name: string, chats = true): TodoLink | null {
  if (value === undefined || value === null || value === '') return null
  const record = asRecord(value)
  const text = typeof value === 'string' ? value : typeof record?.target === 'string' ? record.target : null
  if (text === null) throw new TodoInputError(`${name} must be ${chats ? 'a URL, an absolute file path or a chat id' : MADE_LINK}.`)
  if (text.trim().length > MAX_TODO_LINK_LENGTH) throw new TodoInputError(`${name} is longer than ${MAX_TODO_LINK_LENGTH.toString()} characters.`)
  const link = record?.kind === 'chat' ? classifyTodoLink(`#/thread/${encodeURIComponent(text.trim())}`) : classifyTodoLink(text)
  if (!link || (record && record.kind !== link.kind) || (!chats && link.kind === 'chat')) {
    throw new TodoInputError(`${name} must be ${chats ? ANY_LINK : MADE_LINK}, not "${text.trim().slice(0, 80)}".`)
  }
  return link
}

function readOptionalTime(value: unknown, name: string): string | null {
  const text = readOptionalString(value, name)
  if (text === null) return null
  const time = Date.parse(text)
  if (!ISO_DATE_TIME.test(text) || Number.isNaN(time)) throw new TodoInputError(`${name} must be an ISO 8601 date-time with an offset.`)
  return new Date(time).toISOString()
}

/** "Decisions and updates": each { text, source?, link? }, the newest MAX_TODO_UPDATES kept; the time noted is stamped on save. */
export function parseUpdates(value: unknown, shortened: Shortening[] = []): TodoUpdateDraft[] {
  const updates = readList(value, 'updates').map((entry, index) => {
    const name = `updates[${index.toString()}]`
    const record = typeof entry === 'string' ? { text: entry } : asRecord(entry)
    if (!record) throw new TodoInputError(`${name} must be an object with text.`)
    const text = readOptionalString(record.text, `${name}.text`, MAX_TODO_UPDATE_LENGTH, shortened)
    if (!text) throw new TodoInputError(`${name}.text is empty.`)
    return {
      text,
      source: readOptionalString(record.source, `${name}.source`, MAX_TODO_SOURCE_LENGTH, shortened),
      atIso: readOptionalTime(record.atIso, `${name}.atIso`),
      link: readLink(record.link, `${name}.link`),
    }
  })
  return keepAtMost(updates, 'updates', MAX_TODO_UPDATES, 'last', shortened)
}

/** Resources: each { label?, detail?, link }, once per link, the first MAX_TODO_RESOURCES kept. */
export function parseResources(value: unknown, shortened: Shortening[] = []): TodoResource[] {
  const seen = new Set<string>()
  const resources = readList(value, 'resources').flatMap((entry, index) => {
    const name = `resources[${index.toString()}]`
    const record = typeof entry === 'string' ? { link: entry } : asRecord(entry)
    if (!record) throw new TodoInputError(`${name} must be an object with a link.`)
    const link = readLink(record.link, `${name}.link`)
    if (!link) throw new TodoInputError(`${name}.link is required: a URL, an absolute file path or a chat id.`)
    const key = `${link.kind}:${link.target}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{
      label: readOptionalString(record.label, `${name}.label`, MAX_TODO_LABEL_LENGTH, shortened),
      detail: readOptionalString(record.detail, `${name}.detail`, MAX_TODO_DETAIL_LENGTH, shortened),
      link,
    }]
  })
  return keepAtMost(resources, 'resources', MAX_TODO_RESOURCES, 'first', shortened)
}

/**
 * What a task made, as `byThreadId` lists it: each { link, label?, detail? }, a file or a page
 * online, once per link, the first MAX_TODO_MADE kept; the time it was listed is stamped on save.
 */
export function parseMade(value: unknown, byThreadId: string | null, shortened: Shortening[] = []): TodoMadeDraft[] {
  const seen = new Set<string>()
  const made = readList(value, 'made').flatMap((entry, index) => {
    const name = `made[${index.toString()}]`
    const record = typeof entry === 'string' ? { link: entry } : asRecord(entry)
    if (!record) throw new TodoInputError(`${name} must be an object with a link.`)
    const link = readLink(record.link, `${name}.link`, false)
    if (!link) throw new TodoInputError(`${name}.link is required: ${MADE_LINK}.`)
    const key = `${link.kind}:${link.target}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{
      label: readOptionalString(record.label, `${name}.label`, MAX_TODO_LABEL_LENGTH, shortened),
      detail: readOptionalString(record.detail, `${name}.detail`, MAX_TODO_DETAIL_LENGTH, shortened),
      link,
      atIso: readOptionalTime(record.atIso, `${name}.atIso`),
      byThreadId,
    }]
  })
  return keepAtMost(made, 'made', MAX_TODO_MADE, 'first', shortened)
}

/** Whether two made items name the same file or page. */
export function sameMadeLink(left: Pick<TodoMade, 'link'>, right: Pick<TodoMade, 'link'>): boolean {
  return left.link.kind === right.link.kind && left.link.target === right.link.target
}

/** A new to-do's fields, from a request body or a chat's tool call; what was shortened goes in `shortened`. */
export function parseNewTodo(value: unknown, shortened: Shortening[] = []): NewTodo {
  const record = asRecord(value)
  if (!record) throw new TodoInputError('Expected a JSON object with text.')
  return {
    text: readText(record.text, shortened),
    note: readOptionalString(record.note, 'note', MAX_TODO_NOTE_LENGTH, shortened),
    cwd: readOptionalString(record.cwd, 'cwd'),
    dueAtIso: readDueAt(record.dueAtIso),
    ...(record.follow === undefined ? {} : { follow: readFollow(record.follow) }),
    ...(record.userDoes === undefined ? {} : { userDoes: readBoolean(record.userDoes, 'userDoes') }),
    ...(record.steps === undefined ? {} : { steps: parseSteps(record.steps, shortened) }),
    ...(record.updates === undefined ? {} : { updates: parseUpdates(record.updates, shortened) }),
    ...(record.resources === undefined ? {} : { resources: parseResources(record.resources, shortened) }),
  }
}

/** The fields a patch sets; fields it leaves out stay as they are. What was shortened goes in `shortened`. */
export function parseTodoPatch(value: unknown, shortened: Shortening[] = []): ParsedTodoPatch {
  const record = asRecord(value)
  if (!record) throw new TodoInputError('Expected a JSON object.')
  const completed = record.completed
  if (completed !== undefined && typeof completed !== 'boolean') throw new TodoInputError('completed must be true or false.')
  return {
    ...(record.text === undefined ? {} : { text: readText(record.text, shortened) }),
    ...(record.note === undefined ? {} : { note: readOptionalString(record.note, 'note', MAX_TODO_NOTE_LENGTH, shortened) }),
    ...(completed === undefined ? {} : { completed }),
    ...(record.threadId === undefined ? {} : { threadId: readOptionalString(record.threadId, 'threadId') }),
    ...(record.cwd === undefined ? {} : { cwd: readOptionalString(record.cwd, 'cwd') }),
    ...(record.dueAtIso === undefined ? {} : { dueAtIso: readDueAt(record.dueAtIso) }),
    ...(record.follow === undefined ? {} : { follow: readFollow(record.follow) }),
    ...(record.userDoes === undefined ? {} : { userDoes: readUserDoesPatch(record.userDoes) }),
    ...(record.steps === undefined ? {} : { steps: parseSteps(record.steps, shortened) }),
    ...(record.updates === undefined ? {} : { updates: parseUpdates(record.updates, shortened) }),
    ...(record.resources === undefined ? {} : { resources: parseResources(record.resources, shortened) }),
    ...(record.snoozedUntilIso === undefined ? {} : { snoozedUntilIso: readDueAt(record.snoozedUntilIso, 'snoozedUntilIso') }),
    ...(record.dismissed === undefined ? {} : { dismissed: readDismissed(record.dismissed) }),
  }
}

/** A page dismisses a chat's idea (✕); opening it again with completed: false undoes that. */
function readDismissed(value: unknown): true {
  if (value !== true) throw new TodoInputError('dismissed can only be true: it dismisses a chat’s idea. Open it again with completed: false.')
  return true
}

/** One of Jo's comments, its words trimmed: refused when empty or past MAX_TODO_COMMENT_LENGTH, never cut. */
export function parseComment(value: unknown): string {
  if (typeof value !== 'string') throw new TodoInputError('text must be the comment’s words.')
  const text = value.trim()
  if (!text) throw new TodoInputError('The comment is empty.')
  if (text.length > MAX_TODO_COMMENT_LENGTH) throw new TodoInputError(`The comment is longer than ${MAX_TODO_COMMENT_LENGTH.toString()} characters. Split it in two.`)
  return text
}

/** A page makes an idea the user's own to-do ("Add to my list"); only a chat turns one back. */
function readUserDoesPatch(value: unknown): true {
  if (value !== true) throw new TodoInputError('userDoes can only be true: it makes the task the user’s own to-do.')
  return true
}

function storedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Stored entries that no longer parse are dropped one by one, never the whole to-do. */
function storedEntries<T>(value: unknown, read: (entry: unknown) => T[]): T[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    try {
      return read(entry)
    } catch {
      return []
    }
  })
}

function storedUpdate(entry: unknown): TodoUpdate[] {
  const [update] = parseUpdates([entry])
  const atIso = update?.atIso ?? null
  return update && atIso ? [{ ...update, atIso }] : []
}

function storedMade(entry: unknown): TodoMade[] {
  const [made] = parseMade([entry], storedString(asRecord(entry)?.byThreadId))
  const atIso = made?.atIso ?? null
  return made && atIso ? [{ ...made, atIso }] : []
}

function storedComment(entry: unknown): TodoComment[] {
  const record = asRecord(entry)
  const text = storedString(record?.text)
  const atIso = storedString(record?.atIso)
  return text && atIso && Number.isFinite(Date.parse(atIso)) ? [{ text, atIso }] : []
}

/** A stored line for the user: its text on one line and when it was written; null for anything else. */
function storedHeadline(value: unknown): TodoHeadline | null {
  const record = asRecord(value)
  const text = storedString(record?.text)?.replace(/\s+/gu, ' ') ?? null
  const atIso = storedString(record?.atIso)
  return text && atIso ? { text: clipAtWord(text, MAX_TODO_HEADLINE_LENGTH), atIso } : null
}

/**
 * A to-do's line and its wait for review after a patch. A new chat for it, or opening a done one
 * again, starts both afresh; finishing it ends the wait but keeps its last line, which a repeating
 * task shows between runs. Then the patch's own headline (null clears it) and ready apply: ready
 * holds only while the task is open.
 */
function applyLine(todo: TodoItem, existing: TodoItem, patch: TodoStorePatch, nowIso: string): TodoItem {
  const { headline: _headline, readyAtIso: _ready, ...rest } = todo
  const afresh = (patch.threadId !== undefined && patch.threadId !== existing.threadId)
    || (Boolean(existing.completedAtIso) && !todo.completedAtIso)
  const headline = patch.headline !== undefined
    ? (patch.headline ? { text: patch.headline, atIso: nowIso } : null)
    : (afresh ? null : existing.headline ?? null)
  const readyAtIso = todo.completedAtIso ? null
    : patch.ready !== undefined ? (patch.ready ? nowIso : null)
      : (afresh ? null : existing.readyAtIso ?? null)
  return { ...rest, ...(headline ? { headline } : {}), ...(readyAtIso ? { readyAtIso } : {}) }
}

/** A to-do with what it made, oldest first and the newest MAX_TODO_MADE kept; with none, left out. */
function withMade(todo: TodoItem, made: TodoMade[]): TodoItem {
  const { made: _previous, ...rest } = todo
  return made.length > 0 ? { ...rest, made: made.slice(-MAX_TODO_MADE) } : rest
}

/** Who ticked a stored to-do off, when it says and it is done. */
function storedCompletedBy(value: unknown): TodoCompletedBy | null {
  const record = asRecord(value)
  if (record?.kind === 'user') return { kind: 'user' }
  const threadId = storedString(record?.threadId)
  return record?.kind === 'chat' && threadId ? { kind: 'chat', threadId } : null
}

/** A to-do done (or open again) as of now, and by whom; an open one keeps no completedBy. */
function withCompletion(todo: TodoItem, completedAtIso: string | null, completedBy: TodoCompletedBy | null): TodoItem {
  const { completedBy: _previous, ...rest } = todo
  return completedAtIso && completedBy ? { ...rest, completedAtIso, completedBy } : { ...rest, completedAtIso }
}

/**
 * How a to-do runs after a patch. Queued only until it starts or is done. Worked on here only
 * while its chat is the one that took it on: a new chat for it (a page's start, a fresh start)
 * ends that, unless the patch says it runs here.
 */
function applyRun(todo: TodoItem, patch: TodoStorePatch): TodoItem {
  const { queued: previousQueue, runHere: previousRunHere, ...rest } = todo
  const queued = patch.queued === undefined ? previousQueue : patch.queued ?? undefined
  const runHere = patch.runHere ?? (patch.threadId === undefined ? previousRunHere === true : false)
  return {
    ...rest,
    ...(queued && !rest.threadId && !rest.completedAtIso ? { queued } : {}),
    ...(runHere && rest.threadId ? { runHere: true as const } : {}),
  }
}

/** A task moves to another chat at most this often over its life; past it, the oldest earlier chats are forgotten. */
export const MAX_TODO_EARLIER_CHATS = 20

/** A stored earlier chat (TodoEarlierChat); none when it isn't one. */
function storedEarlierChat(value: unknown): TodoEarlierChat[] {
  const record = asRecord(value)
  const threadId = storedString(record?.threadId)
  const movedAtIso = storedString(record?.movedAtIso)
  return threadId && movedAtIso ? [{ threadId, movedAtIso }] : []
}

/** The task in its new chat (TodoStorePatch.moveChat), the one before kept as its earlier chat. */
function applyMove(todo: TodoItem, existing: TodoItem, patch: TodoStorePatch, nowIso: string): TodoItem {
  if (!patch.moveChat || !existing.threadId || patch.moveChat === existing.threadId) return todo
  const earlierChats = [...existing.earlierChats ?? [], { threadId: existing.threadId, movedAtIso: nowIso }].slice(-MAX_TODO_EARLIER_CHATS)
  return { ...todo, threadId: patch.moveChat, earlierChats }
}

/** A stored queue, on a to-do that has not started and is not done. */
function storedQueue(value: unknown): TodoQueue | null {
  const record = asRecord(value)
  const byThreadId = storedString(record?.byThreadId)
  return byThreadId ? { byThreadId, reason: storedString(record?.reason) } : null
}

/**
 * A patch's `completed`, applied: true marks the to-do done now by `doneBy`, unless it is done
 * already, which keeps when and by whom; false opens it again.
 */
function applyCompleted(todo: TodoItem, completed: boolean | undefined, nowIso: string, doneBy: TodoCompletedBy): TodoItem {
  if (completed === undefined) return todo
  if (!completed) return withCompletion(todo, null, null)
  return todo.completedAtIso ? todo : withCompletion(todo, nowIso, doneBy)
}

/**
 * A to-do's Not yet after a patch: the patch's time, or none (null brings it back now); otherwise
 * what it had. It goes once the task is done, starts (a chat of its own, or work here) or is queued,
 * none of which waits on Jo. Putting off a task that's done or queued is refused.
 */
function applyNotYet(todo: TodoItem, existing: TodoItem, patch: TodoStorePatch): TodoItem {
  const { snoozedUntilIso: previous, ...rest } = todo
  if (typeof patch.snoozedUntilIso === 'string') {
    if (todo.completedAtIso) throw new TodoInputError(`“${todo.text}” is done, so it can’t be put off. Bring it back first.`)
    if (todo.queued) throw new TodoInputError(`“${todo.text}” is queued: its chat starts it, so it can’t be put off.`)
  }
  const starts = patch.threadId !== undefined && patch.threadId !== null && patch.threadId !== existing.threadId
  const until = patch.snoozedUntilIso === undefined ? previous : patch.snoozedUntilIso ?? undefined
  return until && !todo.completedAtIso && !todo.queued && !starts ? { ...rest, snoozedUntilIso: until } : rest
}

/**
 * A to-do's dismissal after a patch: `dismissed` marks a chat's idea done, as Dismissed, by the
 * user; opening it again ends that. Anything but an idea nobody started is refused.
 */
function applyDismissed(todo: TodoItem, patch: TodoStorePatch, nowIso: string): TodoItem {
  const { dismissed: _previous, ...rest } = todo
  if (patch.dismissed) {
    if (!isSuggestedTodo(todo) || todo.threadId || todo.queued) throw new TodoInputError(`Only a chat’s idea that hasn’t started can be dismissed. Tick “${todo.text}” off or delete it instead.`)
    return { ...withCompletion(rest, todo.completedAtIso ?? nowIso, todo.completedBy ?? { kind: 'user' }), dismissed: true }
  }
  return todo.dismissed && todo.completedAtIso ? { ...rest, dismissed: true } : rest
}

function normalizeTodo(value: unknown): TodoItem | null {
  const record = asRecord(value)
  const id = storedString(record?.id)
  const text = storedString(record?.text)
  const createdAtIso = storedString(record?.createdAtIso)
  if (!record || !id || !text || !createdAtIso) return null
  const channelId = storedString(record.channelId)
  const completedAtIso = storedString(record.completedAtIso)
  const completedBy = completedAtIso ? storedCompletedBy(record.completedBy) : null
  const threadId = storedString(record.threadId)
  const queued = !threadId && !completedAtIso ? storedQueue(record.queued) : null
  const made = storedEntries(record.made, storedMade).slice(-MAX_TODO_MADE)
  const headline = storedHeadline(record.headline)
  const readyAtIso = completedAtIso ? null : storedString(record.readyAtIso)
  const instructions = storedString(record.instructions)
  const snoozedUntil = completedAtIso || queued ? null : storedString(record.snoozedUntilIso)
  const snoozedUntilIso = snoozedUntil && Number.isFinite(Date.parse(snoozedUntil)) ? snoozedUntil : null
  const comments = storedEntries(record.comments, storedComment)
  const earlierChats = storedEntries(record.earlierChats, storedEarlierChat).slice(-MAX_TODO_EARLIER_CHATS)
  return {
    id,
    text,
    note: storedString(record.note),
    // Left out unless a chat left some, as on to-dos saved before instructions.
    ...(instructions ? { instructions } : {}),
    createdAtIso,
    updatedAtIso: storedString(record.updatedAtIso) ?? createdAtIso,
    completedAtIso,
    // Done before who did it was kept: nobody is named.
    ...(completedBy ? { completedBy } : {}),
    threadId,
    // To-dos saved before queues and work here are neither.
    ...(queued ? { queued } : {}),
    ...(record.runHere === true && threadId ? { runHere: true as const } : {}),
    cwd: storedString(record.cwd),
    dueAtIso: storedString(record.dueAtIso),
    // To-dos saved before tasks had briefs read as Jo's own, with nothing listed.
    suggestedByThreadId: storedString(record.suggestedByThreadId),
    // Left out unless set, as on to-dos saved before chats could write a line or mark one ready.
    ...(record.userDoes === true ? { userDoes: true as const } : {}),
    ...(headline ? { headline } : {}),
    ...(readyAtIso ? { readyAtIso } : {}),
    // Suggested to-dos saved before following existed are followed, as new ones are.
    follow: storedString(record.suggestedByThreadId) !== null && record.follow !== false,
    // Steps saved before they had a status, or with one this version doesn't know, are still to do;
    // those saved before they had dates have none, and only a done step keeps when it landed.
    steps: readSteps(record.steps).slice(0, MAX_TODO_STEPS),
    updates: storedEntries(record.updates, storedUpdate).slice(-MAX_TODO_UPDATES),
    resources: storedEntries(record.resources, (entry) => parseResources([entry])).slice(-MAX_TODO_RESOURCES),
    // Left out for Everything, as on to-dos saved before channels.
    ...(channelId ? { channelId } : {}),
    // Left out when it made nothing, as on to-dos saved before the Made list.
    ...(made.length > 0 ? { made } : {}),
    // Left out unless set, as on to-dos saved before Not yet, dismissing ideas and comments.
    ...(snoozedUntilIso ? { snoozedUntilIso } : {}),
    ...(record.dismissed === true && completedAtIso ? { dismissed: true as const } : {}),
    ...(comments.length > 0 ? { comments } : {}),
    // Left out until it moves to another model, as on to-dos saved before moves.
    ...(earlierChats.length > 0 ? { earlierChats } : {}),
  }
}

/** Updates without a time were noted now. */
function stampUpdates(updates: TodoUpdateDraft[], nowIso: string): TodoUpdate[] {
  return updates.map((update) => ({ ...update, atIso: update.atIso ?? nowIso }))
}

/** Made items without a time were listed now. */
function stampMade(made: TodoMadeDraft[], nowIso: string): TodoMade[] {
  return made.map((entry) => ({ ...entry, atIso: entry.atIso ?? nowIso }))
}

/** Lists and records compare by content, so a patch that repeats them saves nothing. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  return typeof left === 'object' && typeof right === 'object' && left !== null && right !== null && JSON.stringify(left) === JSON.stringify(right)
}

/** A to-do in a channel, or without one (Everything only) when `channelId` is null. */
function inChannel(todo: TodoItem, channelId: string | null): TodoItem {
  const { channelId: _previous, ...rest } = todo
  return channelId ? { ...rest, channelId } : rest
}

/** A to-do's text as duplicates compare: "Book the  Car" is "book the car". */
export function duplicateKey(text: string): string {
  return text.toLocaleLowerCase().replace(/\s+/gu, '')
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
  private readonly listeners = new Set<(change: TodoStoreChange) => void>()

  constructor(options: TodoStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.now = options.now ?? (() => new Date())
  }

  list(): Promise<TodoItem[]> {
    return this.enqueue(() => this.load())
  }

  /** Calls `listener` after every saved change, in the order they were saved. */
  subscribe(listener: (change: TodoStoreChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  create(input: NewTodo, actorThreadId: string | null = null): Promise<TodoChange> {
    return this.enqueue(async () => this.insert(await this.load(), input, actorThreadId))
  }

  /**
   * Adds a to-do unless an open one in the same channel has the same text, ignoring case and
   * whitespace, or an idea Jo dismissed in the last DISMISSED_DUPLICATE_DAYS does: that one is
   * answered instead, unchanged, with `duplicate` set, so a dismissed idea isn't suggested again.
   */
  createUnlessDuplicate(input: NewTodo, actorThreadId: string | null = null): Promise<TodoChange & { duplicate: boolean }> {
    return this.enqueue(async () => {
      const current = await this.load()
      const key = duplicateKey(input.text)
      const channelId = input.channelId ?? null
      const dismissedSince = this.now().getTime() - DISMISSED_DUPLICATE_DAYS * 24 * 60 * 60 * 1000
      const counts = (todo: TodoItem) => !todo.completedAtIso || (todo.dismissed === true && timeOf(todo.completedAtIso) >= dismissedSince)
      const duplicate = current.find((todo) => counts(todo) && (todo.channelId ?? null) === channelId && duplicateKey(todo.text) === key)
      if (duplicate) return { todo: duplicate, todos: current, duplicate: true }
      return { ...(await this.insert(current, input, actorThreadId)), duplicate: false }
    })
  }

  /**
   * Adds a to-do moved from elsewhere, with the id, start, time added and time done it had there,
   * unless a to-do has that id already: then nothing changes and `added` is false, so a move cut
   * short can run again. A to-do added done names nobody as having done it.
   */
  importTodo(input: ImportedTodo): Promise<TodoChange & { added: boolean }> {
    return this.enqueue(async () => {
      const current = await this.load()
      const existing = current.find((todo) => todo.id === input.id)
      if (existing) return { todo: existing, todos: current, added: false }
      return { ...(await this.insert(current, input, null)), added: true }
    })
  }

  private async insert(current: TodoItem[], input: NewTodo & Partial<Omit<ImportedTodo, keyof NewTodo>>, actorThreadId: string | null): Promise<TodoChange> {
    const nowIso = this.now().toISOString()
    const todo = withMade({
      id: input.id ?? randomUUID(),
      text: input.text,
      note: input.note,
      ...(input.instructions ? { instructions: input.instructions } : {}),
      createdAtIso: input.createdAtIso ?? nowIso,
      updatedAtIso: nowIso,
      completedAtIso: input.completedAtIso ?? null,
      threadId: input.threadId ?? null,
      cwd: input.cwd,
      dueAtIso: input.dueAtIso,
      suggestedByThreadId: input.suggestedByThreadId ?? null,
      ...(input.userDoes ? { userDoes: true as const } : {}),
      ...(input.headline ? { headline: { text: input.headline, atIso: nowIso } } : {}),
      follow: Boolean(input.suggestedByThreadId) && input.follow !== false,
      // A step given done is stamped as landed now.
      steps: mergeSteps([], input.steps ?? [], nowIso),
      updates: stampUpdates(input.updates ?? [], nowIso),
      resources: input.resources ?? [],
      ...(input.channelId ? { channelId: input.channelId } : {}),
      ...(input.queued ? { queued: input.queued } : {}),
    }, stampMade(input.made ?? [], nowIso))
    const todos = capTodos([todo, ...current])
    await this.write(todos)
    this.notify({ before: null, after: todo, todos, actorThreadId })
    return { todo, todos }
  }

  /**
   * Null when no to-do has the id. Completing records who did it (`actorThreadId`'s chat, else the
   * user); completing a done to-do keeps when and by whom, and reopening an open one changes
   * nothing, so both can repeat. A patch that changes nothing saves nothing.
   */
  update(id: string, input: TodoPatchInput, actorThreadId: string | null = null): Promise<TodoChange | null> {
    return this.enqueue(async () => {
      const current = await this.load()
      const existing = current.find((todo) => todo.id === id)
      if (!existing) return null
      const patch = typeof input === 'function' ? input(existing) : input
      const nowIso = this.now().toISOString()
      const suggestedByThreadId = patch.suggestedByThreadId === undefined ? existing.suggestedByThreadId : patch.suggestedByThreadId
      const { userDoes: _userDoes, instructions: _instructions, ...kept } = existing
      const userDoes = patch.userDoes ?? existing.userDoes === true
      const instructions = patch.instructions === undefined ? existing.instructions : patch.instructions
      const edited: TodoItem = {
        ...kept,
        ...(userDoes ? { userDoes: true as const } : {}),
        ...(instructions ? { instructions } : {}),
        ...(patch.text === undefined ? {} : { text: patch.text }),
        ...(patch.note === undefined ? {} : { note: patch.note }),
        ...(patch.threadId === undefined ? {} : { threadId: patch.threadId }),
        ...(patch.cwd === undefined ? {} : { cwd: patch.cwd }),
        ...(patch.dueAtIso === undefined ? {} : { dueAtIso: patch.dueAtIso }),
        suggestedByThreadId,
        follow: Boolean(suggestedByThreadId) && (patch.follow ?? existing.follow),
        // A step that turns done is stamped as landed now, and keeps that while it stays done.
        ...(patch.steps === undefined ? {} : { steps: mergeSteps(existing.steps, patch.steps, nowIso).slice(0, MAX_TODO_STEPS) }),
        ...(patch.updates === undefined ? {} : { updates: stampUpdates(patch.updates, nowIso).slice(-MAX_TODO_UPDATES) }),
        ...(patch.resources === undefined ? {} : { resources: patch.resources.slice(-MAX_TODO_RESOURCES) }),
      }
      const doneBy: TodoCompletedBy = actorThreadId ? { kind: 'chat', threadId: actorThreadId } : { kind: 'user' }
      const ran = applyRun(applyDismissed(applyCompleted(edited, patch.completed, nowIso, doneBy), patch, nowIso), patch)
      const done = applyMove(applyNotYet(applyLine(ran, existing, patch, nowIso), existing, patch), existing, patch, nowIso)
      const fields = patch.made === undefined ? done : withMade(done, stampMade(patch.made, nowIso))
      const patched = patch.channelId === undefined ? fields : inChannel(fields, patch.channelId)
      const keys = new Set([...Object.keys(patched), ...Object.keys(existing)]) as Set<keyof TodoItem>
      if ([...keys].every((key) => sameValue(patched[key], existing[key]))) {
        return { todo: existing, todos: current }
      }
      const todo = { ...patched, updatedAtIso: nowIso }
      const todos = current.map((entry) => (entry.id === id ? todo : entry))
      await this.write(todos)
      this.notify({ before: existing, after: todo, todos, actorThreadId })
      return { todo, todos }
    })
  }

  /**
   * Adds one of Jo's comments to a to-do, stamped now: refused past MAX_TODO_COMMENTS, never by
   * dropping an old one. It changes nothing else, not even when the to-do last changed, so its row
   * keeps its place and no chat hears of it. Null when no to-do has the id.
   */
  addComment(id: string, text: string): Promise<TodoChange | null> {
    const words = parseComment(text)
    return this.changeComments(id, (comments, todo) => {
      if (comments.length >= MAX_TODO_COMMENTS) {
        throw new TodoInputError(`“${todo.text}” has ${MAX_TODO_COMMENTS.toString()} comments, the most a task keeps. Delete one first, or start it and write to its chat.`)
      }
      return [...comments, { text: words, atIso: this.now().toISOString() }]
    })
  }

  /**
   * Deletes the comment at `index`, whose words must be `text` (as the page shows them), so one that
   * moved meanwhile is never deleted in its place. Null when no to-do has the id.
   */
  deleteComment(id: string, index: number, text: string): Promise<TodoChange | null> {
    return this.changeComments(id, (comments) => {
      if (!Number.isInteger(index) || comments[index]?.text.trim() !== text.trim()) {
        throw new TodoInputError('These comments changed while they were showing. Look at them again and delete the comment once more.')
      }
      return comments.filter((_comment, at) => at !== index)
    })
  }

  private changeComments(id: string, change: (comments: TodoComment[], todo: TodoItem) => TodoComment[]): Promise<TodoChange | null> {
    return this.enqueue(async () => {
      const current = await this.load()
      const existing = current.find((todo) => todo.id === id)
      if (!existing) return null
      const comments = change(existing.comments ?? [], existing)
      const { comments: _previous, ...rest } = existing
      const todo: TodoItem = comments.length > 0 ? { ...rest, comments } : rest
      const todos = current.map((entry) => (entry.id === id ? todo : entry))
      await this.write(todos)
      this.notify({ before: existing, after: todo, todos, actorThreadId: null })
      return { todo, todos }
    })
  }

  /** Moves a removed channel's to-dos to Everything in one write; null when it had none. */
  clearChannel(channelId: string): Promise<TodoItem[] | null> {
    return this.enqueue(async () => {
      const current = await this.load()
      const moved = current.filter((todo) => todo.channelId === channelId)
      if (moved.length === 0) return null
      const nowIso = this.now().toISOString()
      const todos = current.map((todo) => todo.channelId === channelId ? { ...inChannel(todo, null), updatedAtIso: nowIso } : todo)
      await this.write(todos)
      for (const before of moved) this.notify({ before, after: todos.find((todo) => todo.id === before.id) ?? null, todos, actorThreadId: null })
      return todos
    })
  }

  /** Null when no to-do has the id. */
  delete(id: string, actorThreadId: string | null = null): Promise<TodoChange | null> {
    return this.enqueue(async () => {
      const current = await this.load()
      const todo = current.find((entry) => entry.id === id)
      if (!todo) return null
      const todos = current.filter((entry) => entry !== todo)
      await this.write(todos)
      this.notify({ before: todo, after: null, todos, actorThreadId })
      return { todo, todos }
    })
  }

  private notify(change: TodoStoreChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change)
      } catch (error) {
        console.warn('[todos] A change listener failed:', error instanceof Error ? error.message : error)
      }
    }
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
