<template>
  <section class="opencode-provider" :aria-label="integration?.name ?? 'Provider'" data-opencode-provider>
    <p v-if="!integration" class="settings-caption">{{ loading ? 'Loading…' : "This provider isn't in OpenCode's list any more." }}</p>

    <template v-else>
      <p v-if="doneNote" class="opencode-provider-done" role="status">{{ doneNote }}</p>

      <div v-if="integration.connections.length > 0" class="settings-section">
        <p class="settings-label">Connected</p>
        <div class="settings-group">
          <div v-for="connection in integration.connections" :key="connection.id" class="opencode-connection" data-opencode-connection>
            <span class="opencode-connection-copy">
              <span class="opencode-connection-title">{{ connection.label || integration.name }}</span>
              <span class="opencode-connection-line">{{ connectionLine(connection) }}</span>
            </span>
            <button
              v-if="!connection.active && integration.connections.length > 1"
              type="button"
              class="opencode-pill"
              :disabled="busy"
              @click="void activate(connection.id)"
            >Use this one</button>
            <button
              type="button"
              class="opencode-pill"
              :class="{ 'is-danger': confirmRemove === connection.id }"
              :disabled="busy"
              :aria-label="confirmRemove === connection.id ? `Confirm removing ${connection.label}` : `Remove ${connection.label}`"
              @click="void remove(connection.id)"
            >{{ confirmRemove === connection.id ? 'Remove?' : 'Remove' }}</button>
          </div>
        </div>
        <p v-if="integration.connections.length > 1" class="settings-caption">OpenCode uses one connection at a time, marked In use.</p>
      </div>

      <div v-for="(option, index) in options" :key="`${option.kind}-${index}`" class="settings-section">
        <p class="settings-label">{{ sectionLabel(option) }}</p>

        <form v-if="option.kind === 'key'" class="settings-group opencode-form" @submit.prevent="void saveKey()">
          <label class="opencode-field">
            <span class="opencode-field-label">{{ option.label }}</span>
            <input
              v-model="apiKey"
              type="password"
              :placeholder="`Paste your ${integration.name} key`"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              enterkeyhint="done"
              data-opencode-key
            >
          </label>
          <div class="opencode-form-actions">
            <button type="submit" class="opencode-pill is-primary" :disabled="busy || !apiKey.trim()">{{ busy && busyAction === 'key' ? 'Saving…' : 'Save' }}</button>
          </div>
        </form>

        <div v-else-if="option.kind === 'oauth'" class="settings-group opencode-form">
          <template v-if="signIn && signIn.methodID === option.methodID">
            <p class="opencode-form-text">{{ signIn.instructions || `Finish signing in to ${integration.name} on the page that opened.` }}</p>
            <p v-if="signIn.notice" class="opencode-form-text">{{ signIn.notice }}</p>
            <label v-if="signIn.wantsPaste" class="opencode-field">
              <span class="opencode-field-label">Code or address</span>
              <input
                v-model="pastedCode"
                type="text"
                placeholder="Paste what the sign-in page gave you"
                autocomplete="one-time-code"
                autocapitalize="off"
                spellcheck="false"
                data-opencode-code
              >
            </label>
            <div class="opencode-form-actions">
              <a class="opencode-link" :href="signIn.url" target="_blank" rel="noopener noreferrer">Open the sign-in page</a>
              <button type="button" class="opencode-pill" :disabled="busy" @click="void cancelSignIn()">Cancel</button>
              <button
                v-if="signIn.wantsPaste"
                type="button"
                class="opencode-pill is-primary"
                :disabled="busy || !pastedCode.trim()"
                @click="void finishSignIn()"
              >Finish</button>
            </div>
            <p v-if="!signIn.wantsPaste" class="opencode-form-text is-quiet" role="status">Waiting for the sign-in to finish…</p>
          </template>
          <template v-else>
            <label v-for="question in option.questions" :key="question.key" class="opencode-field">
              <span class="opencode-field-label">{{ question.label }}</span>
              <select v-if="question.kind === 'select'" v-model="answers[question.key]" class="opencode-select">
                <option v-for="choice in question.options" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
              </select>
              <input
                v-else
                v-model="answers[question.key]"
                type="text"
                :placeholder="question.placeholder"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
              >
            </label>
            <div class="opencode-form-actions">
              <button type="button" class="opencode-pill is-primary" :disabled="busy || Boolean(signIn)" @click="void startSignIn(option.methodID, option.questions)">{{ option.label }}</button>
            </div>
          </template>
        </div>

        <div v-else class="settings-group">
          <SettingsRow :title="option.label" :description="option.detail" />
        </div>
      </div>

      <p v-if="options.length === 0" class="settings-caption">OpenCode lists no way to connect {{ integration.name }}. Connect it in the OpenCode app on this Mac.</p>
      <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import {
  activateOpenCodeConnection,
  cancelOpenCodeSignIn,
  finishOpenCodeSignIn,
  getOpenCodeSignIn,
  removeOpenCodeConnection,
  saveOpenCodeKey,
  startOpenCodeSignIn,
} from '../../../api/opencodeProviders'
import { refreshOpenCodeIntegrations, replaceOpenCodeIntegration, useOpenCodeProviders } from '../../../composables/useOpenCodeProviders'
import { connectOptions, type ConnectOption, type FormQuestion, type OpenCodeConnection } from '../../../utils/opencodeIntegrations'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * Settings › Model providers › one provider, such as DeepSeek: its connections (switch which one
 * OpenCode uses, or remove one), and each way to connect it: an API key, kept masked, or a sign-in
 * in a new tab, with a box for the code when the provider hands one back. Ways CodexUI can't do
 * (an environment variable, the OpenCode app) say so. After a change the model list is read
 * again, so the provider's models show in the picker.
 */
