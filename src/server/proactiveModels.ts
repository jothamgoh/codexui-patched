import type { ClaudeAccountPool } from '../types/claudeAccounts'
import type { AgentName } from '../utils/chatProvider'
import { isClaudeModelId } from './claudeBackend'
import { CLAUDE_HOST_DOWN_MESSAGE } from './claudeProcessHost'
import { isOpenCodeModelId, OPENCODE_LIMIT_MEMORY_MS, parseModelId, type OpenCodeLimitFailure } from './opencodeTranscript'

/**
 * Which model runs the work CodexUI starts on its own (a channel's chat, a task's chat, a repeat's
 * fresh run), and whether each agent can take a new chat now. One check per agent, honest and
 * cheap: what CodexUI already knows (sign-in, saved accounts' usage, rate limits, recent
 * failures), never a test reply.
 */

/** Jo's choice: the main model, '' for the default new chats had before he picked one, and the backups in order. */
export type ProactiveModelSettings = { mainModel: string; backupModels: string[] }

/**
 * Whether an agent can take a new chat on a model now. `canStart: false` says why it can't start one
 * at all (signed out, not running, model not there), in words the page shows as they are. Otherwise
 * `hasRoom` reads, only when asked, whether it has usage left: without, it starts a chat whose reply
 * waits or fails at the limit. Starting with no backup to pick never reads usage, as before backups.
 */
export type ModelCheck = { canStart: true; hasRoom: () => Promise<boolean> } | { canStart: false; why: string }

export const CLAUDE_SIGNED_OUT_MESSAGE = "Claude isn't signed in on this computer. Sign in under Accounts, then try again."
export const CODEX_SIGNED_OUT_MESSAGE = "Codex isn't signed in on this computer. Sign in under Accounts, then try again."

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** The agent a model id runs on, as the router sends a new chat there. */
export function agentForModel(model: string): AgentName {
  if (isOpenCodeModelId(model)) return 'OpenCode'
  return isClaudeModelId(model) ? 'Claude' : 'Codex'
}

/**
 * The model to start new work on: the main one when it can run now, else the first backup that can,
 * else the main one all the same, which then does what it always did (Claude starts and waits for
 * usage; the others say why they can't). With no backups nothing is checked: there is nothing to
 * pick instead. `mainModel` is never '' here; the caller puts today's default in its place.
 */
export async function chooseProactiveModel(settings: ProactiveModelSettings, canRun: (model: string) => Promise<boolean>): Promise<string> {
  const main = settings.mainModel
  const candidates = [...new Set([main, ...settings.backupModels.map((model) => model.trim()).filter(Boolean)])]
  if (candidates.length === 1) return main
  for (const model of candidates) {
    if (await canRun(model).catch(() => false)) return model
  }
  return main
}

// ── Claude ──

/** How full a window is now: one past its reset time is empty, whatever its last reading says. */
function usedNow(limit: { usedPercent: number; resetsAt: string | null }, nowMs: number): number {
  return limit.resetsAt !== null && Date.parse(limit.resetsAt) <= nowMs ? 0 : limit.usedPercent
}

/**
 * Whether one of Jo's saved Claude accounts can take a reply: the active one, or with automatic
 * switching on, any account not switched off. An account has room unless its sign-in is dead or a
 * window it last read is full and not yet reset; one with no reading counts as having room. Null
 * when there is nothing to tell by: claude-swap isn't installed or has read no accounts.
 */
export function claudeAccountsHaveRoom(pool: ClaudeAccountPool, nowMs: number): boolean | null {
  if (!pool.installed) return null
  const usable = pool.accounts.filter((account) => account.active || (pool.enabled && !account.disabled))
  if (usable.length === 0) return null
  return usable.some((account) => !account.needsSignIn && account.limits.every((limit) => usedNow(limit, nowMs) < 100))
}

export type ClaudeCheckSources = {
  readProviderStatus: () => Promise<{ connected: boolean }>
  /** Jo's saved accounts as the account switcher last read them. */
  accounts: () => Promise<ClaudeAccountPool>
  /** How many chats wait for usage now, the one sign left when no accounts can be read. */
  chatsWaitingForUsage: () => number
  now?: () => number
}

/** Claude: signed in with its host up, and an account with room (claudeAccountsHaveRoom). */
export async function checkClaude(sources: ClaudeCheckSources): Promise<ModelCheck> {
  let connected: boolean
  try {
    connected = (await sources.readProviderStatus()).connected
  } catch (error) {
    const reason = errorMessage(error)
    return { canStart: false, why: reason === CLAUDE_HOST_DOWN_MESSAGE ? reason : `Claude can't run on this computer right now: ${reason}` }
  }
  if (!connected) return { canStart: false, why: CLAUDE_SIGNED_OUT_MESSAGE }
  return {
    canStart: true,
    hasRoom: async () => {
      const pool = await sources.accounts().catch(() => null)
      const room = pool ? claudeAccountsHaveRoom(pool, sources.now?.() ?? Date.now()) : null
      return room ?? sources.chatsWaitingForUsage() === 0
    },
  }
}

