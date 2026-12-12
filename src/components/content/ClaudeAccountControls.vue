<template>
  <section class="claude-accounts" aria-label="Saved Claude accounts">
    <header>Claude accounts <span v-if="pool">{{ pool.accounts.length }} saved</span></header>
    <template v-if="pool?.installed">
      <label class="account-label" for="claude-active-account">Account for all Claude chats</label>
      <select id="claude-active-account" aria-label="Active Claude account" :value="pool.pendingAccountNumber ?? pool.activeAccountNumber ?? ''" :disabled="disabled || pool.switching || !pool.accounts.length" @change="emit('switch', Number(($event.target as HTMLSelectElement).value))">
        <option value="" disabled>Save your current login first</option>
        <option v-for="account in pool.accounts" :key="account.number" :value="account.number" :disabled="account.needsSignIn && !account.active">
          {{ account.alias || account.email }}{{ account.active ? ' · active' : '' }}{{ account.needsSignIn ? ' · sign in again' : '' }}
        </option>
      </select>
      <label class="auto-row">
        <input type="checkbox" aria-label="Automatically switch Claude accounts" :checked="pool.enabled" :disabled="disabled || pool.switching" @change="emit('configure', ($event.target as HTMLInputElement).checked, pool.threshold)">
        <span>Auto switch at</span>
        <select aria-label="Claude automatic switch threshold" :value="pool.threshold" :disabled="disabled || pool.switching" @change="emit('configure', pool.enabled, Number(($event.target as HTMLSelectElement).value))">
          <option v-for="threshold in thresholds" :key="threshold" :value="threshold">{{ threshold }}% used</option>
        </select>
      </label>
      <div class="account-actions">
        <button type="button" :disabled="disabled || pool.switching || !connected" @click="emit('save')">Save current login</button>
        <button type="button" :disabled="disabled || pool.switching" @click="emit('add')">Add another account</button>
      </div>
      <p v-if="pool.notice" class="account-notice" role="status">{{ pool.notice }}</p>
      <details v-if="pool.accounts.length" class="account-usage">
        <summary>Manage saved accounts<span v-if="expiredCount" class="needs-sign-in"> · {{ expiredCount }} need sign-in</span></summary>
        <div v-for="account in pool.accounts" :key="account.number" class="saved-account">
          <div class="saved-account-header" :class="{ 'is-confirming': removeConfirm === account.number }">
            <strong>{{ account.alias || account.email }}</strong>
            <button type="button" :aria-label="`${account.disabled ? 'Enable' : 'Disable'} automatic switching for ${account.email}`" :disabled="disabled || pool.switching" @click="emit('set-enabled', account.number, account.disabled)">{{ account.disabled ? 'Enable auto' : 'Disable auto' }}</button>
            <button type="button" :aria-label="`${removeConfirm === account.number ? 'Confirm remove' : 'Remove'} ${account.email}`" :disabled="disabled || pool.switching" @click="removeAccount(account.number)">{{ removeConfirm === account.number ? 'Confirm remove' : 'Remove' }}</button>
            <button v-if="removeConfirm === account.number" type="button" @click="removeConfirm = null">Cancel</button>
          </div>
          <span v-if="removeConfirm === account.number">Removes the saved login from switching. Keeps your chats and current sign-in.</span>
          <span v-if="account.disabled">Excluded from auto switch</span>
          <template v-if="account.needsSignIn">
            <span class="needs-sign-in">Sign-in expired. Sign in to this account again to use it.</span>
            <button type="button" class="sign-in-again" :disabled="disabled || pool.switching" @click="emit('add')">Sign in again</button>
          </template>
          <template v-else>
            <span v-if="account.usageIsStale || account.usageError">Usage at the last check{{ usageCheckProblem(account) }}</span>
            <template v-if="account.limits.length">
              <div v-for="limit in account.limits" :key="limit.label" class="limit">
                <span>{{ limit.label }} · {{ Math.round(100 - limit.usedPercent) }}% left</span>
                <progress max="100" :value="100 - limit.usedPercent" :aria-label="`${account.email} ${limit.label} remaining`" />
              </div>
            </template>
            <span v-else>Usage unavailable</span>
          </template>
        </div>
      </details>
    </template>
    <p v-else>Install claude-swap on this computer to save and switch Claude accounts.</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ClaudeAccountPool, ClaudeSavedAccount } from '../../types/claudeAccounts'
