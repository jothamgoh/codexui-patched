import { TODO_TOOL_NAME, todoPageHref, type TodoItem, type TodoPatch } from '../api/chatTasks'
import { DEFAULT_AUTOMATION_TIME_ZONE } from '../types/automations'
import { todoMarkdownLink } from '../utils/taskLinks'
import type { TaskProgress } from './taskFollower'
import { parseNewTodo, parseResources, parseTodoPatch, parseUpdates, type TodoChange, type TodoStore } from './todoStore'

export const TODO_ACTIONS = ['add', 'list', 'complete', 'reopen', 'update', 'delete'] as const

const LINK_DESCRIPTION = 'An http(s) URL, an absolute file path, or a chat id.'

export const TODO_DYNAMIC_TOOL_SPEC = {
  name: TODO_TOOL_NAME,
  description:
    "Add, list, complete, reopen, update or delete the user's to-dos, shown in CodexUI's inbox. Each opens as a task page the user can start as a chat, so add is also how you propose new work: add a suggested task instead of starting the work or posting an inbox card. A suggested task has text as an action (\"Book the Nagano rental car\"); a note saying why it matters now, then what you will do once the user starts it (\"…Once you start, I'll compare winter cars and pickup points, and leave the booking to you.\"); 2 to 5 steps; updates for the facts and decisions behind it, each with its source and a date (\"Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)\" from \"Finance Tracker\"); and resources for the chats, files and links it came from. Then name the task in your reply with the markdown link the result gives, followed by a short paragraph: what you found, what you suggest, and \"Once you start this task, I'll … and report back.\" You follow the tasks you suggest: once the user starts one, this chat gets a [Task] note each time the task's chat finishes a reply, with the start of that reply, and when someone else marks the task done or deletes it. Notes can share a message with [Inbox] answers. On a note, check the outcome, then do one thing: add a decision or update to the task with update, post a review card with inbox_post when the user should sign off, or end your turn with a one-line remark. Don't repeat the outcome to the user at length: the task's chat already alerted them. list shows each task's state; follow: false stops the notes.",
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: [...TODO_ACTIONS] },
      todoId: {
        type: 'string',
        description: 'The to-do to complete, reopen, update or delete, as add or list returned it. update can leave it out to change the to-do this chat was started from.',
      },
      text: { type: 'string', description: 'What to do, as one short action.' },
      note: {
        type: 'string',
        description: 'A plain to-do: one short line of context, for example "A check you set for Monday 14 Dec." A suggested task: why it matters now, then what you will do once the user starts it, in two to four sentences. An empty string clears it.',
      },
      dueAtIso: {
        type: 'string',
        description: 'When it is due: an ISO 8601 date-time with an offset, in Singapore time, for example 2026-12-14T09:00:00+08:00. An empty string clears it.',
      },
      cwd: { type: 'string', description: "The folder its chat should start in. add uses this chat's folder when it is left out." },
      steps: {
        type: 'array',
        items: { type: 'string' },
        description: "Suggested steps: 2 to 5 short actions you would take once the user starts it (\"Compare winter cars with snow tyres for 23 to 30 Jan\"). update replaces the list.",
      },
      updates: {
        type: 'array',
        description: 'Decisions and updates: facts behind the task, oldest first. update adds these to its list.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: {
            text: { type: 'string', description: 'The fact or decision, with where and when in brackets: "Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)".' },
            source: { type: 'string', description: 'Where it came from, as the user knows it: "Finance Tracker", "Mac Mini session".' },
            link: { type: 'string', description: LINK_DESCRIPTION },
          },
        },
      },
      resources: {
        type: 'array',
        description: 'The chats, files and links the task came from or needs. The chat that adds the task is linked on its own. update adds these to its list.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['link'],
          properties: {
            link: { type: 'string', description: LINK_DESCRIPTION },
            label: { type: 'string', description: "Its name, such as the chat's title or the document's." },
            detail: { type: 'string', description: 'A short second line, such as "Claude Code, 11 Dec".' },
          },
        },
      },
      follow: {
        type: 'boolean',
        description: 'Whether this chat follows the task it suggested: true unless set. A followed task sends this chat a [Task] note when its chat finishes a reply and when it is marked done or deleted. false stops the notes, as for a plain reminder.',
      },
    },
  },
} satisfies Record<string, unknown>

