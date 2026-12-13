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

/** Where an update or a resource points: a web page, a file on the host, or a CodexUI chat (by id). */
export type TodoLink = { kind: 'url' | 'file' | 'chat'; target: string }

/** A fact or decision behind a task, as Duet lists them: "Stay booked for 23 to 30 Jan (mail, 2 Dec)". */
export type TodoUpdate = {
  text: string
  /** Where it came from: "Finance Tracker", "Mac Mini session". */
  source: string | null
  /** When it was noted. */
  atIso: string
  link: TodoLink | null
}

/** An update as a client or chat sends it: the server stamps the time when `atIso` is missing. */
export type TodoUpdateDraft = Omit<TodoUpdate, 'atIso'> & { atIso: string | null }

/** A chat, file or page the task came from or needs. */
export type TodoResource = {
  /** Its name; without one the page shows the chat's title, the file's name or the site. */
  label: string | null
  /** A short second line, such as "Claude Code, 11 Dec". */
  detail: string | null
  link: TodoLink
}

/**
 * Something a task's work made that its chats' file edits don't show, as a chat lists it with
 * todo_update made: a render, a screenshot, a PDF a command wrote, a page put online. The task's
 * "Made" list (GET /codex-api/made) shows it beside the files its chats wrote.
 */
export type TodoMade = {
  /** Its name; without one the list shows the file's name or the site. */
  label: string | null
  /** A short second line, such as "PDF, 3 pages". */
  detail: string | null
  /** A file on the host or a page online, never a chat. */
  link: TodoLink
  /** When it was listed. */
  atIso: string
  /** The chat that listed it, which a change to it is asked of. */
  byThreadId: string | null
}

/** A made item as a chat sends it: the server stamps the time when `atIso` is missing. */
export type TodoMadeDraft = Omit<TodoMade, 'atIso'> & { atIso: string | null }

/** Where one step of a task stands: still to do, being done now, done, or skipped. */
export const TODO_STEP_STATUSES = ['todo', 'doing', 'done', 'skipped'] as const
export type TodoStepStatus = (typeof TODO_STEP_STATUSES)[number]

/**
 * One step of a task, as Duet lists them: what Claude does, written to Jo ("Compare winter cars for
 * 23 to 30 Jan"), where it stands, and once done what came of it ("The JR Fit is cheapest, S$419").
 * Steps saved before they had a status read as still to do.
 */
export type TodoStep = { text: string; status: TodoStepStatus; result?: string }

/**
 * A step as a chat or a page sends it: its words alone, as steps were before they had a status, or
 * with a status and a result. Left out, the status and result stay as the step with those words has
 * them; an empty result clears it.
 */
export type TodoStepInput = string | { text: string; status?: TodoStepStatus; result?: string | null }

/**
 * Who ticked a to-do off: the user (on a page, or by approving a review its chat posted), or a
 * chat with todo_update, such as the task's own chat once its work is done.
 */
export type TodoCompletedBy = { kind: 'user' } | { kind: 'chat'; threadId: string }

/**
 * A task the chat that queued it starts itself later, rather than one waiting for Jo to start it,
 * and why it waits: "after the current builders finish".
 */
export type TodoQueue = { byThreadId: string; reason: string | null }

/**
 * The one line the user reads about a task now, on its row, its page and its alerts: what its
 * chat is doing, what it needs from them, or what is ready ("Your unsubscribe reply to Citibank
 * is ready to send"). The chat working on it writes it as the task's state changes; a reply that
 * wrote none leaves its first plain sentence. A new reply in that chat starts it afresh.
 */
export type TodoHeadline = { text: string; atIso: string }

/**
 * Something to do, captured before it becomes a chat. Jo adds plain ones himself; a chat that
 * suggests a task (as Duet does) also gives its brief: steps, the decisions and updates behind
 * it, and the chats, files and links it came from.
 */
export type TodoItem = {
  id: string
  text: string
  /**
   * Context, shown on the task's page as written: for a suggested task, why it matters now, what
   * the chat will do once Jo starts it and what stays his, written to him ("your …").
   */
  note: string | null
  /**
   * Guidance for the task's chat only, from the chat that wrote the task: files to write, how to
   * finish. It joins the brief the task's chat starts with, after Jo's part; no page shows it.
   */
  instructions?: string
  createdAtIso: string
  updatedAtIso: string
  /** Set when the to-do was ticked off. */
  completedAtIso: string | null
  /** Who ticked it off; only on a done to-do, and missing on those done before it was kept. */
  completedBy?: TodoCompletedBy
  /** The chat this to-do was started as, if any. */
  threadId: string | null
  /** Queued by a chat that starts it itself; gone once it starts (in a chat or here) or is done. */
  queued?: TodoQueue
  /**
   * Worked on here: its chat (threadId) is a chat that took the task on itself, with its own
   * tools, instead of a chat of its own. It is Working until that chat finishes it, whatever else
   * that chat does meanwhile, and nobody gets [Task] notes about it.
   */
  runHere?: true
  /** The folder its chat should start in, if one was picked. */
  cwd: string | null
  /** When it's due (ISO date-time), if a date was given. */
  dueAtIso: string | null
  /** The chat that suggested it; null when Jo added it himself. */
  suggestedByThreadId: string | null
  /**
   * Jo's own to-do, though a chat wrote it down: something only he can do (pay a bill, sign in on
   * his phone) or a reminder he asked for. It has a tick box, not a chat's idea's lightbulb.
   */
  userDoes?: true
  /** Its line for the user now (TodoHeadline); left out until a chat writes one. */
  headline?: TodoHeadline
  /**
   * When the chat working on it finished with something for Jo to look at (a report, a draft, an
   * answer, a list): it waits as Ready for review until he clears it. Only on an open task; it goes
   * when the task is done, reopened, or given a new chat.
   */
  readyAtIso?: string
  /**
   * The channel the task belongs to: set when a channel's chat suggests it or when it is added in a
   * channel's Tasks view. Missing or null means Everything only.
   */
  channelId?: string | null
  /**
   * Whether the chat that suggested it follows it: hears, as [Task] notes, when the task's chat
   * finishes a reply and when the task is done. True unless that chat or Jo turned it off; always
   * false for Jo's own to-dos.
   */
  follow: boolean
  /**
   * Its steps: before it starts, "Suggested steps"; then what its chat is doing and did, each
   * ticked as its chat goes (TodoStep).
   */
  steps: TodoStep[]
  /** "Decisions and updates", oldest first. */
  updates: TodoUpdate[]
  resources: TodoResource[]
  /**
   * What chats listed as made for it, oldest first; left out when none. Only chats set it, with
   * todo_update: pages read it through the Made list, which checks every file it names.
   */
  made?: TodoMade[]
}

