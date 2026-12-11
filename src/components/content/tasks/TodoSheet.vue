<template>
  <BottomSheet :open="todo !== null" :title="title || 'To-do'" hide-header max-height="80dvh" @update:open="!$event && close()">
    <div v-if="todo" class="todo-sheet">
      <div class="todo-sheet-head">
        <textarea
          ref="titleRef"
          v-model="title"
          class="todo-sheet-title"
          rows="1"
          aria-label="To-do"
          placeholder="To-do"
          maxlength="500"
          enterkeyhint="done"
          @input="fit($event.target as HTMLTextAreaElement)"
          @keydown.enter.prevent="($event.target as HTMLTextAreaElement).blur()"
          @blur="saveText"
        />
        <button type="button" class="todo-sheet-close" aria-label="Close" @click="close">
          <X aria-hidden="true" />
        </button>
      </div>
      <textarea
        ref="noteRef"
        v-model="note"
        class="todo-sheet-note"
        rows="2"
        aria-label="Note"
        placeholder="Add a note"
        maxlength="1000"
        @input="fit($event.target as HTMLTextAreaElement)"
        @blur="saveText"
      />
      <p v-if="started" class="todo-sheet-chat">
        <span :class="`is-${stateTone}`">{{ stateLabel }}</span><template v-if="update"> · {{ update }}</template>
      </p>
      <section class="todo-sheet-due" aria-label="Due date">
        <p class="todo-sheet-label">
          Due<span v-if="due" :class="{ 'is-overdue': due.overdue }"> · {{ due.label }}</span>
        </p>
        <DueChips :model-value="todo.dueAtIso" :now="now" label="Due date" @update:model-value="emit('save', { dueAtIso: $event })" />
      </section>
      <p v-if="error" class="todo-sheet-error" role="alert">{{ error }}</p>
      <div class="todo-sheet-actions">
        <button type="button" class="todo-sheet-delete" :aria-label="`Delete ${todo.text}`" title="Delete" @click="emit('delete')">
          <Trash2 aria-hidden="true" />
        </button>
        <button v-if="started" type="button" class="todo-sheet-primary" @click="emit('openChat')">Open chat</button>
        <button v-else type="button" class="todo-sheet-primary" :disabled="!title.trim()" @click="startTask">Start task</button>
      </div>
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Trash2, X } from '@lucide/vue'
import type { TodoItem, TodoPatch } from '../../../api/chatTasks'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { todoDue } from '../../../utils/inboxTasks'
import type { InboxTone } from '../../../utils/notificationActivity'
import DueChips from './DueChips.vue'

/**
 * A to-do's details, as in Duet: its text and note (both editable in place), its due date
 * as chips, a round delete button and a wide "Start task". A started to-do opens its chat
 * instead, and shows how the chat is doing.
 */
const props = withDefaults(defineProps<{
  todo: TodoItem | null
  now: number
  /** For a started to-do: its chat's state word, colour and latest update. */
  stateLabel?: string
  stateTone?: InboxTone
  update?: string
  error?: string
}>(), { stateLabel: '', stateTone: 'quiet', update: '', error: '' })

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'save', patch: TodoPatch): void
  (event: 'start'): void
  (event: 'openChat'): void
  (event: 'delete'): void
}>()

const title = ref('')
const note = ref('')
const titleRef = ref<HTMLTextAreaElement | null>(null)
const noteRef = ref<HTMLTextAreaElement | null>(null)
const started = computed(() => Boolean(props.todo?.threadId))
const due = computed(() => todoDue(props.todo?.dueAtIso, new Date(props.now)))

function fit(field: HTMLTextAreaElement | null): void {
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight.toString()}px`
}

watch(() => props.todo?.id, async () => {
  title.value = props.todo?.text ?? ''
  note.value = props.todo?.note ?? ''
  await nextTick()
  fit(titleRef.value)
  fit(noteRef.value)
}, { immediate: true })

/** Text and note save when they lose focus, and when the sheet closes. */
function saveText(): void {
  const todo = props.todo
  if (!todo) return
  const patch: TodoPatch = {}
  const nextTitle = title.value.trim()
  if (nextTitle && nextTitle !== todo.text) patch.text = nextTitle
  if (!nextTitle) title.value = todo.text
  const nextNote = note.value.trim()
  if (nextNote !== (todo.note ?? '').trim()) patch.note = nextNote || null
  if (Object.keys(patch).length > 0) emit('save', patch)
}

function close(): void {
  saveText()
  emit('close')
}

function startTask(): void {
  saveText()
  emit('start')
}
</script>

<style scoped>
.todo-sheet {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 4px 4px 4px;
}

.todo-sheet-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.todo-sheet-title,
.todo-sheet-note {
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  resize: none;
  overflow: hidden;
}

.todo-sheet-title {
  flex: 1;
  font-size: 22px;
  font-weight: 600;
  line-height: 1.3;
}

.todo-sheet-note {
  color: var(--text-secondary);
  font-size: 16px;
  line-height: 1.5;
}

.todo-sheet-title::placeholder,
.todo-sheet-note::placeholder {
  color: var(--text-faint);
}

.todo-sheet-title:focus-visible,
.todo-sheet-note:focus-visible {
  outline: none;
  box-shadow: 0 2px 0 var(--border-strong);
}

.todo-sheet-close {
  display: inline-flex;
  width: 40px;
  height: 40px;
  flex: none;
  align-items: center;
  justify-content: center;
  margin: -6px -8px 0 0;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
}

.todo-sheet-close:active {
  background: var(--surface-hover);
}

.todo-sheet-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.todo-sheet-close svg {
  width: 22px;
  height: 22px;
}

.todo-sheet-chat {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 20px;
}

.is-working {
  color: var(--status-working, #6da7ec);
}

.is-ready {
  color: var(--status-ready);
}

.is-attention,
.is-overdue {
  color: var(--status-attention);
}

.is-danger {
  color: var(--status-danger);
}

.todo-sheet-due {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 4px;
}

.todo-sheet-label {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  font-weight: 500;
}

.todo-sheet-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
}

.todo-sheet-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 18px;
}

.todo-sheet-delete {
  display: inline-flex;
  width: 52px;
  height: 52px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
}

.todo-sheet-delete svg {
  width: 20px;
  height: 20px;
}

.todo-sheet-delete:active {
  background: var(--surface-hover);
  color: var(--status-danger);
}

.todo-sheet-primary {
  display: inline-flex;
  min-height: 52px;
  flex: 1;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 17px;
  font-weight: 600;
}

.todo-sheet-primary:disabled {
  opacity: 0.5;
}

.todo-sheet-delete:focus-visible,
.todo-sheet-primary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .todo-sheet-delete:hover {
    background: var(--surface-hover);
    color: var(--status-danger);
  }

  .todo-sheet-primary:hover:not(:disabled) {
    opacity: 0.9;
  }

  .todo-sheet-close:hover {
    background: var(--surface-hover);
  }
}
</style>
