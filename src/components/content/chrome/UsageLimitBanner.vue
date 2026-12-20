<template>
  <p v-if="warning" class="usage-limit-banner" role="status">
    <span>You've used {{ warning.percent }}% of your {{ warning.window ? `${warning.window} ` : '' }}limit</span>
    <span class="usage-limit-banner-separator" aria-hidden="true">·</span>
    <button type="button" class="usage-limit-banner-link" @click="emit('see-usage')">See usage</button>
  </p>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AccountRateLimitsState } from '../../../api/codexGateway'
import type { RateLimitWindow } from '../../../api/appServerDtos'
import { getClaudeUsage, type ClaudeUsage } from '../../../api/providerAccounts'
import type { ChatProvider } from '../../../utils/chatProvider'
import { claudeLimitWindowMinutes, usageWarning, type UsageLimit } from '../../../utils/phoneChrome'
import { createVisibilityAwareInterval } from '../../../utils/visibilityAwareInterval'

/**
 * Claude Duet's usage line above the composer: "You've used 90% of your 5-hour limit · See usage",
 * once the chat's provider passes 80% of a limit. Codex limits come from the app's rate-limit
 * state; Claude's from the same usage read as the sidebar. Nothing shows without data.
 */
const props = defineProps<{
  provider: ChatProvider
  codexRateLimits: AccountRateLimitsState | null
}>()

const emit = defineEmits<{ 'see-usage': [] }>()

const CLAUDE_USAGE_REFRESH_MS = 5 * 60_000
const claudeUsage = ref<ClaudeUsage | null>(null)
let claudeRequest = 0

async function refreshClaudeUsage(): Promise<void> {
  if (props.provider !== 'anthropic') return
  const request = ++claudeRequest
  try {
    const usage = await getClaudeUsage()
    if (request === claudeRequest) claudeUsage.value = usage
  } catch {
    // Signed out, or the usage read failed: show nothing rather than a guess.
    if (request === claudeRequest) claudeUsage.value = null
  }
}

const refresher = createVisibilityAwareInterval(() => { void refreshClaudeUsage() }, CLAUDE_USAGE_REFRESH_MS)
onMounted(() => refresher.start())
onBeforeUnmount(() => refresher.stop())
watch(() => props.provider, () => { void refreshClaudeUsage() })

const limits = computed<UsageLimit[]>(() => {
  // OpenCode's providers bill per use, with no plan limits to warn about.
  if (props.provider === 'opencode') return []
  if (props.provider === 'anthropic') {
    return (claudeUsage.value?.limits ?? []).map((limit) => ({
      windowMinutes: claudeLimitWindowMinutes(limit.label),
      usedPercent: limit.usedPercent,
    }))
  }
  const state = props.codexRateLimits
  const snapshots = Object.values(state?.byLimitId ?? {})
  if (snapshots.length === 0 && state?.defaultSnapshot) snapshots.push(state.defaultSnapshot)
  return snapshots.flatMap((snapshot) => [snapshot.primary, snapshot.secondary])
    .filter((window): window is RateLimitWindow => window !== null)
    .map((window) => ({ windowMinutes: window.windowDurationMins, usedPercent: window.usedPercent }))
})

const warning = computed(() => usageWarning(limits.value))
</script>

<style scoped>
.usage-limit-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 6px;
  width: 100%;
  max-width: calc(var(--chat-column-width) + 2.5rem);
  margin: 0 auto 8px;
  padding: 0 calc(1.25rem + 14px);
  font-size: 13px;
  line-height: 18px;
  color: var(--text-tertiary);
}

.usage-limit-banner-separator {
  color: var(--text-faint);
}

.usage-limit-banner-link {
  color: var(--accent);
  font-weight: 500;
}

.usage-limit-banner-link:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

@media (max-width: 767px) {
  .usage-limit-banner {
    padding: 0 22px;
  }
}
</style>
