import { CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC } from './channelHistoryTool'
import { CHANNELS_DYNAMIC_TOOL_SPEC } from './channelsTool'
import { INBOX_DYNAMIC_TOOL_SPEC, INBOX_TOOL_INSTRUCTIONS } from './inboxTool'
import { TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS } from './todoTool'

/** A CodexUI tool a Codex chat gets as a dynamic tool, with what it adds to the chat's instructions. */
export type CodexChatTool = {
  spec: { name: string } & Record<string, unknown>
  instructions: string
}

/**
 * The tools every Codex chat CodexUI starts gets, from the app or from voice. Older chats also list
 * the retired automation_update, which the bridge still answers (automationTool.ts).
 */
export const CODEX_CHAT_TOOLS: readonly CodexChatTool[] = [
  { spec: TODO_DYNAMIC_TOOL_SPEC, instructions: TODO_TOOL_INSTRUCTIONS },
  { spec: INBOX_DYNAMIC_TOOL_SPEC, instructions: INBOX_TOOL_INSTRUCTIONS },
]

/**
 * A channel's chat on Codex also searches what was said in its channel, across its chats: the
 * channel history tool, whose description says all a chat needs.
 */
export const CHANNEL_CODEX_CHAT_TOOLS: readonly CodexChatTool[] = [
  ...CODEX_CHAT_TOOLS,
  { spec: CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC, instructions: '' },
]

/**
 * Everything's chat on Codex also reads and messages the channels under it: the channels tool,
 * whose description says all a chat needs.
 */
export const EVERYTHING_CODEX_CHAT_TOOLS: readonly CodexChatTool[] = [
  ...CHANNEL_CODEX_CHAT_TOOLS,
  { spec: CHANNELS_DYNAMIC_TOOL_SPEC, instructions: '' },
]

/** Which chat a Codex chat CodexUI starts is: Everything's, another channel's, or any other (null). */
export type CodexChatToolSet = 'everything' | 'channel' | null

/** The tools a Codex chat CodexUI starts gets, by which chat it is. */
export function codexChatToolsFor(set: CodexChatToolSet): readonly CodexChatTool[] {
  if (set === 'everything') return EVERYTHING_CODEX_CHAT_TOOLS
  return set === 'channel' ? CHANNEL_CODEX_CHAT_TOOLS : CODEX_CHAT_TOOLS
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * thread/start params for a Codex chat CodexUI starts: the chat gets each tool, in place of any copy
 * the params already list, and each tool's instructions after its own.
 */
export function withCodexChatTools(params: unknown, tools: readonly CodexChatTool[] = CODEX_CHAT_TOOLS): Record<string, unknown> {
  const record = asRecord(params) ?? {}
  const names = new Set(tools.map(({ spec }) => spec.name))
  const kept = (Array.isArray(record.dynamicTools) ? record.dynamicTools : [])
    .filter((entry) => !names.has(readString(asRecord(entry)?.name)))
  return {
    ...record,
    dynamicTools: [...kept, ...tools.map(({ spec }) => spec)],
    developerInstructions: [readString(record.developerInstructions), ...tools.map(({ instructions }) => instructions)]
      .filter(Boolean)
      .join('\n\n'),
  }
}
