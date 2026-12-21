import { computed, ref } from 'vue'
import {
  addTodoComment,
  createTodo,
  deleteTodo,
  deleteTodoComment,
  listTodos,
  moveTodo as requestMove,
  startTodo as requestStart,
  tickTodoStep,
  TODOS_UPDATED_METHOD,
  updateTodo,
  type TodoComment,
  type TodoCompletedBy,
  type TodoEarlierChat,
  type TodoHeadline,
  type TodoItem,
  type TodoLink,
  type TodoPatch,
  type TodoQueue,
  type TodoResource,
  type TodoStart,
  type TodoUpdate,
} from '../api/chatTasks'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import { arrivedTodoIds } from '../utils/inboxTasks'
import { mergeSteps, readSteps, tickedSteps } from '../utils/taskSteps'

/**
 * Jo's to-dos, one copy for the page: the server's list kept live by `codexui/todos/updated`
 * (chats add to-dos too), with his own changes shown at once and undone if the server
 * refuses them. Chats and other devices can add to-dos while the inbox is open; those are
 * the arrivals, which the inbox shows gently.
 */

export type NewTodo = { text: string; note?: string | null; cwd?: string | null; dueAtIso?: string | null; channelId?: string | null }

/** How long a to-do that arrived on its own is marked as new. */
const ARRIVAL_MS = 2600
const LOCAL_ID_PREFIX = 'local-'

const todos = ref<TodoItem[]>([])
const loaded = ref(false)
const arrivedIds = ref<string[]>([])
/** Tasks asked to start whose chat hasn't started yet, so their Start waits. */
const startingIds = ref<string[]>([])
let pendingChanges = 0
let started = false
let localCount = 0

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function isLink(value: unknown): value is TodoLink {
  const link = value as Partial<TodoLink> | null
  return Boolean(link) && (link?.kind === 'url' || link?.kind === 'file' || link?.kind === 'chat') && typeof link?.target === 'string'
}

