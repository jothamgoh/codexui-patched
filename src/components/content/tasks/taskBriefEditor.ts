import { computed, ref } from 'vue'
import type { TodoItem, TodoPatch } from '../../../api/chatTasks'

/**
 * An edit to one task, named by id: a brief saves as it closes, by when the page may show
 * another task, so the edit must not go to whichever task shows then.
 */
export type TaskEdit = { todoId: string; patch: TodoPatch }

/**
 * A task's title and note on its page, as Duet shows them: plain text to read, with an Edit action
 * that turns them into fields (each with its dictation mic) until Done. What is typed saves as a
 * field loses focus, on Done, and as the page goes; a blank title goes back to what it was. Kept
 * free of the component so the tests drive it.
 */
export function createBriefEditor(options: {
  todo: () => TodoItem
  /** The page shows the title as well as the note. */
  showTitle: () => boolean
  save: (edit: TaskEdit) => void
}) {
  const editing = ref(false)
  const title = ref('')
  const note = ref('')

  function load(): void {
    const todo = options.todo()
    title.value = todo.text
    note.value = todo.note ?? ''
  }

  /** Saves what changed; nothing when nothing did. */
  function save(): void {
    if (!editing.value) return
    const todo = options.todo()
    const patch: TodoPatch = {}
    const nextTitle = title.value.trim()
    if (options.showTitle() && nextTitle && nextTitle !== todo.text) patch.text = nextTitle
    if (!nextTitle) title.value = todo.text
    const nextNote = note.value.trim()
    if (nextNote !== (todo.note ?? '').trim()) patch.note = nextNote || null
    if (Object.keys(patch).length > 0) options.save({ todoId: todo.id, patch })
  }

  return {
    editing,
    title,
    note,
    /** The title as it reads now, so Start can wait for one while it is being typed. */
    typedTitle: computed(() => (editing.value ? title.value : options.todo().text)),
    /** Turns the title and note into fields, filled with the task as it is. */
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
    /** A chat or another device changed a field: taken, unless Jo is typing in it. */
    take(field: 'title' | 'note', typing: boolean): void {
      if (editing.value && typing) return
      const todo = options.todo()
      if (field === 'title') title.value = todo.text
      else note.value = todo.note ?? ''
    },
  }
}
