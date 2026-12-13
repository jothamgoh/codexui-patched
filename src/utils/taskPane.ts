import type { TodoItem } from '../api/chatTasks'
import { isSuggestedTodo, nextChecklistItem, stepsAreChecklist } from './inboxTasks'

/**
 * What a task's page offers beside its wide button, as the phone's task page (TaskPage.vue) and the
 * desktop pane beside the Tasks list (TaskDeskPane.vue) both say it. Kept free of Vue so the tests
 * load it.
 */

/** A chat's idea nobody started: "Add to my list" makes it Jo's own to-do, with no chat started. */
export function ideaToKeep(todo: Pick<TodoItem, 'suggestedByThreadId' | 'threadId' | 'completedAtIso'> & Partial<Pick<TodoItem, 'userDoes' | 'queued'>>): boolean {
  return isSuggestedTodo(todo) && !todo.threadId && !todo.completedAtIso && !todo.queued
}

/** Jo's open checklist with every item ticked: "Mark done" closes it, as ticking the last item never does. */
export function checklistReady(todo: Pick<TodoItem, 'completedAtIso' | 'steps' | 'threadId' | 'suggestedByThreadId'> & Partial<Pick<TodoItem, 'userDoes' | 'queued'>>): boolean {
  return !todo.completedAtIso && todo.steps.length > 0 && stepsAreChecklist(todo) && !nextChecklistItem(todo.steps)
}
