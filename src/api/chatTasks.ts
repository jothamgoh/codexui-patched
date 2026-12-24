/**
 * Client for the tasks CodexUI keeps on the server, so the phone and the desktop agree: the
 * to-dos Jo captured, the ideas chats suggest, and the tasks chats work on.
 *
 * Every mutation answers with the full new state, and the server also broadcasts it as an
 * in-page notification (TODOS_UPDATED_METHOD) so other open tabs and devices follow.
 */
import type { ReasoningEffort } from '../types/codex'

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
 * On Jo's own to-do the steps are his checklist instead (stepsAreChecklist), each item ticked by
 * him and due by its date, if it has one. Steps saved before they had a status read as still to
 * do; those saved before they had dates have none.
 *
 * `doneAtIso` is when a done step landed: the store stamps it as the step turns done and keeps it
 * while it stays done (mergeSteps); nobody sends it. Steps done before it was kept have none.
 */
export type TodoStep = { text: string; status: TodoStepStatus; result?: string; dueAtIso?: string; doneAtIso?: string }

/**
 * A step as a chat or a page sends it: its words alone, as steps were before they had a status, or
 * with a status, a result and a date. Left out, each stays as the step with those words has it; an
 * empty result or a null date clears it.
 */
export type TodoStepInput = string | { text: string; status?: TodoStepStatus; result?: string | null; dueAtIso?: string | null }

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
 * What Jo wrote on a task's page before it started (or between a repeat's runs), in his words as
 * typed or dictated: it shows under "Decisions and updates" as "You", and travels in the brief when
 * the task starts, where it outranks the note and steps. Only Jo writes one, never a chat.
 */
export type TodoComment = { text: string; atIso: string }

/**
 * A chat a task ran in before it moved to another model, and when it moved on: it stays readable
 * from the task as its earlier chat, and mail for it goes to the task's chat now.
 */
export type TodoEarlierChat = { threadId: string; movedAtIso: string }

/** A task keeps at most this many comments: the next is refused, and none is ever dropped. */
export const MAX_TODO_COMMENTS = 50
/** A comment is refused past this length rather than cut, which could drop what Jo meant. */
export const MAX_TODO_COMMENT_LENGTH = 2000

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
   * tools, instead of a chat of its own. Until that chat finishes it, it takes that chat's live
   * state (Working, Needs input, Paused, Failed or Idle; taskStates.ts), and nobody gets [Task]
   * notes about it.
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
   * finishes a reply that changed it and when another chat ends it. True unless that chat or Jo
   * turned it off; always false for Jo's own to-dos.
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
  /**
   * Not yet: Jo put it off until this time, and it waits in Later till then, coming back by itself
   * as it was. Left out when it isn't put off; it goes once the task is done or starts, or a reply
   * starts in its chat. A time that has passed stays, so the row can say it's back until he opens it.
   */
  snoozedUntilIso?: string
  /** A chat's idea Jo dismissed (✕): it is done, found under Resolved, and not suggested again for a while. */
  dismissed?: true
  /** Jo's comments (TodoComment), oldest first; left out when none. */
  comments?: TodoComment[]
  /** The chats it ran in before it moved to another model, oldest first; left out until it moves. */
  earlierChats?: TodoEarlierChat[]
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
  /** Moves it to another channel, which must exist; null moves it to Everything. Who follows it stays. */
  channelId?: string | null
  /**
   * true makes a chat's idea Jo's own to-do, as "Add to my list" on its page does: a tick box in place
   * of the lightbulb, and nobody starts a chat for it.
   */
  userDoes?: true
  /** Each list replaces the to-do's own; steps keep the status of a step with the same words. */
  steps?: TodoStepInput[]
  updates?: TodoUpdateDraft[]
  resources?: TodoResource[]
  /** Not yet: put it off until this time (an ISO date-time with an offset); null brings it back now. */
  snoozedUntilIso?: string | null
  /** true dismisses a chat's idea: done, as Dismissed. Opening it again (completed: false) undoes it. */
  dismissed?: true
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

export const TODOS_UPDATED_METHOD = 'codexui/todos/updated'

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

/** GET /codex-api/todos → { data: { todos } }, newest first. */
export async function listTodos(): Promise<TodoItem[]> {
  return (await readData<{ todos: TodoItem[] }>(await fetch('/codex-api/todos'), 'load your tasks')).todos
}

/**
 * POST /codex-api/todos { text, note?, cwd?, dueAtIso?, channelId?, userDoes?, steps?, updates?,
 * resources? } → { data: { todo, todos } }. A to-do added in a channel's Tasks view carries the
 * channel's id; with userDoes and steps, each { text, dueAtIso? }, it is Jo's own checklist.
 */
export async function createTodo(input: { text: string; note?: string | null; cwd?: string | null; dueAtIso?: string | null; channelId?: string | null; userDoes?: boolean; steps?: TodoStepInput[] }): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readData(await fetch('/codex-api/todos', jsonRequest('POST', input)), 'add the task')
}

