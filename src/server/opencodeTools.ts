import { INBOX_TOOL_NAME } from '../api/inbox'
import { TODO_TOOL_NAME } from '../api/chatTasks'
import { CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC, CHANNEL_HISTORY_TOOL_DESCRIPTION_EVERYWHERE, CHANNEL_HISTORY_TOOL_NAME } from './channelHistoryTool'
import { CHANNELS_DYNAMIC_TOOL_SPEC, CHANNELS_TOOL_DESCRIPTION_EVERYWHERE, CHANNELS_TOOL_NAME } from './channelsTool'
import { INBOX_DYNAMIC_TOOL_SPEC, INBOX_TOOL_INSTRUCTIONS } from './inboxTool'
import { asRecord, readString, toThreadId } from './opencodeTranscript'
import { TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS } from './todoTool'

/**
 * CodexUI's own tools (to-dos, inbox cards, channels, channel history) for OpenCode chats. OpenCode has no way for CodexUI to
 * hand a chat tools, so a small OpenCode plugin (opencode-plugin/codexui) asks for them here, and
 * runs each call here with the chat's session id. Chats started in the OpenCode app get them too.
 */
export type OpenCodeChatTool = {
  name: string
  /** Read each time the plugin asks, so a setting that changes the wording reaches new chats. */
  description: () => Promise<string>
  inputSchema: Record<string, unknown>
  run: (threadId: string, args: Record<string, unknown>, turnId: string) => Promise<string>
}

type RouteResult = { status: number; body: unknown }

type ToolRun = (threadId: string, args: Record<string, unknown>, turnId: string) => Promise<string>

/**
 * The tools every OpenCode chat gets from CodexUI: to-dos and inbox cards, as Codex and Claude chats
 * have them, the channel history tool for a channel's chat, and the channels tool for Everything's
 * chat. OpenCode chats get no developer instructions from CodexUI, so each description carries
 * them, as for Claude. OpenCode lists a plugin's tools in every chat, so the history tool is listed
 * in each and refuses any chat but a channel's, and the channels tool any but Everything's.
 */
export function createOpenCodeChatTools(tools: {
  todo: { description: () => Promise<string>; run: ToolRun }
  inbox: { run: (threadId: string, args: Record<string, unknown>) => Promise<string> }
  channels: { run: (threadId: string, args: Record<string, unknown>) => Promise<string> }
  history: { run: (threadId: string, args: Record<string, unknown>) => Promise<string> }
}): OpenCodeChatTool[] {
  return [
    {
      name: TODO_TOOL_NAME,
      description: async () => `${await tools.todo.description()} ${TODO_TOOL_INSTRUCTIONS}`,
      inputSchema: TODO_DYNAMIC_TOOL_SPEC.inputSchema,
      run: (threadId, args, turnId) => tools.todo.run(threadId, args, turnId),
    },
    {
      name: INBOX_TOOL_NAME,
      description: async () => `${INBOX_DYNAMIC_TOOL_SPEC.description} ${INBOX_TOOL_INSTRUCTIONS}`,
      inputSchema: INBOX_DYNAMIC_TOOL_SPEC.inputSchema,
      run: (threadId, args) => tools.inbox.run(threadId, args),
    },
    {
      name: CHANNELS_TOOL_NAME,
      description: async () => CHANNELS_TOOL_DESCRIPTION_EVERYWHERE,
      inputSchema: CHANNELS_DYNAMIC_TOOL_SPEC.inputSchema,
      run: (threadId, args) => tools.channels.run(threadId, args),
    },
    {
      name: CHANNEL_HISTORY_TOOL_NAME,
      description: async () => CHANNEL_HISTORY_TOOL_DESCRIPTION_EVERYWHERE,
      inputSchema: CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC.inputSchema,
      run: (threadId, args) => tools.history.run(threadId, args),
    },
  ]
}

export const OPENCODE_TOOLS_PATH = '/codex-api/opencode/tools'

/**
 *   GET  /codex-api/opencode/tools          [{ name, description, inputSchema }]
 *   POST /codex-api/opencode/tools/:name    { sessionID, messageID?, arguments } → { text }
 */
export async function openCodeToolRoute(
  tools: readonly OpenCodeChatTool[],
  method: string,
  pathname: string,
  readBody: () => Promise<unknown>,
): Promise<RouteResult> {
  const name = decodeURIComponent(pathname.slice(OPENCODE_TOOLS_PATH.length).replace(/^\//u, ''))
  if (!name && method === 'GET') {
    const data = await Promise.all(tools.map(async (tool) => ({
      name: tool.name,
      description: await tool.description(),
      inputSchema: tool.inputSchema,
    })))
    return { status: 200, body: { data } }
  }
  const tool = tools.find((entry) => entry.name === name)
  if (!tool || method !== 'POST') return { status: 404, body: { error: 'Unknown CodexUI tool.' } }
  const body = asRecord(await readBody())
  const sessionID = readString(body?.sessionID)
  if (!/^ses_[A-Za-z0-9]+$/u.test(sessionID)) return { status: 400, body: { error: 'Which OpenCode chat is calling? sessionID is missing.' } }
  try {
    const text = await tool.run(toThreadId(sessionID), asRecord(body?.arguments) ?? {}, readString(body?.messageID))
    return { status: 200, body: { data: { text } } }
  } catch (error) {
    return { status: 422, body: { error: error instanceof Error ? error.message : String(error) } }
  }
}
