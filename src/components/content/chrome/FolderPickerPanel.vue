<template>
  <div v-if="!isAdding" class="new-thread-folder-panel" :class="{ 'is-sheet': sheet }">
    <div v-if="!sheet" class="new-thread-folder-heading">
      <span class="new-thread-folder-title">Workspace</span>
      <span class="new-thread-folder-subtitle">Choose where the new chat can edit files</span>
    </div>

    <Input
      ref="searchInputRef"
      v-model="searchQuery"
      class="new-thread-folder-search"
      type="search"
      inputmode="search"
      enterkeyhint="search"
      autocomplete="off"
      placeholder="Search projects"
      aria-label="Search projects"
      @keydown.esc.prevent="closeOrClearSearch"
    />

    <div class="new-thread-folder-options" role="listbox" aria-label="Workspace folders">
      <Button
        v-for="option in filteredOptions"
        :key="option.value"
        class="new-thread-folder-option"
        :class="{ 'is-selected': option.value === modelValue }"
        variant="ghost"
        type="button"
        role="option"
        :aria-selected="option.value === modelValue"
        @click="emit('select', option.value)"
      >
        <IconTablerFolder class="new-thread-folder-option-icon" />
        <span class="new-thread-folder-option-copy">
          <span class="new-thread-folder-option-label">{{ option.label }}</span>
          <span class="new-thread-folder-option-path">{{ sheet ? displayFolderPath(option.value, homeDirectory) : option.value }}</span>
        </span>
        <Check v-if="option.value === modelValue" class="new-thread-folder-option-check" />
      </Button>

      <p v-if="filteredOptions.length === 0" class="new-thread-folder-empty">No matching projects</p>
    </div>

    <div class="new-thread-folder-more">
      <Button class="new-thread-folder-add" variant="ghost" type="button" @click="emit('browse')">
        <IconTablerFolder class="new-thread-folder-add-icon" />
        <span>Browse computer folders</span>
      </Button>
      <Button class="new-thread-folder-add" variant="ghost" type="button" @click="startAdding">
        <Plus class="new-thread-folder-add-icon" />
        <span>Create folder or enter a path</span>
      </Button>
    </div>
  </div>

  <form v-else class="new-thread-folder-add-panel" :class="{ 'is-sheet': sheet }" @submit.prevent="confirmAdd">
    <div class="new-thread-folder-heading">
      <span class="new-thread-folder-title">Add a project</span>
      <span class="new-thread-folder-subtitle">Enter a project name or an absolute folder path</span>
    </div>
    <Input
      ref="addInputRef"
      v-model="addDraft"
      class="new-thread-folder-add-input"
      type="text"
      autocomplete="off"
      placeholder="Project name or absolute path"
      aria-label="Project name or absolute path"
      @keydown.esc.prevent="cancelAdd"
    />
    <div class="new-thread-folder-add-actions">
      <Button variant="outline" type="button" @click="cancelAdd">Back</Button>
      <Button type="submit" :disabled="!addDraft.trim()">Open</Button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { Check, Plus } from '@lucide/vue'
import { computed, nextTick, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import IconTablerFolder from '../../icons/IconTablerFolder.vue'
import { displayFolderPath } from '../../../utils/phoneChrome'

type FolderOption = {
  value: string
  label: string
}

/** The new chat's folder list: in a popover on desktop, in a bottom sheet on phones. */
const props = withDefaults(defineProps<{
  modelValue: string
  options: FolderOption[]
  defaultAddValue?: string
  homeDirectory?: string
  /** Laid out as Claude Duet's sheet rows instead of a compact popover list. */
  sheet?: boolean
}>(), {
  defaultAddValue: '',
  homeDirectory: '',
  sheet: false,
})

const emit = defineEmits<{
  select: [value: string]
  add: [value: string]
  browse: []
  close: []
}>()

const isAdding = ref(false)
const searchQuery = ref('')
const addDraft = ref('')
const searchInputRef = ref<InstanceType<typeof Input> | null>(null)
const addInputRef = ref<InstanceType<typeof Input> | null>(null)

const filteredOptions = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase()
  if (!query) return props.options
  return props.options.filter((option) =>
    option.label.toLocaleLowerCase().includes(query)
    || option.value.toLocaleLowerCase().includes(query),
  )
})

function closeOrClearSearch(): void {
  if (searchQuery.value) {
    searchQuery.value = ''
    return
  }
  emit('close')
}

function startAdding(): void {
  isAdding.value = true
  addDraft.value = props.defaultAddValue.trim()
  void nextTick(() => addInputRef.value?.$el?.focus())
}

function confirmAdd(): void {
  const value = addDraft.value.trim()
  if (!value) return
  emit('add', value)
}

