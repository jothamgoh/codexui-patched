import type { AutomationSnapshot, AutomationTask } from '../types/automations'
import { AutomationStore } from './automationStore'
import { AUTOMATION_TOOL_INSTRUCTIONS } from './automationTool'
import { withCodexChatTools, type CodexChatTool } from './codexChatTools'

export { AUTOMATION_DYNAMIC_TOOL_SPEC } from './automationTool'

type RpcClient = {
  rpc: (method: string, params: unknown) => Promise<unknown>
  publishLocalNotification: (method: string, params: unknown) => void
}

type AutomationServiceOptions = {
  store: AutomationStore
  appServer: RpcClient
  createWorktree: (cwd: string) => Promise<string>
  /** automation_update's spec: the chats it starts get it first, with its instructions. */
  dynamicToolSpec: CodexChatTool['spec']
  /** Other CodexUI tools every chat it starts gets, each with its developer instructions. */
  extraDynamicTools?: readonly CodexChatTool[]
  now?: () => Date
}

const TICK_INTERVAL_MS = 15_000

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readThreadId(payload: unknown): string {
  const record = asRecord(payload)
  return readString(asRecord(record?.thread)?.id) || readString(record?.threadId)
}

function readTurnStatus(params: unknown): string {
  const record = asRecord(params)
  return readString(asRecord(record?.turn)?.status) || readString(record?.status)
}

function readThreadIdFromNotification(params: unknown): string {
  const record = asRecord(params)
  return readString(record?.threadId) || readString(asRecord(record?.thread)?.id)
}

function dynamicToolText(text: string): { contentItems: Array<{ type: 'inputText'; text: string }>; success: boolean } {
  return { contentItems: [{ type: 'inputText', text }], success: true }
}

export class AutomationService {
  private readonly store: AutomationStore
  private readonly appServer: RpcClient
  private readonly createWorktree: (cwd: string) => Promise<string>
  /** The tools each chat it starts gets. */
  private readonly chatTools: readonly CodexChatTool[]
  private readonly now: () => Date
  private readonly runContextByThreadId = new Map<string, { runId: string; task: AutomationTask }>()
  private readonly activeAutomationIds = new Set<string>()
  private tickTimer: NodeJS.Timeout | null = null
  private tickInProgress = false

  constructor(options: AutomationServiceOptions) {
    this.store = options.store
    this.appServer = options.appServer
    this.createWorktree = options.createWorktree
    this.chatTools = [
      { spec: options.dynamicToolSpec, instructions: AUTOMATION_TOOL_INSTRUCTIONS },
      ...(options.extraDynamicTools ?? []),
    ]
    this.now = options.now ?? (() => new Date())
  }

  async start(): Promise<void> {
    if (this.tickTimer) return
    const snapshot = await this.store.recoverInterruptedRuns()
    this.publish(snapshot)
    this.tickTimer = setInterval(() => void this.tick(), TICK_INTERVAL_MS)
    this.tickTimer.unref()
    void this.tick()
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.tickTimer = null
  }

  async read(): Promise<AutomationSnapshot> {
    return this.store.read()
  }

  async create(draft: unknown): Promise<AutomationSnapshot> {
    return this.publish(await this.store.create(draft))
  }

  async update(id: string, changes: unknown): Promise<AutomationSnapshot> {
    return this.publish(await this.store.update(id, changes))
  }

  async delete(id: string): Promise<AutomationSnapshot> {
    return this.publish(await this.store.delete(id))
  }

  async resolveProposal(id: string, accept: boolean): Promise<AutomationSnapshot> {
    return this.publish(await this.store.resolveProposal(id, accept))
  }

  async runNow(id: string): Promise<AutomationSnapshot> {
    const snapshot = await this.store.read()
    const task = snapshot.tasks.find((entry) => entry.id === id)
    if (!task) throw new Error('Scheduled task not found.')
    void this.execute(task, 'manual')
    return snapshot
  }

  async updateRun(id: string, changes: { unread?: boolean; archived?: boolean }): Promise<AutomationSnapshot> {
    return this.publish(await this.store.updateRun(id, changes))
  }

  augmentThreadStartParams(params: unknown): Record<string, unknown> {
    return withCodexChatTools(params, this.chatTools)
  }

