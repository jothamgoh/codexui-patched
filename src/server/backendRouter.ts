import { isClaudeModelId, isClaudeThreadId } from './claudeBackend'

type Notification = { method: string; params: unknown }
type NotificationListener = (notification: Notification) => void

/** The Codex app-server surface the HTTP bridge uses. */
export type CodexBackend<PendingRequest> = {
  rpc(method: string, params: unknown): Promise<unknown>
  onNotification(listener: NotificationListener): () => void
  respondToServerRequest(payload: unknown): Promise<void>
  listPendingServerRequests(): PendingRequest[]
  publishLocalNotification(method: string, params: unknown): void
  reserveReviewMutation(): () => void
  dispose(): void
}

/** The Claude Code surface, speaking the same protocol for `claude-` chats. */
export type ClaudeRouteTarget = {
  rpc(method: string, params: unknown): Promise<unknown>
  onNotification(listener: NotificationListener): () => void
  listThreads(params: unknown): Promise<Array<Record<string, unknown>>>
  listModels(): Promise<Array<Record<string, unknown>>>
  searchThreads(params: unknown): Promise<Array<{ thread: Record<string, unknown>; snippet: string }>>
  listSkills(cwd: string): Promise<unknown>
  listPendingServerRequests(): Array<{ id: number; method: string; params: unknown; receivedAtIso: string }>
  ownsServerRequest(id: unknown): boolean
  respondToServerRequest(payload: unknown): Promise<void>
  dispose(): void
}

