<template>
  <!--
    Claude Duet's session card, with the folder as its "Where" row: a sheet of folders on phones,
    a popover under the card on wide screens.
  -->
  <Popover v-model:open="isOpen">
    <PopoverAnchor as-child>
      <div class="new-thread-where-card">
        <PopoverTrigger as-child>
          <button
            class="new-thread-where-row"
            type="button"
            :disabled="disabled"
            aria-label="Choose workspace folder"
          >
            <IconTablerFolder class="new-thread-where-icon" aria-hidden="true" />
            <span class="new-thread-where-label">Where</span>
            <span class="new-thread-where-value">
              <span class="new-thread-where-name">{{ selectedLabel }}</span>
              <span v-if="selectedPath" class="new-thread-where-path">{{ selectedPath }}</span>
            </span>
            <ChevronRight class="new-thread-where-chevron" aria-hidden="true" />
          </button>
        </PopoverTrigger>
      </div>
    </PopoverAnchor>
    <PopoverContent
      v-if="!isMobile"
      class="new-thread-folder-popover"
      align="end"
      side="bottom"
      :side-offset="8"
      :collision-padding="12"
      @open-auto-focus="onOpenAutoFocus"
    >
      <FolderPickerPanel
        ref="panelRef"
        :model-value="modelValue"
        :options="options"
        :default-add-value="defaultAddValue"
        :home-directory="homeDirectory"
        @select="selectOption"
        @add="confirmAdd"
        @browse="startBrowsing"
        @close="isOpen = false"
      />
    </PopoverContent>
  </Popover>
  <BottomSheet v-if="isMobile" v-model:open="isOpen" title="Where to start">
    <FolderPickerPanel
      sheet
      :model-value="modelValue"
      :options="options"
      :default-add-value="defaultAddValue"
      :home-directory="homeDirectory"
      @select="selectOption"
      @add="confirmAdd"
      @browse="startBrowsing"
      @close="isOpen = false"
    />
  </BottomSheet>
  <HostFolderPicker v-model:open="browserOpen" :initial-path="modelValue" :roots="options.map(option => ({ path: option.value, name: option.label }))" @select="emit('add', $event)" />
</template>

<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { computed, nextTick, ref } from 'vue'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useMobile } from '../../composables/useMobile'
import { displayFolderPath } from '../../utils/phoneChrome'
import IconTablerFolder from '../icons/IconTablerFolder.vue'
import FolderPickerPanel from './chrome/FolderPickerPanel.vue'
import HostFolderPicker from './HostFolderPicker.vue'

type FolderOption = {
  value: string
  label: string
}

const props = withDefaults(defineProps<{
  modelValue: string
  options: FolderOption[]
  placeholder?: string
  defaultAddValue?: string
  /** Shortens paths under it to `~` on phones. */
  homeDirectory?: string
  disabled?: boolean
}>(), {
  placeholder: 'Choose folder',
  defaultAddValue: '',
  homeDirectory: '',
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  add: [value: string]
}>()

const { isMobile } = useMobile()
const isOpen = ref(false)
const browserOpen = ref(false)
const panelRef = ref<InstanceType<typeof FolderPickerPanel> | null>(null)

const selectedLabel = computed(() =>
  props.options.find((option) => option.value === props.modelValue)?.label
  ?? props.placeholder,
)
const selectedPath = computed(() => displayFolderPath(props.modelValue, props.homeDirectory))

function selectOption(value: string): void {
  emit('update:modelValue', value)
  isOpen.value = false
}

function confirmAdd(value: string): void {
  emit('add', value)
  isOpen.value = false
}

function startBrowsing(): void {
  isOpen.value = false
  void nextTick(() => { browserOpen.value = true })
}

function onOpenAutoFocus(event: Event): void {
  event.preventDefault()
  if (typeof window === 'undefined' || !window.matchMedia('(pointer: fine)').matches) return
  panelRef.value?.focusSearch()
}

/** Lets a voice link open the project list when the spoken project was unclear. */
defineExpose({ open: () => { isOpen.value = true } })
</script>

<style scoped>
@reference "tailwindcss";

:global(.new-thread-folder-popover) {
  width: min(26rem, calc(100vw - 1.5rem)) !important;
  max-height: min(32rem, calc(var(--reka-popover-content-available-height) - 0.5rem));
  overflow: hidden;
  padding: 0.5rem !important;
  border-radius: var(--radius-popover) !important;
  background: var(--surface-card) !important;
  color: var(--text-primary) !important;
  box-shadow: var(--shadow-popover) !important;
  --tw-ring-shadow: 0 0 #0000 !important;
}

/* Claude Duet's session card, with the folder as its "Where" row. */
.new-thread-where-card {
  overflow: hidden;
  border-radius: var(--radius-card);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
}

.new-thread-where-row {
  display: flex;
  width: 100%;
  min-height: 68px;
  align-items: center;
  gap: 12px;
  padding: 12px 14px 12px 18px;
  color: var(--text-primary);
  text-align: left;
}

.new-thread-where-row:active:not(:disabled),
.new-thread-where-row[aria-expanded='true'] {
  background: var(--surface-hover);
}

@media (hover: hover) {
  .new-thread-where-row:hover:not(:disabled) {
    background: var(--surface-hover);
  }
}

.new-thread-where-row:disabled {
  opacity: 0.6;
}

.new-thread-where-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.new-thread-where-icon {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--text-secondary);
}

.new-thread-where-label {
  flex: none;
  font-size: 16px;
}

.new-thread-where-value {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
}

.new-thread-where-name,
.new-thread-where-path {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.new-thread-where-name {
  font-size: 16px;
  font-weight: 500;
  line-height: 22px;
}

.new-thread-where-path {
  font-size: 13px;
  line-height: 18px;
  color: var(--text-tertiary);
}

.new-thread-where-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}
</style>