  async handleDynamicToolCall(paramsValue: unknown): Promise<unknown> {
    const params = asRecord(paramsValue) ?? {}
    const args = asRecord(params.arguments) ?? {}
    const action = readString(args.action)
    const automationId = readString(args.automationId)
    const threadId = readString(params.threadId)
    const turnId = readString(params.turnId)
    const rawTask = asRecord(args.task) ?? {}
    const task = {
      ...rawTask,
      ...(rawTask.kind === 'heartbeat' && !readString(rawTask.targetThreadId) ? { targetThreadId: threadId } : {}),
    }

    if (action === 'view') {
      const snapshot = await this.store.read()
      return dynamicToolText(JSON.stringify({
        tasks: snapshot.tasks.map(({ id, name, status, kind, scheduleType, rrule, runAtIso, nextRunAtIso }) => ({
          id, name, status, kind, scheduleType, rrule, runAtIso, nextRunAtIso,
        })),
      }))
    }
    if (action === 'suggest_create' || action === 'suggest_update') {
      const snapshot = await this.store.createProposal(
        action === 'suggest_update' ? 'update' : 'create',
        threadId,
        turnId,
        automationId,
        task,
      )
      this.publish(snapshot)
      const proposal = snapshot.proposals[0]
      return dynamicToolText(`Proposed scheduled task ${proposal.id}. The user can review and confirm it inline.`)
    }
    if (action === 'create') {
      const snapshot = this.publish(await this.store.confirmDirectCreate(threadId, turnId, task))
      const created = snapshot.proposals
        .find((proposal) =>
          proposal.threadId === threadId
          && proposal.action === 'create'
          && proposal.status === 'accepted',
        )
      const savedTask = snapshot.tasks.find((entry) => entry.id === created?.resolvedAutomationId)
      return dynamicToolText(`Created scheduled task "${savedTask?.name ?? 'Scheduled task'}".`)
    }
    if (action === 'update') {
      if (!automationId) throw new Error('automationId is required for update.')
      const snapshot = await this.update(automationId, task)
      const updated = snapshot.tasks.find((entry) => entry.id === automationId)
      return dynamicToolText(`Updated scheduled task "${updated?.name ?? automationId}".`)
    }
    if (action === 'delete') {
      if (!automationId) throw new Error('automationId is required for delete.')
      await this.delete(automationId)
      return dynamicToolText('Deleted the scheduled task.')
    }
    throw new Error(`Unsupported automation action: ${action || '(missing)'}`)
  }

  async handleNotification(notification: { method: string; params: unknown }): Promise<void> {
    if (notification.method !== 'turn/completed') return
    const threadId = readThreadIdFromNotification(notification.params)
    const context = this.runContextByThreadId.get(threadId)
    if (!threadId || !context) return
    const params = asRecord(notification.params)
    if (params) {
      params.codexuiAutomation = {
        id: context.task.id,
        name: context.task.name,
        runId: context.runId,
        notificationPolicy: context.task.notificationPolicy,
      }
    }
    const runId = context.runId
    this.runContextByThreadId.delete(threadId)
    const status = readTurnStatus(notification.params)
    const succeeded = !status || status === 'completed'
    const snapshot = await this.store.updateRun(runId, {
      status: succeeded ? 'succeeded' : 'failed',
      finishedAtIso: this.now().toISOString(),
      error: succeeded ? '' : `The scheduled turn ended with status ${status}.`,
      unread: true,
    })
    const run = snapshot.runs.find((entry) => entry.id === runId)
    if (run) this.activeAutomationIds.delete(run.automationId)
    this.publish(snapshot)
  }

  private async tick(): Promise<void> {
    if (this.tickInProgress) return
    this.tickInProgress = true
    try {
      const snapshot = await this.store.read()
      const now = this.now().getTime()
      const due = snapshot.tasks.filter((task) => {
        const nextRunAt = Date.parse(task.nextRunAtIso)
        return task.status === 'ACTIVE' && Number.isFinite(nextRunAt) && nextRunAt <= now
      })
      for (const task of due) {
        void this.execute(task, 'schedule')
      }
    } finally {
      this.tickInProgress = false
    }
  }

  private async execute(task: AutomationTask, trigger: 'schedule' | 'manual'): Promise<void> {
    if (this.activeAutomationIds.has(task.id)) return
    this.activeAutomationIds.add(task.id)
    const { snapshot: startedSnapshot, run } = await this.store.startRun(task, trigger)
    this.publish(startedSnapshot)

    try {
      let threadId = task.targetThreadId
      if (task.kind === 'heartbeat') {
        await this.appServer.rpc('thread/resume', {
          threadId,
          persistExtendedHistory: true,
        }).catch(() => undefined)
      } else {
        const cwd =
          task.executionEnvironment === 'worktree'
            ? await this.createWorktree(task.cwd)
            : task.cwd
        const startResult = await this.appServer.rpc('thread/start', this.augmentThreadStartParams({
          cwd,
          ...(task.model ? { model: task.model } : {}),
        }))
        threadId = readThreadId(startResult)
      }
      if (!threadId) throw new Error('The scheduled run could not create or resume a chat.')

      this.runContextByThreadId.set(threadId, { runId: run.id, task })
      await this.store.updateRun(run.id, { threadId })
      await this.appServer.rpc('turn/start', {
        threadId,
        input: [{ type: 'text', text: task.prompt }],
        ...(task.model ? { model: task.model } : {}),
        ...(task.reasoningEffort ? { effort: task.reasoningEffort } : {}),
      })
    } catch (error) {
      this.activeAutomationIds.delete(task.id)
      for (const [threadId, context] of this.runContextByThreadId) {
        if (context.runId === run.id) this.runContextByThreadId.delete(threadId)
      }
      const snapshot = await this.store.updateRun(run.id, {
        status: 'failed',
        finishedAtIso: this.now().toISOString(),
        error: error instanceof Error ? error.message : 'Scheduled run failed.',
        unread: true,
      })
      this.publish(snapshot)
    }
  }

  private publish(snapshot: AutomationSnapshot): AutomationSnapshot {
    this.appServer.publishLocalNotification('codexui/automations/updated', snapshot)
    return snapshot
  }
}
