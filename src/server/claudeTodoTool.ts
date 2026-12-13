import { z } from 'zod'
import { TODO_STEP_STATUSES, TODO_TOOL_NAME } from '../api/chatTasks'
import type { ClaudeHostTool } from './claudeBackend'
import { SCHEDULE_CHAT_MODES } from '../types/schedules'
import { REPEAT_EVERY } from './taskSchedules'
import { STEP_DUE_DESCRIPTION, STEP_RESULT_DESCRIPTION, TODO_ACTIONS, TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS, type TodoTool } from './todoTool'

const { properties } = TODO_DYNAMIC_TOOL_SPEC.inputSchema
const updateFields = properties.updates.items.properties
const resourceFields = properties.resources.items.properties
const madeFields = properties.made.items.properties

/**
 * The to-do tool Codex chats get as a dynamic tool, offered to Claude chats as an in-process MCP
 * tool. Claude chats get no developer instructions, so the description carries them. Each reply
 * reads it, so the repeat offer follows the chat offers setting.
 */
export function createClaudeTodoTool(tool: TodoTool): ClaudeHostTool {
  return {
    name: TODO_TOOL_NAME,
    description: `${TODO_DYNAMIC_TOOL_SPEC.description} ${TODO_TOOL_INSTRUCTIONS}`,
    describe: async () => `${await tool.description()} ${TODO_TOOL_INSTRUCTIONS}`,
    shape: {
      action: z.enum(TODO_ACTIONS),
      todoId: z.string().optional().describe(properties.todoId.description),
      text: z.string().optional().describe(properties.text.description),
      note: z.string().optional().describe(properties.note.description),
      instructions: z.string().optional().describe(properties.instructions.description),
      headline: z.string().optional().describe(properties.headline.description),
      review: z.boolean().optional().describe(properties.review.description),
      userDoes: z.boolean().optional().describe(properties.userDoes.description),
      separate: z.boolean().optional().describe(properties.separate.description),
      dueAtIso: z.string().optional().describe(properties.dueAtIso.description),
      cwd: z.string().optional().describe(properties.cwd.description),
      steps: z.array(z.union([
        z.string(),
        z.object({
          text: z.string(),
          status: z.enum(TODO_STEP_STATUSES).optional(),
          result: z.string().optional().describe(STEP_RESULT_DESCRIPTION),
          dueAtIso: z.string().optional().describe(STEP_DUE_DESCRIPTION),
        }),
      ])).optional().describe(properties.steps.description),
      updates: z.array(z.object({
        text: z.string().describe(updateFields.text.description),
        source: z.string().optional().describe(updateFields.source.description),
        link: z.string().optional().describe(updateFields.link.description),
      })).optional().describe(properties.updates.description),
      resources: z.array(z.object({
        link: z.string().describe(resourceFields.link.description),
        label: z.string().optional().describe(resourceFields.label.description),
        detail: z.string().optional().describe(resourceFields.detail.description),
      })).optional().describe(properties.resources.description),
      made: z.array(z.object({
        link: z.string().describe(madeFields.link.description),
        label: z.string().optional().describe(madeFields.label.description),
        detail: z.string().optional().describe(madeFields.detail.description),
      })).optional().describe(properties.made.description),
      queue: z.boolean().optional().describe(properties.queue.description),
      queueReason: z.string().optional().describe(properties.queueReason.description),
      reason: z.string().optional().describe(properties.reason.description),
      here: z.boolean().optional().describe(properties.here.description),
      follow: z.boolean().optional().describe(properties.follow.description),
      message: z.string().optional().describe(properties.message.description),
      channel: z.string().optional().describe(properties.channel.description),
      // Loose, so a field it doesn't know reaches the tool, which says which fields it takes.
      repeat: z.union([
        z.object({
          every: z.enum(REPEAT_EVERY).optional(),
          at: z.string().optional(),
          on: z.string().optional(),
          rule: z.string().optional(),
          chat: z.enum(SCHEDULE_CHAT_MODES).optional(),
          prompt: z.string().optional(),
        }).loose(),
        z.string(),
        z.null(),
      ]).optional().describe(properties.repeat.description),
    },
    handler: (context, args) => tool.run(context.threadId, args, context.turnId),
  }
}
