import { computed, ref } from 'vue'
import {
  createTodo,
  deleteTodo,
  listTodos,
  TODOS_UPDATED_METHOD,
  updateTodo,
  type TodoItem,
  type TodoPatch,
} from '../api/chatTasks'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import { arrivedTodoIds } from '../utils/inboxTasks'

/**
 * Jo's to-dos, one copy for the page: the server's list kept live by `codexui/todos/updated`
 * (chats add to-dos too), with his own changes shown at once and undone if the server
 * refuses them. Chats and other devices can add to-dos while the inbox is open; those are
 * the arrivals, which the inbox shows gently.
 */

export type NewTodo = { text: string; note?: string | null; cwd?: string | null; dueAtIso?: string | null }

/** How long a to-do that arrived on its own is marked as new. */
const ARRIVAL_MS = 2600
const LOCAL_ID_PREFIX = 'local-'

const todos = ref<TodoItem[]>([])
const loaded = ref(false)
const arrivedIds = ref<string[]>([])
let pendingChanges = 0
let started = false
let localCount = 0

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function readTodo(value: unknown): TodoItem | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.text !== 'string') return null
  const createdAtIso = text(raw.createdAtIso) ?? ''
  return {
    id: raw.id,
    text: raw.text,
    note: text(raw.note),
    createdAtIso,
    updatedAtIso: text(raw.updatedAtIso) ?? createdAtIso,
    completedAtIso: text(raw.completedAtIso),
    threadId: text(raw.threadId),
    cwd: text(raw.cwd),
    dueAtIso: text(raw.dueAtIso),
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
  }
  let saved: TodoItem | null = null
  await change(
    (list) => [draft, ...list],
    (list) => list.filter((item) => item.id !== localId),
    () => createTodo({ text: todoText, note: draft.note, cwd: draft.cwd, dueAtIso: draft.dueAtIso }),
    (result) => {
      saved = readTodo(result.todo)
      settle(result, localId)
    },
  )
  return saved
}

function patched(todo: TodoItem, patch: TodoPatch): TodoItem {
  const next = { ...todo, updatedAtIso: new Date().toISOString() }
  if (patch.text !== undefined) next.text = patch.text
  if (patch.note !== undefined) next.note = patch.note
  if (patch.threadId !== undefined) next.threadId = patch.threadId
  if (patch.cwd !== undefined) next.cwd = patch.cwd
  if (patch.dueAtIso !== undefined) next.dueAtIso = patch.dueAtIso
  if (patch.completed !== undefined) next.completedAtIso = patch.completed ? todo.completedAtIso ?? next.updatedAtIso : null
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
    updateTodo: patchTodo,
    removeTodo,
    /** A to-do still being saved, which cannot be changed yet. */
    isSaving: (id: string) => id.startsWith(LOCAL_ID_PREFIX),
  }
}
