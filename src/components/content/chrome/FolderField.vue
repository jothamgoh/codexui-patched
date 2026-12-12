<template>
  <button class="folder-field" type="button" :disabled="disabled" :aria-label="ariaLabel" @click="whereOpen = true">
    <IconTablerFolder class="folder-field-icon" aria-hidden="true" />
    <span class="folder-field-label">{{ label }}</span>
    <span class="folder-field-value">
      <span class="folder-field-name">{{ folderLabel }}</span>
      <span v-if="folderPath" class="folder-field-path">{{ folderPath }}</span>
    </span>
    <ChevronRight class="folder-field-chevron" aria-hidden="true" />
  </button>
  <BottomSheet v-model:open="whereOpen" :title="sheetTitle">
    <FolderPickerPanel
      sheet
      :model-value="modelValue"
      :options="folders"
      :home-directory="homeDirectory"
      @select="choose"
      @add="add"
      @browse="browse"
      @close="whereOpen = false"
    />
    <p v-if="note" class="folder-field-note" role="alert">{{ note }}</p>
  </BottomSheet>
  <HostFolderPicker v-model:open="browserOpen" :initial-path="modelValue" :roots="folders.map((option) => ({ path: option.value, name: option.label }))" @select="choose" />
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ChevronRight } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { displayFolderPath } from '../../../utils/phoneChrome'
import IconTablerFolder from '../../icons/IconTablerFolder.vue'
import HostFolderPicker from '../HostFolderPicker.vue'
import FolderPickerPanel from './FolderPickerPanel.vue'

type FolderOption = { value: string; label: string }

/**
 * The "Where" row the new-chat screen's sheets use: the folder's name and path, and on a tap the
 * folder picker (the folders chats ran in, a typed path, or browsing the host). Start task and
 * New channel both pick their folder with it.
 */
const props = withDefaults(defineProps<{
  modelValue: string
  folders: FolderOption[]
  homeDirectory: string
  disabled?: boolean
  label?: string
  sheetTitle?: string
  ariaLabel?: string
}>(), { disabled: false, label: 'Where', sheetTitle: 'Where to start', ariaLabel: 'Choose the folder' })

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const whereOpen = ref(false)
const browserOpen = ref(false)
const note = ref('')

const folderLabel = computed(() => {
  const cwd = props.modelValue
  if (!cwd) return 'Choose a folder'
  return props.folders.find((option) => option.value === cwd)?.label ?? cwd.replace(/\/+$/u, '').split('/').at(-1) ?? cwd
})
const folderPath = computed(() => props.modelValue ? displayFolderPath(props.modelValue, props.homeDirectory) : '')

function choose(value: string): void {
  emit('update:modelValue', value.trim())
  note.value = ''
  whereOpen.value = false
}

/** A typed path is used as it is; making a new project folder is the new-chat screen's job. */
function add(value: string): void {
  const path = value.trim()
  const home = props.homeDirectory.replace(/\/+$/u, '')
  const absolute = path.startsWith('/') ? path : path.startsWith('~/') && home ? `${home}${path.slice(1)}` : ''
  if (!absolute) {
    note.value = 'Enter the folder’s full path, or make the project from New chat first.'
    return
  }
  choose(absolute)
}

function browse(): void {
  whereOpen.value = false
  void nextTick(() => { browserOpen.value = true })
}
</script>

<style scoped>
.folder-field {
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

:global(html[data-theme='dark']) .folder-field {
  background: color-mix(in srgb, var(--surface-hover) 70%, var(--surface-card));
}

.folder-field:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.folder-field:disabled {
  opacity: 0.6;
}

.folder-field-icon {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--text-secondary);
}

.folder-field-label {
  flex: none;
  font-size: 16px;
}

.folder-field-value {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
}

.folder-field-name,
.folder-field-path {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-field-name {
  font-size: 15px;
}

.folder-field-path {
  color: var(--text-tertiary);
  font-size: 13px;
}

.folder-field-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.folder-field-note {
  margin: 10px 4px 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}
</style>
