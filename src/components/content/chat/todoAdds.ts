import type { TodoItem } from '../../../api/chatTasks'
import type { UiTodoToolCall } from '../../../types/codex'
import { isSuggestedTodo, stepsAreChecklist } from '../../../utils/inboxTasks'

/**
 * What one reply added to the user's list, as the conversation shows it after the reply: one
 * compact line, "Added 3 to-dos: …" or "Added a checklist: Get ready for Japan · 8 items", with
 * one Undo that takes back what that reply added, instead of a row per task. Kept free of Vue so
 * the tests load it.
 */

/** One task the reply added: its call, and its to-do as the list has it now; null once it's gone. */
export type AddedTask = { call: UiTodoToolCall; todo: TodoItem | null }

/** What an add made: the user's own to-do, their checklist, or a chat's idea. */
export type AddedKind = 'todo' | 'checklist' | 'idea'

/** A task on the line: its title, the to-do its link opens (null once it's gone), and its items. */
export type AddedTaskView = { key: string; title: string; todoId: string | null; items: number }

/**
 * One line of the block: the user's to-dos (their checklists last), or a chat's ideas, after a
 * lead that counts them: "Added 3 to-dos:", "Added a checklist:", "Suggested 2 ideas:"; "Removed …"
 * once none of them is on the list.
 */
export type AddedLine = { kind: 'todos' | 'ideas'; checklists: boolean; lead: string; tasks: AddedTaskView[] }

/** What a task is now, or what its call made when it's gone. */
export function addedKind({ call, todo }: AddedTask): AddedKind {
  if (todo) {
    if (isSuggestedTodo(todo)) return 'idea'
    return todo.steps.length > 0 && stepsAreChecklist(todo) ? 'checklist' : 'todo'
  }
  if (!call.userDoes) return 'idea'
  return (call.stepCount ?? 0) > 0 ? 'checklist' : 'todo'
}

function counted(count: number, one: string, many: string): string {
  return count === 1 ? one : `${count.toString()} ${many}`
}

/** A task on its line; before the list has loaded, its link goes by its call, and nothing reads as gone. */
function taskView(entry: AddedTask, index: number, loaded: boolean): AddedTaskView {
  return {
    key: `${index.toString()}:${entry.call.todoId}`,
    title: entry.todo?.text || entry.call.text || 'A task',
    todoId: entry.todo?.id ?? (loaded ? null : entry.call.todoId || null),
    items: addedKind(entry) === 'checklist' ? entry.todo?.steps.length ?? entry.call.stepCount ?? 0 : 0,
  }
}

/**
 * The block's lines: the user's to-dos first, then the ideas; a line with nothing is left out.
 * `loaded`: whether the list has loaded, before which no task reads as gone.
 */
export function addedLines(entries: readonly AddedTask[], loaded = true): AddedLine[] {
  const views = entries.map((entry, index) => ({ kind: addedKind(entry), entry, view: taskView(entry, index, loaded) }))
  const todos = [...views.filter((task) => task.kind === 'todo'), ...views.filter((task) => task.kind === 'checklist')]
  const ideas = views.filter((task) => task.kind === 'idea')
  const verb = (tasks: typeof views, added: string) => (!loaded || tasks.some((task) => task.entry.todo) ? added : 'Removed')
  const lines: AddedLine[] = []
  if (todos.length > 0) {
    const allChecklists = todos.every((task) => task.kind === 'checklist')
    const noun = allChecklists ? counted(todos.length, 'a checklist', 'checklists') : counted(todos.length, 'a to-do', 'to-dos')
    lines.push({ kind: 'todos', checklists: allChecklists, lead: `${verb(todos, 'Added')} ${noun}:`, tasks: todos.map((task) => task.view) })
  }
  if (ideas.length > 0) {
    lines.push({ kind: 'ideas', checklists: false, lead: `${verb(ideas, 'Suggested')} ${counted(ideas.length, 'an idea', 'ideas')}:`, tasks: ideas.map((task) => task.view) })
  }
  return lines
}

/**
 * Whether the adds show as one compact line rather than the task's own row: several tasks, or one
 * checklist, or one that's gone. A single plain to-do or idea keeps its row, with its Undo.
 */
export function addsCompact(entries: readonly AddedTask[], loaded: boolean): boolean {
  if (entries.length !== 1) return entries.length > 1
  const [only] = entries
  return addedKind(only!) === 'checklist' || (loaded && !only!.todo)
}

/**
 * Whether Undo can take the adds back: one at least is still on the list, and none has been touched
 * since: each still open, not started, and with no item ticked. Once the user is using what was
 * added, they remove it on Tasks.
 */
export function canUndoAdds(entries: readonly AddedTask[]): boolean {
  const present = entries.flatMap((entry) => (entry.todo ? [entry.todo] : []))
  return present.length > 0 && present.every((todo) => !todo.completedAtIso && !todo.threadId && todo.steps.every((step) => step.status === 'todo'))
}

/** What Undo says it takes back, for its label: "Remove the 3 to-dos and the idea this reply added". */
export function undoLabel(lines: readonly AddedLine[]): string {
  const parts = lines.map((line) => {
    const count = line.tasks.length
    if (line.kind === 'ideas') return count === 1 ? 'the idea' : `the ${count.toString()} ideas`
    if (line.checklists) return count === 1 ? 'the checklist' : `the ${count.toString()} checklists`
    return count === 1 ? 'the to-do' : `the ${count.toString()} to-dos`
  })
  return `Remove ${parts.join(' and ')} this reply added`
}
