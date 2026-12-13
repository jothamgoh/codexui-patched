import type { UiInboxPostCall, UiPlanStep, UiPlanStepStatus, UiPlanUpdate, UiTodoToolCall } from '../../types/codex'
import { TODO_TOOL_NAME } from '../chatTasks'
import { INBOX_TOOL_NAME } from '../inbox'

/**
 * The structured side of the tool calls the chat shows specially: Claude's
 * plan tools (TodoWrite, TaskCreate, TaskUpdate), which the Claude backend
 * files as "Update plan" MCP calls, and the tools CodexUI gives chats (a Codex
 * dynamic tool, a Claude MCP tool on the `codexui` server): `todo_update` for
 * Jo's to-dos and `inbox_post` for cards in his inbox.
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Tool arguments arrive as an object, or as JSON text from some runtimes. */
function readArguments(item: Record<string, unknown>): Record<string, unknown> {
  const value = item.arguments
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value)) ?? {}
    } catch {
      return {}
    }
  }
  return asRecord(value) ?? {}
}

/** The words a finished tool call answered with: MCP result content, dynamic tool content items, or an error. */
function readResultText(item: Record<string, unknown>): string {
  const blocks = [
    ...(Array.isArray(asRecord(item.result)?.content) ? asRecord(item.result)!.content as unknown[] : []),
    ...(Array.isArray(item.contentItems) ? item.contentItems : []),
  ]
  const text = blocks.map((block) => readText(asRecord(block)?.text)).filter(Boolean).join('\n')
  if (text) return text
  return readText(asRecord(item.error)?.message) || readText(item.error)
}

function readStatus(item: Record<string, unknown>): 'inProgress' | 'completed' | 'failed' {
  const status = readText(item.status)
  if (status === 'inProgress' || status === 'in_progress') return 'inProgress'
  if (status === 'failed' || item.success === false || asRecord(item.error)) return 'failed'
  return 'completed'
}

function planStatus(value: unknown): UiPlanStepStatus | null {
  if (value === 'completed') return 'completed'
  if (value === 'in_progress' || value === 'inProgress') return 'inProgress'
  if (value === 'pending') return 'pending'
  return null
}

function planStep(record: Record<string, unknown> | null, textKey: string): UiPlanStep | null {
  const text = readText(record?.[textKey])
  if (!record || !text) return null
  const activeText = readText(record.activeForm)
  return { text, ...(activeText ? { activeText } : {}), status: planStatus(record.status) ?? 'pending' }
}

const PLAN_TOOL_LABEL = 'Update plan'

