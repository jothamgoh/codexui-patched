import type { ChatMailbox } from './chatMailbox'
import { resumeThreadLite } from './threadPagination'

type Rpc = (method: string, params: unknown) => Promise<unknown>

/** Sends a chat a message as the user. */
export type SendUserMessage = (threadId: string, text: string) => Promise<void>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Sends the user's messages as the composer does: resumes the chat, then starts a turn on the chat's
 * own model and effort, which steers a reply that is still running (Claude and Codex alike). The
 * mailbox hears first that the user wrote, so a reply that quiet mail started alerts as usual.
 */
export function createUserMessageSender({ rpc, mailbox }: { rpc: Rpc; mailbox: Pick<ChatMailbox, 'userWrote'> }): SendUserMessage {
  return async (threadId, text) => {
    mailbox.userWrote(threadId)
    const resumed = asRecord(await resumeThreadLite({ rpc }, threadId))
    const model = readString(resumed?.model)
    const effort = readString(resumed?.reasoningEffort)
    await rpc('turn/start', {
      threadId,
      input: [{ type: 'text', text }],
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    })
  }
}
