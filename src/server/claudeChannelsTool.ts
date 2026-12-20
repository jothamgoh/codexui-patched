import { z } from 'zod'
import type { ClaudeHostTool } from './claudeBackend'
import { CHANNELS_ACTIONS, CHANNELS_FIELD_DESCRIPTIONS, CHANNELS_TOOL_DESCRIPTION, CHANNELS_TOOL_NAME, type ChannelsTool } from './channelsTool'

/**
 * The channels tool as an in-process MCP tool, for Everything's chat alone: availableIn leaves it
 * out of every other chat's tools, and the tool refuses a call from one all the same. Everything's
 * chat on Codex or OpenCode gets it as CHANNELS_DYNAMIC_TOOL_SPEC.
 */
export function createClaudeChannelsTool(tool: ChannelsTool): ClaudeHostTool {
  return {
    name: CHANNELS_TOOL_NAME,
    description: CHANNELS_TOOL_DESCRIPTION,
    availableIn: (threadId) => tool.availableIn(threadId),
    shape: {
      action: z.enum(CHANNELS_ACTIONS),
      channel: z.string().optional().describe(CHANNELS_FIELD_DESCRIPTIONS.channel),
      message: z.string().optional().describe(CHANNELS_FIELD_DESCRIPTIONS.message),
      limit: z.number().int().optional().describe(CHANNELS_FIELD_DESCRIPTIONS.limit),
    },
    handler: (context, args) => tool.run(context.threadId, args),
  }
}
