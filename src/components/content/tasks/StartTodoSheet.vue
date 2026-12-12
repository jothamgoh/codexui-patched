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
        <button class="start-where" type="button" :disabled="busy" aria-label="Choose where the chat starts" @click="whereOpen = true">
          <IconTablerFolder class="start-where-icon" aria-hidden="true" />
          <span class="start-where-label">Where</span>
          <span class="start-where-value">
            <span class="start-where-name">{{ folderLabel }}</span>
            <span v-if="folderPath" class="start-where-path">{{ folderPath }}</span>
          </span>
          <ChevronRight class="start-where-chevron" aria-hidden="true" />
        </button>
      </div>
      <p v-if="error" class="start-error" role="alert">{{ error }}</p>
      <div class="start-actions">
        <button type="button" class="start-button" :disabled="busy" @click="emit('close')">Not now</button>
        <button type="button" class="start-button is-primary" :disabled="!canStart" @click="start">
          {{ busy ? 'Starting…' : 'Start' }}
        </button>
      </div>
    </div>
    <BottomSheet v-model:open="whereOpen" title="Where to start">
      <FolderPickerPanel
        sheet
        :model-value="cwd"
        :options="folders"
        :home-directory="homeDirectory"
        @select="chooseFolder"
        @add="addFolder"
        @browse="browse"
        @close="whereOpen = false"
      />
      <p v-if="folderNote" class="start-error" role="alert">{{ folderNote }}</p>
    </BottomSheet>
    <HostFolderPicker v-model:open="browserOpen" :initial-path="cwd" :roots="folders.map((option) => ({ path: option.value, name: option.label }))" @select="chooseFolder" />
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { todoChatMessage } from '../../../utils/inboxTasks'
import { displayFolderPath } from '../../../utils/phoneChrome'
import IconTablerFolder from '../../icons/IconTablerFolder.vue'
import DictationField from '../DictationField.vue'
import FolderPickerPanel from '../chrome/FolderPickerPanel.vue'
import HostFolderPicker from '../HostFolderPicker.vue'

type FolderOption = { value: string; label: string }

/**
 * "Start as a chat", for a to-do: the first message (its whole brief: text, description, steps,
 * updates and resources, editable), where the chat starts (the to-do's folder, else the last one
 * used), and Start. The chat starts the way the new-chat screen starts one; `startChat` answers
 * with its id.
 */
const props = defineProps<{
  todo: TodoItem | null
  folders: FolderOption[]
  /** The folder a new chat starts in now: the last one used. */
  defaultCwd: string
  homeDirectory: string
  startChat: (text: string, cwd: string) => Promise<string>
  /** Names the chats the brief links to. */
  chatTitle?: (threadId: string) => string
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'started', payload: { todo: TodoItem; threadId: string; cwd: string }): void
}>()

const message = ref('')
const cwd = ref('')
const busy = ref(false)
const dictating = ref(false)
const error = ref('')
const folderNote = ref('')
const whereOpen = ref(false)
const browserOpen = ref(false)

watch(() => props.todo?.id, () => {
  const todo = props.todo
  message.value = todo ? todoChatMessage(todo, props.chatTitle) : ''
  cwd.value = todo?.cwd?.trim() || props.defaultCwd.trim()
  error.value = ''
  folderNote.value = ''
}, { immediate: true })

/** A brief gets room to read; a plain to-do, a few lines. */
const messageRows = computed(() => {
  const lines = message.value.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 40)), 0)
  return Math.min(12, Math.max(4, lines))
})

const folderLabel = computed(() => {
  if (!cwd.value) return 'Choose a folder'
  return props.folders.find((option) => option.value === cwd.value)?.label ?? cwd.value.replace(/\/+$/u, '').split('/').at(-1) ?? cwd.value
})
const folderPath = computed(() => cwd.value ? displayFolderPath(cwd.value, props.homeDirectory) : '')
const canStart = computed(() => !busy.value && !dictating.value && Boolean(message.value.trim()) && Boolean(cwd.value))

function chooseFolder(value: string): void {
  cwd.value = value.trim()
  folderNote.value = ''
  whereOpen.value = false
}

/** A typed path is used as it is; making a new project folder is the new-chat screen's job. */
function addFolder(value: string): void {
  const path = value.trim()
  const home = props.homeDirectory.replace(/\/+$/u, '')
  const absolute = path.startsWith('/') ? path : path.startsWith('~/') && home ? `${home}${path.slice(1)}` : ''
  if (!absolute) {
    folderNote.value = 'Enter the folder’s full path, or make the project from New chat first.'
    return
  }
  chooseFolder(absolute)
}

function browse(): void {
  whereOpen.value = false
  void nextTick(() => { browserOpen.value = true })
}

async function start(): Promise<void> {
  const todo = props.todo
  if (!todo || !canStart.value) return
  busy.value = true
  error.value = ''
  try {
    const threadId = await props.startChat(message.value.trim(), cwd.value)
    if (!threadId) throw new Error('The chat did not start. Try again.')
    emit('started', { todo, threadId, cwd: cwd.value })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not start the chat.'
  } finally {
    busy.value = false
  }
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

:global(html[data-theme='dark']) .start-card {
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

.start-where {
  display: flex;
  width: 100%;
  min-height: 60px;
  align-items: center;
  gap: 12px;
  padding: 10px 12px 10px 16px;
  border-radius: 18px;
  background: var(--surface-hover);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

:global(html[data-theme='dark']) .start-where {
  background: color-mix(in srgb, var(--surface-hover) 70%, var(--surface-card));
}

.start-where:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.start-where-icon {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--text-secondary);
}

.start-where-label {
  flex: none;
  font-size: 16px;
}

.start-where-value {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
}

.start-where-name {
  max-width: 100%;
  overflow: hidden;
  font-size: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.start-where-path {
  max-width: 100%;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.start-where-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.start-error {
  margin: 0;
  padding: 0 4px;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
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
