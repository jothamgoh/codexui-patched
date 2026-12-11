import { TODO_TOOL_NAME, type TodoItem } from '../api/chatTasks'
import { DEFAULT_AUTOMATION_TIME_ZONE } from '../types/automations'
import { parseNewTodo, parseTodoPatch, type TodoChange, type TodoStore } from './todoStore'

export const TODO_ACTIONS = ['add', 'list', 'complete', 'reopen', 'update', 'delete'] as const

export const TODO_DYNAMIC_TOOL_SPEC = {
  name: TODO_TOOL_NAME,
  description:
    "Add, list, complete, reopen, update or delete the user's to-dos: things for the user to do later, shown in CodexUI's inbox, where each can be started as a chat. Write the text as a short action and the note as one short line of context.",
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: [...TODO_ACTIONS] },
      todoId: { type: 'string', description: 'The to-do to complete, reopen, update or delete, as add or list returned it.' },
      text: { type: 'string', description: 'What to do, as one short line.' },
      note: {
        type: 'string',
        description: 'One short line of context, for example "A check you set for Monday 14 Dec, to confirm the nightly backups are running as expected." An empty string clears it.',
      },
      dueAtIso: {
        type: 'string',
        description: 'When it is due: an ISO 8601 date-time with an offset, in Singapore time, for example 2026-12-14T09:00:00+08:00. An empty string clears it.',
      },
      cwd: { type: 'string', description: "The folder its chat should start in. add uses this chat's folder when it is left out." },
    },
  },
} satisfies Record<string, unknown>

export const TODO_TOOL_INSTRUCTIONS =
  "You can manage the user's to-dos with todo_update. Add one when the user asks you to remember something or to do it later, or when work is left that only the user can do, such as signing in on a device. Don't add to-dos for your own working steps. Interpret dates in Singapore time (Asia/Singapore, GMT+8). When the date was ambiguous, pick one and tell the user which date you chose."

const LIST_LIMIT = 50

type TodoToolOptions = {
  store: TodoStore
  /** Tells open pages the list changed. */
  publish: (todos: TodoItem[]) => void
  /** The folder of the chat calling the tool. */
  readThreadCwd: (threadId: string) => Promise<string | null>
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

function describeTodos(todos: TodoItem[]): string {
  if (todos.length === 0) return 'The user has no to-dos.'
  const open = todos.filter((todo) => !todo.completedAtIso)
  const done = todos.filter((todo) => todo.completedAtIso)
  return JSON.stringify({
    open: open.length,
    done: done.length,
    todos: [...open, ...done].slice(0, LIST_LIMIT).map((todo) => ({
      id: todo.id,
      text: todo.text,
      note: todo.note,
      due: todo.dueAtIso ? dueLabel(todo.dueAtIso) : null,
      done: Boolean(todo.completedAtIso),
      cwd: todo.cwd,
    })),
  })
}

/** The todo_update tool, for Codex chats as a dynamic tool and for Claude chats through claudeTodoTool.ts. */
export function createTodoTool(options: TodoToolOptions) {
  const { store, publish, readThreadCwd } = options

  const settle = (change: TodoChange | null, todoId: string): TodoItem => {
    if (!change) throw new Error(`No to-do has the id ${todoId}.`)
    publish(change.todos)
    return change.todo
  }

  /** Carries out one call from the chat `threadId` and answers with what to tell the model. */
  const run = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'list') return describeTodos(await store.list())
    if (action === 'add') {
      const input = parseNewTodo(args)
      const cwd = input.cwd ?? (threadId ? await readThreadCwd(threadId).catch(() => null) : null)
      const { todo, todos } = await store.create({ ...input, cwd })
      publish(todos)
      return `Added to the user's to-dos: "${todo.text}"${dueSuffix(todo)}. To-do id: ${todo.id}`
    }
    if (action !== 'complete' && action !== 'reopen' && action !== 'update' && action !== 'delete') {
      throw new Error(`Unsupported to-do action: ${action || '(missing)'}. Use one of ${TODO_ACTIONS.join(', ')}.`)
    }
    const todoId = typeof args.todoId === 'string' ? args.todoId.trim() : ''
    if (!todoId) throw new Error(`todoId is required to ${action} a to-do.`)
    if (action === 'delete') return `Deleted: "${settle(await store.delete(todoId), todoId).text}".`
    if (action !== 'update') {
      const todo = settle(await store.update(todoId, { completed: action === 'complete' }), todoId)
      return `${action === 'complete' ? 'Marked done' : 'Reopened'}: "${todo.text}".`
    }
    const patch = parseTodoPatch({ text: args.text, note: args.note, dueAtIso: args.dueAtIso, cwd: args.cwd })
    if (Object.keys(patch).length === 0) throw new Error('Give text, note, dueAtIso or cwd to update.')
    const todo = settle(await store.update(todoId, patch), todoId)
    return `Updated: "${todo.text}"${dueSuffix(todo)}.`
  }

  /** The item/tool/call handler: { threadId, arguments } in, a dynamic tool result out. */
  const handleDynamicToolCall = async (params: unknown) => {
    const record = asRecord(params)
    const text = await run(typeof record?.threadId === 'string' ? record.threadId : '', asRecord(record?.arguments) ?? {})
    return { contentItems: [{ type: 'inputText' as const, text }], success: true }
  }

  return { run, handleDynamicToolCall }
}
