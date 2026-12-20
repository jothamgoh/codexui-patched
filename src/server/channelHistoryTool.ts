import type { Channel } from '../types/channels'
import { channelChatIds, channelOfChat } from '../utils/channelChats'
import { checkInWhen } from '../utils/checkIns'
import { clipAtWord } from '../utils/clipText'
import { mergeHistories, type HistoryEntry } from './channelHandover'
import type { ChannelHistory } from './channelHistory'

/**
 * `channel_history`: a channel's chat, on any agent, searches what was said in its channel, across
 * every chat the channel has had, as a chat handed the conversation needs for what its handover
 * left out. Each search reads the chats where their agents keep them (channelHistory.ts). Only a
 * channel's chat can search: OpenCode lists its plugin's tools in every chat, so the tool refuses
 * any other chat, as Claude's and Codex's do too.
 */

export const CHANNEL_HISTORY_TOOL_NAME = 'channel_history'

/** Sent with every request, so it stays short. */
export const CHANNEL_HISTORY_TOOL_DESCRIPTION =
  "Search this channel's earlier messages, including those from before this chat started: what the user said, the replies, and what was done. "
  + "Use it when the user refers to something you don't have in front of you. Best matches come first, each with when it was said."

/** What OpenCode chats read of the tool, which every one of them lists. */
export const CHANNEL_HISTORY_TOOL_DESCRIPTION_EVERYWHERE = `${CHANNEL_HISTORY_TOOL_DESCRIPTION} Only a channel's chat can use it.`

export const CHANNEL_HISTORY_FIELD_DESCRIPTIONS = {
  query: 'Words to look for; messages with more of them come first.',
  limit: 'How many matches, 1 to 20; 8 unless set.',
} as const

/** The tool as Codex takes it at a channel chat's start (a dynamic tool) and OpenCode from CodexUI's plugin. */
export const CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC = {
  name: CHANNEL_HISTORY_TOOL_NAME,
  description: CHANNEL_HISTORY_TOOL_DESCRIPTION,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', description: CHANNEL_HISTORY_FIELD_DESCRIPTIONS.query },
      limit: { type: 'integer', description: CHANNEL_HISTORY_FIELD_DESCRIPTIONS.limit },
    },
  },
}

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20
/** One match as the tool answers it, and all of them together. */
const MAX_MATCH_CHARS = 800
const MAX_ANSWER_CHARS = 10_000
const MAX_QUERY_CHARS = 300

const SPEAKERS: Record<HistoryEntry['kind'], string> = { user: 'User', mail: 'CodexUI', reply: 'Assistant', tool: 'Assistant', summary: 'Condensed' }

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1))]
}

/**
 * The entries a search finds, best first: those holding the most of the query's words (the whole
 * query, as typed, counts most), then the newest. Condensed versions aren't searched: they retell
 * what the messages say.
 */
export function searchHistory(entries: readonly HistoryEntry[], query: string, limit: number): HistoryEntry[] {
  const wanted = words(query)
  const phrase = query.trim().toLowerCase()
  if (wanted.length === 0) return []
  const scored = entries.flatMap((entry, index) => {
    if (entry.kind === 'summary') return []
    const text = entry.text.toLowerCase()
    const found = wanted.filter((word) => text.includes(word)).length
    if (found === 0) return []
    return [{ entry, index, score: found + (phrase.length > 2 && text.includes(phrase) ? wanted.length : 0) }]
  })
  return scored
    .sort((left, right) => right.score - left.score || right.entry.atMs - left.entry.atMs || right.index - left.index)
    .slice(0, limit)
    .map(({ entry }) => entry)
}

export type ChannelHistoryToolOptions = {
  channels: () => Promise<Channel[]>
  history: Pick<ChannelHistory, 'readChats'>
  /** The home time zone, for when things were said. */
  timeZone: () => string
}

export type ChannelHistoryTool = ReturnType<typeof createChannelHistoryTool>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** The tool: availableIn says which chats get it (a channel's), run carries out a call, handleDynamicToolCall a Codex chat's. */
export function createChannelHistoryTool(options: ChannelHistoryToolOptions) {
  const availableIn = async (threadId: string): Promise<boolean> => Boolean(channelOfChat(await options.channels(), threadId))

  const run = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    const extra = Object.keys(args).filter((key) => key !== 'query' && key !== 'limit' && args[key] !== undefined && args[key] !== null)
    if (extra.length > 0) throw new Error(`channel_history takes query and limit, not ${extra.join(', ')}.`)
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) throw new Error('query is required: the words to look for.')
    if (query.length > MAX_QUERY_CHARS) throw new Error(`Keep query to ${String(MAX_QUERY_CHARS)} characters.`)
    if (args.limit !== undefined && args.limit !== null && (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1)) throw new Error('limit must be a whole number from 1 to 20.')
    const limit = Math.min(typeof args.limit === 'number' ? args.limit : DEFAULT_LIMIT, MAX_LIMIT)
    const found = channelOfChat(await options.channels(), threadId)
    if (!found) throw new Error("Only a channel's chat can search its channel's history, and this chat isn't one. Nothing was searched.")
    const { channel } = found
    const entries = mergeHistories(await options.history.readChats(channelChatIds(channel)))
    const matches = searchHistory(entries, query, limit)
    if (matches.length === 0) return `Nothing said in “${channel.name}” matches "${query}".`
    const zone = options.timeZone()
    const lines: string[] = []
    let length = 0
    for (const entry of matches) {
      const when = entry.atMs > 0 ? `[${checkInWhen(entry.atMs, zone)}] ` : ''
      const line = `${when}${SPEAKERS[entry.kind]}: ${clipAtWord(entry.text, MAX_MATCH_CHARS)}`
      if (lines.length > 0 && length + line.length > MAX_ANSWER_CHARS) break
      lines.push(line)
      length += line.length
    }
    return [`What was said in “${channel.name}” that matches "${query}", best match first (${String(lines.length)} found):`, ...lines].join('\n\n')
  }

  /** A Codex chat's call (item/tool/call), answered as Codex takes a dynamic tool's result. */
  const handleDynamicToolCall = async (params: unknown) => {
    const record = asRecord(params) ?? {}
    const text = await run(typeof record.threadId === 'string' ? record.threadId : '', asRecord(record.arguments) ?? {})
    return { contentItems: [{ type: 'inputText' as const, text }], success: true }
  }

  return { availableIn, run, handleDynamicToolCall }
}
