import { ref } from 'vue'
import type { TodoItem, TodoPatch } from '../../../api/chatTasks'

/**
 * An edit to one task, named by id: a brief saves as it closes, by when the page may show
 * another task, so the edit must not go to whichever task shows then.
 */
export type TaskEdit = { todoId: string; patch: TodoPatch }

/**
 * A task's note on its page, as Duet shows it: plain text to read, which the ⋯'s note row turns
 * into a field (with its dictation mic) until Done. What is typed saves as the field loses focus,
 * on Done, and as the page goes; an emptied note is cleared. The title is renamed in the ⋯'s sheet.
 * Kept free of the component so the tests drive it.
 */
export function createBriefEditor(options: {
  todo: () => Pick<TodoItem, 'id' | 'note'>
  save: (edit: TaskEdit) => void
}) {
  const editing = ref(false)
  const note = ref('')

  function load(): void {
    note.value = options.todo().note ?? ''
  }

  /** Saves the note when it changed; nothing when it didn't. */
  function save(): void {
    if (!editing.value) return
    const todo = options.todo()
    const next = note.value.trim()
    if (next !== (todo.note ?? '').trim()) options.save({ todoId: todo.id, patch: { note: next || null } })
  }

  return {
    editing,
    note,
    /** Turns the note into a field, filled with the note as it is. */
    edit(): void {
      load()
      editing.value = true
    },
    save,
    /** Done: saves, and the brief reads again. */
    finish(): void {
      save()
      editing.value = false
    },
    /** Another task, or the page opening again: the brief reads, and nothing is kept. */
    reset(): void {
      editing.value = false
      load()
    },
    /** A chat or another device changed the note: taken, unless Jo is typing in it. */
    take(typing: boolean): void {
      if (editing.value && typing) return
      load()
    },
  }
}