export const TODO_TOOL_INSTRUCTIONS =
  "You can manage the user's to-dos with todo_update. Add one when the user asks you to remember something or to do it later, when work is left that only the user can do, such as signing in on a device, or to propose new work you could do once the user says go, as a suggested task. Proposals are suggested tasks, not inbox cards: inbox_post is for decisions, reviews and FYIs whose answer comes back to this chat. Don't add to-dos for your own working steps. Interpret dates in Singapore time (Asia/Singapore, GMT+8). When the date was ambiguous, pick one and tell the user which date you chose."

const LIST_LIMIT = 50

type TodoToolOptions = {
  store: TodoStore
  /** Tells open pages the list changed. */
  publish: (todos: TodoItem[]) => void
  /** The folder of the chat calling the tool. */
  readThreadCwd: (threadId: string) => Promise<string | null>
  /** How each to-do is going, for list; without it list tells only done, started or not. */
  readProgress?: (todos: TodoItem[]) => Promise<Map<string, TaskProgress>>
}

export type TodoTool = ReturnType<typeof createTodoTool>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

const DUE_DATE = new Intl.DateTimeFormat('en-GB', { timeZone: DEFAULT_AUTOMATION_TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short' })
const DUE_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: DEFAULT_AUTOMATION_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** "Mon 14 Dec", or "Mon 14 Dec, 09:00" when it isn't due at midnight, in Singapore time. */
function dueLabel(dueAtIso: string): string {
  const due = new Date(dueAtIso)
  const time = DUE_TIME.format(due)
  return time === '00:00' ? DUE_DATE.format(due) : `${DUE_DATE.format(due)}, ${time}`
}

function dueSuffix(todo: TodoItem): string {
  return todo.dueAtIso ? ` (due ${dueLabel(todo.dueAtIso)})` : ''
}

/** What list says without the follower: done, started, or not yet. */
function plainProgress(todo: TodoItem): TaskProgress {
  if (todo.completedAtIso) return { state: 'done', atIso: todo.completedAtIso, outcome: '' }
  if (todo.threadId) return { state: 'started', atIso: null, outcome: '' }
  return { state: todo.suggestedByThreadId ? 'suggested' : 'not started', atIso: null, outcome: '' }
}

/** The to-dos list shows: open ones first. */
function listedTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos.filter((todo) => !todo.completedAtIso), ...todos.filter((todo) => todo.completedAtIso)].slice(0, LIST_LIMIT)
}

/** Each listed to-do with how it is going, for the chat `threadId`. */
function describeTodos(todos: TodoItem[], progress: Map<string, TaskProgress>, threadId: string): string {
  if (todos.length === 0) return 'The user has no to-dos.'
  const done = todos.filter((todo) => todo.completedAtIso).length
  return JSON.stringify({
    open: todos.length - done,
    done,
    todos: listedTodos(todos).map((todo) => {
      const { state, atIso, outcome } = progress.get(todo.id) ?? plainProgress(todo)
      return {
        id: todo.id,
        text: todo.text,
        note: todo.note,
        state,
        ...(atIso ? { when: `${DUE_DATE.format(new Date(atIso))}, ${DUE_TIME.format(new Date(atIso))}` } : {}),
        ...(outcome ? { outcome } : {}),
        chatId: todo.threadId,
        link: todoPageHref(todo.id),
        youFollow: Boolean(threadId) && todo.follow && todo.suggestedByThreadId === threadId,
        due: todo.dueAtIso ? dueLabel(todo.dueAtIso) : null,
        cwd: todo.cwd,
        steps: todo.steps.length,
        updates: todo.updates.length,
      }
    }),
  })
}

