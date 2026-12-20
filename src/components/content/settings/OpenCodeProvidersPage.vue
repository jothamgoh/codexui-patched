<template>
  <section class="opencode-providers" aria-label="Model providers" data-opencode-providers>
    <p class="settings-caption">Connect a provider to use its models in OpenCode chats. Its models show in the model picker once it's connected.</p>

    <template v-if="status && !status.connected">
      <p class="settings-error" role="alert">{{ notRunning }}</p>
      <div class="opencode-providers-actions">
        <button type="button" class="opencode-providers-button" :disabled="loading" @click="void retry()">{{ loading ? 'Checking…' : 'Try again' }}</button>
      </div>
    </template>

    <template v-else>
      <label class="opencode-providers-search">
        <Search aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          placeholder="Search providers"
          aria-label="Search providers"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          enterkeyhint="search"
        >
      </label>

      <p v-if="loadError" class="settings-error" role="alert">{{ loadError }}</p>
      <p v-else-if="!integrations" class="settings-caption">Loading providers…</p>

      <div v-if="connected.length > 0" class="settings-section">
        <p class="settings-label">Connected</p>
        <div class="settings-group">
          <SettingsRow
            v-for="integration in connected"
            :key="integration.id"
            kind="link"
            :title="integration.name"
            :description="integrationLine(integration)"
            @open="emit('open', integration.id)"
          />
        </div>
      </div>

      <div v-if="others.length > 0" class="settings-section">
        <p class="settings-label">{{ connected.length > 0 || query.trim() ? 'More providers' : 'Providers' }}</p>
        <div class="settings-group">
          <SettingsRow
            v-for="integration in others"
            :key="integration.id"
            kind="link"
            :title="integration.name"
            :description="integrationLine(integration)"
            @open="emit('open', integration.id)"
          />
        </div>
      </div>

      <p v-if="integrations && visible.length === 0 && query.trim()" class="settings-caption">No provider matches “{{ query.trim() }}”.</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search } from '@lucide/vue'
import { useOpenCodeProviders } from '../../../composables/useOpenCodeProviders'
import { refreshProviderHealth, useOpenCodeStatus } from '../../../composables/useProviderHealth'
import { integrationLine, isConnected, visibleIntegrations } from '../../../utils/opencodeIntegrations'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * Settings › Model providers: every provider OpenCode can run models from, connected ones first,
 * with a search, since there are hundreds. A tap opens the provider's page, where Jo connects it.
 */
const emit = defineEmits<{ (event: 'open', integrationId: string): void }>()

const status = useOpenCodeStatus()
const { integrations, loading, loadError, refresh } = useOpenCodeProviders()
void refresh()

const query = ref('')
const visible = computed(() => visibleIntegrations(integrations.value ?? [], query.value))
const connected = computed(() => visible.value.filter(isConnected))
const others = computed(() => visible.value.filter((integration) => !isConnected(integration)))

const notRunning = computed(() => status.value?.notice
  || "OpenCode isn't running on this Mac, so its providers can't be read. Open the OpenCode app, then try again.")

async function retry(): Promise<void> {
  await refreshProviderHealth(true)
  await refresh()
}
</script>

<style scoped>
.opencode-providers {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.opencode-providers-search {
  position: sticky;
  z-index: 1;
  top: 44px;
  display: flex;
  min-height: 44px;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle), 0 6px 12px -8px var(--surface-sheet);
  color: var(--text-tertiary);
}

.opencode-providers-search :deep(svg) {
  width: 18px;
  height: 18px;
  flex: none;
}

.opencode-providers-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 16px;
}

.opencode-providers-search:focus-within {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.opencode-providers-actions {
  display: flex;
  padding: 0 16px;
}

.opencode-providers-button {
  display: inline-flex;
  min-height: 40px;
  align-items: center;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-size: 15px;
}

.opencode-providers-button:disabled {
  opacity: 0.5;
}
</style>