/** Another chat backend (OpenCode) the router sends its own chats and models to. */
export type ChatRouteTarget = {
  /** The name in warnings. */
  label: string
  ownsThread(threadId: unknown): boolean
  ownsModel(modelId: unknown): boolean
  rpc(method: string, params: unknown): Promise<unknown>
  onNotification(listener: NotificationListener): () => void
  listThreads(params: unknown): Promise<Array<Record<string, unknown>>>
  listModels(): Promise<Array<Record<string, unknown>>>
  searchThreads(params: unknown): Promise<Array<{ thread: Record<string, unknown>; snippet: string }>>
  listPendingServerRequests(): Array<{ id: number; method: string; params: unknown; receivedAtIso: string }>
  ownsServerRequest(id: unknown): boolean
  respondToServerRequest(payload: unknown): Promise<void>
  dispose(): void
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readUpdatedAt(thread: unknown): number {
  const value = asRecord(thread)?.updatedAt
  return typeof value === 'number' ? value : 0
}

const GPT_6_1_SOL_MODEL = {
  id: 'gpt-6.1-sol',
  model: 'gpt-6.1-sol',
  displayName: 'GPT-6.1-Sol',
  description: 'Near-Astra performance for complex work at a lower cost.',
  modelProvider: 'openai',
  isDefault: false,
  supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'].map((reasoningEffort) => ({ reasoningEffort })),
  defaultReasoningEffort: 'medium',
}

/**
 * Sends each request to Codex, Claude or another chat backend. Requests about a `claude-` chat, and
 * new chats started with a Claude model, go to Claude; an `opencode-` chat or model goes to
 * OpenCode; chat lists, search and model lists merge them all; everything else stays with Codex.
 * A request about one chat, such as condensing it (thread/compact/start), goes to its owner, each
 * of which condenses in its own way.
 */
export class BackendRouter<PendingRequest> implements CodexBackend<PendingRequest> {
  constructor(
    private readonly codex: CodexBackend<PendingRequest>,
    private readonly claude: ClaudeRouteTarget,
    private readonly others: readonly ChatRouteTarget[] = [],
  ) {}

  async rpc(method: string, params: unknown): Promise<unknown> {
    const request = asRecord(params)
    const other = this.others.find((target) => target.ownsThread(request?.threadId)
      || (method === 'thread/start' && target.ownsModel(request?.model)))
    if (other) return other.rpc(method, params)
    if (method === 'thread/list' && this.others.some((target) => target.ownsThread(request?.ancestorThreadId))) {
      return { data: [], nextCursor: null }
    }
    if (isClaudeThreadId(request?.threadId)) return this.claude.rpc(method, params)
    if (method === 'thread/start' && isClaudeModelId(request?.model)) return this.claude.rpc(method, params)
    if (method === 'thread/list' && isClaudeThreadId(request?.ancestorThreadId)) {
      return { data: [], nextCursor: null }
    }
    if (method === 'skills/list' && request?.provider === 'claude') {
      const cwds = Array.isArray(request.cwds) ? request.cwds.filter((cwd): cwd is string => typeof cwd === 'string') : []
      return this.claude.listSkills(cwds[0] ?? '')
    }
    if (method === 'thread/list') return this.listThreads(params)
    if (method === 'thread/search') return this.searchThreads(params)
    if (method === 'model/list') return this.listModels(params)
    try {
      return await this.codex.rpc(method, params)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (method !== 'thread/read' || !request?.threadId || !/thread not loaded/iu.test(message)) throw error
      // State-db rows can outlive the app-server's in-memory thread registry.
      // Native clients resume a saved thread before reading its transcript.
      await this.codex.rpc('thread/resume', { threadId: request.threadId, excludeTurns: true })
      return this.codex.rpc(method, params)
    }
  }

  /** One backend failing must not hide the other's chats or models. */
  private async readCodexList(method: string, params: unknown): Promise<Record<string, unknown>> {
    try {
      return asRecord(await this.codex.rpc(method, params)) ?? {}
    } catch (error) {
      console.warn(`[codex-bridge] ${method} failed:`, error instanceof Error ? error.message : error)
      return { data: [], nextCursor: null }
    }
  }

  private async listThreads(params: unknown): Promise<unknown> {
    const request = asRecord(params)
    // Claude has no Codex subagent ancestry metadata. Keep source-filtered and
    // cursor pages native to Codex; Claude chats join only the main first page.
    if (request?.cursor || Array.isArray(request?.sourceKinds) || request?.ancestorThreadId) {
      return this.readCodexList('thread/list', params)
    }
    const [codexResult, claudeThreads, otherThreads] = await Promise.all([
      this.readCodexList('thread/list', params),
      this.claude.listThreads(params).catch((error: unknown) => {
        console.warn('[claude-backend] Failed to list Claude chats:', error instanceof Error ? error.message : error)
        return [] as Array<Record<string, unknown>>
      }),
      this.fromOthers('list chats', (target) => target.listThreads(params)),
    ])
    const codexThreads = Array.isArray(codexResult.data) ? codexResult.data : []
    const data = [...codexThreads, ...claudeThreads, ...otherThreads].sort((a, b) => readUpdatedAt(b) - readUpdatedAt(a))
    return { ...codexResult, data }
  }

  private async searchThreads(params: unknown): Promise<unknown> {
    const [codexResult, claudeResults, otherResults] = await Promise.all([
      this.readCodexList('thread/search', params),
      this.claude.searchThreads(params).catch((error: unknown) => {
        console.warn('[claude-backend] Failed to search Claude chats:', error instanceof Error ? error.message : error)
        return []
      }),
      this.fromOthers('search chats', (target) => target.searchThreads(params)),
    ])
    const codexRows = Array.isArray(codexResult.data) ? codexResult.data : []
    const limit = typeof asRecord(params)?.limit === 'number' ? asRecord(params)?.limit as number : 50
    const data = [...codexRows, ...claudeResults, ...otherResults]
      .sort((a, b) => readUpdatedAt(asRecord(b)?.thread) - readUpdatedAt(asRecord(a)?.thread))
      .slice(0, limit)
    return { ...codexResult, data }
  }

  private async listModels(params: unknown): Promise<unknown> {
    const [codexResult, claudeModels, otherModels] = await Promise.all([
      this.readCodexList('model/list', params),
      this.claude.listModels().catch((error: unknown) => {
        console.warn('[claude-backend] Failed to list Claude models:', error instanceof Error ? error.message : error)
        return [] as Array<Record<string, unknown>>
      }),
      this.fromOthers('list models', (target) => target.listModels()),
    ])
    const codexModels = Array.isArray(codexResult.data) ? codexResult.data : []
    const hasGpt61Sol = codexModels.some((model) => {
      const record = asRecord(model)
      return record?.id === GPT_6_1_SOL_MODEL.id || record?.model === GPT_6_1_SOL_MODEL.model
    })
    return {
      ...codexResult,
      data: [...codexModels, ...(hasGpt61Sol ? [] : [GPT_6_1_SOL_MODEL]), ...claudeModels, ...otherModels],
    }
  }

  /** Each other backend's rows, flattened; one that fails is left out. */
  private async fromOthers<T>(what: string, read: (target: ChatRouteTarget) => Promise<T[]>): Promise<T[]> {
    const lists = await Promise.all(this.others.map((target) => read(target).catch((error: unknown) => {
      console.warn(`[${target.label}] Failed to ${what}:`, error instanceof Error ? error.message : error)
      return [] as T[]
    })))
    return lists.flat()
  }

  onNotification(listener: NotificationListener): () => void {
    const unsubscribeCodex = this.codex.onNotification(listener)
    const unsubscribeClaude = this.claude.onNotification(listener)
    const unsubscribeOthers = this.others.map((target) => target.onNotification(listener))
    return () => {
      unsubscribeCodex()
      unsubscribeClaude()
      for (const unsubscribe of unsubscribeOthers) unsubscribe()
    }
  }

  respondToServerRequest(payload: unknown): Promise<void> {
    const id = asRecord(payload)?.id
    if (this.claude.ownsServerRequest(id)) return this.claude.respondToServerRequest(payload)
    const other = this.others.find((target) => target.ownsServerRequest(id))
    if (other) return other.respondToServerRequest(payload)
    return this.codex.respondToServerRequest(payload)
  }

  listPendingServerRequests(): PendingRequest[] {
    return [
      ...this.codex.listPendingServerRequests(),
      ...this.claude.listPendingServerRequests() as unknown as PendingRequest[],
      ...this.others.flatMap((target) => target.listPendingServerRequests()) as unknown as PendingRequest[],
    ]
  }

  publishLocalNotification(method: string, params: unknown): void {
    this.codex.publishLocalNotification(method, params)
  }

  reserveReviewMutation(): () => void {
    return this.codex.reserveReviewMutation()
  }

  dispose(): void {
    this.codex.dispose()
    this.claude.dispose()
    for (const target of this.others) target.dispose()
  }
}
