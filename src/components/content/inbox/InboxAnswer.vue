<template>
  <div class="inbox-answer" :aria-busy="sending" data-inbox-answer>
    <template v-if="answer.kind === 'approval'">
      <div class="inbox-answer-card">
        <p class="inbox-answer-title">Let {{ answer.agent }} run this command?</p>
        <p v-if="answer.reason" class="inbox-answer-reason">{{ answer.reason }}</p>
        <div class="inbox-answer-code">
          <p class="inbox-answer-code-label">
            <span>Command</span>
            <span v-if="answer.folder" class="inbox-answer-folder">in {{ answer.folder }}</span>
          </p>
          <pre class="inbox-answer-command">{{ answer.command }}</pre>
        </div>
        <p v-if="error" class="inbox-answer-error" role="alert">{{ error }}</p>
        <div class="inbox-answer-actions">
          <button type="button" class="inbox-answer-link" @click="emit('openChat')">Open chat</button>
          <button v-if="answer.refusal" type="button" class="inbox-answer-button" :disabled="sending" @click="emit('respond', approvalReply(answer, answer.refusal))">
            {{ answer.refusal === 'decline' ? 'Decline' : 'Cancel' }}
          </button>
          <button type="button" class="inbox-answer-button is-primary" :disabled="sending" @click="emit('respond', approvalReply(answer, 'accept'))">
            {{ sending ? 'Sending…' : 'Allow once' }}
          </button>
        </div>
      </div>
    </template>
    <template v-else>
      <div class="inbox-answer-chips" role="group" :aria-label="answer.question">
        <button
          v-for="option in answer.options"
          :key="option.value"
          type="button"
          class="inbox-answer-chip"
          :disabled="sending"
          :title="option.detail || undefined"
          @click="emit('respond', choiceReply(answer, option.value))"
        >
          <CornerDownRight aria-hidden="true" />
          <span>{{ option.label }}</span>
        </button>
        <button type="button" class="inbox-answer-chip is-quiet" @click="emit('openChat')">Open chat</button>
      </div>
      <p v-if="sending" class="inbox-answer-note" role="status">Sending your answer…</p>
      <p v-else-if="error" class="inbox-answer-error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { CornerDownRight } from '@lucide/vue'
import type { UiServerRequestReply } from '../../../types/codex'
import { approvalReply, choiceReply, type InboxAnswer } from '../../../utils/inboxAnswers'

/**
 * Answering from the inbox: under a Needs-you row, a command approval with Decline and
 * Allow once, or a short question's options as quick-reply chips. The replies are the
 * chat's own; anything more opens the chat.
 */
defineProps<{
  answer: InboxAnswer
  sending: boolean
  error: string
}>()

const emit = defineEmits<{
  (event: 'respond', reply: UiServerRequestReply): void
  (event: 'openChat'): void
}>()
</script>

<style scoped>
.inbox-answer {
  padding: 0 16px 12px 50px;
}

.inbox-answer-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border-radius: 20px;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

:global(html[data-theme='dark']) .inbox-answer-card {
  box-shadow: none;
}

.inbox-answer-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.35;
}

.inbox-answer-reason {
  margin: 0;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.inbox-answer-code {
  padding: 10px 12px;
  border-radius: 14px;
  background: var(--surface-hover);
}

.inbox-answer-code-label {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 4px;
  color: var(--text-tertiary);
  font-size: 13px;
}

.inbox-answer-folder {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inbox-answer-command {
  max-height: 30dvh;
  margin: 0;
  overflow: auto;
  color: var(--text-primary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 14px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.inbox-answer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.inbox-answer-link {
  min-height: 44px;
  margin-right: auto;
  padding: 0 4px;
  color: var(--text-secondary);
  font-size: 15px;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.inbox-answer-button {
  min-height: 44px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
}

.inbox-answer-button.is-primary {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.inbox-answer-button:disabled,
.inbox-answer-chip:disabled {
  opacity: 0.55;
}

.inbox-answer-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.inbox-answer-chip {
  display: inline-flex;
  max-width: 100%;
  min-height: 40px;
  align-items: center;
  gap: 6px;
  padding: 0 14px 0 12px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 500;
}

.inbox-answer-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inbox-answer-chip svg {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--text-tertiary);
}

.inbox-answer-chip.is-quiet {
  box-shadow: none;
  color: var(--text-tertiary);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.inbox-answer-note,
.inbox-answer-error {
  margin: 8px 0 0;
  font-size: 14px;
  line-height: 20px;
}

.inbox-answer-card .inbox-answer-error {
  margin: 0;
}

.inbox-answer-note {
  color: var(--text-tertiary);
}

.inbox-answer-error {
  color: var(--status-danger);
}

.inbox-answer-link:focus-visible,
.inbox-answer-button:focus-visible,
.inbox-answer-chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .inbox-answer-button:not(.is-primary):hover:not(:disabled),
  .inbox-answer-chip:not(.is-quiet):hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .inbox-answer-button.is-primary:hover:not(:disabled) {
    opacity: 0.9;
  }

  .inbox-answer-link:hover,
  .inbox-answer-chip.is-quiet:hover {
    color: var(--text-primary);
  }
}
</style>
