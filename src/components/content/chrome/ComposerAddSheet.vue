<template>
  <BottomSheet :open="open" title="Add to chat" @update:open="emit('update:open', $event)">
    <div class="add-sheet-tiles">
      <button type="button" class="add-sheet-tile" @click="emit('camera')">
        <span class="add-sheet-icon"><Camera aria-hidden="true" /></span>
        <span>Camera</span>
      </button>
      <button type="button" class="add-sheet-tile" @click="emit('photos')">
        <span class="add-sheet-icon"><Image aria-hidden="true" /></span>
        <span>Photos</span>
      </button>
      <button type="button" class="add-sheet-tile" @click="emit('files')">
        <span class="add-sheet-icon"><FileUp aria-hidden="true" /></span>
        <span>Files</span>
      </button>
    </div>

    <div class="add-sheet-rows">
      <button v-if="skillCount > 0" type="button" class="add-sheet-row" @click="emit('skills')">
        <span class="add-sheet-icon add-sheet-icon--row"><Puzzle aria-hidden="true" /></span>
        <span class="add-sheet-row-label">Skills</span>
        <span v-if="selectedSkillCount > 0" class="add-sheet-row-meta">{{ selectedSkillCount }} added</span>
        <ChevronRight class="add-sheet-row-chevron" aria-hidden="true" />
      </button>
      <button type="button" class="add-sheet-row" @click="emit('mention')">
        <span class="add-sheet-icon add-sheet-icon--row"><AtSign aria-hidden="true" /></span>
        <span class="add-sheet-row-label">Mention a chat or file</span>
        <ChevronRight class="add-sheet-row-chevron" aria-hidden="true" />
      </button>
      <button v-if="newChat" type="button" class="add-sheet-row" @click="emit('new-chat')">
        <span class="add-sheet-icon add-sheet-icon--row"><SquarePen aria-hidden="true" /></span>
        <span class="add-sheet-row-label">New chat</span>
        <ChevronRight class="add-sheet-row-chevron" aria-hidden="true" />
      </button>
    </div>

    <template v-if="settings">
      <div class="add-sheet-rows add-sheet-rows--settings">
        <button
          type="button"
          class="add-sheet-row"
          :disabled="settings.disabled"
          :aria-label="`Model and effort: ${settings.summary}`"
          @click="emit('model-and-effort')"
        >
          <span class="add-sheet-icon add-sheet-icon--row"><SlidersHorizontal aria-hidden="true" /></span>
          <span class="add-sheet-row-copy">
            <span class="add-sheet-row-label">Model and effort</span>
            <span class="add-sheet-row-detail">{{ settings.summary }}</span>
          </span>
          <ChevronRight class="add-sheet-row-chevron" aria-hidden="true" />
        </button>
      </div>
      <p v-if="settings.note" class="add-sheet-note" :class="`is-${settings.tone}`">{{ settings.note }}</p>
    </template>
  </BottomSheet>
</template>

<script setup lang="ts">
import { AtSign, Camera, ChevronRight, FileUp, Image, Puzzle, SlidersHorizontal, SquarePen } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'

/** A channel's "Model and effort" entry, which takes the place of its composer's chips. */
export type ComposerSettingsEntry = {
  /** "Opus 5.5 · High" */
  summary: string
  /** Off while Claude replies, as the chips are. */
  disabled: boolean
  /** Context use once it passes 70% ("Context 74% full. …"); '' before that. */
  note: string
  /** The context ring's tone at that use: warning from 80%, critical from 95%. */
  tone: 'normal' | 'warning' | 'critical'
}

/** The phone composer's "+": Claude Duet's "Add to chat" sheet of tiles and rows. */
defineProps<{
  open: boolean
  skillCount: number
  selectedSkillCount: number
  /** Offer "New chat", for a composer inside a chat. */
  newChat?: boolean
  /** A channel's model and effort, below the rows. */
  settings?: ComposerSettingsEntry | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  camera: []
  photos: []
  files: []
  skills: []
  mention: []
  'new-chat': []
  'model-and-effort': []
}>()
</script>

<style scoped>
.add-sheet-tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}

.add-sheet-tile {
  display: flex;
  min-height: 108px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border-radius: 20px;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 16px;
}

.add-sheet-tile:active,
.add-sheet-row:active {
  background: var(--surface-hover);
}

.add-sheet-tile:focus-visible,
.add-sheet-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.add-sheet-icon {
  display: inline-flex;
  width: 46px;
  height: 46px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-active);
  color: var(--text-primary);
}

.add-sheet-icon :deep(svg) {
  width: 22px;
  height: 22px;
  stroke-width: 1.75;
}

.add-sheet-icon--row {
  width: 40px;
  height: 40px;
}

.add-sheet-icon--row :deep(svg) {
  width: 20px;
  height: 20px;
}

.add-sheet-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
  border-radius: 20px;
}

.add-sheet-row {
  display: flex;
  min-height: 64px;
  align-items: center;
  gap: 14px;
  padding: 0 16px 0 12px;
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
}

.add-sheet-row-label {
  min-width: 0;
  flex: 1;
  font-size: 16px;
}

.add-sheet-row-meta {
  flex: none;
  font-size: 14px;
  color: var(--text-tertiary);
}

.add-sheet-row-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

/* How Claude replies, apart from what is added to the message. */
.add-sheet-rows--settings {
  margin-top: 12px;
}

.add-sheet-row:disabled {
  opacity: 0.5;
}

.add-sheet-row-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 1px;
}

.add-sheet-row-detail {
  overflow: hidden;
  font-size: 14px;
  line-height: 19px;
  color: var(--text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.add-sheet-note {
  margin: 10px 16px 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--text-tertiary);
}

.add-sheet-note.is-warning {
  color: var(--status-attention);
}

.add-sheet-note.is-critical {
  color: var(--status-danger);
}
</style>
