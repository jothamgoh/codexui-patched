<script setup lang="ts">
import { computed, ref } from 'vue'
import { CornerDownRight } from '@lucide/vue'
import DictationField from '../DictationField.vue'
import type { QuickReplyOption } from './quickReplies'

const props = defineProps<{
  question: string
  options: QuickReplyOption[]
  /** Offer "Other…", which opens a text field. */
  allowOther: boolean
  sending: boolean
  error: string
  /** Small print under the choices, such as when the agent stops waiting. */
  note?: string
  /** The question is the reply just above, so only its answers show. */
  askedAbove?: boolean
}>()

const emit = defineEmits<{ answer: [value: string] }>()

const otherOpen = ref(false)
const otherText = ref('')
const dictating = ref(false)
const canSendOther = computed(() => otherText.value.trim().length > 0 && !props.sending && !dictating.value)

function pick(option: QuickReplyOption): void {
  if (props.sending) return
  emit('answer', option.value)
}

function sendOther(): void {
  if (!canSendOther.value) return
  emit('answer', otherText.value.trim())
}
</script>

<template>
  <section class="quick-replies" :aria-busy="sending" data-quick-replies>
    <p v-if="!askedAbove" class="quick-replies-question">{{ question }}</p>
    <div class="quick-replies-chips" role="group" :aria-label="question">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        class="quick-reply"
        :class="{ 'has-detail': option.detail }"
        :disabled="sending"
        data-quick-reply
        @click="pick(option)"
      >
        <CornerDownRight class="quick-reply-icon" aria-hidden="true" />
        <span class="quick-reply-text">
          <span class="quick-reply-label">{{ option.label }}</span>
          <span v-if="option.detail" class="quick-reply-detail">{{ option.detail }}</span>
        </span>
      </button>
      <button
        v-if="allowOther && !otherOpen"
        type="button"
        class="quick-reply quick-reply--other"
        :disabled="sending"
        @click="otherOpen = true"
      >
        Other…
      </button>
    </div>
    <form v-if="otherOpen" class="quick-replies-other" @submit.prevent="sendOther">
      <DictationField
        v-model="otherText"
        multiline
        label="Your answer"
        placeholder="Type or dictate your answer"
        :rows="2"
        :disabled="sending"
        @busy-change="dictating = $event"
      />
      <div class="quick-replies-other-actions">
        <button type="button" class="quick-replies-button" :disabled="sending" @click="otherOpen = false">Back</button>
        <button type="submit" class="quick-replies-button quick-replies-button--primary" :disabled="!canSendOther">
          {{ sending ? 'Sending…' : 'Send' }}
        </button>
      </div>
    </form>
    <p v-if="sending" class="quick-replies-note" role="status">Sending your answer…</p>
    <p v-else-if="error" class="quick-replies-error" role="alert">{{ error }}</p>
    <p v-else-if="note" class="quick-replies-note">{{ note }}</p>
  </section>
</template>

<style scoped>
.quick-replies {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  min-width: 0;
}

.quick-replies-question {
  margin: 0;
  color: var(--text-primary);
  font-size: 1rem;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.quick-replies-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* Duet's answer chips: a faint fill, a ↳ and the answer in semibold. */
.quick-reply {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  min-height: 44px;
  padding: 0 18px 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
  color: var(--text-primary);
  font-size: 0.9375rem;
  font-weight: 600;
  text-align: left;
}

.quick-reply.has-detail {
  align-items: flex-start;
  padding-top: 9px;
  padding-bottom: 9px;
  border-radius: 18px;
}

.quick-reply--other {
  padding: 0 18px;
  color: var(--text-secondary);
  font-weight: 500;
}

.quick-reply:not(:disabled):active {
  background: var(--surface-hover);
}

.quick-reply:disabled {
  opacity: 0.55;
}

.quick-reply:focus-visible,
.quick-replies-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.quick-reply-icon {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--text-primary);
}

.quick-reply.has-detail .quick-reply-icon {
  margin-top: 3px;
}

.quick-reply-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.quick-reply-label {
  overflow-wrap: anywhere;
}

.quick-reply-detail {
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  font-weight: 430;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.quick-replies-other {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.quick-replies-other-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.quick-replies-button {
  min-height: 44px;
  padding: 0 20px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-size: 1rem;
  font-weight: 500;
}

.quick-replies-button--primary {
  border-color: var(--surface-inverse);
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.quick-replies-button:disabled {
  opacity: 0.5;
}

.quick-replies-note {
  margin: 0;
  color: var(--text-faint);
  font-size: 0.8125rem;
}

.quick-replies-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 0.875rem;
}
</style>
