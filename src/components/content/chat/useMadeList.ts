import { ref, watch, type Ref, type WatchSource } from 'vue'
import { fetchMade, type MadeScope } from '../../../api/madeFiles'
import type { MadeItem } from '../../../types/made'

function scopeKey(scope: MadeScope | null): string {
  if (!scope) return ''
  if ('todoId' in scope) return `todo:${scope.todoId}`
  if ('channelId' in scope) return `channel:${scope.channelId}`
  return `thread:${scope.threadId}`
}

/**
 * A task's or a channel's Made list, loaded when its scope is set and again whenever `refreshOn`
 * changes, such as when the task's chat finishes a reply. A later load always wins over an earlier
 * one still on its way; a failed refresh keeps the items it had.
 */
export function useMadeList(scope: Readonly<Ref<MadeScope | null>>, refreshOn?: WatchSource) {
  const items = ref<MadeItem[]>([])
  const loaded = ref(false)
  const error = ref('')
  let request = 0

  async function refresh(): Promise<void> {
    const current = scope.value
    const id = ++request
    if (!current) return
    try {
      const next = await fetchMade(current)
      if (id !== request) return
      items.value = next
      error.value = ''
    } catch (cause) {
      if (id === request) error.value = cause instanceof Error ? cause.message : 'Couldn’t load the files.'
    } finally {
      if (id === request) loaded.value = true
    }
  }

  watch(() => scopeKey(scope.value), () => {
    items.value = []
    loaded.value = false
    error.value = ''
    void refresh()
  }, { immediate: true })
  if (refreshOn) watch(refreshOn, () => void refresh())

  return { items, loaded, error, refresh }
}
