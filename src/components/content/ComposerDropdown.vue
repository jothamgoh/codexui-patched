<template>
  <div ref="rootRef" class="composer-dropdown">
    <button
      class="composer-dropdown-trigger"
      type="button"
      :disabled="disabled"
      :aria-expanded="isOpen"
      aria-haspopup="listbox"
      :title="triggerLabel && selectedLabel !== triggerLabel ? selectedLabel : undefined"
      @click="onToggle"
    >
      <span class="composer-dropdown-value">{{ triggerLabel || selectedLabel }}</span>
      <IconTablerChevronDown class="composer-dropdown-chevron" />
    </button>

    <div
      v-if="isOpen"
      class="composer-dropdown-menu-wrap"
      :class="{
        'composer-dropdown-menu-wrap-up': openDirection === 'up',
        'composer-dropdown-menu-wrap-down': openDirection === 'down',
      }"
    >
      <div class="composer-dropdown-menu">
        <div v-if="enableSearch" class="composer-dropdown-search-wrap">
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            class="composer-dropdown-search-input"
            type="text"
            :placeholder="searchPlaceholderText"
            @keydown.esc.prevent="onEscapeSearch"
          />
        </div>

        <ul class="composer-dropdown-options" role="listbox">
          <li v-for="(option, index) in filteredOptions" :key="option.value">
            <p
              v-if="option.group && option.group !== filteredOptions[index - 1]?.group"
              class="composer-dropdown-group"
            >
              {{ option.group }}
            </p>
            <button
              class="composer-dropdown-option"
              :class="{ 'is-selected': option.value === modelValue }"
              type="button"
              role="option"
              :aria-selected="option.value === modelValue"
              @click="onSelect(option.value)"
            >
              <span class="composer-dropdown-option-copy">
                <span class="composer-dropdown-option-label">{{ option.label }}</span>
                <span v-if="option.description" class="composer-dropdown-option-description">{{ option.description }}</span>
              </span>
              <Check v-if="option.value === modelValue" class="composer-dropdown-check" aria-hidden="true" />
            </button>
          </li>
          <li v-if="filteredOptions.length === 0" class="composer-dropdown-empty">
            No matching projects
          </li>
        </ul>

        <div v-if="showAddAction" class="composer-dropdown-add-wrap">
          <template v-if="isAdding">
            <input
              ref="addInputRef"
              v-model="addDraft"
              class="composer-dropdown-add-input"
              type="text"
              :placeholder="addPlaceholderText"
              @keydown.enter.prevent="onConfirmAdd"
              @keydown.esc.prevent="onCancelAdd"
            />
            <div class="composer-dropdown-add-actions">
              <button type="button" class="composer-dropdown-add-btn" @click="onConfirmAdd">Open</button>
              <button type="button" class="composer-dropdown-add-btn" @click="onCancelAdd">Cancel</button>
            </div>
          </template>
          <button
            v-else
            type="button"
            class="composer-dropdown-add"
            @click="onStartAdd"
          >
            {{ addActionLabelText }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Check } from '@lucide/vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'

type DropdownOption = {
  value: string
  label: string
  /** A line under the label, as on the phone's option sheets. */
  description?: string
  /** Options sharing a group are listed under its name; keep each group's options together. */
  group?: string
}

const props = defineProps<{
  modelValue: string
  options: DropdownOption[]
  /** A shorter name for the chip than the selected option's own label, e.g. "Opus 5.5". */
  triggerLabel?: string
  placeholder?: string
  disabled?: boolean
  openDirection?: 'up' | 'down'
  enableSearch?: boolean
  searchPlaceholder?: string
  showAddAction?: boolean
  addActionLabel?: string
  defaultAddValue?: string
  addPlaceholder?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  add: [value: string]
}>()

const rootRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const addInputRef = ref<HTMLInputElement | null>(null)
const isOpen = ref(false)
const searchQuery = ref('')
const isAdding = ref(false)
const addDraft = ref('')

const selectedLabel = computed(() => {
  const selected = props.options.find((option) => option.value === props.modelValue)
  if (selected) return selected.label
  return props.placeholder?.trim() || ''
})

const openDirection = computed(() => props.openDirection ?? 'down')
const enableSearch = computed(() => props.enableSearch === true)
const showAddAction = computed(() => props.showAddAction === true)
const searchPlaceholderText = computed(() => props.searchPlaceholder?.trim() || 'Quick search projects')
const addActionLabelText = computed(() => props.addActionLabel?.trim() || 'Add new project')
const addPlaceholderText = computed(() => props.addPlaceholder?.trim() || 'Project name or absolute path')
const filteredOptions = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return props.options
  return props.options.filter((option) => {
    return option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query)
  })
})

function onToggle(): void {
  if (props.disabled) return
  isOpen.value = !isOpen.value
}

function onSelect(value: string): void {
  emit('update:modelValue', value)
  isOpen.value = false
  searchQuery.value = ''
}

function onStartAdd(): void {
  isAdding.value = true
  addDraft.value = props.defaultAddValue?.trim() || ''
  nextTick(() => addInputRef.value?.focus())
}