/** The server checks every list; an older server sends none, which reads as empty and not followed. */
function readBrief(raw: Record<string, unknown>): Pick<TodoItem, 'suggestedByThreadId' | 'follow' | 'steps' | 'updates' | 'resources'> {
  const list = (value: unknown): Array<Record<string, unknown>> => Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    : []
  return {
    suggestedByThreadId: text(raw.suggestedByThreadId),
    follow: raw.follow === true,
    steps: readSteps(raw.steps),
    updates: list(raw.updates).flatMap((entry): TodoUpdate[] => typeof entry.text === 'string' && entry.text.trim()
      ? [{ text: entry.text, source: text(entry.source), atIso: text(entry.atIso) ?? '', link: isLink(entry.link) ? entry.link : null }]
      : []),
    resources: list(raw.resources).flatMap((entry): TodoResource[] => isLink(entry.link)
      ? [{ label: text(entry.label), detail: text(entry.detail), link: entry.link }]
      : []),
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Who ticked it off, from a server that says; an older one says nobody. */
function readCompletedBy(value: unknown): TodoCompletedBy | null {
  const by = record(value)
  if (by?.kind === 'user') return { kind: 'user' }
  const threadId = text(by?.threadId)
  return by?.kind === 'chat' && threadId ? { kind: 'chat', threadId } : null
}

/** A task's line for the user, from a server that sends one. */
function readHeadline(value: unknown): TodoHeadline | null {
  const headline = record(value)
  const lineText = text(headline?.text)
  const atIso = text(headline?.atIso)
  return lineText && atIso ? { text: lineText, atIso } : null
}

function readQueue(value: unknown): TodoQueue | null {
  const queue = record(value)
  const byThreadId = text(queue?.byThreadId)
  return byThreadId ? { byThreadId, reason: text(queue?.reason) } : null
}

/** Jo's comments, from a server that keeps them; an older one sends none. */
function readComments(value: unknown): TodoComment[] {
  return Array.isArray(value) ? value.flatMap((entry) => {
    const comment = record(entry)
    const words = text(comment?.text)
    const atIso = text(comment?.atIso)
    return words && atIso ? [{ text: words, atIso }] : []
  }) : []
}

function readEarlierChats(value: unknown): TodoEarlierChat[] {
  return Array.isArray(value) ? value.flatMap((entry) => {
    const chat = record(entry)
    const threadId = text(chat?.threadId)
    const movedAtIso = text(chat?.movedAtIso)
    return threadId && movedAtIso ? [{ threadId, movedAtIso }] : []
  }) : []
}

function readTodo(value: unknown): TodoItem | null {
  const raw = record(value)
  if (!raw || typeof raw.id !== 'string' || !raw.id || typeof raw.text !== 'string') return null
  const createdAtIso = text(raw.createdAtIso) ?? ''
  const completedAtIso = text(raw.completedAtIso)
  const completedBy = completedAtIso ? readCompletedBy(raw.completedBy) : null
  const queued = readQueue(raw.queued)
  const threadId = text(raw.threadId)
  const headline = readHeadline(raw.headline)
  const readyAtIso = completedAtIso ? null : text(raw.readyAtIso)
  const snoozedUntilIso = completedAtIso ? null : text(raw.snoozedUntilIso)
  const comments = readComments(raw.comments)
  const earlierChats = readEarlierChats(raw.earlierChats)
  return {
    id: raw.id,
    text: raw.text,
    note: text(raw.note),
    createdAtIso,
    updatedAtIso: text(raw.updatedAtIso) ?? createdAtIso,
    completedAtIso,
    ...(completedBy ? { completedBy } : {}),
    threadId,
    ...(queued ? { queued } : {}),
    ...(raw.runHere === true && threadId ? { runHere: true as const } : {}),
    cwd: text(raw.cwd),
    dueAtIso: text(raw.dueAtIso),
    channelId: text(raw.channelId),
    ...readBrief(raw),
    // Its line, its wait for review, and whether it is the user's own: left out when the server sends none.
    ...(raw.userDoes === true ? { userDoes: true as const } : {}),
    ...(headline ? { headline } : {}),
    ...(readyAtIso ? { readyAtIso } : {}),
    // Not yet, a dismissed idea and Jo's comments, likewise.
    ...(snoozedUntilIso ? { snoozedUntilIso } : {}),
    ...(raw.dismissed === true && completedAtIso ? { dismissed: true as const } : {}),
    ...(comments.length > 0 ? { comments } : {}),
    // The chats it ran in before it moved to another model.
    ...(earlierChats.length > 0 ? { earlierChats } : {}),
  }
}

function readTodos(value: unknown): TodoItem[] | null {
  return Array.isArray(value) ? value.flatMap((item) => readTodo(item) ?? []) : null
}

function markArrivals(ids: string[]): void {
  if (ids.length === 0) return
  arrivedIds.value = [...arrivedIds.value, ...ids]
  setTimeout(() => {
    arrivedIds.value = arrivedIds.value.filter((id) => !ids.includes(id))
  }, ARRIVAL_MS)
}

/** The server's whole list. Once one has shown, to-dos new in the next one count as arrivals. */
function applyList(next: TodoItem[]): void {
  if (loaded.value) markArrivals(arrivedTodoIds(todos.value, next).filter((id) => !id.startsWith(LOCAL_ID_PREFIX)))
  todos.value = next
  loaded.value = true
}

/** A change's answer: the whole list when nothing else is in flight, else just this to-do. */
function settle(result: { todo?: TodoItem; todos: TodoItem[] }, replaceId: string): void {
  if (pendingChanges === 1) {
    todos.value = result.todos
    loaded.value = true
    return
  }
  if (!result.todo) return
  const kept = todos.value.filter((item) => item.id !== replaceId && item.id !== result.todo!.id)
  const index = todos.value.findIndex((item) => item.id === replaceId)
  kept.splice(index < 0 ? 0 : index, 0, result.todo)
  todos.value = kept
}

async function refreshTodos(): Promise<void> {
  try {
    const list = readTodos(await listTodos())
    if (list && pendingChanges === 0) applyList(list)
  } catch {
    // The list stays as it was; the next update or refresh fills it in.
  }
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  subscribeCodexInPageNotifications((notification) => {
    if (notification.method !== TODOS_UPDATED_METHOD || pendingChanges > 0) return
    const list = readTodos((notification.params as { todos?: unknown } | null)?.todos)
    if (list) applyList(list)
  })
  void refreshTodos()
}

/** Shows a change at once, saves it, and puts back only what it touched if saving fails. */
async function change<T>(apply: (list: TodoItem[]) => TodoItem[], undo: (list: TodoItem[]) => TodoItem[], run: () => Promise<T>, onDone: (result: T) => void): Promise<void> {
  todos.value = apply(todos.value)
  pendingChanges += 1
  try {
    onDone(await run())
  } catch (error) {
    todos.value = undo(todos.value)
    throw error
  } finally {
    pendingChanges -= 1
  }
}

/** Adds a to-do at once and answers with it as saved. */
async function addTodo(input: NewTodo): Promise<TodoItem | null> {
  const todoText = input.text.trim()
  if (!todoText) return null
  const nowIso = new Date().toISOString()
  const localId = `${LOCAL_ID_PREFIX}${String(++localCount)}`
  const draft: TodoItem = {
    id: localId,
    text: todoText,
    note: input.note?.trim() || null,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    completedAtIso: null,
    threadId: null,
    cwd: input.cwd ?? null,
    dueAtIso: input.dueAtIso ?? null,
    channelId: input.channelId ?? null,
    suggestedByThreadId: null,
    follow: false,
    steps: [],
    updates: [],
    resources: [],
  }
  let saved: TodoItem | null = null
  await change(
    (list) => [draft, ...list],
    (list) => list.filter((item) => item.id !== localId),
    () => createTodo({ text: todoText, note: draft.note, cwd: draft.cwd, dueAtIso: draft.dueAtIso, ...(draft.channelId ? { channelId: draft.channelId } : {}) }),
    (result) => {
      saved = readTodo(result.todo)
      settle(result, localId)
    },
  )
  return saved
}

/** A change as it shows before the server answers, as the server makes it (see TodoStore.update). */
function patched(todo: TodoItem, patch: TodoPatch): TodoItem {
  const next: TodoItem = { ...todo, updatedAtIso: new Date().toISOString() }
  if (patch.text !== undefined) next.text = patch.text
  if (patch.note !== undefined) next.note = patch.note
  if (patch.threadId !== undefined) {
    // Started in a chat of its own: no longer queued, nor worked on in another chat, and its line starts afresh.
    next.threadId = patch.threadId
    delete next.queued
    delete next.runHere
    if (patch.threadId !== todo.threadId) {
      delete next.headline
      delete next.readyAtIso
    }
  }
  if (patch.cwd !== undefined) next.cwd = patch.cwd
  if (patch.dueAtIso !== undefined) next.dueAtIso = patch.dueAtIso
  if (patch.userDoes) next.userDoes = true
  if (patch.channelId !== undefined) {
    if (patch.channelId) next.channelId = patch.channelId
    else delete next.channelId
  }
  if (patch.completed !== undefined) {
    next.completedAtIso = patch.completed ? todo.completedAtIso ?? next.updatedAtIso : null
    // Ticked here, Jo did it; open again, nobody has.
    if (patch.completed && !todo.completedAtIso) next.completedBy = { kind: 'user' }
    if (!patch.completed) delete next.completedBy
    if (patch.completed) delete next.queued
    // Cleared, it no longer waits for review; opened again, its line starts afresh.
    delete next.readyAtIso
    if (!patch.completed && todo.completedAtIso) delete next.headline
  }
  if (patch.steps !== undefined) next.steps = mergeSteps(todo.steps, patch.steps.map((step) => typeof step === 'string' ? { text: step } : step), next.updatedAtIso)
  if (patch.updates !== undefined) next.updates = patch.updates.map((update) => ({ ...update, atIso: update.atIso ?? next.updatedAtIso }))
  if (patch.resources !== undefined) next.resources = patch.resources
  if (patch.dismissed) {
    // A chat's idea dismissed: done, by Jo.
    next.completedAtIso = todo.completedAtIso ?? next.updatedAtIso
    next.completedBy = todo.completedBy ?? { kind: 'user' }
    next.dismissed = true
    delete next.readyAtIso
  }
  if (patch.completed === false) delete next.dismissed
  if (patch.snoozedUntilIso !== undefined) {
    if (patch.snoozedUntilIso) next.snoozedUntilIso = patch.snoozedUntilIso
    else delete next.snoozedUntilIso
  }
  // Done, started or queued, it no longer waits on Jo, so it is put off no more.
  if (next.completedAtIso || next.queued || (patch.threadId && patch.threadId !== todo.threadId)) delete next.snoozedUntilIso
  return next
}

async function patchTodo(id: string, patch: TodoPatch): Promise<void> {
  const previous = todos.value.find((item) => item.id === id)
  if (!previous || id.startsWith(LOCAL_ID_PREFIX)) return
  await change(
    (list) => list.map((item) => item.id === id ? patched(item, patch) : item),
    (list) => list.map((item) => item.id === id ? previous : item),
    () => updateTodo(id, patch),
    (result) => settle(result, id),
  )
}

/**
 * Ticks one item of a checklist, or unticks it: at once on the page, then on the server, which
 * tells every other open page; put back if the server refuses, with its reason thrown.
 */
async function tickStep(id: string, index: number, done: boolean): Promise<void> {
  const previous = todos.value.find((item) => item.id === id)
  const step = previous?.steps[index]
  if (!previous || !step || id.startsWith(LOCAL_ID_PREFIX)) return
  await change(
    (list) => list.map((item) => item.id === id ? { ...item, steps: tickedSteps(item.steps, index, done), updatedAtIso: new Date().toISOString() } : item),
    (list) => list.map((item) => item.id === id ? previous : item),
    () => tickTodoStep(id, index, { done, text: step.text }),
    (result) => settle(result, id),
  )
}

/**
 * Jo's comment on a task (TodoComment): it shows at once, and is put back if the server refuses
 * it, with its reason thrown. Comments change nothing else about the task.
 */
async function addComment(id: string, words: string): Promise<void> {
  const previous = todos.value.find((item) => item.id === id)
  const comment = words.trim()
  if (!previous || !comment || id.startsWith(LOCAL_ID_PREFIX)) return
  await change(
    (list) => list.map((item) => item.id === id ? { ...item, comments: [...item.comments ?? [], { text: comment, atIso: new Date().toISOString() }] } : item),
    (list) => list.map((item) => item.id === id ? previous : item),
    () => addTodoComment(id, comment),
    (result) => settle(result, id),
  )
}

/** Deletes one of Jo's comments, by its place and its words, so another is never deleted in its place. */
async function deleteComment(id: string, index: number): Promise<void> {
  const previous = todos.value.find((item) => item.id === id)
  const comment = previous?.comments?.[index]
  if (!previous || !comment || id.startsWith(LOCAL_ID_PREFIX)) return
  await change(
    (list) => list.map((item) => item.id === id ? { ...item, comments: (item.comments ?? []).filter((_entry, at) => at !== index) } : item),
    (list) => list.map((item) => item.id === id ? previous : item),
    () => deleteTodoComment(id, index, comment.text),
    (result) => settle(result, id),
  )
}

/**
 * Starts a task now in a new Claude chat: one Jo has, or a new one in his words. Answers the task
 * as started; the list follows from the server's answer, so nothing shows that didn't start.
 */
async function startTask(input: TodoStart): Promise<TodoItem | null> {
  const id = 'todoId' in input ? input.todoId : ''
  if (id && (id.startsWith(LOCAL_ID_PREFIX) || startingIds.value.includes(id))) return null
  if (id) startingIds.value = [...startingIds.value, id]
  pendingChanges += 1
  try {
    const result = await requestStart(input)
    const list = readTodos(result.todos)
    if (list && pendingChanges === 1) todos.value = list
    else if (result.todo) settle({ todo: readTodo(result.todo) ?? undefined, todos: list ?? todos.value }, result.todo.id)
    return readTodo(result.todo)
  } finally {
    pendingChanges -= 1
    if (id) startingIds.value = startingIds.value.filter((entry) => entry !== id)
  }
}

/**
 * Moves a started task to a new chat on `model`, handed its conversation; resolves the task as it
 * is now. Throws a TaskModelError with the server's words when it can't.
 */
async function moveTask(id: string, model: string): Promise<TodoItem | null> {
  pendingChanges += 1
  try {
    const result = await requestMove(id, model)
    settle({ todo: readTodo(result.todo) ?? undefined, todos: readTodos(result.todos) ?? todos.value }, id)
    return readTodo(result.todo)
  } finally {
    pendingChanges -= 1
  }
}

async function removeTodo(id: string): Promise<void> {
  const index = todos.value.findIndex((item) => item.id === id)
  const previous = todos.value[index]
  if (!previous || id.startsWith(LOCAL_ID_PREFIX)) return
  await change(
    (list) => list.filter((item) => item.id !== id),
    (list) => list.some((item) => item.id === id) ? list : [...list.slice(0, index), previous, ...list.slice(index)],
    () => deleteTodo(id),
    (list) => { if (pendingChanges === 1) todos.value = list },
  )
}

export function useTodos() {
  start()
  return {
    /** Newest first, as the server keeps them; the inbox sorts its own groups. */
    todos: computed(() => todos.value),
    loaded: computed(() => loaded.value),
    /** To-dos that arrived from a chat or another device in the last moments. */
    arrivedIds: computed(() => arrivedIds.value),
    refresh: refreshTodos,
    addTodo,
    startTask,
    moveTask,
    updateTodo: patchTodo,
    tickStep,
    addComment,
    deleteComment,
    removeTodo,
    /** A task asked to start whose chat hasn't started yet. */
    isStarting: (id: string) => startingIds.value.includes(id),
    /** A to-do still being saved, which cannot be changed yet. */
    isSaving: (id: string) => id.startsWith(LOCAL_ID_PREFIX),
  }
}
