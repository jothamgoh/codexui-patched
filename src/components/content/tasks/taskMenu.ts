import { CalendarDays, Forward, NotebookPen, Pencil, Repeat } from '@lucide/vue'
import type { MoreAction } from '../chrome/MoreSheet.vue'

/**
 * A task's ⋯ rows, the same on every task page (TaskMenu.vue), as Duet keeps due dates and
 * reminders in its ⋯ rather than on the page:
 * - Rename, and the note ("Add a note", or "Edit note" once it has one), which makes it a field on
 *   the page;
 * - its due date ("Add a due date", or the date it has, to change or remove), until it is done;
 * - its repeat ("Repeat", or how it repeats, to change or stop);
 * - Move to another channel, while there is another channel to move it to.
 * The page's own rows follow (`extra`): a started task's conversation adds its details, its chat on
 * its own and Delete. `due` and `repeat` are the task's lines ("Due Thu 17 Dec", taskDueLine;
 * "Repeats daily at 8:45 AM", taskRepeatWords), '' when it has none. Kept free of the component so
 * the tests read it.
 */
export function taskMenuRows(input: {
  channelCount: number
  hasNote: boolean
  done: boolean
  due: string
  repeat: string
  extra?: readonly MoreAction[]
}): MoreAction[] {
  const rows: MoreAction[] = [
    { id: 'rename', label: 'Rename', icon: Pencil, renames: true },
    { id: 'note', label: input.hasNote ? 'Edit note' : 'Add a note', icon: NotebookPen, focuses: true },
  ]
  if (!input.done) rows.push(input.due ? { id: 'due', label: input.due, note: 'Change or remove it', icon: CalendarDays, opens: true } : { id: 'due', label: 'Add a due date', icon: CalendarDays, opens: true })
  rows.push(input.repeat ? { id: 'repeat', label: input.repeat, note: 'Change or stop it', icon: Repeat, opens: true } : { id: 'repeat', label: 'Repeat', note: 'Run it again on a schedule', icon: Repeat, opens: true })
  if (input.channelCount > 1) rows.push({ id: 'move', label: 'Move to another channel', icon: Forward, opens: true })
  return [...rows, ...(input.extra ?? [])]
}
