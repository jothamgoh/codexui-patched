import { AUTOMATION_DYNAMIC_TOOL_SPEC, AUTOMATION_TOOL_INSTRUCTIONS } from './automationTool'
import { INBOX_DYNAMIC_TOOL_SPEC, INBOX_TOOL_INSTRUCTIONS } from './inboxTool'
import { TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS } from './todoTool'

/** A CodexUI tool a Codex chat gets as a dynamic tool, with what it adds to the chat's instructions. */
export type CodexChatTool = {
  spec: { name: string } & Record<string, unknown>
  instructions: string
}

/** The tools every Codex chat CodexUI starts gets: from the app, from voice, or for a scheduled task. */
export const CODEX_CHAT_TOOLS: readonly CodexChatTool[] = [
  { spec: AUTOMATION_DYNAMIC_TOOL_SPEC, instructions: AUTOMATION_TOOL_INSTRUCTIONS },
  { spec: TODO_DYNAMIC_TOOL_SPEC, instructions: TODO_TOOL_INSTRUCTIONS },
  { spec: INBOX_DYNAMIC_TOOL_SPEC, instructions: INBOX_TOOL_INSTRUCTIONS },
]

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
