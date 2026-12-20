import type { ProviderStatuses } from '../api/providerAccounts'
import type { ClaudeAccountPool } from '../types/claudeAccounts'

/**
 * Whether Codex, Claude and OpenCode can run chats, the way Duet shows its computers ("mac-mini · On").
 * The inbox only speaks up when something is wrong: all is well says nothing.
 */

export type ProviderHealthProblem = {
  provider: 'claude' | 'codex' | 'opencode'
  /** What is wrong, as the card's first line. */
  title: string
  /** Why, in one sentence without its full stop; '' when there is nothing to add. */
  detail: string
}

export type ProviderHealthInput = {
  /** GET /codex-api/providers; null until it has answered. */
  statuses: ProviderStatuses | null
  /** GET /codex-api/providers/claude/accounts; null until it has answered. */
  accounts: ClaudeAccountPool | null
  /** The providers Jo has chats with: one he never set up is not a problem. */
  inUse: { claude: boolean; codex: boolean; opencode?: boolean }
}

const MAX_DETAIL_LENGTH = 160

/**
 * A server message's first sentence, its reason without the advice after it, and without the
 * full stop: the card goes on with " · Accounts ›".
 */
export function firstSentence(text: string): string {
  const sentence = (text.replace(/\s+/gu, ' ').trim().split(/(?<=[.!?])\s/u)[0] ?? '').replace(/\.$/u, '')
  return sentence.length > MAX_DETAIL_LENGTH ? `${sentence.slice(0, MAX_DETAIL_LENGTH - 1).trimEnd()}…` : sentence
}

/**
 * At most one problem per provider, the one to fix first. For Claude: a dead saved sign-in on
 * the active account (only Jo can renew it), then a status read that failed (the server says
 * why, such as nobody being logged in to the Mac), then no account at all. While Claude is
 * signing in or switching accounts its status read is refused on purpose, so nothing shows.
 */
export function providerHealthProblems(input: ProviderHealthInput): ProviderHealthProblem[] {
  const { statuses, accounts, inUse } = input
  if (!statuses) return []
  const problems: ProviderHealthProblem[] = []
  const { claude, codex } = statuses
  if (inUse.claude && !accounts?.switching) {
    const expired = accounts?.accounts.some((account) => account.active && account.needsSignIn)
    if (expired) problems.push({ provider: 'claude', title: 'Claude needs you to sign in again', detail: 'Its saved sign-in has expired' })
    else if (!claude.connected && claude.notice) problems.push({ provider: 'claude', title: 'Claude is unreachable', detail: firstSentence(claude.notice) })
    else if (!claude.connected) problems.push({ provider: 'claude', title: "Claude isn't signed in", detail: '' })
  }
  if (inUse.codex && !codex.connected) {
    problems.push(codex.notice
      ? { provider: 'codex', title: 'Codex is unreachable', detail: firstSentence(codex.notice) }
      : { provider: 'codex', title: "Codex isn't signed in", detail: '' })
  }
  const opencode = statuses.opencode
  if (inUse.opencode && opencode && !opencode.connected) {
    problems.push({
      provider: 'opencode',
      title: "OpenCode isn't running",
      detail: opencode.notice ? firstSentence(opencode.notice) : 'Open the OpenCode app on this Mac',
    })
  }
  return problems
}
