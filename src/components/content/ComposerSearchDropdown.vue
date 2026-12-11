<template>
  <div ref="rootRef" class="search-dropdown">
    <button
      class="search-dropdown-trigger"
      type="button"
      :disabled="disabled"
      :aria-expanded="isOpen"
      aria-haspopup="listbox"
      @click="onToggle"
    >
      <span class="search-dropdown-value">{{ displayLabel }}</span>
      <IconTablerChevronDown class="search-dropdown-chevron" />
    </button>

    <div
      v-if="isOpen"
      class="search-dropdown-menu-wrap"
      :class="{
        'search-dropdown-menu-wrap-up': openDirection === 'up',
        'search-dropdown-menu-wrap-down': openDirection === 'down',
      }"
    >
      <div class="search-dropdown-search-wrap">
        <input
          ref="searchRef"
          v-model="searchQuery"
          class="search-dropdown-search"
          type="text"
          :placeholder="searchPlaceholder"
          @keydown.escape.prevent="isOpen = false"
          @keydown.enter.prevent="selectHighlighted"
          @keydown.arrow-down.prevent="moveHighlight(1)"
          @keydown.arrow-up.prevent="moveHighlight(-1)"
        />
      </div>
      <ul v-if="filtered.length > 0" class="search-dropdown-list" role="listbox">
        <li v-for="(opt, idx) in filtered" :key="opt.value">
          <button
            class="search-dropdown-option"
            :class="{
              'is-selected': selected.has(opt.value),
              'is-highlighted': idx === highlightIdx,
            }"
            type="button"
            @click="onSelect(opt)"
            @pointerenter="highlightIdx = idx"
          >
            <span class="search-dropdown-option-copy">
              <span class="search-dropdown-option-label">{{ opt.label }}</span>
              <span v-if="opt.description" class="search-dropdown-option-desc">{{ opt.description }}</span>
            </span>
            <Check v-if="selected.has(opt.value)" class="search-dropdown-option-check" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <div v-else class="search-dropdown-empty">No results</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Check } from '@lucide/vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'

export type SearchDropdownOption = {
  value: string
  label: string
  description?: string
}

const props = defineProps<{
  options: SearchDropdownOption[]
  selectedValues: string[]
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  openDirection?: 'up' | 'down'
}>()

const emit = defineEmits<{
  toggle: [value: string, checked: boolean]
}>()

const rootRef = ref<HTMLElement | null>(null)
const searchRef = ref<HTMLInputElement | null>(null)
const isOpen = ref(false)
const searchQuery = ref('')
const highlightIdx = ref(0)

const openDirection = computed(() => props.openDirection ?? 'down')
const selected = computed(() => new Set(props.selectedValues))

const displayLabel = computed(() => {
  if (props.selectedValues.length === 0) return props.placeholder || 'Select...'
  if (props.selectedValues.length === 1) {
    const opt = props.options.find((o) => o.value === props.selectedValues[0])
    return opt?.label || props.placeholder || 'Select...'
  }
  return `${props.selectedValues.length} selected`
})

const filtered = computed(() => {
  const q = searchQuery.value.toLowerCase().trim()
  if (!q) return props.options
  return props.options.filter(
    (o) =>
      o.label.toLowerCase().includes(q) ||
      (o.description?.toLowerCase().includes(q) ?? false),
  )
})

function onToggle(): void {
  if (props.disabled) return
  isOpen.value = !isOpen.value
  if (isOpen.value) {
    searchQuery.value = ''
    highlightIdx.value = 0
    nextTick(() => searchRef.value?.focus())
  }
}

function onSelect(opt: SearchDropdownOption): void {
  emit('toggle', opt.value, !selected.value.has(opt.value))
}

function moveHighlight(delta: number): void {
  if (filtered.value.length === 0) return
  highlightIdx.value = (highlightIdx.value + delta + filtered.value.length) % filtered.value.length
}

function selectHighlighted(): void {
  const opt = filtered.value[highlightIdx.value]
  if (opt) onSelect(opt)
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!isOpen.value) return
  const root = rootRef.value
  if (!root) return
  const target = event.target
  if (!(target instanceof Node)) return
  if (root.contains(target)) return
  isOpen.value = false
}

watch(searchQuery, () => { highlightIdx.value = 0 })

onMounted(() => window.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => window.removeEventListener('pointerdown', onDocumentPointerDown))
</script>

<style scoped>
@reference "tailwindcss";

.search-dropdown {
  @apply relative inline-flex min-w-0;
}

/* A setting chip in the composer's bottom row, like the model and effort chips. */
.search-dropdown-trigger {
  @apply inline-flex h-8 items-center gap-1 rounded-full border-0 bg-transparent pl-3 pr-2 text-sm font-medium leading-none outline-none transition;
  color: var(--text-secondary);
}

.search-dropdown-trigger:hover:not(:disabled),
.search-dropdown-trigger[aria-expanded='true'] {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.search-dropdown-trigger:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.search-dropdown-trigger:disabled {
  @apply cursor-not-allowed;
  color: var(--text-faint);
}

.search-dropdown-value {
  @apply whitespace-nowrap text-left;
}

.search-dropdown-chevron {
  @apply h-3.5 w-3.5 shrink-0;
  color: var(--text-tertiary);
}

.search-dropdown-menu-wrap {
  @apply absolute left-0 z-30 w-80 max-sm:w-64 max-sm:left-auto max-sm:right-0 p-1.5;
  border-radius: var(--radius-popover);
  background: var(--surface-card);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}

.search-dropdown-menu-wrap-down {
  @apply top-[calc(100%+8px)];
}

.search-dropdown-menu-wrap-up {
  @apply bottom-[calc(100%+10px)];
}

.search-dropdown-search-wrap {
  @apply px-0.5 pb-1.5;
}

.search-dropdown-search {
  @apply w-full border-0 px-2.5 py-1.5 text-sm outline-none transition;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--text-primary);
}

.search-dropdown-search::placeholder {
  color: var(--text-tertiary);
}

.search-dropdown-search:focus {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.search-dropdown-list {
  @apply m-0 max-h-72 list-none overflow-y-auto p-0;
}

.search-dropdown-option {
  @apply flex w-full items-center gap-3 border-0 bg-transparent px-2.5 py-2 text-left transition;
  border-radius: 10px;
  color: var(--text-primary);
}

.search-dropdown-option.is-highlighted {
  background: var(--surface-hover);
}

.search-dropdown-option-copy {
  @apply flex min-w-0 flex-1 flex-col gap-0.5;
}

.search-dropdown-option-label {
  @apply truncate font-mono text-[13px] leading-5;
  color: var(--accent);
}

.search-dropdown-option-label::before {
  content: '/';
}

.search-dropdown-option-desc {
  @apply truncate text-xs leading-4;
  color: var(--text-tertiary);
}

.search-dropdown-option-check {
  @apply h-4 w-4 shrink-0;
  color: var(--accent);
}

.search-dropdown-empty {
  @apply p-3 text-center text-sm;
  color: var(--text-tertiary);
}
</style>