function onEscapeSearch(): void {
  if (searchQuery.value.length > 0) {
    searchQuery.value = ''
    return
  }
  isOpen.value = false
}

function onConfirmAdd(): void {
  const value = addDraft.value.trim()
  if (!value) return
  emit('add', value)
  isAdding.value = false
  addDraft.value = ''
  isOpen.value = false
  searchQuery.value = ''
}

function onCancelAdd(): void {
  isAdding.value = false
  addDraft.value = ''
  nextTick(() => searchInputRef.value?.focus())
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!isOpen.value) return
  const root = rootRef.value
  if (!root) return

  const target = event.target
  if (!(target instanceof Node)) return
  if (root.contains(target)) return
  isOpen.value = false
  searchQuery.value = ''
  isAdding.value = false
  addDraft.value = ''
}

watch(isOpen, (open) => {
  if (!open) {
    isAdding.value = false
    addDraft.value = ''
    return
  }
  if (!enableSearch.value) return
  nextTick(() => searchInputRef.value?.focus())
})

onMounted(() => {
  window.addEventListener('pointerdown', onDocumentPointerDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onDocumentPointerDown)
})
</script>

<style scoped>
@reference "tailwindcss";

.composer-dropdown {
  @apply relative inline-flex min-w-0;
}

/* A setting chip in the composer's bottom row: "Opus 5.5 ⌄". */
.composer-dropdown-trigger {
  @apply inline-flex h-8 max-w-full items-center gap-1 rounded-full border-0 bg-transparent pl-3 pr-2 text-sm font-medium leading-none outline-none transition;
  color: var(--text-secondary);
}

.composer-dropdown-trigger:hover:not(:disabled),
.composer-dropdown-trigger[aria-expanded='true'] {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.composer-dropdown-trigger:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.composer-dropdown-trigger:disabled {
  @apply cursor-not-allowed;
  color: var(--text-faint);
}

.composer-dropdown-value {
  @apply whitespace-nowrap text-left;
}

.composer-dropdown-chevron {
  @apply h-3.5 w-3.5 shrink-0;
  color: var(--text-tertiary);
}

.composer-dropdown-menu-wrap {
  @apply absolute left-0 z-30;
}

.composer-dropdown-menu-wrap-down {
  @apply top-[calc(100%+8px)];
}

.composer-dropdown-menu-wrap-up {
  @apply bottom-[calc(100%+10px)];
}

/* The menu: a card lifted off the page, rows with a line of description, the current one ticked. */
.composer-dropdown-menu {
  @apply m-0 min-w-60 max-w-80 p-1.5;
  border-radius: var(--radius-popover);
  background: var(--surface-card);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}

.composer-dropdown-search-wrap {
  @apply px-0.5 pb-1.5;
}

.composer-dropdown-search-input,
.composer-dropdown-add-input {
  @apply w-full border-0 px-2.5 py-1.5 text-sm outline-none transition;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text-primary);
}

.composer-dropdown-search-input::placeholder,
.composer-dropdown-add-input::placeholder {
  color: var(--text-tertiary);
}

.composer-dropdown-search-input:focus,
.composer-dropdown-add-input:focus {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.composer-dropdown-options {
  @apply m-0 max-h-80 list-none overflow-y-auto p-0;
}

.composer-dropdown-group {
  @apply m-0 px-2.5 pt-2 pb-1 text-xs font-medium;
  color: var(--text-tertiary);
}

.composer-dropdown-option {
  @apply flex w-full items-center gap-3 border-0 bg-transparent px-2.5 py-2 text-left transition;
  border-radius: 10px;
  color: var(--text-primary);
}

.composer-dropdown-option:hover {
  background: var(--surface-hover);
}

.composer-dropdown-option-copy {
  @apply flex min-w-0 flex-1 flex-col gap-0.5;
}

.composer-dropdown-option-label {
  @apply text-sm font-medium leading-5;
}

.composer-dropdown-option-description {
  @apply text-xs leading-4;
  color: var(--text-tertiary);
}

.composer-dropdown-option.is-selected .composer-dropdown-option-label {
  color: var(--accent);
}

.composer-dropdown-check {
  @apply h-4 w-4 shrink-0;
  color: var(--accent);
}

.composer-dropdown-empty {
  @apply px-2.5 py-2 text-xs;
  color: var(--text-tertiary);
}

.composer-dropdown-add {
  @apply mt-1 flex w-full items-center border-0 bg-transparent px-2.5 py-2 text-left text-sm font-medium transition;
  border-radius: 10px;
  color: var(--text-primary);
}

.composer-dropdown-add:hover {
  background: var(--surface-hover);
}

.composer-dropdown-add-wrap {
  @apply mt-1 pt-1;
}

.composer-dropdown-add-actions {
  @apply mt-1 flex items-center gap-1;
}

.composer-dropdown-add-btn {
  @apply rounded-full border-0 px-3 py-1 text-xs font-medium transition;
  background: var(--surface-active);
  color: var(--text-primary);
}

.composer-dropdown-add-btn:hover {
  background: var(--surface-hover);
}
</style>
