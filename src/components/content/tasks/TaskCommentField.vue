<template>
  <form class="task-comment" :class="{ 'has-text': hasText }" data-task-comment-field @submit.prevent="void send()">
    <div class="task-comment-field">
      <DictationField
        v-model="text"
        :label="words.label"
        :placeholder="words.label"
        enterkeyhint="send"
        autocomplete="off"
        :maxlength="String(MAX_TODO_COMMENT_LENGTH)"
        :disabled="sending"
        @busy-change="dictating = $event"
      />
      <button
        v-if="hasText"
        type="submit"
        class="task-comment-send"
        :aria-label="words.send"
        :title="words.send"
        :disabled="sending || dictating"
        data-task-comment-send
      >
        <span v-if="sending" class="task-comment-spinner" aria-hidden="true" />
        <ArrowUp v-else aria-hidden="true" />
      </button>
    </div>
    <p v-if="error" class="task-comment-error" role="alert">{{ error }}</p>
  </form>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUp } from '@lucide/vue'
import { MAX_TODO_COMMENT_LENGTH } from '../../../api/chatTasks'
import { useTodos } from '../../../composables/useTodos'
import DictationField from '../DictationField.vue'

/**
 * "Add a comment" on the page of a task with no chat yet, as Duet's: a pill with the mic and, once
 * there are words, a send arrow. ↑ saves Jo's words as a comment on the task, which shows under
 * "Decisions and updates" as "You" and goes in the brief when the task starts; Start, Start now and
 * Run now save what's in the field first (flush). A task worked on in a chat among its other work
 * (`reply`) says "Add a reply": the comment also reaches that chat, naming the task. Words not sent
 * stay as a draft on this device.
 */
const props = withDefaults(defineProps<{
  todoId: string
  /** A task worked on in another chat: what Jo writes reaches that chat too. */
  reply?: boolean
}>(), { reply: false })

const DRAFT_KEY = 'codexui.tasks.commentDraft.v1:'

const { addComment } = useTodos()
const text = ref('')
const sending = ref(false)
const dictating = ref(false)
const error = ref('')
const hasText = computed(() => text.value.trim() !== '')
const words = computed(() => props.reply
  ? { label: 'Add a reply', send: 'Send the reply to the chat working on it' }
  : { label: 'Add a comment', send: 'Save the comment: it goes in the brief when the task starts' })

function readDraft(todoId: string): string {
  try {
    return window.localStorage.getItem(`${DRAFT_KEY}${todoId}`) ?? ''
  } catch {
    return ''
  }
}

function saveDraft(todoId: string, draft: string): void {
  try {
    if (draft.trim()) window.localStorage.setItem(`${DRAFT_KEY}${todoId}`, draft)
    else window.localStorage.removeItem(`${DRAFT_KEY}${todoId}`)
  } catch {
    // Private browsing: the draft lasts while the page shows.
  }
}

watch(() => props.todoId, (todoId) => {
  text.value = readDraft(todoId)
  error.value = ''
}, { immediate: true })
watch(text, (draft) => saveDraft(props.todoId, draft))

/** Saves the words in the field as a comment; true once saved, or when there was nothing to save. */
async function send(): Promise<boolean> {
  const words = text.value.trim()
  if (!words) return true
  if (sending.value || dictating.value) return false
  const todoId = props.todoId
  sending.value = true
  error.value = ''
  try {
    await addComment(todoId, words)
    if (props.todoId === todoId) text.value = ''
    saveDraft(todoId, '')
    return true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t save your comment. Try again.'
    return false
  } finally {
    sending.value = false
  }
}

defineExpose({ flush: send })
</script>

<style scoped>
.task-comment {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.task-comment-field {
  position: relative;
}

.task-comment-field :deep(.dictation-field-input) {
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

.task-comment-field :deep([data-dictation-target]) {
  height: 48px;
  padding-left: 18px;
  padding-right: 56px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  font-size: 16px;
}

.task-comment-field :deep([data-dictation-target]::placeholder) {
  color: var(--text-tertiary);
}

.task-comment-field :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: none;
}

.task-comment-field :deep(.dictation-field-input:focus-within) {
  box-shadow: 0 0 0 1px var(--border-strong);
}

/* The mic, quiet inside the pill; with words, it steps aside for the send arrow. */
.task-comment-field :deep(.dictation-field-mic) {
  top: 4px;
  right: 4px;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.task-comment.has-text .task-comment-field :deep([data-dictation-target]) {
  padding-right: 96px;
}

.task-comment.has-text .task-comment-field :deep(.dictation-field-mic:not(.is-recording)) {
  right: 46px;
}

.task-comment-field :deep(.dictation-field-mic svg) {
  width: 19px;
  height: 19px;
}

.task-comment-field :deep(.dictation-field-mic.is-recording) {
  background: var(--status-danger);
  color: #fff;
}

.task-comment-field :deep(.dictation-field-status) {
  padding: 0 16px;
  font-size: 13px;
}

.task-comment-send {
  position: absolute;
  top: 4px;
  right: 4px;
  display: inline-flex;
  width: 40px;
  height: 40px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  -webkit-tap-highlight-color: transparent;
}

.task-comment-send svg {
  width: 19px;
  height: 19px;
  stroke-width: 2.4;
}

.task-comment-send:disabled {
  opacity: 0.5;
}

.task-comment-send:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.task-comment-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: var(--radius-pill);
  animation: task-comment-spin 800ms linear infinite;
}

@keyframes task-comment-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .task-comment-spinner {
    animation-duration: 2400ms;
  }
}

.task-comment-error {
  margin: 0;
  padding: 0 16px;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}
</style>
