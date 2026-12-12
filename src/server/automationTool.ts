import type { ClaudeHostTool } from './claudeBackend'

/**
 * automation_update, the old Scheduled tasks screen's tool, is retired: tasks repeat with
 * todo_update repeat instead. Older chats still have it. A Codex chat lists it among the dynamic
 * tools it started with, and would wait for ever on a call nobody answers; a Claude chat's
 * transcript holds tool search results naming it, so its definition stays on the codexui MCP
 * server and only what it does changed. New Codex chats don't get it (CODEX_CHAT_TOOLS).
 */

export const RETIRED_AUTOMATION_TOOL_NAME = 'automation_update'

/** What the tool says, for its description and as every call's answer. */
export const RETIRED_AUTOMATION_TOOL_TEXT = 'Retired: set a repeat on a task with todo_update repeat, or start one now with todo_update start.'

/** The answer to an older Codex chat's call, as a dynamic tool result: nothing was done. */
export function answerRetiredAutomationTool(): { contentItems: Array<{ type: 'inputText'; text: string }>; success: boolean } {
  return { contentItems: [{ type: 'inputText', text: RETIRED_AUTOMATION_TOOL_TEXT }], success: false }
}

/**
 * The tool on Claude chats' codexui MCP server: it takes any arguments, and every call answers with
 * the same sentence, as an error, since nothing was done.
 */
export function createRetiredAutomationTool(): ClaudeHostTool {
  return {
    name: RETIRED_AUTOMATION_TOOL_NAME,
    description: RETIRED_AUTOMATION_TOOL_TEXT,
    shape: {},
    handler: async () => {
      throw new Error(RETIRED_AUTOMATION_TOOL_TEXT)
    },
  }
}