// ── Codex ──

/**
 * Whether Codex's own usage read (account/rateLimits/read) leaves room for a reply. The account's
 * permission for ordinary usage decides when the read has it; without it, a reached limit, a spend
 * cap, or a window full and not yet reset. Credits carry on past a limit.
 */
export function codexHasRoom(payload: unknown, nowMs: number): boolean {
  const read = asRecord(payload)
  const snapshot = asRecord(read?.rateLimits)
  const credits = asRecord(snapshot?.credits)
  if (credits?.unlimited === true) return true
  const paid = credits?.hasCredits === true
  if (snapshot?.spendControlReached === true) return false
  if (read?.ordinaryUsageAllowed === true) return true
  if (read?.ordinaryUsageAllowed === false) return paid
  if (typeof snapshot?.rateLimitReachedType === 'string' && snapshot.rateLimitReachedType) return paid
  const full = [snapshot?.primary, snapshot?.secondary].some((value) => {
    const window = asRecord(value)
    if (typeof window?.usedPercent !== 'number' || window.usedPercent < 100) return false
    return typeof window.resetsAt !== 'number' || window.resetsAt * 1000 > nowMs
  })
  return full ? paid : true
}

export type CodexCheckSources = {
  /** account/read: who is signed in to Codex. */
  readAccount: () => Promise<unknown>
  /** account/rateLimits/read. */
  readRateLimits: () => Promise<unknown>
  now?: () => number
}

/** Codex: signed in, and not at its rate limit (codexHasRoom). A usage read that fails proves nothing either way. */
export async function checkCodex(sources: CodexCheckSources): Promise<ModelCheck> {
  let account: Record<string, unknown> | null
  try {
    account = asRecord(await sources.readAccount())
  } catch (error) {
    return { canStart: false, why: `Codex can't run on this computer right now: ${errorMessage(error)}` }
  }
  if (!asRecord(account?.account) && account?.requiresOpenaiAuth !== false) return { canStart: false, why: CODEX_SIGNED_OUT_MESSAGE }
  return {
    canStart: true,
    hasRoom: async () => {
      const limits = await sources.readRateLimits().catch(() => null)
      return limits === null || codexHasRoom(limits, sources.now?.() ?? Date.now())
    },
  }
}

// ── OpenCode ──

/**
 * Whether a recent limit failure rules the model out: any on its provider in the last 30 minutes,
 * since credit and rate limits hold for a provider's whole account, except a budget set on one model.
 */
export function openCodeLimited(model: string, failures: readonly OpenCodeLimitFailure[], nowMs: number): boolean {
  const ref = parseModelId(model)
  if (!ref) return false
  return failures.some((failure) => nowMs - failure.atMs < OPENCODE_LIMIT_MEMORY_MS
    && failure.providerID === ref.providerID
    && (failure.type !== 'provider.model-budget-limit' || failure.modelID === ref.id))
}

export type OpenCodeCheckSources = {
  readProviderStatus: () => Promise<{ connected: boolean; notice: string | null }>
  /** The models OpenCode lists now, whose providers are connected. */
  listModels: () => Promise<Array<Record<string, unknown>>>
  limitFailures: () => readonly OpenCodeLimitFailure[]
  now?: () => number
}

/** OpenCode: its service answers, it lists the model (its provider is connected), and no recent limit failure. */
export async function checkOpenCode(model: string, sources: OpenCodeCheckSources): Promise<ModelCheck> {
  const status = await sources.readProviderStatus().catch((error: unknown) => ({ connected: false, notice: errorMessage(error) }))
  if (!status.connected) return { canStart: false, why: status.notice || "OpenCode isn't running on this computer. Open the OpenCode app, then try again." }
  const listed = (await sources.listModels().catch(() => [])).some((row) => row.id === model)
  if (!listed) return { canStart: false, why: `OpenCode can't run ${parseModelId(model)?.id ?? model} now: connect its provider in Settings › OpenCode, then try again.` }
  return { canStart: true, hasRoom: async () => !openCodeLimited(model, sources.limitFailures(), sources.now?.() ?? Date.now()) }
}

/** Each agent's check, so one call checks any model. */
export function createModelChecks(sources: { claude: ClaudeCheckSources; codex: CodexCheckSources; opencode: OpenCodeCheckSources }): (model: string) => Promise<ModelCheck> {
  return (model) => {
    const agent = agentForModel(model)
    if (agent === 'Claude') return checkClaude(sources.claude)
    if (agent === 'OpenCode') return checkOpenCode(model, sources.opencode)
    return checkCodex(sources.codex)
  }
}