export type TodoPatch = {
  text?: string
  note?: string | null
  completed?: boolean
  threadId?: string | null
  cwd?: string | null
  dueAtIso?: string | null
  /** Only a suggested to-do can be followed. */
  follow?: boolean
  /** Each list replaces the to-do's own; steps keep the status of a step with the same words. */
  steps?: TodoStepInput[]
  updates?: TodoUpdateDraft[]
  resources?: TodoResource[]
}

/** A to-do waiting for Jo to look over what its chat finished (readyAtIso). */
export function isReadyForReview(todo: Pick<TodoItem, 'readyAtIso' | 'completedAtIso'>): boolean {
  return Boolean(todo.readyAtIso) && !todo.completedAtIso
}

/**
 * Whether the chat that suggested a to-do hears how it goes: it is followed, not done, and its own
 * chat, if started, is another chat, since a chat is never told about itself. A task worked on
 * here has no chat of its own to hear about.
 */
export function isFollowedTodo(todo: Pick<TodoItem, 'follow' | 'suggestedByThreadId' | 'threadId' | 'completedAtIso' | 'runHere'>): boolean {
  return todo.follow && Boolean(todo.suggestedByThreadId) && todo.suggestedByThreadId !== todo.threadId && !todo.completedAtIso && !todo.runHere
}

/** The page link that opens a to-do's task page from anywhere: a reply, a push, a Telegram message. */
export function todoPageHref(todoId: string): string {
  return `#/?todo=${encodeURIComponent(todoId)}`
}

/** The tool Codex and Claude chats get for Jo's to-dos, and for tasks that repeat. */
export const TODO_TOOL_NAME = 'todo_update'

export const THREAD_DONE_UPDATED_METHOD = 'codexui/threadDone/updated'
export const TODOS_UPDATED_METHOD = 'codexui/todos/updated'

/** The most chats one `PATCH /codex-api/thread-done { threadIds }` may mark. */
export const MAX_THREAD_DONE_BATCH = 200

async function readData<T>(response: Response, action: string): Promise<T> {
  if (!response.ok) throw new Error(`Couldn’t ${action} (error ${String(response.status)})`)
  const payload = (await response.json()) as { data?: T }
  if (!payload.data) throw new Error(`Couldn’t ${action}: the server sent nothing back`)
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
  return (await readData<{ todos: TodoItem[] }>(await fetch('/codex-api/todos'), 'load your tasks')).todos
}

/**
 * POST /codex-api/todos { text, note?, cwd?, dueAtIso?, channelId?, steps?, updates?, resources? } →
 * { data: { todo, todos } }. A to-do added in a channel's Tasks view carries the channel's id.
 */
export async function createTodo(input: { text: string; note?: string | null; cwd?: string | null; dueAtIso?: string | null; channelId?: string | null }): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readData(await fetch('/codex-api/todos', jsonRequest('POST', input)), 'add the task')
}

/** A task to start now: one the user has, or a new one in their words, in a channel's Tasks. */
export type TodoStart = { todoId: string } | { text: string; note?: string | null; dueAtIso?: string | null; channelId?: string | null }

/**
 * POST /codex-api/todos/start TodoStart → { data: { todo, todos, threadId } }: starts the task now in
 * a new Claude chat with its brief, as todo_update start does. Throws with the server's own words,
 * such as "Claude isn't signed in on this computer.", when it can't.
 */
export async function startTodo(input: TodoStart): Promise<{ todo: TodoItem; todos: TodoItem[]; threadId: string }> {
  const response = await fetch('/codex-api/todos/start', jsonRequest('POST', input))
  const payload = (await response.json().catch(() => null)) as { data?: { todo: TodoItem; todos: TodoItem[]; threadId: string }; error?: string } | null
  if (!response.ok || !payload?.data) throw new Error(payload?.error || `Couldn’t start the task (error ${String(response.status)})`)
  return payload.data
}

/** PATCH /codex-api/todos/:id TodoPatch → { data: { todo, todos } } */
export async function updateTodo(id: string, patch: TodoPatch): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readData(await fetch(`/codex-api/todos/${encodeURIComponent(id)}`, jsonRequest('PATCH', patch)), 'update the task')
}

/** DELETE /codex-api/todos/:id → { data: { todos } } */
export async function deleteTodo(id: string): Promise<TodoItem[]> {
  return (await readData<{ todos: TodoItem[] }>(await fetch(`/codex-api/todos/${encodeURIComponent(id)}`, jsonRequest('DELETE')), 'delete the task')).todos
}