const emit = defineEmits<{ (event: 'changed'): void }>()

const SIGN_IN_POLL_MS = 2000

type SignInState = { integrationId: string; methodID: string; attemptID: string; url: string; instructions: string; notice: string; wantsPaste: boolean }

const { openIntegration: integration, loading } = useOpenCodeProviders()
const options = computed(() => (integration.value ? connectOptions(integration.value) : []))

const apiKey = ref('')
const pastedCode = ref('')
const answers = reactive<Record<string, string>>({})
const signIn = ref<SignInState | null>(null)
const busy = ref(false)
const busyAction = ref<'key' | 'signIn' | 'connection' | ''>('')
const error = ref('')
const doneNote = ref('')
const confirmRemove = ref('')
let pollTimer: ReturnType<typeof setInterval> | null = null

const name = computed(() => integration.value?.name ?? 'The provider')

function sectionLabel(option: ConnectOption): string {
  const connectedAlready = (integration.value?.connections.length ?? 0) > 0
  if (option.kind === 'key') return connectedAlready ? 'Add another key' : 'Connect with an API key'
  if (option.kind === 'oauth') return connectedAlready ? 'Sign in again' : 'Connect by signing in'
  return 'Not available here'
}

function connectionLine(connection: OpenCodeConnection): string {
  const how = connection.method === 'key' ? 'API key' : connection.method === 'oauth' ? 'Sign-in' : connection.method
  return [connection.active ? 'In use' : '', how].filter(Boolean).join(' · ')
}

async function run(action: typeof busyAction.value, work: () => Promise<void>, failure: string): Promise<void> {
  busy.value = true
  busyAction.value = action
  error.value = ''
  try {
    await work()
  } catch (unknownError) {
    error.value = unknownError instanceof Error && unknownError.message ? unknownError.message : failure
  } finally {
    busy.value = false
    busyAction.value = ''
  }
}

async function connected(): Promise<void> {
  doneNote.value = `${name.value} is connected. Its models are in the model picker now.`
  await refreshOpenCodeIntegrations()
  emit('changed')
}

async function saveKey(): Promise<void> {
  const id = integration.value?.id
  const key = apiKey.value.trim()
  if (!id || !key) return
  await run('key', async () => {
    replaceOpenCodeIntegration(await saveOpenCodeKey(id, key))
    apiKey.value = ''
    await connected()
  }, `Couldn't save the ${name.value} key. Check it and try again.`)
}

async function startSignIn(methodID: string, questions: FormQuestion[]): Promise<void> {
  const id = integration.value?.id
  if (!id) return
  doneNote.value = ''
  // Open the tab while the tap still counts as one, or the browser blocks it once the address arrives.
  const tab = window.open('about:blank', '_blank')
  if (tab) tab.opener = null
  const answer = questions.length > 0 ? Object.fromEntries(questions.map((question) => [question.key, answers[question.key] ?? ''])) : undefined
  await run('signIn', async () => {
    try {
      const attempt = await startOpenCodeSignIn(id, methodID, answer)
      if (tab) tab.location.replace(attempt.url)
      signIn.value = {
        integrationId: id,
        methodID,
        attemptID: attempt.attemptID,
        url: attempt.url,
        instructions: attempt.instructions?.trim() ?? '',
        notice: attempt.notice?.trim() ?? '',
        wantsPaste: attempt.mode === 'code' || attempt.paste === true,
      }
      pastedCode.value = ''
      startPolling()
    } catch (startError) {
      tab?.close()
      throw startError
    }
  }, `Couldn't start signing in to ${name.value}. Try again.`)
}

function startPolling(): void {
  stopPolling()
  pollTimer = setInterval(() => { void poll() }, SIGN_IN_POLL_MS)
}

