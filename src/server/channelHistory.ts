import { readFile } from 'node:fs/promises'
import { providerForThreadId } from '../utils/chatProvider'
import { codexCompactionSummaries, historyOfTurns, type HistoryEntry } from './channelHandover'

type Rpc = (method: string, params: unknown) => Promise<unknown>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/**
 * Reads a channel's chats where they live, as plain history (historyOfTurns): through the router's
 * thread/read, which every agent answers in the same shape, with the condensed versions each keeps.
 * Claude and OpenCode chats carry theirs in the history; a Codex chat keeps its in its rollout file.
 * CodexUI keeps no copy: every read asks the chat's own agent.
 */
export function createChannelHistory(options: { rpc: Rpc; readText?: (path: string) => Promise<string> }) {
  const readText = options.readText ?? ((path: string) => readFile(path, 'utf8'))

  /** One chat's history; throws when its agent can't read it. */
  const readChat = async (threadId: string): Promise<HistoryEntry[]> => {
    const thread = asRecord(asRecord(await options.rpc('thread/read', { threadId, includeTurns: true }))?.thread)
    const turns = Array.isArray(thread?.turns) ? thread.turns : []
    const path = typeof thread?.path === 'string' ? thread.path : ''
    const summaries = providerForThreadId(threadId) === 'openai' && path
      ? codexCompactionSummaries(await readText(path).catch(() => ''))
      : []
    return historyOfTurns(threadId, turns, summaries)
  }

  /** Each chat's history, in the order given. A chat that can't be read, such as a deleted one, gives none. */
  const readChats = (threadIds: readonly string[]): Promise<HistoryEntry[][]> => Promise.all(threadIds.map((threadId) => readChat(threadId).catch((error: unknown) => {
    console.warn(`[channel-history] Could not read chat ${threadId}:`, error instanceof Error ? error.message : String(error))
    return []
  })))

  return { readChat, readChats }
}

export type ChannelHistory = ReturnType<typeof createChannelHistory>