/** The todo_update tool, for Codex chats as a dynamic tool and for Claude chats through claudeTodoTool.ts. */
export function createTodoTool(options: TodoToolOptions) {
  const { store, publish, readThreadCwd, readProgress } = options

  const settle = (change: TodoChange | null, todoId: string): TodoItem => {
    if (!change) throw new Error(`No to-do has the id ${todoId}.`)
    publish(change.todos)
    return change.todo
  }

  /** Carries out one call from the chat `threadId` and answers with what to tell the model. */
  const run = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'list') {
      const todos = await store.list()
      return describeTodos(todos, await readProgress?.(listedTodos(todos)) ?? new Map(), threadId)
    }
    if (action === 'add') {
      const input = parseNewTodo(args)
      const cwd = input.cwd ?? (threadId ? await readThreadCwd(threadId).catch(() => null) : null)
      const { todo, todos } = await store.create({ ...input, cwd, suggestedByThreadId: threadId || null }, threadId || null)
      publish(todos)
      return `Added to the user's to-dos: "${todo.text}"${dueSuffix(todo)}. To-do id: ${todo.id}. `
        + `Its task page is ${todoPageHref(todo.id)}; link it in your reply as ${todoMarkdownLink(todo.text, todo.id)}`
    }
    if (action !== 'complete' && action !== 'reopen' && action !== 'update' && action !== 'delete') {
      throw new Error(`Unsupported to-do action: ${action || '(missing)'}. Use one of ${TODO_ACTIONS.join(', ')}.`)
    }
    const todoId = typeof args.todoId === 'string' && args.todoId.trim()
      ? args.todoId.trim()
      : action === 'update' ? await startedFrom(threadId) : ''
    if (!todoId) throw new Error(`todoId is required to ${action} a to-do${action === 'update' ? ' that this chat was not started from' : ''}.`)
    if (action === 'delete') return `Deleted: "${settle(await store.delete(todoId, threadId || null), todoId).text}".`
    if (action !== 'update') {
      const todo = settle(await store.update(todoId, { completed: action === 'complete' }, threadId || null), todoId)
      return `${action === 'complete' ? 'Marked done' : 'Reopened'}: "${todo.text}".`
    }
    const patch = parseTodoPatch({ text: args.text, note: args.note, dueAtIso: args.dueAtIso, cwd: args.cwd, steps: args.steps, follow: args.follow })
    const updates = args.updates === undefined ? [] : parseUpdates(args.updates)
    const resources = args.resources === undefined ? [] : parseResources(args.resources)
    if (Object.keys(patch).length === 0 && updates.length === 0 && resources.length === 0) {
      throw new Error('Give text, note, dueAtIso, cwd, steps, updates, resources or follow to update.')
    }
    // Updates and resources add to the lists; the store works them out from the to-do as it is then.
    const withAdditions = (current: TodoItem): TodoPatch => ({
      ...patch,
      ...(updates.length > 0 ? { updates: [...current.updates, ...updates] } : {}),
      ...(resources.length > 0 ? { resources: [...current.resources, ...resources.filter((resource) => !current.resources.some((known) => known.link.kind === resource.link.kind && known.link.target === resource.link.target))] } : {}),
    })
    const todo = settle(await store.update(todoId, withAdditions, threadId || null), todoId)
    return `Updated: "${todo.text}"${dueSuffix(todo)}.`
  }

  /** The open to-do this chat was started as, for an update that names none. */
  const startedFrom = async (threadId: string): Promise<string> => {
    if (!threadId) return ''
    const todos = await store.list()
    return (todos.find((todo) => todo.threadId === threadId && !todo.completedAtIso) ?? todos.find((todo) => todo.threadId === threadId))?.id ?? ''
  }

  /** The item/tool/call handler: { threadId, arguments } in, a dynamic tool result out. */
  const handleDynamicToolCall = async (params: unknown) => {
    const record = asRecord(params)
    const text = await run(typeof record?.threadId === 'string' ? record.threadId : '', asRecord(record?.arguments) ?? {})
    return { contentItems: [{ type: 'inputText' as const, text }], success: true }
  }

  return { run, handleDynamicToolCall }
}
