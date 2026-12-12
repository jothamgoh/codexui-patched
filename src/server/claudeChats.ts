import type { ReasoningEffort } from '../types/codex'
import { isClaudeThreadId, type ClaudeBackend } from './claudeBackend'
import { CLAUDE_HOST_DOWN_MESSAGE } from './claudeProcessHost'

export const CLAUDE_SIGNED_OUT_MESSAGE = "Claude isn't signed in on this CodexUI. Sign in to Claude under Accounts, then try again."

/** Claude can't start a chat now; the message says why, for the user to read as is. */
export class ClaudeUnavailableError extends Error {}

/** A chat CodexUI started, and the reply its first message started: '' without a message, or when Claude named none. */
export type StartedChat = { threadId: string; turnId: string }

type ClaudeChatsOptions = {
  claude: Pick<ClaudeBackend, 'rpc' | 'readProviderStatus' | 'isListedChat'>
  /** Keeps a chat's name in CodexUI's own list of chat names, which pages read, even with none open. */
  saveTitle: (threadId: string, name: string) => Promise<void>
  /** The Claude model and effort new chats start with. */
  defaults: () => { model: string; effort: string }
}

export type ClaudeChats = ReturnType<typeof createClaudeChats>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The chats CodexUI makes itself, a channel's and a task's: always Claude chats, never Codex ones. */
export function createClaudeChats(options: ClaudeChatsOptions) {
  const { claude, saveTitle, defaults } = options

  /** Throws a ClaudeUnavailableError unless Claude is signed in and can run. */
  const ready = async (): Promise<void> => {
    let connected: boolean
    try {
      connected = (await claude.readProviderStatus()).connected
    } catch (error) {
      const reason = errorMessage(error)
      throw new ClaudeUnavailableError(reason === CLAUDE_HOST_DOWN_MESSAGE ? reason : `Claude isn't available on this CodexUI right now: ${reason}`)
    }
    if (!connected) throw new ClaudeUnavailableError(CLAUDE_SIGNED_OUT_MESSAGE)
  }

  /** Names the chat in Claude Code and in CodexUI's list of names. */
  const rename = async (threadId: string, name: string): Promise<void> => {
    await claude.rpc('thread/name/set', { threadId, name })
    await saveTitle(threadId, name)
  }

  /**
   * Starts a Claude chat in `cwd` on the default model, at `effort` or else the default effort,
   * named `name`, and sends it `message` when one is given. A chat that cannot take its first
   * message is deleted again.
   */
  const start = async (input: { cwd: string; name: string; message?: string; effort?: ReasoningEffort }): Promise<StartedChat> => {
    await ready()
    const { model, effort: defaultEffort } = defaults()
    const effort = input.effort ?? defaultEffort
    const started = asRecord(await claude.rpc('thread/start', { model, cwd: input.cwd, ...(effort ? { effort } : {}) }))
    const threadId = asRecord(started?.thread)?.id
    if (typeof threadId !== 'string' || !threadId) throw new Error('Claude did not return the new chat.')
    await rename(threadId, input.name).catch((error: unknown) => {
      console.warn(`[claude-chats] Could not name chat ${threadId}:`, errorMessage(error))
    })
    if (!input.message) return { threadId, turnId: '' }
    let turn: unknown
    try {
      turn = await claude.rpc('turn/start', { threadId, input: [{ type: 'text', text: input.message }] })
    } catch (error) {
      await claude.rpc('thread/delete', { threadId }).catch(() => undefined)
      throw error
    }
    const turnId = asRecord(asRecord(turn)?.turn)?.id
    return { threadId, turnId: typeof turnId === 'string' ? turnId : '' }
  }

  /** Whether the chat is still there: a Claude chat CodexUI keeps, not deleted or archived. */
  const exists = async (threadId: string): Promise<boolean> => isClaudeThreadId(threadId) && claude.isListedChat(threadId)

  return { ready, start, rename, exists }
}
