/**
 * The three agents a chat can run on: Codex (OpenAI), Claude Code (Anthropic) and OpenCode, whose
 * own service runs models from the providers Jo connects to it (DeepSeek and others).
 */
export type ChatProvider = 'openai' | 'anthropic' | 'opencode'

/** The agent's name as chats and cards say it: "Claude needs you", "Message OpenCode". */
export type AgentName = 'Codex' | 'Claude' | 'OpenCode'

const AGENT_NAMES: Record<ChatProvider, AgentName> = { openai: 'Codex', anthropic: 'Claude', opencode: 'OpenCode' }

/** Claude Code chats are served under `claude-<session id>`. */
export function isClaudeThreadId(threadId: string | null | undefined): boolean {
  return typeof threadId === 'string' && threadId.startsWith('claude-')
}

/** OpenCode chats are served under `opencode-<session id>`. */
export function isOpenCodeThreadId(threadId: string | null | undefined): boolean {
  return typeof threadId === 'string' && threadId.startsWith('opencode-')
}

/** OpenCode models are listed as `opencode:<provider>/<model>`. */
export function isOpenCodeModelId(modelId: string | null | undefined): boolean {
  return typeof modelId === 'string' && modelId.startsWith('opencode:')
}

export function providerForThreadId(threadId: string | null | undefined): ChatProvider {
  if (isClaudeThreadId(threadId)) return 'anthropic'
  return isOpenCodeThreadId(threadId) ? 'opencode' : 'openai'
}

export function providerForModelId(
  modelId: string,
  models: ReadonlyArray<{ id: string; provider: ChatProvider }>,
): ChatProvider {
  const listed = models.find((model) => model.id === modelId)?.provider
  if (listed) return listed
  if (isOpenCodeModelId(modelId)) return 'opencode'
  return modelId.startsWith('claude-') ? 'anthropic' : 'openai'
}

export function agentName(provider: ChatProvider | null | undefined): AgentName {
  return AGENT_NAMES[provider ?? 'openai']
}

export function agentNameForThreadId(threadId: string | null | undefined): AgentName {
  return agentName(providerForThreadId(threadId))
}

/**
 * What the composer calls a model's reasoning setting: Codex says Thinking; Claude and OpenCode
 * say Effort, as their own apps do.
 */
export function effortTitle(provider: ChatProvider | null | undefined): 'Thinking' | 'Effort' {
  return !provider || provider === 'openai' ? 'Thinking' : 'Effort'
}
