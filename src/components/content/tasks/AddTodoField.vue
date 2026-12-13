<template>
  <form
    ref="formRef"
    class="add-todo"
    :class="[`is-${placement}`, { 'is-open': open, 'has-text': hasText }]"
    @submit.prevent="void submit('start')"
    @focusin="focused = true"
    @focusout="onFocusOut"
  >
    <div v-if="open" class="add-todo-extras" @pointerdown="keepFieldFocus">
      <DueChips v-model="dueAtIso" :now="now" label="Due date for the new task" :disabled="busy !== null" />
      <div v-if="hasText" class="add-todo-actions">
        <button type="button" class="add-todo-button" :disabled="!canSend || dictating" data-add-todo-own @click="void submit('add')">
          <SquareCheck aria-hidden="true" />
          {{ busy === 'add' ? 'Adding…' : 'Add to my list' }}
        </button>
        <span class="add-todo-hint">Send it, and Claude starts on it.</span>
      </div>
    </div>
    <div class="add-todo-field">
      <DictationField
        v-model="text"
        label="Add a task"
        :placeholder="placeholder"
        enterkeyhint="send"
        autocomplete="off"
        maxlength="500"
        :disabled="busy !== null"
        @busy-change="dictating = $event"
      />
      <button
        v-if="hasText"
        type="submit"
        class="add-todo-send"
        :aria-label="busy === 'start' ? 'Starting the task' : 'Send: Claude starts on it'"
        title="Send: Claude starts on it"
        :disabled="!canSend || dictating"
        data-add-todo-send
      >
        <span v-if="busy === 'start'" class="add-todo-spinner" aria-hidden="true" />
        <ArrowUp v-else aria-hidden="true" />
      </button>
    </div>
    <p v-if="error" class="add-todo-error" role="alert">{{ error }}</p>
  </form>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUp, SquareCheck } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useTodos } from '../../../composables/useTodos'
import DictationField from '../DictationField.vue'
import DueChips from './DueChips.vue'
import { createTaskComposer } from './taskComposer'

/**
 * Duet's Tasks composer: Jo types or dictates a task in his own words ("research nagano") and
 * sends it, and Claude starts on it at once in a chat of its own (taskComposer.ts); "Add to my
 * list" keeps it as his own to-do instead. The date chips that open beside it give either one a
 * due date. At the foot of the Tasks screen; a task added in a channel's Tasks belongs to that
 * channel.
 */
const props = withDefaults(defineProps<{
  placement: 'top' | 'bottom'
  /** The time now, in ms, for the date chips. */
  now: number
  /** The channel a new task belongs to; null for Everything. */
  channelId?: string | null
  placeholder?: string
}>(), { channelId: null, placeholder: 'Add a task…' })

const emit = defineEmits<{
  /** A task was added: started, or on Jo's own list. */
  (event: 'added', todo: TodoItem | null): void
}>()

const todos = useTodos()
const { text, dueAtIso, busy, error, canSend, submit: send } = createTaskComposer({
  start: (input) => todos.startTask(input),
  add: (input) => todos.addTodo(input),
  channelId: () => props.channelId,
})
const formRef = ref<HTMLFormElement | null>(null)
const focused = ref(false)
const dictating = ref(false)
const hasText = computed(() => text.value.trim() !== '')
const open = computed(() => focused.value || dictating.value || hasText.value || dueAtIso.value !== null)

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null
  if (next && formRef.value?.contains(next)) return
  focused.value = false
}

/** Safari does not focus a tapped button, so a tap on a chip would close the chips first. */
function keepFieldFocus(event: PointerEvent): void {
  if (focused.value) event.preventDefault()
}

async function submit(mode: 'start' | 'add'): Promise<void> {
  if (dictating.value) return
  const todo = await send(mode)
  if (todo) emit('added', todo)
}
</script>

<style scoped>
.add-todo {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* At the bottom of a phone the chips open above the field; at the top of a panel, below it. */
.add-todo.is-bottom .add-todo-extras {
  order: -1;
}

.add-todo.is-top .add-todo-extras {
  order: 1;
}

.add-todo-extras {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 0 2px;
}

.add-todo-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.add-todo-hint {
  min-width: 0;
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

.add-todo-button {
  display: inline-flex;
  min-height: 40px;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.add-todo-button svg {
  width: 16px;
  height: 16px;
}

.add-todo-button:disabled {
  opacity: 0.5;
}

.add-todo-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .add-todo-button:hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .add-todo-send:hover:not(:disabled) {
    opacity: 0.88;
  }
}

.add-todo-field {
  position: relative;
}

/* Duet's send: a solid round arrow at the right of the field once there are words. */
.add-todo-send {
  position: absolute;
  top: 6px;
  right: 6px;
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

.add-todo-send svg {
  width: 20px;
  height: 20px;
  stroke-width: 2.4;
}

.add-todo-send:disabled {
  opacity: 0.5;
}

.add-todo-send:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.add-todo-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: var(--radius-pill);
  animation: add-todo-spin 800ms linear infinite;
}

@keyframes add-todo-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .add-todo-spinner {
    animation-duration: 2400ms;
  }
}

.add-todo-field :deep(.dictation-field-input) {
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle), var(--add-todo-shadow, 0 0 0 transparent);
}

.add-todo-field :deep([data-dictation-target]) {
  height: 52px;
  padding-left: 20px;
  padding-right: 60px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  font-size: 16px;
}

.add-todo-field :deep([data-dictation-target]::placeholder) {
  color: var(--text-tertiary);
}

.add-todo-field :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: none;
}

.add-todo-field :deep(.dictation-field-input:focus-within) {
  box-shadow: 0 0 0 1px var(--border-strong), var(--add-todo-shadow, 0 0 0 transparent);
}

/* With words in it, the mic steps aside for the send arrow, as a plain icon. */
.add-todo.has-text .add-todo-field :deep([data-dictation-target]) {
  padding-right: 100px;
}

.add-todo.has-text .add-todo-field :deep(.dictation-field-mic:not(.is-recording)) {
  right: 50px;
  background: transparent;
  color: var(--text-secondary);
}

/* Duet's mic: a solid circle inside the field, white on dark and near-black on light. */
.add-todo-field :deep(.dictation-field-mic) {
  top: 6px;
  right: 6px;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.add-todo-field :deep(.dictation-field-mic:hover) {
  background: var(--surface-inverse);
  color: var(--content-bg);
  opacity: 0.88;
}

.add-todo-field :deep(.dictation-field-mic svg) {
  width: 20px;
  height: 20px;
}

.add-todo-field :deep(.dictation-field-mic.is-recording) {
  background: var(--status-danger);
  color: #fff;
}

.add-todo-field :deep(.dictation-field-status) {
  padding: 0 16px;
  font-size: 13px;
}

.add-todo-error {
  margin: 0;
  padding: 0 16px;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}
</style>
