import { CalendarDays, Clock, Cpu, Forward, NotebookPen, Pencil, Repeat, X } from '@lucide/vue'
import type { MoreAction } from '../chrome/MoreSheet.vue'

/**
 * A task's ⋯ rows, the same on every task page (TaskMenu.vue), as Duet keeps due dates and
 * reminders in its ⋯ rather than on the page:
 * - Not yet first, as Duet's ⋯ starts: while the task waits on Jo, it puts it off until a time
 *   (its option sheet); once put off, it says when it comes back ("Back Mon 21 Dec, 9:00 AM"), to
 *   change it or bring it back now. Working, paused, queued and repeating tasks wait on nobody, so
 *   they have none (`notYet` null);
 * - Rename, and the note ("Add a note", or "Edit note" once it has one), which makes it a field on
 *   the page;
 * - its due date ("Add a due date", or the date it has, to change or remove), until it is done;
 * - its repeat ("Repeat", or how it repeats, to change or stop);
 * - Move to another channel, while there is another channel to move it to;
 * - Move to another model, for a started task with a chat of its own that isn't done: a new chat
 *   on the model picked takes the conversation over (taskMoves.ts on the server);
 * - Dismiss, for a chat's idea nobody started: it goes to Resolved and isn't suggested again.
 * The page's own rows follow (`extra`): a started task's conversation adds its details and Delete.
 * `due` and `repeat` are the task's lines ("Due Thu 17 Dec", taskDueLine; "Repeats daily at 8:45
 * AM", taskRepeatWords), '' when it has none. Kept free of the component so the tests read it.
 */
export function taskMenuRows(input: {
  channelCount: number
  hasNote: boolean
  done: boolean
  due: string
  repeat: string
  /** Not yet: 'offer' while the task waits on Jo; `{ back }` once put off; null for neither. */
  notYet?: 'offer' | { back: string } | null
  /** A chat's idea nobody started, which Dismiss resolves. */
  idea?: boolean
  /** A started task with a chat of its own, not done: it can move to another model. */
  movable?: boolean
  extra?: readonly MoreAction[]
}): MoreAction[] {
  const notYet = input.notYet ?? null
  const rows: MoreAction[] = [
    ...(notYet === 'offer' ? [{ id: 'not-yet', label: 'Not yet', note: 'Put it off until a time', icon: Clock, opens: true }] : []),
    ...(notYet && notYet !== 'offer' ? [{ id: 'not-yet', label: notYet.back, note: 'Change it or bring it back now', icon: Clock, opens: true }] : []),
    { id: 'rename', label: 'Rename', icon: Pencil, renames: true },
    { id: 'note', label: input.hasNote ? 'Edit note' : 'Add a note', icon: NotebookPen, focuses: true },
  ]
  if (!input.done) rows.push(input.due ? { id: 'due', label: input.due, note: 'Change or remove it', icon: CalendarDays, opens: true } : { id: 'due', label: 'Add a due date', icon: CalendarDays, opens: true })
  rows.push(input.repeat ? { id: 'repeat', label: input.repeat, note: 'Change or stop it', icon: Repeat, opens: true } : { id: 'repeat', label: 'Repeat', note: 'Run it again on a schedule', icon: Repeat, opens: true })
  if (input.channelCount > 1) rows.push({ id: 'move', label: 'Move to another channel', icon: Forward, opens: true })
  if (input.movable) rows.push({ id: 'model', label: 'Move to another model', note: 'A new chat picks up where this one left off', icon: Cpu, opens: true })
  if (input.idea) rows.push({ id: 'dismiss', label: 'Dismiss', note: 'It goes to Resolved, and isn’t suggested again', icon: X })
  return [...rows, ...(input.extra ?? [])]
}
