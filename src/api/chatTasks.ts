/**
 * Client for the two pieces of task state CodexUI keeps on the server, so the phone and the
 * desktop agree: which chats Jo has marked done, and the to-dos he captured before they became chats.
 *
 * Every mutation answers with the full new state, and the server also broadcasts it as an
 * in-page notification (see the *_UPDATED_METHOD constants) so other open tabs and devices follow.
 */

/** A done chat leaves "Ready for review". New activity after `doneAt` makes it live again. */
export type ThreadDoneState = {
  /** ISO time each chat was marked done, by thread id. */
  doneAtByThreadId: Record<string, string>
}

/** Something to do, captured before it becomes a chat. */
export type TodoItem = {
  id: string
  text: string
  /** One line of context, often written by the chat that added it ("A check you set for Monday…"). */
  note: string | null
  createdAtIso: string
  updatedAtIso: string
  /** Set when the to-do was ticked off. */
  completedAtIso: string | null
  /** The chat this to-do was started as, if any. */
  threadId: string | null
  /** The folder its chat should start in, if one was picked. */
  cwd: string | null
  /** When it's due (ISO date-time), if a date was given. */
  dueAtIso: string | null
}

export type TodoPatch = {
  text?: string
  note?: string | null
  completed?: boolean
  threadId?: string | null
  cwd?: string | null
  dueAtIso?: string | null
}

/** The tool Codex and Claude chats get for Jo's to-dos, like automation_update for scheduled tasks. */
export const TODO_TOOL_NAME = 'todo_update'

export const THREAD_DONE_UPDATED_METHOD = 'codexui/threadDone/updated'
export const TODOS_UPDATED_METHOD = 'codexui/todos/updated'

/** The most chats one `PATCH /codex-api/thread-done { threadIds }` may mark. */
export const MAX_THREAD_DONE_BATCH = 200

async function readData<T>(response: Response, action: string): Promise<T> {
  if (!response.ok) throw new Error(`Failed to ${action} (${String(response.status)})`)
  const payload = (await response.json()) as { data?: T }
  if (!payload.data) throw new Error(`Failed to ${action}: empty response`)
  return payload.data
}

function jsonRequest(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }
}

/** GET /codex-api/thread-done → { data: ThreadDoneState } */
export async function getThreadDoneState(): Promise<ThreadDoneState> {
  return readData<ThreadDoneState>(await fetch('/codex-api/thread-done'), 'load done chats')
}

/** PATCH /codex-api/thread-done { threadId, done } → { data: ThreadDoneState } */
export async function setThreadDone(threadId: string, done: boolean): Promise<ThreadDoneState> {
  const response = await fetch('/codex-api/thread-done', jsonRequest('PATCH', { threadId, done }))
  return readData<ThreadDoneState>(response, 'mark the chat done')
}

/**
 * PATCH /codex-api/thread-done { threadIds, done } → { data: ThreadDoneState }: up to
 * MAX_THREAD_DONE_BATCH chats in one write and one broadcast.
 */
export async function setThreadsDone(threadIds: string[], done: boolean): Promise<ThreadDoneState> {
  const response = await fetch('/codex-api/thread-done', jsonRequest('PATCH', { threadIds, done }))
  return readData<ThreadDoneState>(response, done ? 'mark the chats done' : 'bring the chats back')
}

/** GET /codex-api/todos → { data: { todos } }, newest first. */
export async function listTodos(): Promise<TodoItem[]> {
  return (await readData<{ todos: TodoItem[] }>(await fetch('/codex-api/todos'), 'load to-dos')).todos
}

/** POST /codex-api/todos { text, note?, cwd?, dueAtIso? } → { data: { todo, todos } } */
export async function createTodo(input: { text: string; note?: string | null; cwd?: string | null; dueAtIso?: string | null }): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readData(await fetch('/codex-api/todos', jsonRequest('POST', input)), 'add the to-do')
}

/** PATCH /codex-api/todos/:id TodoPatch → { data: { todo, todos } } */
export async function updateTodo(id: string, patch: TodoPatch): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readData(await fetch(`/codex-api/todos/${encodeURIComponent(id)}`, jsonRequest('PATCH', patch)), 'update the to-do')
}

/** DELETE /codex-api/todos/:id → { data: { todos } } */
export async function deleteTodo(id: string): Promise<TodoItem[]> {
  return (await readData<{ todos: TodoItem[] }>(await fetch(`/codex-api/todos/${encodeURIComponent(id)}`, jsonRequest('DELETE')), 'delete the to-do')).todos
}