const props = defineProps<{ pool: ClaudeAccountPool | null; disabled: boolean; connected: boolean }>()
const emit = defineEmits<{
  switch: [number: number]
  configure: [enabled: boolean, threshold: number]
  save: []
  add: []
  'set-enabled': [number: number, enabled: boolean]
  remove: [number: number]
}>()
const removeConfirm = ref<number | null>(null)
function removeAccount(number: number): void {
  if (removeConfirm.value !== number) { removeConfirm.value = number; return }
  removeConfirm.value = null
  emit('remove', number)
}
function usageCheckProblem(account: ClaudeSavedAccount): string {
  if (account.usageRateLimited) return ' · usage checks paused for a while (rate limited, error 429)'
  if (account.usageError === 'http-403') return ' · usage check refused (error 403): the plan may have lapsed'
  return account.usageError ? ` · usage check failed (${account.usageError})` : ''
}
const expiredCount = computed(() => props.pool?.accounts.filter((account) => account.needsSignIn).length ?? 0)
const thresholds = computed(() => [...new Set([75, 80, 90, 95, 99, props.pool?.threshold ?? 90])].sort((a, b) => a - b))
</script>

<style scoped>
@reference "tailwindcss";
.claude-accounts { @apply rounded-2xl p-3 text-[12px]; background: var(--surface-card); box-shadow: 0 0 0 1px var(--border-subtle); color: var(--text-primary); }
header { @apply mb-2 flex justify-between gap-2 text-[12.5px] leading-5 font-medium; color: var(--text-tertiary); }
header span { @apply text-[11px] font-normal; color: var(--text-tertiary); }
.account-label { @apply mb-1 block text-[11px]; color: var(--text-secondary); }
select { @apply min-w-0 rounded-[10px] border-0 px-2 py-1.5 text-[12px] disabled:opacity-50; max-width: 100%; background: var(--surface-muted); color: var(--text-primary); }
#claude-active-account { @apply w-full; }
.auto-row { @apply my-2 flex items-center gap-1.5 text-[11.5px]; color: var(--text-secondary); }
.auto-row select { @apply ml-auto; }
input { @apply shrink-0; accent-color: var(--text-primary); }
p { @apply m-0 text-[11px] leading-4; color: var(--text-tertiary); }
.account-actions { @apply my-2 flex flex-wrap gap-1.5; }
button { @apply rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium disabled:opacity-50; background: var(--surface-active); color: var(--text-primary); }
button:hover { background: var(--surface-hover); }
.account-notice { @apply mt-1; }
.account-usage { @apply mt-2 text-[11.5px]; color: var(--text-secondary); }
summary { @apply cursor-pointer; }
.saved-account { @apply mt-2.5 pt-1; }
.saved-account strong { @apply block break-all font-medium; color: var(--text-primary); }
.saved-account-header { @apply flex flex-wrap items-center justify-between gap-1; }
.saved-account-header strong { @apply min-w-0 flex-1; }
.saved-account-header button { @apply shrink-0; }
.saved-account-header.is-confirming { @apply justify-start; }
.saved-account-header.is-confirming strong { @apply basis-full; }
.saved-account > span { @apply block; color: var(--text-tertiary); }
.saved-account > span.needs-sign-in, summary .needs-sign-in { color: var(--status-danger); }
.sign-in-again { @apply mt-1; }
.limit { @apply mt-1; }
.limit span { color: var(--text-tertiary); }
progress { @apply mt-0.5 block h-1 w-full overflow-hidden rounded-full border-0; }
progress::-webkit-progress-bar { background: var(--surface-active); border-radius: 9999px; }
progress::-webkit-progress-value { background: var(--text-secondary); border-radius: 9999px; }
progress::-moz-progress-bar { background: var(--text-secondary); border-radius: 9999px; }
</style>
