import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useTodos } from '../../../composables/useTodos'
import type { InboxItem } from '../../../types/inbox'
import { createDeferredSender, UNDO_NOTE_MS, type DeferredSend } from '../../../utils/inboxCards'

/**
 * The note at the foot of Tasks after a change made on a row, with Undo for a few seconds: a
 * decision answered ("Chose “Postgres”"), an idea dismissed ("Dismissed “…”") or a task deleted
 * ("Deleted “…”"). It offers one change at a time, so a new change finishes the one before.
 *
 * A deleted task leaves the list at once, but the server hears of it only once Undo can't take it
 * back: when the note's time is up, when another change takes the note, or when the screen goes
 * away. Until then its chat runs on; Undo brings the row back, and nothing was sent.
 */
export function useTasksUndo(failed: (cause: unknown, fallback: string) => void) {
  const { updateTodo, removeTodo } = useTodos()
  const inboxCards = useInboxCards()
  /** An idea just dismissed, which Undo brings back. */
  const dismissed = shallowRef<{ todoId: string; title: string } | null>(null)
  /** A task deleted from its row, keyed by its id, with its title: not sent yet. */
  const deleting = shallowRef<DeferredSend<string> | null>(null)
  const deletes = createDeferredSender<string>({
    delayMs: UNDO_NOTE_MS,
    onChange: (pending) => { deleting.value = pending },
    send: ({ key, value: title }) => {
      void removeTodo(key).catch((cause: unknown) => failed(cause, `Couldn’t delete “${title}”`))
    },
  })

  /** What the note offers. An answer waiting comes first: one can be chosen on a task's page too. */
  const offer = computed(() => {
    const waiting = inboxCards.waitingAnswer.value
    if (waiting) return { id: `card:${waiting.id.toString()}`, message: waiting.message }
    const pending = deleting.value
    if (pending) return { id: `deleted:${pending.id.toString()}`, message: `Deleted “${pending.value}”` }
    return dismissed.value ? { id: `dismissed:${dismissed.value.todoId}`, message: `Dismissed “${dismissed.value.title}”` } : null
  })

  /** Ends what the note offers: an answer or a delete waiting is sent, and a dismissed idea stays so. */
  function finish(): void {
    inboxCards.sendWaitingAnswer()
    deletes.flush()
    dismissed.value = null
  }

  // An answer chosen on a task's page takes the note too.
  watch(() => inboxCards.waitingAnswer.value?.id, (id) => {
    if (id === undefined) return
    deletes.flush()
    dismissed.value = null
  })

  // Leaving Tasks, or the page going away, sends a delete still waiting rather than lose it.
  const sendNow = (): void => deletes.flush()
  const sendWhenHidden = (): void => {
    if (document.visibilityState === 'hidden') sendNow()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', sendNow)
    document.addEventListener('visibilitychange', sendWhenHidden)
  }
  onBeforeUnmount(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', sendNow)
      document.removeEventListener('visibilitychange', sendWhenHidden)
    }
    sendNow()
  })

  function undo(): void {
    const waiting = inboxCards.waitingAnswer.value
    if (waiting) {
      inboxCards.undoWaitingAnswer(waiting.id)
      return
    }
    const pending = deleting.value
    if (pending) {
      deletes.undo(pending.id)
      return
    }
    const gone = dismissed.value
    dismissed.value = null
    if (gone) void updateTodo(gone.todoId, { completed: false }).catch((cause: unknown) => failed(cause, 'Couldn’t bring the idea back'))
  }

  return {
    offer,
    /** The task deleted from its row whose Undo hasn't gone yet, which the list leaves out. */
    deletingId: computed(() => deleting.value?.key ?? null),
    /** Delete on a row: the task leaves the list at once, and is deleted once Undo can't bring it back. */
    deleteLater(todoId: string, title: string): void {
      finish()
      deletes.schedule(todoId, title)
    },
    /** Dismiss on an idea: done, as Dismissed, under Resolved, with a few seconds to undo; never deleted. */
    async dismiss(todoId: string, title: string): Promise<void> {
      finish()
      try {
        await updateTodo(todoId, { dismissed: true })
        dismissed.value = { todoId, title }
      } catch (cause) {
        failed(cause, 'Couldn’t dismiss the idea')
      }
    },
    /** A decision's option chosen on its row: sent after a few seconds, unless undone. */
    choose(card: Pick<InboxItem, 'id' | 'title'>, option: string): void {
      finish()
      inboxCards.chooseLater(card, option)
    },
    undo,
    /** The note's time is up. */
    expire: finish,
  }
}