/** Answers a change that a route may refuse with its own words, such as "This list changed while it was showing…". */
async function readChange(response: Response, fallback: string): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  const payload = (await response.json().catch(() => null)) as { data?: { todo: TodoItem; todos: TodoItem[] }; error?: string } | null
  if (!response.ok || !payload?.data) throw new Error(payload?.error || `${fallback} (error ${String(response.status)})`)
  return payload.data
}

/**
 * PATCH /codex-api/todos/:id/steps/:index { done, text } → { data: { todo, todos } }: ticks one item
 * of a checklist, or unticks it, and every open page follows. `text` is the item's words as the
 * page shows them, so an item the list moved meanwhile is never ticked in its place.
 */
export async function tickTodoStep(id: string, index: number, input: { done: boolean; text: string }): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readChange(await fetch(`/codex-api/todos/${encodeURIComponent(id)}/steps/${index.toString()}`, jsonRequest('PATCH', input)), 'Couldn’t tick it off')
}

/** POST /codex-api/todos/:id/comments { text } → { data: { todo, todos } }: Jo's comment on a task, stamped now. */
export async function addTodoComment(id: string, text: string): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readChange(await fetch(`/codex-api/todos/${encodeURIComponent(id)}/comments`, jsonRequest('POST', { text })), 'Couldn’t save your comment')
}

/**
 * DELETE /codex-api/todos/:id/comments/:index { text } → { data: { todo, todos } }: deletes one of
 * Jo's comments. `text` is its words as the page shows them, so a list that changed meanwhile never
 * loses another one in its place.
 */
export async function deleteTodoComment(id: string, index: number, text: string): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readChange(await fetch(`/codex-api/todos/${encodeURIComponent(id)}/comments/${index.toString()}`, jsonRequest('DELETE', { text })), 'Couldn’t delete the comment')
}

/**
 * A task to start now: one the user has, or a new one in their words, in a channel's Tasks. The
 * Start sheet adds what Jo set there: the first message as he edited it, the folder, and a model
 * and an effort in place of the ones tasks start on.
 */
export type TodoStart = (
  | { todoId: string; message?: string; cwd?: string }
  | { text: string; note?: string | null; dueAtIso?: string | null; channelId?: string | null }
) & { model?: string; effort?: ReasoningEffort }

/**
 * Why a task couldn't start or move: the server's words, and when the model Jo picked can't run
 * now, that model and the first of his backups that can (null for none), for him to pick.
 */
export class TaskModelError extends Error {
  constructor(message: string, readonly unavailable: { model: string; backup: string | null } | null) {
    super(message)
  }
}

type StartAnswer = { data?: { todo: TodoItem; todos: TodoItem[]; threadId: string }; error?: string; unavailable?: { model?: unknown; backup?: unknown } }

/** A start's or a move's answer, or a TaskModelError with the server's words. */
async function readStartAnswer(response: Response, fallback: string): Promise<{ todo: TodoItem; todos: TodoItem[]; threadId: string }> {
  const payload = (await response.json().catch(() => null)) as StartAnswer | null
  if (response.ok && payload?.data) return payload.data
  const unavailable = payload?.unavailable && typeof payload.unavailable.model === 'string'
    ? { model: payload.unavailable.model, backup: typeof payload.unavailable.backup === 'string' ? payload.unavailable.backup : null }
    : null
  throw new TaskModelError(payload?.error || `${fallback} (error ${String(response.status)})`, unavailable)
}

/**
 * POST /codex-api/todos/start TodoStart → { data: { todo, todos, threadId } }: starts the task now in
 * a new chat with its brief, as todo_update start does. Throws a TaskModelError with the server's
 * own words, such as "Claude isn't signed in on this computer.", when it can't.
 */
export async function startTodo(input: TodoStart): Promise<{ todo: TodoItem; todos: TodoItem[]; threadId: string }> {
  return readStartAnswer(await fetch('/codex-api/todos/start', jsonRequest('POST', input)), 'Couldn’t start the task')
}

/**
 * POST /codex-api/todos/:id/move { model } → { data: { todo, todos, threadId } }: the started task
 * moves to a new chat on `model`, handed its conversation. Throws a TaskModelError with the server's
 * words, such as why the model can't run now, when it can't.
 */
export async function moveTodo(id: string, model: string): Promise<{ todo: TodoItem; todos: TodoItem[]; threadId: string }> {
  return readStartAnswer(await fetch(`/codex-api/todos/${encodeURIComponent(id)}/move`, jsonRequest('POST', { model })), 'Couldn’t move the task')
}

/** PATCH /codex-api/todos/:id TodoPatch → { data: { todo, todos } }; a refusal throws the server's words. */
export async function updateTodo(id: string, patch: TodoPatch): Promise<{ todo: TodoItem; todos: TodoItem[] }> {
  return readChange(await fetch(`/codex-api/todos/${encodeURIComponent(id)}`, jsonRequest('PATCH', patch)), 'Couldn’t update the task')
}

/** DELETE /codex-api/todos/:id → { data: { todos } } */
export async function deleteTodo(id: string): Promise<TodoItem[]> {
  return (await readData<{ todos: TodoItem[] }>(await fetch(`/codex-api/todos/${encodeURIComponent(id)}`, jsonRequest('DELETE')), 'delete the task')).todos
}
