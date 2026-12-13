/**
 * What an empty Tasks list says, in Duet's words: "No tasks yet · Tasks Claude takes on for you will
 * show up here", with Add a task. A channel with no tasks of its own, while other channels have some,
 * also offers them: "See all channels · 12 tasks" switches the list to All channels. Kept free of
 * Vue so the tests load it.
 */
export type TasksEmptyState = {
  title: string
  text: string
  /** "See all channels · 12 tasks", or null with no open tasks elsewhere or on All channels already. */
  seeAll: string | null
}

export function tasksEmptyState(input: {
  /** The list shows every channel's tasks (Everything's). */
  allChannels: boolean
  /** Open tasks across every channel. */
  openEverywhere: number
}): TasksEmptyState {
  const count = input.openEverywhere
  return {
    title: 'No tasks yet',
    text: 'Tasks Claude takes on for you will show up here.',
    seeAll: !input.allChannels && count > 0 ? `See all channels · ${count.toString()} ${count === 1 ? 'task' : 'tasks'}` : null,
  }
}
