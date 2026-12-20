import { plainErrorText } from './plainErrors'

/**
 * Why a chat couldn't be deleted, read from the server's refusal (claudeBackend.ts deleteThread),
 * in WRITING.md's words, and what Jo can do about it where he tapped Delete. Kept free of Vue so
 * the tests load it.
 */
export type DeleteRefusal = {
  /** What happened, then what to do. */
  message: string
  /**
   * `stop`: the chat is replying here, so Stop and delete. `archive`: it's open in another Claude
   * app on this Mac, which would write it again, so Archive instead. null: nothing to offer.
   */
  remedy: 'stop' | 'archive' | null
}

export const DELETE_WHILE_WORKING = 'Couldn’t delete this chat while it’s working. Stop it, then delete it.'
export const DELETE_OPEN_ELSEWHERE = 'Couldn’t delete this chat: it’s open in another Claude app on this Mac, such as a terminal. Close it there, or archive it instead.'

/**
 * What Delete says while it waits for the second tap or click. A chat that holds part of a
 * channel's conversation warns first: deleting it takes those messages out of the channel's history.
 */
export function deleteConfirmWords(pointer: 'tap' | 'click', channelName?: string): string {
  const again = pointer === 'tap' ? 'Tap again' : 'Click again'
  if (channelName) return `This chat holds part of “${channelName}”. ${again} to delete it and its messages for good`
  return pointer === 'tap' ? 'Tap again to delete for good' : 'Click again to delete it for good'
}

export function deleteRefusal(cause: unknown): DeleteRefusal {
  const text = (cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '').trim()
  if (/still working/iu.test(text)) return { message: DELETE_WHILE_WORKING, remedy: 'stop' }
  if (/open in another Claude app/iu.test(text)) return { message: DELETE_OPEN_ELSEWHERE, remedy: 'archive' }
  const reason = plainErrorText(text)
  if (!reason) return { message: 'Couldn’t delete this chat. Try again in a moment.', remedy: null }
  return { message: /^couldn[’']t/iu.test(reason) ? reason : `Couldn’t delete this chat. ${reason}`, remedy: null }
}

/**
 * Stop and delete: stops the chat's reply, then deletes it once it has stopped. Claude can take a
 * few seconds to end a reply it was told to stop, so a delete refused as still working is tried
 * again, for up to `attempts` times `waitMs`. Null once the chat is gone, else why not.
 */
export async function stopThenDelete(input: {
  stop: () => Promise<void>
  remove: () => Promise<void>
  wait?: (ms: number) => Promise<void>
  attempts?: number
  waitMs?: number
}): Promise<DeleteRefusal | null> {
  const wait = input.wait ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) }))
  try {
    await input.stop()
  } catch (cause) {
    const reason = plainErrorText(cause instanceof Error ? cause.message : '')
    return { message: reason ? `Couldn’t stop this chat. ${reason}` : 'Couldn’t stop this chat. Try again in a moment.', remedy: null }
  }
  let refusal: DeleteRefusal | null = null
  const attempts = input.attempts ?? 12
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await wait(input.waitMs ?? 750)
    try {
      await input.remove()
      return null
    } catch (cause) {
      refusal = deleteRefusal(cause)
      if (refusal.remedy !== 'stop') return refusal
    }
  }
  return refusal
}
