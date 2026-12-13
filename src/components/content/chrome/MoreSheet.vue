<template>
  <BottomSheet :open="open" :title="title" :return-focus="returnFocus" @update:open="setOpen">
    <div v-if="renaming" class="more-sheet-rename">
      <div class="more-sheet-rename-field" data-more-rename>
        <DictationField
          ref="renameField"
          v-model="draft"
          wrap
          rows="2"
          :label="renameLabel"
          maxlength="500"
          enterkeyhint="done"
          @keydown.enter.exact.prevent="saveName"
          @busy-change="dictating = $event"
        />
      </div>
      <button type="button" class="more-sheet-save" :disabled="!canSave" data-more-save @click="saveName">Save</button>
    </div>
    <template v-else>
      <div v-if="heading" class="more-sheet-heading">
        <span class="more-sheet-heading-title">{{ heading.title }}</span>
        <span v-if="heading.detail" class="more-sheet-heading-detail">{{ heading.detail }}</span>
      </div>
      <div class="more-sheet-rows">
        <button
          v-for="action in actions"
          :key="action.id"
          type="button"
          class="more-sheet-row"
          :class="{ 'is-danger': action.danger }"
          :data-more-action="action.id"
          @click="choose(action)"
        >
          <component :is="action.icon" class="more-sheet-row-icon" aria-hidden="true" />
          <span class="more-sheet-row-copy">
            <span class="more-sheet-row-label">{{ confirming === action.id ? action.confirm : action.label }}</span>
            <span v-if="action.note" class="more-sheet-row-note">{{ action.note }}</span>
          </span>
          <ChevronRight v-if="action.opens" class="more-sheet-row-chevron" aria-hidden="true" />
        </button>
      </div>
      <p v-if="error" class="more-sheet-error" role="alert">{{ error }}</p>
    </template>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, type Component } from 'vue'
import { ChevronRight } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import DictationField from '../DictationField.vue'

/**
 * One row of a ⋯ sheet. `danger` draws it red, as Duet's Stop and a delete; `confirm` makes it wait
 * for a second tap, which the row asks for in those words ("Tap again to archive"); `opens` marks a
 * row that opens a page or another sheet, with a chevron; `renames` asks for a new name in the sheet
 * itself, which then answers with `rename` instead of `select`; `focuses` marks a row that puts the
 * caret in a field on the page, so closing the sheet leaves the focus there instead of on the ⋯.
 */
export type MoreAction = {
  id: string
  label: string
  icon: Component
  note?: string
  danger?: boolean
  confirm?: string
  opens?: boolean
  renames?: boolean
  focuses?: boolean
}

/**
 * A chat's or a task's ⋯, as Duet's More sheet: what it is at the top (its title and where it is),
 * then one row per action, each with its glyph. A tap runs the action and closes the sheet, after a
 * second tap for one that asks for it. Rename turns the sheet into a field with the mic and Save.
 */
const props = withDefaults(defineProps<{
  open: boolean
  title: string
  heading?: { title: string; detail: string } | null
  actions: MoreAction[]
  /** The rename field's label, read out by a screen reader and its mic: "Chat name". */
  renameLabel?: string
  /** The name as it is, which the field starts with. */
  renameValue?: string
  /** Why the last action on this sheet's chat or task failed. */
  error?: string
}>(), { heading: null, renameLabel: 'Name', renameValue: '', error: '' })

const emit = defineEmits<{
  'update:open': [open: boolean]
  select: [id: string]
  rename: [name: string]
}>()

const renaming = ref(false)
const confirming = ref('')
/** Closing gives the focus back to the ⋯, unless the row chosen put it in a field. */
const returnFocus = ref(true)
const draft = ref('')
/** The rename field's mic is recording or transcribing: Save waits for its words. */
const dictating = ref(false)
const renameField = ref<InstanceType<typeof DictationField> | null>(null)

// Each opening starts on the menu, with nothing waiting for a second tap.
watch(() => props.open, (open) => {
  if (!open) return
  renaming.value = false
  confirming.value = ''
  returnFocus.value = true
})

function setOpen(open: boolean): void {
  emit('update:open', open)
}

function choose(action: MoreAction): void {
  if (action.renames) {
    confirming.value = ''
    draft.value = props.renameValue
    renaming.value = true
    void nextTick(() => {
      const box = renameField.value?.field()
      box?.focus()
      box?.select()
    })
    return
  }
  if (action.confirm && confirming.value !== action.id) {
    confirming.value = action.id
    return
  }
  confirming.value = ''
  returnFocus.value = !action.focuses
  emit('select', action.id)
  setOpen(false)
}

const name = computed(() => draft.value.replace(/\s+/gu, ' ').trim())
const canSave = computed(() => name.value.length > 0 && !dictating.value)

/** Saves a new name; the same name, or a blank one, saves nothing. */
function saveName(): void {
  if (!canSave.value) return
  if (name.value !== props.renameValue.replace(/\s+/gu, ' ').trim()) emit('rename', name.value)
  setOpen(false)
}
</script>

<style scoped>
.more-sheet-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
  padding: 14px 16px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.more-sheet-heading-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--text-primary);
  font-size: 17px;
  font-weight: 600;
  line-height: 22px;
  overflow-wrap: anywhere;
}

.more-sheet-heading-detail {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.more-sheet-rows {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.more-sheet-row {
  display: flex;
  min-height: 56px;
  align-items: center;
  gap: 14px;
  padding: 8px 16px;
  color: var(--text-primary);
  font-size: 16px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.more-sheet-row + .more-sheet-row {
  border-top: 1px solid var(--border-subtle);
}

.more-sheet-row:active {
  background: var(--surface-hover);
}

.more-sheet-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.more-sheet-row.is-danger {
  color: var(--status-danger);
}

.more-sheet-row-icon {
  width: 20px;
  height: 20px;
  flex: none;
  stroke-width: 1.75;
}

.more-sheet-row-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.more-sheet-row-note {
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 17px;
}

.more-sheet-row-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.more-sheet-error {
  margin: 12px 4px 0;
  color: var(--status-danger);
  font-size: 14px;
}

.more-sheet-rename {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.more-sheet-rename-field :deep([data-dictation-target]) {
  width: 100%;
  min-height: 56px;
  padding: 15px 52px 15px 16px;
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 22px;
  resize: none;
}

.more-sheet-rename-field :deep([data-dictation-target]:focus-visible) {
  border-color: var(--accent);
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.more-sheet-rename-field :deep(.dictation-field-mic) {
  top: 6px;
  right: 6px;
}

.more-sheet-save {
  min-height: 50px;
  border-radius: var(--radius-pill);
  background: var(--text-primary);
  color: var(--content-bg);
  font-size: 16px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.more-sheet-save:disabled {
  opacity: 0.45;
}

.more-sheet-save:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
