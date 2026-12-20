import { z } from 'zod'
import type { ClaudeHostTool } from './claudeBackend'
import { CHANNEL_HISTORY_FIELD_DESCRIPTIONS, CHANNEL_HISTORY_TOOL_DESCRIPTION, CHANNEL_HISTORY_TOOL_NAME, type ChannelHistoryTool } from './channelHistoryTool'

/**
 * The channel history tool as an in-process MCP tool, for a channel's chats alone: availableIn
 * leaves it out of every other chat's tools, and the tool refuses a call from one all the same.
 * A channel's chat on Codex or OpenCode gets it as CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC.
 */
export function createClaudeChannelHistoryTool(tool: ChannelHistoryTool): ClaudeHostTool {
  return {
    name: CHANNEL_HISTORY_TOOL_NAME,
    description: CHANNEL_HISTORY_TOOL_DESCRIPTION,
    availableIn: (threadId) => tool.availableIn(threadId),
    shape: {
      query: z.string().describe(CHANNEL_HISTORY_FIELD_DESCRIPTIONS.query),
      limit: z.number().int().optional().describe(CHANNEL_HISTORY_FIELD_DESCRIPTIONS.limit),
    },
    handler: (context, args) => tool.run(context.threadId, args),
  }
}
