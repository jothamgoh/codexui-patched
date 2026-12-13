import { Forward, Pencil } from '@lucide/vue'
import type { MoreAction } from '../chrome/MoreSheet.vue'

/**
 * A task's ⋯ rows, the same on every task page (TaskMenu.vue): Rename, then Move to another channel
 * while there is another channel to move it to. The page's own rows follow (`extra`): a started
 * task's conversation adds its details, its chat on its own and Delete. Kept free of the component
 * so the tests read it.
 */
export function taskMenuRows(input: { channelCount: number; extra?: readonly MoreAction[] }): MoreAction[] {
  return [
    { id: 'rename', label: 'Rename', icon: Pencil, renames: true },
    ...(input.channelCount > 1 ? [{ id: 'move', label: 'Move to another channel', icon: Forward, opens: true }] : []),
    ...(input.extra ?? []),
  ]
}
