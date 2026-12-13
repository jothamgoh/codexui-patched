<template>
  <section class="standing-rules" aria-label="What Claude can do without asking" data-standing-rules>
    <p class="settings-caption">Tell Claude once what it can do without asking, or what to leave alone. Every channel follows these.</p>

    <div class="settings-section">
      <ol class="standing-rules-list" aria-label="Your rules">
        <li v-for="(row, index) in rows" :key="row.key" class="standing-rules-row" data-standing-rule>
          <DictationField
            :ref="(field) => keepField(row.key, field)"
            v-model="row.text"
            wrap
            :label="`Rule ${String(index + 1)}`"
            :placeholder="index === 0 ? 'Add bills as to-dos without asking' : 'Another rule'"
            :maxlength="MAX_STANDING_RULE_LENGTH"
            enterkeyhint="done"
            autocomplete="off"
            :disabled="!ready"
            @keydown.enter.prevent
            @busy-change="setDictating(row.key, $event)"
          />
          <button type="button" class="standing-rules-remove" :aria-label="`Remove rule ${String(index + 1)}`" :disabled="!ready" @click="remove(index)">
            <X aria-hidden="true" />
          </button>
        </li>
      </ol>
      <button type="button" class="standing-rules-add" :disabled="!ready || rows.length >= MAX_STANDING_RULES" @click="void add()">
        <Plus aria-hidden="true" />
        Add a rule
      </button>
      <p class="settings-caption">Such as “Draft replies to customers” or “Never touch my personal Gmail”. Claude still asks before it spends, sends or deletes anything.</p>
    </div>

    <div class="standing-rules-actions">
      <span v-if="savedNote" class="standing-rules-saved" role="status">{{ savedNote }}</span>
      <button type="button" class="standing-rules-save" :disabled="!ready || !changed || saving || dictating" @click="void saveRules()">
        {{ saving ? 'Saving…' : 'Save' }}
      </button>
    </div>
    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue'
import { Plus, X } from '@lucide/vue'
import { useStandingRules } from '../../../composables/useStandingRules'
import { MAX_STANDING_RULE_LENGTH, MAX_STANDING_RULES } from '../../../types/standingRules'
import DictationField from '../DictationField.vue'
import './settings.css'

/**
 * Settings › What Claude can do without asking: Jo's standing rules, each a sentence in his words
 * with its mic. Every channel's chat follows them from its next reply. They save when he taps Save,
 * as the morning brief's words do, tidied by the server: empty ones and repeats go.
 */
type Row = { key: number; text: string }

const { standingRules, loadError, refresh, save } = useStandingRules()
if (!standingRules.value) void refresh()

let nextKey = 0
const rows = ref<Row[]>([])
const fields = new Map<number, InstanceType<typeof DictationField>>()
const dictatingRows = ref(new Set<number>())
const saving = ref(false)
const saveError = ref('')
const savedNote = ref('')

const ready = computed(() => standingRules.value !== null)
const dictating = computed(() => dictatingRows.value.size > 0)
const error = computed(() => saveError.value || loadError.value)

/** A rule as the server keeps it: one line, spaces tidied. */
const tidy = (text: string): string => text.replace(/\s+/gu, ' ').trim()
const shownRules = computed(() => rows.value.map((row) => tidy(row.text)).filter(Boolean))
const changed = computed(() => shownRules.value.join('\n') !== (standingRules.value?.rules ?? []).join('\n'))

/** The saved rules as rows, with one empty row to write in when there are none. */
function rowsOf(rules: string[]): Row[] {
  return (rules.length > 0 ? rules : ['']).map((text) => ({ key: nextKey++, text }))
}

// The saved rules come back whenever they change, such as from another device when Settings opens.
watch(() => standingRules.value?.rules, (rules) => {
  if (rules) rows.value = rowsOf(rules)
}, { immediate: true })
// "Saved" stays until Jo changes a rule again.
watch(changed, (isChanged) => {
  if (isChanged) savedNote.value = ''
})

function keepField(key: number, field: Element | ComponentPublicInstance | null): void {
  if (field) fields.set(key, field as InstanceType<typeof DictationField>)
  else fields.delete(key)
}

function setDictating(key: number, busy: boolean): void {
  const next = new Set(dictatingRows.value)
  if (busy) next.add(key)
  else next.delete(key)
  dictatingRows.value = next
}

/** "Add a rule": a new empty row at the end, focused. */
async function add(): Promise<void> {
  const row = { key: nextKey++, text: '' }
  rows.value = [...rows.value, row]
  await nextTick()
  fields.get(row.key)?.focus()
}

function remove(index: number): void {
  const [row] = rows.value.splice(index, 1)
  if (row) setDictating(row.key, false)
  if (rows.value.length === 0) rows.value = rowsOf([])
}

async function saveRules(): Promise<void> {
  saving.value = true
  saveError.value = ''
  try {
    await save(shownRules.value)
    savedNote.value = 'Saved'
  } catch (cause) {
    saveError.value = cause instanceof Error && cause.message ? cause.message : 'Couldn’t save your rules. Try again.'
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.standing-rules {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.standing-rules-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border-radius: 20px;
  background: var(--border-subtle);
  list-style: none;
}

.standing-rules-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 8px 10px 12px;
  background: var(--surface-card);
}

.standing-rules-row :deep([data-dictation-target]) {
  min-height: 48px;
  resize: none;
}

.standing-rules-remove {
  display: inline-flex;
  width: 40px;
  height: 48px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  color: var(--text-tertiary);
}

.standing-rules-remove :deep(svg) {
  width: 18px;
  height: 18px;
}

.standing-rules-add {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  align-self: flex-start;
  gap: 8px;
  padding: 0 16px;
  color: var(--text-primary);
  font-size: 16px;
}

.standing-rules-add :deep(svg) {
  width: 18px;
  height: 18px;
  color: var(--text-secondary);
}

.standing-rules-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.standing-rules-saved {
  color: var(--text-tertiary);
  font-size: 14px;
}

.standing-rules-save {
  display: inline-flex;
  min-height: 40px;
  align-items: center;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  font-size: 15px;
}

.standing-rules-remove:disabled,
.standing-rules-add:disabled,
.standing-rules-save:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.standing-rules-remove:focus-visible,
.standing-rules-add:focus-visible,
.standing-rules-save:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
