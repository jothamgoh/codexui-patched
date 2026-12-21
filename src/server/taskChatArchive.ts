import { isClaudeThreadId, isOpenCodeThreadId } from '../utils/chatProvider'
import type { TodoStore, TodoStoreChange } from './todoStore'

type TaskChatArchiveOptions = {
  todos: Pick<TodoStore, 'subscribe'>
  /** Stops the chat's reply, if one runs (`turn/interrupt`); a chat at rest is left as it is. */
  interrupt?: (threadId: string) => Promise<unknown>
  /** Sends a chat to Archive (`thread/archive`), where it stays findable. */
  archive: (threadId: string) => Promise<unknown>
  /** A chat that must stay where it is, such as a channel's: it is never archived. */
  keeps?: (threadId: string) => Promise<boolean>
}

/**
 * A task's conversation lives in its task, so deleting the task sends its own chat to Archive, with
 * the chats it ran in before it moved to another model: nothing disappears unseen, and Archive
 * finds them. A reply still running is stopped first, since a deleted task is one the user no
 * longer wants worked on. Whoever deletes the task, Jo on its page or a chat with todo_update
 * delete. A chat that worked on it here (runHere) is Jo's own and stays, as does a chat another
 * task still runs in. Answers the unsubscribe.
 */
export function archiveChatsOfDeletedTasks(options: TaskChatArchiveOptions): () => void {
  return options.todos.subscribe(({ before, after, todos }: TodoStoreChange) => {
    if (after || !before) return
    const own = before.threadId && !before.runHere ? [before.threadId] : []
    const chats = [...own, ...(before.earlierChats ?? []).map((chat) => chat.threadId)]
    for (const threadId of chats) {
      if (todos.some((todo) => todo.threadId === threadId && !todo.runHere)) continue
      void (async () => {
        if (await options.keeps?.(threadId)) return
        await options.interrupt?.(threadId)
        await options.archive(threadId)
      })().catch((error: unknown) => {
        console.warn(`[todos] Could not archive chat ${threadId} of the deleted task "${before.text}":`, error instanceof Error ? error.message : error)
      })
    }
  })
}

/**
 * Stops a task chat's reply on whichever agent runs it. Claude and OpenCode stop what runs in a chat
 * and leave one at rest as it is; Codex stops a reply by its id, so each running one is named, and a
 * Codex chat at rest is left alone.
 */
export async function interruptChat(
  threadId: string,
  rpc: (method: string, params: unknown) => Promise<unknown>,
  runningTurns: (threadId: string) => string[],
): Promise<void> {
  if (isClaudeThreadId(threadId) || isOpenCodeThreadId(threadId)) {
    await rpc('turn/interrupt', { threadId })
    return
  }
  for (const turnId of runningTurns(threadId)) await rpc('turn/interrupt', { threadId, turnId })
}
