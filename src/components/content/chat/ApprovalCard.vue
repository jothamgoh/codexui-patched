<script setup lang="ts">
import { computed, ref } from 'vue'
import { Ellipsis, LockKeyhole } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { UiServerRequest } from '../../../types/codex'
import type { ApprovalDecision } from './workLog'

const props = defineProps<{
  request: UiServerRequest
  agentName: string
  /** The command to run, for command approvals. */
  command: string
  /** What the command does, when the agent said so. */
  description: string
}>()

const emit = defineEmits<{ respond: [decision: ApprovalDecision] }>()

const moreOpen = ref(false)
const params = computed(() => {
  const value = props.request.params
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
})
const sending = computed(() => props.request.replyState === 'sending')

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const title = computed(() => {
  const method = props.request.method
  if (method === 'item/commandExecution/requestApproval') return `Let ${props.agentName} run this command?`
  if (method === 'item/fileChange/requestApproval') return `Let ${props.agentName} edit these files?`
  if (params.value.permissionKind === 'computerUse') return text(params.value.title) || `Let ${props.agentName} control this Mac?`
  return `Let ${props.agentName} use these permissions?`
})
const reason = computed(() => text(params.value.reason) || props.description)
const folder = computed(() => {
  const cwd = text(params.value.cwd)
  return cwd ? cwd.replace(/\/+$/u, '').split('/').at(-1) ?? '' : ''
})
const grantRoot = computed(() => text(params.value.grantRoot))

function allows(decision: ApprovalDecision): boolean {
  const available = params.value.availableDecisions
  // Older servers do not list decisions; policy amendments need their own review, so never widen.
  return !Array.isArray(available) || available.includes(decision)
}

/** The outline button says no: Decline, or Cancel when the request offers no plain decline. */
const refusal = computed<ApprovalDecision | null>(() => allows('decline') ? 'decline' : allows('cancel') ? 'cancel' : null)
const moreChoices = computed(() => [
  ...(allows('acceptForSession') ? [{ decision: 'acceptForSession' as const, label: 'Allow for this chat', detail: 'Don’t ask again for this in this chat.' }] : []),
  ...(allows('cancel') && refusal.value !== 'cancel' ? [{ decision: 'cancel' as const, label: 'Cancel', detail: `Decline, and stop ${props.agentName}’s reply.` }] : []),
])

function respond(decision: ApprovalDecision): void {
  moreOpen.value = false
  if (sending.value) return
  emit('respond', decision)
}
</script>

<template>
  <article class="approval-card" :aria-label="title" :aria-busy="sending" data-approval-card>
    <LockKeyhole class="approval-lock" aria-hidden="true" />
    <h3 class="approval-title">{{ title }}</h3>
    <p v-if="reason" class="approval-reason">{{ reason }}</p>
    <div v-if="command" class="approval-code">
      <p class="approval-code-label">
        <span>Command</span>
        <span v-if="folder" class="approval-code-folder">in {{ folder }}</span>
      </p>
      <pre class="approval-code-text">{{ command }}</pre>
    </div>
    <p v-if="grantRoot" class="approval-reason">Wants to write to {{ grantRoot }}</p>
    <p v-if="request.replyError" class="approval-error" role="alert">{{ request.replyError }}</p>
    <div class="approval-actions">
      <button
        v-if="moreChoices.length > 0"
        type="button"
        class="approval-more"
        aria-label="More choices"
        :disabled="sending"
        data-approval-more
        @click="moreOpen = true"
      >
        <Ellipsis aria-hidden="true" />
      </button>
      <button v-if="refusal" type="button" class="approval-button" :disabled="sending" @click="respond(refusal)">
        {{ refusal === 'decline' ? 'Decline' : 'Cancel' }}
      </button>
      <button v-if="allows('accept')" type="button" class="approval-button approval-button--primary" :disabled="sending" @click="respond('accept')">
        {{ sending ? 'Sending…' : 'Allow once' }}
      </button>
    </div>

    <BottomSheet v-model:open="moreOpen" title="More choices" hide-header>
      <div class="approval-choices" role="menu">
        <button
          v-for="choice in moreChoices"
          :key="choice.decision"
          type="button"
          role="menuitem"
          class="approval-choice"
          @click="respond(choice.decision)"
        >
          <span class="approval-choice-label">{{ choice.label }}</span>
          <span class="approval-choice-detail">{{ choice.detail }}</span>
        </button>
      </div>
    </BottomSheet>
  </article>
</template>

<style scoped>
.approval-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  min-width: 0;
  padding: 20px 20px 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle), 0 2px 8px rgba(20, 20, 19, 0.05);
  color: var(--text-primary);
}

/* Duet's dark card needs no outline: it is lighter than the page. */
:global(html[data-theme='dark']) .approval-card {
  box-shadow: none;
}

.approval-lock {
  width: 20px;
  height: 20px;
  stroke-width: 1.75;
  color: var(--text-secondary);
}

.approval-title {
  margin: 4px 0 0;
  font-size: 1.125rem;
  font-weight: 600;
  line-height: 1.35;
}

.approval-reason {
  margin: 0;
  color: var(--text-secondary);
  font-size: 1rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.approval-code {
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--surface-hover);
}

.approval-code-label {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 4px;
  color: var(--text-tertiary);
  font-size: 0.875rem;
}

.approval-code-folder {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.approval-code-text {
  max-height: 40dvh;
  margin: 0;
  overflow: auto;
  color: var(--text-primary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.9375rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.approval-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 0.9375rem;
}

.approval-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}

.approval-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-right: auto;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

.approval-more :deep(svg) {
  width: 20px;
  height: 20px;
}

.approval-button {
  min-height: 44px;
  padding: 0 20px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-primary);
  font-size: 1rem;
  font-weight: 500;
}

.approval-button--primary {
  border-color: var(--surface-inverse);
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.approval-button:disabled,
.approval-more:disabled {
  opacity: 0.55;
}

.approval-button:not(:disabled):active,
.approval-more:not(:disabled):active {
  opacity: 0.75;
}

.approval-button:focus-visible,
.approval-more:focus-visible,
.approval-choice:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.approval-choices {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  margin: 4px 0;
  border-radius: 16px;
  background: var(--surface-card);
}

.approval-choice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-height: 56px;
  padding: 10px 18px;
  text-align: left;
}

.approval-choice + .approval-choice {
  border-top: 1px solid var(--border-subtle);
}

.approval-choice:active {
  background: var(--surface-hover);
}

.approval-choice-label {
  color: var(--text-primary);
  font-size: 1rem;
}

.approval-choice-detail {
  color: var(--text-tertiary);
  font-size: 0.875rem;
}
</style>
