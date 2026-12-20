import { computed, ref } from 'vue'
import { getOpenCodeIntegrations } from '../api/opencodeProviders'
import type { OpenCodeIntegration } from '../utils/opencodeIntegrations'

/**
 * The providers Jo can connect to OpenCode, for Settings › Model providers and a provider's own
 * page. Read when the list opens and after each change. One copy for the page, so the provider
 * page sees what the list read.
 */

const integrations = ref<OpenCodeIntegration[] | null>(null)
const loading = ref(false)
const loadError = ref('')
/** The provider whose page is open. */
const openId = ref('')
let reading: Promise<void> | null = null

export function refreshOpenCodeIntegrations(): Promise<void> {
  reading ??= (async () => {
    loading.value = true
    try {
      integrations.value = await getOpenCodeIntegrations()
      loadError.value = ''
    } catch (error) {
      loadError.value = error instanceof Error ? error.message : "Couldn't read OpenCode's providers."
    }
  })().finally(() => {
    reading = null
    loading.value = false
  })
  return reading
}

/** Puts one provider's fresh state in the list, as connecting by key returns it. */
export function replaceOpenCodeIntegration(next: OpenCodeIntegration): void {
  if (!integrations.value) return
  integrations.value = integrations.value.map((integration) => (integration.id === next.id ? next : integration))
}

export function useOpenCodeProviders() {
  return {
    integrations,
    loading: computed(() => loading.value),
    loadError: computed(() => loadError.value),
    openId,
    openIntegration: computed(() => integrations.value?.find((integration) => integration.id === openId.value) ?? null),
    refresh: refreshOpenCodeIntegrations,
  }
}