function cancelAdd(): void {
  isAdding.value = false
  addDraft.value = ''
  void nextTick(() => searchInputRef.value?.$el?.focus())
}

function focusSearch(): void {
  void nextTick(() => searchInputRef.value?.$el?.focus())
}

defineExpose({ focusSearch })
</script>

<style scoped>
@reference "tailwindcss";

.new-thread-folder-panel,
.new-thread-folder-add-panel {
  @apply flex min-h-0 flex-col gap-2;
}

.new-thread-folder-heading {
  @apply flex flex-col gap-0.5 px-1 py-0.5;
}

.new-thread-folder-title {
  @apply text-sm font-semibold;
  color: var(--text-primary);
}

.new-thread-folder-subtitle {
  @apply text-xs leading-4;
  color: var(--text-tertiary);
}

.new-thread-folder-search,
.new-thread-folder-add-input {
  border-color: var(--border-strong) !important;
  background: var(--surface-muted) !important;
  color: var(--text-primary) !important;
}

.new-thread-folder-options {
  @apply -mx-0.5 flex max-h-[min(18rem,42dvh)] min-h-0 flex-col gap-0.5 overflow-y-auto px-0.5;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.new-thread-folder-option {
  @apply h-auto w-full justify-start gap-2.5 whitespace-normal rounded-lg px-2 py-2 text-left;
  color: var(--text-primary) !important;
}

.new-thread-folder-option:hover,
.new-thread-folder-option:focus-visible,
.new-thread-folder-option.is-selected {
  background: var(--surface-hover) !important;
}

.new-thread-folder-option-icon,
.new-thread-folder-option-check,
.new-thread-folder-add-icon {
  @apply h-4 w-4 shrink-0;
  color: var(--text-tertiary);
}

.new-thread-folder-option-copy {
  @apply flex min-w-0 flex-1 flex-col gap-0.5;
}

.new-thread-folder-option-label {
  @apply truncate text-sm font-medium;
  color: var(--text-primary);
}

.new-thread-folder-option-path {
  @apply truncate text-xs font-normal;
  color: var(--text-tertiary);
}

.new-thread-folder-empty {
  @apply m-0 px-2 py-5 text-center text-sm;
  color: var(--text-tertiary);
}

.new-thread-folder-add {
  @apply min-h-11 h-auto w-full justify-start gap-2 whitespace-normal rounded-lg px-2 py-2 text-left;
  border-top: 1px solid var(--border-soft);
  color: var(--text-primary) !important;
}

.new-thread-folder-add:hover {
  background: var(--surface-hover) !important;
}

.new-thread-folder-more {
  display: contents;
}

.new-thread-folder-add-actions {
  @apply flex items-center justify-end gap-2 pt-1;
}

@media (max-width: 639px) {
  .new-thread-folder-search,
  .new-thread-folder-add-input {
    font-size: 16px !important;
  }
}

/* Phones: Claude Duet's "Where to start" sheet, one rounded card per folder. */
.is-sheet {
  gap: 12px;
}

.is-sheet .new-thread-folder-search,
.is-sheet .new-thread-folder-add-input {
  height: 44px;
  border: 0 !important;
  border-radius: 14px;
  background: var(--surface-card) !important;
}

.is-sheet .new-thread-folder-options {
  max-height: none;
  gap: 2px;
  margin: 0;
  padding: 0;
  overflow: visible;
  border-radius: 20px;
}

.is-sheet .new-thread-folder-option,
.is-sheet .new-thread-folder-add {
  min-height: 56px;
  gap: 14px;
  padding: 10px 16px;
  border: 0;
  border-radius: 0;
  background: var(--surface-card) !important;
}

.is-sheet .new-thread-folder-option.is-selected {
  background: var(--surface-active) !important;
}

.is-sheet .new-thread-folder-option:first-child {
  border-top-left-radius: 20px;
  border-top-right-radius: 20px;
}

.is-sheet .new-thread-folder-option:last-of-type {
  border-bottom-left-radius: 20px;
  border-bottom-right-radius: 20px;
}

.is-sheet .new-thread-folder-option-label {
  font-size: 16px;
  font-weight: 500;
}

.is-sheet .new-thread-folder-option-path {
  font-size: 13px;
}

.is-sheet .new-thread-folder-option-icon,
.is-sheet .new-thread-folder-add-icon {
  width: 20px;
  height: 20px;
  color: var(--text-secondary);
}

.is-sheet .new-thread-folder-option-check {
  width: 20px;
  height: 20px;
  color: var(--text-primary);
}

.is-sheet .new-thread-folder-more {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.is-sheet .new-thread-folder-add {
  font-size: 16px;
}

.is-sheet .new-thread-folder-add-actions :deep(button) {
  min-height: 44px;
  padding: 0 20px;
  border-radius: var(--radius-pill);
}
</style>
