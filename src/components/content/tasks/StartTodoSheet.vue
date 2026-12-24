<template>
  <BottomSheet :open="todo !== null" title="Start as a chat" @update:open="!$event && emit('close')">
    <div v-if="todo" class="start-sheet">
      <div class="start-card">
        <div class="start-message">
          <DictationField
            v-model="message"
            multiline
            label="First message"
            placeholder="What should the chat do?"
            :rows="messageRows"
            :disabled="busy"
            @busy-change="dictating = $event"
          />
        </div>
        <FolderField v-model="cwd" :folders="folders" :home-directory="homeDirectory" :disabled="busy" aria-label="Choose where the chat starts" />
        <ModelField :model-value="model" :choices="choices" :value-label="labelOf(model)" :disabled="busy" sheet-title="Start on" aria-label="Choose the model the chat starts on" @update:model-value="pick" />
        <ModelField
          v-if="efforts.length > 0"
          :model-value="effort"
          :choices="efforts"
          :value-label="effortWords(effort)"
          :icon="Gauge"
          :disabled="busy"
          label="Effort"
          sheet-title="Effort"
          aria-label="Choose the effort the chat starts at"
          @update:model-value="pickedEffort = $event as ReasoningEffort"
        />
      </div>
      <p v-if="error" class="start-error" role="alert">{{ error }}</p>
      <button v-if="backup" type="button" class="start-backup" :disabled="busy" data-start-backup @click="startOn(backup)">
        Start on {{ labelOf(backup) }}
      </button>
      <div class="start-actions">
        <button type="button" class="start-button" :disabled="busy" @click="emit('close')">Not now</button>
        <button type="button" class="start-button is-primary" :disabled="!canStart" @click="start">
          {{ busy ? 'Starting…' : 'Start' }}
        </button>
      </div>
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Gauge } from '@lucide/vue'
import { TaskModelError, type TodoItem } from '../../../api/chatTasks'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useTaskModels } from '../../../composables/useTaskModels'
import { useTodos } from '../../../composables/useTodos'
import type { ReasoningEffort } from '../../../types/codex'
import { todoBriefParts } from '../../../utils/inboxTasks'
import { effortWords } from '../../../utils/proactiveModelChoices'
import DictationField from '../DictationField.vue'
import FolderField from '../chrome/FolderField.vue'
import ModelField from '../chrome/ModelField.vue'

type FolderOption = { value: string; label: string }

/**
 * "Start as a chat", for a to-do: the first message (the part of its brief the user reads: text,
 * description, steps, updates and resources, editable), where the chat starts (the to-do's folder,
 * else the last one used), the model it starts on, and Start. The part only its chat is told
 * (instructions, and how a chat runs a task) joins the message as it starts. It starts as Tasks'
 * Start does (POST /codex-api/todos/start), linked to the task in the same save. The model is the
 * one tasks start on, with the backups after it, until Jo picks one: a model he picks is never
 * switched, and when it can't run now the sheet says why and offers his first backup that can. The
 * effort is the one tasks start at until he picks one the model takes.
 */
const props = defineProps<{
  todo: TodoItem | null
  folders: FolderOption[]
  /** The folder a new chat starts in now: the last one used. */
  defaultCwd: string
  homeDirectory: string
  /** Names the chats the brief links to. */
  chatTitle?: (threadId: string) => string
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'started', payload: { todo: TodoItem; threadId: string }): void
}>()

const { choices, taskDefault, effortsOf, startEffort, labelOf, load, loadError } = useTaskModels()
const { startTask } = useTodos()
const message = ref('')
/** The brief's part for the chat alone, added to the message on start. */
const told = ref('')
const cwd = ref('')
/** The model Jo picked here; '' while it starts on the one tasks start on. */
const picked = ref('')
/** The effort Jo picked here; '' while it starts at the one tasks start at. */
const pickedEffort = ref<ReasoningEffort | ''>('')
const busy = ref(false)
const dictating = ref(false)
const error = ref('')
/** The first of Jo's backups that can run, offered when the model he picked can't. */
const backup = ref<string | null>(null)
/** The model the row shows: the one Jo picked, else the one tasks start on now. */
const model = computed(() => picked.value || taskDefault.value)
const efforts = computed(() => effortsOf(model.value))
/** The effort the row shows; '' for the model's own default. */
const effort = computed(() => startEffort(model.value, pickedEffort.value))

watch(() => props.todo?.id, () => {
  const todo = props.todo
  const brief = todo ? todoBriefParts(todo, props.chatTitle) : { shown: '', told: '' }
  message.value = brief.shown
  told.value = brief.told
  cwd.value = todo?.cwd?.trim() || props.defaultCwd.trim()
  picked.value = ''
  pickedEffort.value = ''
  error.value = ''
  backup.value = null
  if (todo) void load()
}, { immediate: true })

watch(loadError, (problem) => { if (problem && props.todo) error.value = problem })

function pick(value: string): void {
  picked.value = value
  // An effort the new model doesn't take goes back to the one tasks start at.
  if (!effortsOf(value).some((choice) => choice.value === pickedEffort.value)) pickedEffort.value = ''
  error.value = ''
  backup.value = null
}

/** A brief gets room to read; a plain to-do, a few lines. */
const messageRows = computed(() => {
  const lines = message.value.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 40)), 0)
  return Math.min(12, Math.max(4, lines))
})

const canStart = computed(() => !busy.value && !dictating.value && Boolean(message.value.trim()) && Boolean(cwd.value))

async function start(): Promise<void> {
  const todo = props.todo
  if (!todo || !canStart.value) return
  busy.value = true
  error.value = ''
  backup.value = null
  try {
    const started = await startTask({
      todoId: todo.id,
      message: [message.value.trim(), told.value].filter(Boolean).join('\n\n'),
      cwd: cwd.value,
      ...(picked.value ? { model: picked.value } : {}),
      ...(pickedEffort.value ? { effort: pickedEffort.value } : {}),
    })
    if (!started?.threadId) throw new Error('The chat didn’t start. Try again.')
    emit('started', { todo: started, threadId: started.threadId })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t start the chat.'
    backup.value = cause instanceof TaskModelError ? cause.unavailable?.backup ?? null : null
  } finally {
    busy.value = false
  }
}

/** "Start on …": the backup Jo was offered, which he now picks himself. */
function startOn(model: string): void {
  pick(model)
  void start()
}
</script>

<style scoped>
.start-sheet {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.start-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

html[data-theme='dark'] .start-card {
  box-shadow: none;
}

.start-message :deep([data-dictation-target]) {
  min-height: 112px;
  max-height: 46dvh;
  padding: 6px 48px 6px 6px;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.5;
  resize: none;
}

.start-message :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: none;
}

.start-error {
  margin: 0;
  padding: 0 4px;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

.start-backup {
  align-self: flex-start;
  min-height: 40px;
  margin-top: -6px;
  padding: 0 4px;
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.start-backup:disabled {
  opacity: 0.5;
}

.start-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.start-button {
  min-height: 50px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
}

.start-button.is-primary {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.start-button:disabled {
  opacity: 0.5;
}

.start-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .start-button:not(.is-primary):hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .start-button.is-primary:hover:not(:disabled) {
    opacity: 0.9;
  }
}
</style>
