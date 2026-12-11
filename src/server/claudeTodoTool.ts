import { z } from 'zod'
import { TODO_TOOL_NAME } from '../api/chatTasks'
import type { ClaudeHostTool } from './claudeBackend'
import { TODO_ACTIONS, TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS, type TodoTool } from './todoTool'

const { properties } = TODO_DYNAMIC_TOOL_SPEC.inputSchema

/**
 * The to-do tool Codex chats get as a dynamic tool, offered to Claude chats as an in-process MCP
 * tool. Claude chats get no developer instructions, so the description carries them.
 */
export function createClaudeTodoTool(tool: TodoTool): ClaudeHostTool {
  return {
    name: TODO_TOOL_NAME,
    description: `${TODO_DYNAMIC_TOOL_SPEC.description} ${TODO_TOOL_INSTRUCTIONS}`,
    shape: {
      action: z.enum(TODO_ACTIONS),
      todoId: z.string().optional().describe(properties.todoId.description),
      text: z.string().optional().describe(properties.text.description),
      note: z.string().optional().describe(properties.note.description),
      dueAtIso: z.string().optional().describe(properties.dueAtIso.description),
      cwd: z.string().optional().describe(properties.cwd.description),
    },
    handler: (context, args) => tool.run(context.threadId, args),
  }
}
