import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { getClaudeAccounts, getProviderStatuses, type ProviderStatuses } from '../api/providerAccounts'
import type { ClaudeAccountPool } from '../types/claudeAccounts'
import { providerHealthProblems, type ProviderHealthInput } from '../utils/providerHealth'

/**
 * Whether Codex and Claude can run chats, for the inbox's health card and the bell's amber mark.
 * Read once with the page, whenever the inbox opens, every few minutes while it stays open, and
 * after an account changes. Only the cheap reads: without `force` the server answers from its
 * caches. One copy for the page.
 */

const POLL_MS = 3 * 60_000

const statuses = ref<ProviderStatuses | null>(null)
const accounts = ref<ClaudeAccountPool | null>(null)
let reading: Promise<void> | null = null

/** A read that fails keeps what was known: a phone that lost its connection learns nothing about the Mac. */
export function refreshProviderHealth(): Promise<void> {
  reading ??= (async () => {
    const [nextStatuses, nextAccounts] = await Promise.allSettled([getProviderStatuses(), getClaudeAccounts()])
    if (nextStatuses.status === 'fulfilled') statuses.value = nextStatuses.value
    if (nextAccounts.status === 'fulfilled') accounts.value = nextAccounts.value
  })().finally(() => { reading = null })
  return reading
}

/**
 * Who is signed in, for the round button with Jo's initial that opens Settings: Claude's account,
 * else Codex's. Empty until the providers answer, or when neither is signed in.
 */
export function useAccountIdentity() {
  if (!statuses.value) void refreshProviderHealth()
  const email = computed(() => statuses.value?.claude.email || statuses.value?.codex.email || '')
  return { email, initial: computed(() => email.value.trim().charAt(0).toLocaleUpperCase()) }
}

export function useProviderHealth(options: { open: Ref<boolean>; inUse: Ref<ProviderHealthInput['inUse']> }) {
  let timer: ReturnType<typeof setInterval> | null = null
  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
  }
  watch(options.open, (open) => {
    stop()
    if (!open) return
    void refreshProviderHealth()
    timer = setInterval(() => { void refreshProviderHealth() }, POLL_MS)
  })
  onBeforeUnmount(stop)
  if (!statuses.value) void refreshProviderHealth()

  return {
    /** What is wrong, one entry per provider at most; empty when all is well. */
    problems: computed(() => providerHealthProblems({ statuses: statuses.value, accounts: accounts.value, inUse: options.inUse.value })),
  }
}
