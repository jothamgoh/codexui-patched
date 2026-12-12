<template>
  <form
    ref="formRef"
    class="add-todo"
    :class="[`is-${placement}`, { 'is-open': open }]"
    @submit.prevent="submit('add')"
    @focusin="focused = true"
    @focusout="onFocusOut"
  >
    <div v-if="open" class="add-todo-extras" @pointerdown="keepFieldFocus">
      <DueChips v-model="dueAtIso" :now="now" label="Due date for the new task" :disabled="busy" />
      <div v-if="text.trim()" class="add-todo-actions">
        <button type="submit" class="add-todo-button" :disabled="busy || dictating">Add task</button>
        <button type="button" class="add-todo-button is-primary" :disabled="busy || dictating" @click="submit('start')">
          <Play aria-hidden="true" />
          Start now
        </button>
      </div>
    </div>
    <div class="add-todo-field">
      <DictationField
        v-model="text"
        label="Add a task"
        :placeholder="placeholder"
        enterkeyhint="done"
        autocomplete="off"
        maxlength="500"
        :disabled="busy"
        @busy-change="dictating = $event"
      />
    </div>
    <p v-if="error" class="add-todo-error" role="alert">{{ error }}</p>
  </form>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Play } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useTodos } from '../../../composables/useTodos'
import DictationField from '../DictationField.vue'
import DueChips from './DueChips.vue'

/**
 * Claude Duet's "Add a task…" field: type or dictate a to-do and give it a date with the
 * chips that open beside it. Enter (or "Add task") keeps it for later; "Start now" adds it
 * and goes straight to starting it as a chat. At the foot of the Tasks screen; a task added
 * in a channel's Tasks belongs to that channel.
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
  (event: 'added', todo: TodoItem | null): void
  /** Start this new to-do as a chat now. */
  (event: 'start', todo: TodoItem): void
}>()

const { addTodo } = useTodos()
const formRef = ref<HTMLFormElement | null>(null)
const text = ref('')
const dueAtIso = ref<string | null>(null)
const focused = ref(false)
const dictating = ref(false)
const busy = ref(false)
const error = ref('')
const open = computed(() => focused.value || dictating.value || text.value.trim() !== '' || dueAtIso.value !== null)

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null
  if (next && formRef.value?.contains(next)) return
  focused.value = false
}

/** Safari does not focus a tapped button, so a tap on a chip would close the chips first. */
function keepFieldFocus(event: PointerEvent): void {
  if (focused.value) event.preventDefault()
}

async function submit(then: 'add' | 'start'): Promise<void> {
  const value = text.value.trim()
  if (!value || busy.value || dictating.value) return
  busy.value = true
  error.value = ''
  try {
    const todo = await addTodo({ text: value, dueAtIso: dueAtIso.value, channelId: props.channelId })
    text.value = ''
    dueAtIso.value = null
    emit('added', todo)
    if (then === 'start' && todo) emit('start', todo)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not add the task.'
  } finally {
    busy.value = false
  }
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
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.add-todo-button {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.add-todo-button.is-primary {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.add-todo-button svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
}

.add-todo-button:disabled {
  opacity: 0.5;
}

.add-todo-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .add-todo-button:not(.is-primary):hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .add-todo-button.is-primary:hover:not(:disabled) {
    opacity: 0.9;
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
