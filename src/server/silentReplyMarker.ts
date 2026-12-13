import { isSilentTurn } from '../utils/silentReplies'
import { isFollowUpTurn, SILENT_TURN_FLAG } from '../utils/turnAlerts'

type Notification = { method: string; params: unknown }

/** Chats whose last words are kept while a reply runs; the ones heard from longest ago go past this. */
const MAX_REMEMBERED_CHATS = 200

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** The last words a completed turn carries (Claude sends them; Codex sends its items on their own). */
function turnReply(turn: Record<string, unknown> | null): string {
  const items = Array.isArray(turn?.items) ? turn.items.map(asRecord) : []
  return items.filter((item) => item?.type === 'agentMessage').map((item) => readString(item?.text)).filter((text) => text.trim()).at(-1) ?? ''
}

/**
 * Marks the completion of a reply that said nothing to the user (isSilentTurn): only NO_REPLY, or,
 * answering [Task] notes alone, no words at all. It hears turn events after the mailbox, which marks
 * a reply that only notes started, and before the task follower, the alerts and open pages, which
 * read the mark (SILENT_TURN_FLAG): such a reply alerts no device and marks no chat unread.
 */
export class SilentReplyMarker {
  /** Each chat's last words in the reply it is giving now. */
  private readonly replies = new Map<string, string>()

  handleNotification(notification: Notification): void {
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId ?? asRecord(params?.thread)?.id).trim()
    if (!params || !threadId) return
    if (notification.method === 'turn/started') {
      this.replies.delete(threadId)
      return
    }
    if (notification.method === 'item/completed') {
      const item = asRecord(params.item)
      const text = readString(item?.text)
      if (item?.type !== 'agentMessage' || !text.trim()) return
      this.replies.delete(threadId)
      this.replies.set(threadId, text)
      const oldest = this.replies.keys().next().value
      if (this.replies.size > MAX_REMEMBERED_CHATS && oldest !== undefined) this.replies.delete(oldest)
      return
    }
    if (notification.method !== 'turn/completed') return
    const turn = asRecord(params.turn)
    const reply = turnReply(turn) || this.replies.get(threadId) || ''
    this.replies.delete(threadId)
    const status = readString(turn?.status) || readString(params.status) || 'completed'
    if (status === 'completed' && isSilentTurn(reply, isFollowUpTurn(params))) params[SILENT_TURN_FLAG] = true
  }
}