/** A Claude plan tool call: TodoWrite replaces the whole list, TaskCreate adds a task, TaskUpdate changes one. */
export function readPlanUpdate(item: Record<string, unknown>): UiPlanUpdate | undefined {
  if (readText(item.tool) !== PLAN_TOOL_LABEL) return undefined
  const args = readArguments(item)
  if (Array.isArray(args.todos)) {
    const steps = args.todos.map((todo) => planStep(asRecord(todo), 'content')).filter((step): step is UiPlanStep => step !== null)
    return { kind: 'replace', steps }
  }
  if (typeof args.taskId === 'string' || typeof args.taskId === 'number') {
    const status = args.status === 'deleted' ? 'deleted' : planStatus(args.status)
    const text = readText(args.subject)
    const activeText = readText(args.activeForm)
    return {
      kind: 'update',
      taskId: String(args.taskId),
      ...(status ? { status } : {}),
      ...(text ? { text } : {}),
      ...(activeText ? { activeText } : {}),
    }
  }
  const step = planStep(args, 'subject')
  if (!step) return undefined
  // Claude Code answers "Task #3 created successfully: …".
  const taskId = readResultText(item).match(/#(\d+)/u)?.[1] ?? ''
  return { kind: 'create', taskId, step }
}

function isCodexuiTool(item: Record<string, unknown>, name: string): boolean {
  if (readText(item.tool) !== name) return false
  // Claude's copy is an MCP tool served by CodexUI itself; Codex's is a dynamic tool.
  return item.type === 'dynamicToolCall' || item.type === 'dynamic_tool_call' || readText(item.server) === 'codexui'
}

function isTodoTool(item: Record<string, unknown>): boolean {
  return isCodexuiTool(item, TODO_TOOL_NAME)
}

/** The first number a list result gives, as in "You have 3 to-dos", or the length of a JSON `todos` list. */
function readTodoCount(resultText: string): number | null {
  try {
    const parsed = asRecord(JSON.parse(resultText))
    const todos = parsed?.todos ?? asRecord(parsed?.data)?.todos
    if (Array.isArray(todos)) return todos.filter((todo) => !asRecord(todo)?.completedAtIso).length
  } catch {
    // Prose, not JSON.
  }
  const match = resultText.match(/\b(\d+)\b/u)
  return match ? Number(match[1]) : null
}

/** The to-do a result names, when it is JSON with a `todo`. */
function readResultTodo(resultText: string): Record<string, unknown> | null {
  try {
    const parsed = asRecord(JSON.parse(resultText))
    return asRecord(parsed?.todo) ?? asRecord(asRecord(parsed?.data)?.todo)
  } catch {
    return null
  }
}

/** The to-do an add answered with: its page link (`#/?todo=<id>`), or "To-do id: <id>" from older servers. */
function readAddedTodoId(resultText: string): string {
  const linked = /#\/\?todo=([\w.:-]+)/u.exec(resultText)?.[1]
  return linked ?? /\bTo-do id: ([\w.:-]+)/u.exec(resultText)?.[1] ?? ''
}

/** An add that found the task open already: `"…" is open already (to-do id …), so nothing was added`. */
const NOTHING_ADDED = /" is open already \(to-do id [\w.:-]+\), so nothing was added/u

/**
 * A call of the to-do tool, or undefined for any other item. An add also says whom it was for (the
 * user's own to-do, or a chat's idea), whether a chat queued it, how many steps it gave (a
 * checklist's items), and whether it added nothing, the task being open already.
 */
export function readTodoToolCall(item: Record<string, unknown>): UiTodoToolCall | undefined {
  if (!isTodoTool(item)) return undefined
  const args = readArguments(item)
  const resultText = readResultText(item)
  const todo = readResultTodo(resultText)
  const action = readText(args.action).toLowerCase() || 'list'
  const status = readStatus(item)
  const stepCount = Array.isArray(args.steps) ? args.steps.length : 0
  return {
    action,
    text: readText(args.text) || readText(todo?.text),
    note: readText(args.note) || readText(todo?.note),
    dueAtIso: readText(args.dueAtIso) || readText(todo?.dueAtIso) || null,
    todoId: readText(args.todoId) || readText(todo?.id) || ((action === 'add' || action === 'start') && status === 'completed' ? readAddedTodoId(resultText) : ''),
    status,
    count: action === 'list' ? readTodoCount(resultText) : null,
    resultText,
    ...(action === 'add' ? {
      userDoes: args.userDoes === true || resultText.includes("as the user's own to-do"),
      queued: args.queue === true || resultText.startsWith('Queued "'),
      duplicate: status === 'completed' && NOTHING_ADDED.test(resultText),
    } : {}),
    ...(stepCount > 0 ? { stepCount } : {}),
  }
}

/**
 * A call of the inbox tool, or undefined for any other item. A post's answer names its card, as in
 * "Posted … as ibx_3f9a…"; a close names the card in its arguments (closeItemId).
 */
export function readInboxPostCall(item: Record<string, unknown>): UiInboxPostCall | undefined {
  if (!isCodexuiTool(item, INBOX_TOOL_NAME)) return undefined
  const args = readArguments(item)
  const resultText = readResultText(item)
  const status = readStatus(item)
  const closes = readText(args.closeItemId)
  if (closes) return { action: 'close', cardId: status === 'failed' ? '' : closes, kind: '', title: '', status, resultText }
  return {
    action: 'post',
    cardId: status === 'completed' ? /\b(ibx_[a-z0-9]+)\b/u.exec(resultText)?.[1] ?? '' : '',
    kind: readText(args.kind).toLowerCase(),
    title: readText(args.title),
    status,
    resultText,
  }
}
