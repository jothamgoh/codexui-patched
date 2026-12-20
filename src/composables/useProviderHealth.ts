import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { getClaudeAccounts, getProviderStatuses, type ProviderStatuses } from '../api/providerAccounts'
import type { ClaudeAccountPool } from '../types/claudeAccounts'
import { providerHealthProblems, type ProviderHealthInput } from '../utils/providerHealth'

/**
 * Whether Codex, Claude and OpenCode can run chats, for This Mac in Chats and the Chats tab's amber dot. Read
 * once with the page, whenever Chats shows, every few minutes while it does, as the app comes back
 * to the front, and after an account changes. Only the cheap reads: without `force` the server
 * answers from its caches; Check again forces a fresh one. One copy for the page.
 */

const POLL_MS = 3 * 60_000

const statuses = ref<ProviderStatuses | null>(null)
const accounts = ref<ClaudeAccountPool | null>(null)
/** When the providers last answered. */
const checkedAt = ref<number | null>(null)
const checking = ref(false)
let reading: Promise<void> | null = null

/** A read that fails keeps what was known: a phone that lost its connection learns nothing about the Mac. */
export function refreshProviderHealth(force = false): Promise<void> {
  reading ??= (async () => {
    checking.value = true
    const [nextStatuses, nextAccounts] = await Promise.allSettled([getProviderStatuses(force), getClaudeAccounts()])
    if (nextStatuses.status === 'fulfilled') {
      statuses.value = nextStatuses.value
      checkedAt.value = Date.now()
    }
    if (nextAccounts.status === 'fulfilled') accounts.value = nextAccounts.value
  })().finally(() => {
    reading = null
    checking.value = false
  })
  return reading
}

/**
 * Who is signed in, for the round button with Jo's initial that opens Settings and the desktop
 * sidebar's account line: Claude's account, else Codex's, with that account's organization. Empty
 * until the providers answer, or when neither is signed in.
 */
export function useAccountIdentity() {
  if (!statuses.value) void refreshProviderHealth()
  const account = computed(() => (statuses.value?.claude.email ? statuses.value.claude : statuses.value?.codex.email ? statuses.value.codex : null))
  const email = computed(() => account.value?.email || '')
  return {
    email,
    organization: computed(() => account.value?.organization || ''),
    initial: computed(() => email.value.trim().charAt(0).toLocaleUpperCase()),
  }
}

/**
 * OpenCode's service on this Mac, for Settings' Model providers row: null until the providers
 * answer, and on a server without OpenCode chats.
 */
export function useOpenCodeStatus() {
  if (!statuses.value) void refreshProviderHealth()
  return computed(() => statuses.value?.opencode ?? null)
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
  }, { immediate: true })
  onBeforeUnmount(stop)
  if (!statuses.value && !options.open.value) void refreshProviderHealth()

  return {
    /** What is wrong, one entry per provider at most; empty when all is well. */
    problems: computed(() => providerHealthProblems({ statuses: statuses.value, accounts: accounts.value, inUse: options.inUse.value })),
    /** When the providers last answered; null before they have. */
    checkedAt: computed(() => checkedAt.value),
    checking: computed(() => checking.value),
    /** Check again: a fresh read, not the server's cached one. */
    checkAgain: () => refreshProviderHealth(true),
  }
}
