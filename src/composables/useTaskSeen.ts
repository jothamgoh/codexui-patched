import { computed, ref } from 'vue'
import type { TodoItem } from '../api/chatTasks'
import { taskNewsKeys } from '../utils/tasksView'

/**
 * Which tasks' news Jo has opened on this device, as cards' opened marks are kept (useInboxCards):
 * a task's result waiting for review and its return from Not yet, each by the key of that event
 * (tasksView.ts seenKey), so a new result or a new return shows its dot again. Opening a task
 * clears its dot and keeps its state.
 */

const SEEN_KEY = 'codexui.tasks.seen.v1'
/** Keys remembered; the oldest are forgotten first. */
const MAX_SEEN = 400

const seen = ref<string[]>(readSeen())
/** Whether this device had a seen list before this load: a device new to it starts with today's news seen (primeSeen). */
let known = typeof window !== 'undefined' && hasSavedSeen()
let primed = false

function hasSavedSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) !== null
  } catch {
    return false
  }
}

function readSeen(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const value = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? '[]') as unknown
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
  } catch {
    return []
  }
}

function save(keys: string[]): void {
  seen.value = keys.slice(-MAX_SEEN)
  known = true
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen.value))
  } catch {
    // Private browsing: the dots come back after a reload, nothing worse.
  }
}

function markSeen(keys: readonly string[]): void {
  const have = new Set(seen.value)
  const fresh = keys.filter((key) => key && !have.has(key))
  if (fresh.length > 0) save([...seen.value, ...fresh])
}

/**
 * The first time this device loads the tasks since it has kept this list, every result already
 * waiting and every task already back counts as seen, so the upgrade lights no old dots. Once.
 */
function primeSeen(todos: readonly TodoItem[], now: number): void {
  if (primed) return
  primed = true
  if (known) return
  save([...seen.value, ...todos.flatMap((todo) => taskNewsKeys(todo, now))])
}

export function useTaskSeen() {
  return {
    seenKeys: computed(() => new Set(seen.value)),
    markSeen,
    /** Opening a task clears its dots: its result and its return from Not yet. */
    markTaskSeen: (todo: Pick<TodoItem, 'id' | 'readyAtIso' | 'snoozedUntilIso' | 'completedAtIso'>, now: number) => markSeen(taskNewsKeys(todo, now)),
    primeSeen,
  }
}
