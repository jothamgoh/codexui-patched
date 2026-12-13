import { z } from 'zod'
import { INBOX_TOOL_NAME } from '../api/inbox'
import { INBOX_KINDS, INBOX_PRIORITIES } from '../types/inbox'
import type { ClaudeHostTool } from './claudeBackend'
import { INBOX_DYNAMIC_TOOL_SPEC, INBOX_TOOL_INSTRUCTIONS, type InboxTool } from './inboxTool'

const { properties } = INBOX_DYNAMIC_TOOL_SPEC.inputSchema
const evidence = properties.evidence.items.properties

/**
 * The inbox tool Codex chats get as a dynamic tool, offered to Claude chats as an in-process MCP
 * tool. Claude chats get no developer instructions, so the description carries them.
 */
export function createClaudeInboxTool(tool: InboxTool): ClaudeHostTool {
  return {
    name: INBOX_TOOL_NAME,
    description: `${INBOX_DYNAMIC_TOOL_SPEC.description} ${INBOX_TOOL_INSTRUCTIONS}`,
    shape: {
      kind: z.enum(INBOX_KINDS).optional().describe(properties.kind.description),
      title: z.string().optional().describe(properties.title.description),
      summary: z.string().optional().describe(properties.summary.description),
      recommendation: z.string().optional().describe(properties.recommendation.description),
      options: z.array(z.string()).optional().describe(properties.options.description),
      evidence: z.array(z.object({
        label: z.string().optional().describe(evidence.label.description),
        path: z.string().optional().describe(evidence.path.description),
        url: z.string().optional().describe(evidence.url.description),
      })).optional().describe(properties.evidence.description),
      priority: z.enum(INBOX_PRIORITIES).optional().describe(properties.priority.description),
      replacesItemId: z.string().optional().describe(properties.replacesItemId.description),
      closeItemId: z.string().optional().describe(properties.closeItemId.description),
      closeReason: z.string().optional().describe(properties.closeReason.description),
    },
    handler: (context, args) => tool.run(context.threadId, args),
  }
}
