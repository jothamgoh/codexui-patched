import { agentName, providerForModelId, type ChatProvider } from './chatProvider'

export type ModelChoiceSource = {
  id: string
  label: string
  description: string
  provider: ChatProvider
  /** For an OpenCode model, the provider it runs on ("DeepSeek"); '' otherwise. */
  providerName?: string
}

const AGENT_ORDER: ChatProvider[] = ['openai', 'anthropic', 'opencode']

export type ModelChoice = { value: string; label: string; description: string; group: string }

/**
 * The model picker's rows, grouped under who runs them: "Codex", "Claude", and one group per
 * provider connected to OpenCode ("DeepSeek"), so a provider's models show together as soon as Jo
 * connects it. Beside Codex or Claude models, an OpenCode group reads "OpenCode · DeepSeek", so it
 * says which agent the chat will run on. A list with one group has no labels. Codex comes first,
 * then Claude, then OpenCode's providers in the order they first appear; each group's models stay
 * together.
 */
export function modelChoices(modelIds: readonly string[], models: readonly ModelChoiceSource[]): ModelChoice[] {
  const rows = modelIds.map((modelId) => {
    const metadata = models.find((model) => model.id === modelId)
    const provider = metadata?.provider ?? providerForModelId(modelId, models)
    return {
      value: modelId,
      label: metadata?.label || modelId,
      description: metadata?.description ?? '',
      provider,
      providerName: provider === 'opencode' ? (metadata?.providerName || openCodeProviderFromId(modelId)) : '',
    }
  })
  const agents = new Set(rows.map((row) => row.provider))
  const withAgents = agents.size > 1
  const groupOf = (row: (typeof rows)[number]): string => {
    if (row.provider !== 'opencode') return agentName(row.provider)
    if (!row.providerName) return 'OpenCode'
    return withAgents ? `OpenCode · ${row.providerName}` : row.providerName
  }
  const grouped = new Map<string, typeof rows>()
  for (const row of rows) {
    const group = groupOf(row)
    grouped.set(group, [...(grouped.get(group) ?? []), row])
  }
  const labelled = grouped.size > 1
  const agentOrder = (groupRows: typeof rows): number => AGENT_ORDER.indexOf(groupRows[0]?.provider ?? 'openai')
  return [...grouped.entries()].sort(([, a], [, b]) => agentOrder(a) - agentOrder(b)).flatMap(([group, groupRows]) => groupRows.map((row) => ({
    value: row.value,
    label: row.label,
    // An OpenCode model's description is often just its provider's name, which its group label says.
    description: labelled && row.provider === 'opencode' && row.description === row.providerName ? '' : row.description,
    group: labelled ? group : '',
  })))
}

/** "opencode:deepseek/deepseek-flash" → "deepseek", when the list didn't name the provider. */
function openCodeProviderFromId(modelId: string): string {
  const match = /^opencode:([^/]+)\//u.exec(modelId)
  return match?.[1] ?? ''
}