function stopPolling(): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}

async function poll(): Promise<void> {
  const attempt = signIn.value
  if (!attempt) return stopPolling()
  try {
    const state = await getOpenCodeSignIn(attempt.integrationId, attempt.attemptID)
    if (signIn.value !== attempt) return
    if (state.status === 'complete') {
      stopPolling()
      signIn.value = null
      await connected()
    } else if (state.status === 'failed') {
      stopPolling()
      signIn.value = null
      error.value = state.message?.trim() || `Signing in to ${name.value} didn't work. Try again.`
    }
  } catch {
    // A missed check is tried again in 2 seconds.
  }
}

async function finishSignIn(): Promise<void> {
  const attempt = signIn.value
  const code = pastedCode.value.trim()
  if (!attempt || !code) return
  await run('signIn', async () => {
    await finishOpenCodeSignIn(attempt.integrationId, attempt.attemptID, code)
    stopPolling()
    signIn.value = null
    pastedCode.value = ''
    await connected()
  }, `Couldn't finish signing in to ${name.value}. Check what you pasted and try again.`)
}

/** Stops a sign-in that is still open, so OpenCode doesn't wait for it. */
function abandonSignIn(): void {
  const attempt = signIn.value
  stopPolling()
  signIn.value = null
  if (attempt) void cancelOpenCodeSignIn(attempt.integrationId, attempt.attemptID).catch(() => {})
}

async function cancelSignIn(): Promise<void> {
  abandonSignIn()
  pastedCode.value = ''
}

async function activate(credentialID: string): Promise<void> {
  confirmRemove.value = ''
  await run('connection', async () => {
    await activateOpenCodeConnection(credentialID)
    await refreshOpenCodeIntegrations()
    emit('changed')
  }, "Couldn't switch connections. Try again.")
}

async function remove(credentialID: string): Promise<void> {
  if (confirmRemove.value !== credentialID) {
    confirmRemove.value = credentialID
    return
  }
  confirmRemove.value = ''
  doneNote.value = ''
  await run('connection', async () => {
    await removeOpenCodeConnection(credentialID)
    await refreshOpenCodeIntegrations()
    emit('changed')
  }, "Couldn't remove the connection. Try again.")
}

// A choice starts on its first option, as the select shows it.
watch(options, (list) => {
  for (const option of list) {
    if (option.kind !== 'oauth') continue
    for (const question of option.questions) {
      if (question.kind === 'select' && !answers[question.key]) answers[question.key] = question.options[0]?.value ?? ''
    }
  }
}, { immediate: true })

// Another provider's page starts clean.
watch(() => integration.value?.id, () => {
  abandonSignIn()
  apiKey.value = ''
  pastedCode.value = ''
  error.value = ''
  doneNote.value = ''
  confirmRemove.value = ''
})

onBeforeUnmount(abandonSignIn)
</script>

<style scoped>
.opencode-provider {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.opencode-provider-done {
  margin: 0;
  padding: 12px 16px;
  border-radius: 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 15px;
  line-height: 20px;
}

.opencode-connection {
  display: flex;
  min-height: 60px;
  align-items: center;
  gap: 8px;
  padding: 10px 12px 10px 16px;
  background: var(--surface-card);
}

.opencode-connection-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.opencode-connection-title {
  overflow: hidden;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.opencode-connection-line {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.opencode-form {
  gap: 0;
  background: var(--surface-card);
}

.opencode-form-text {
  margin: 0;
  padding: 14px 16px 0;
  color: var(--text-primary);
  font-size: 15px;
  line-height: 21px;
  overflow-wrap: anywhere;
}

.opencode-form-text.is-quiet {
  padding-bottom: 14px;
  color: var(--text-tertiary);
  font-size: 14px;
}

.opencode-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px 0;
}

.opencode-field-label {
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 20px;
}

.opencode-field input,
.opencode-select {
  min-height: 44px;
  padding: 0 12px;
  border: 0;
  border-radius: 12px;
  outline: none;
  background: var(--surface-hover);
  color: var(--text-primary);
  font-size: 16px;
}

.opencode-field input:focus-visible,
.opencode-select:focus-visible {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.opencode-form-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px 14px;
}

.opencode-link {
  margin-right: auto;
  color: var(--status-working);
  font-size: 15px;
  text-decoration: none;
}

.opencode-pill {
  display: inline-flex;
  min-height: 36px;
  flex: none;
  align-items: center;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 15px;
  white-space: nowrap;
}

.opencode-pill.is-primary {
  border-color: transparent;
  background: var(--text-primary);
  color: var(--surface-card);
}

.opencode-pill.is-danger {
  border-color: var(--status-danger);
  color: var(--status-danger);
}

.opencode-pill:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.opencode-pill:focus-visible,
.opencode-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
