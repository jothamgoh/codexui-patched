<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, CodeXml, FileText, FileType, Globe, Image } from '@lucide/vue'
import type { MadeItem } from '../../../types/made'
import { madePreviewUrl, type MadeScope } from '../../../api/madeFiles'
import { madeFileType, madeItemLine } from './madeFiles'

/**
 * A Made list's rows, as Duet's Make list shows them: a tile in the file's colour (a picture shows
 * itself, a page online its globe), the name, and what it is and when ("Document · MD · 2 h ago").
 * Files a chat changed rather than made fold away under "Changed files". A tap opens the preview.
 */
const props = defineProps<{
  items: MadeItem[]
  /** The list the items are in, for the pictures' thumbnails. */
  scope: MadeScope
  now: number
  /** The task an item was made for, by name, on a line of its own in a list that spans tasks (a channel's). */
  taskTitle?: (todoId: string) => string
}>()
const emit = defineEmits<{ open: [item: MadeItem] }>()

const ICONS = { markdown: FileText, html: Globe, code: CodeXml, text: FileText, pdf: FileType, image: Image, svg: Image }

const made = computed(() => props.items.filter((item) => item.kind === 'made'))
const changed = computed(() => props.items.filter((item) => item.kind === 'changed'))
const changedOpen = ref(false)
/** Made files, then the changed ones behind their toggle. */
const groups = computed(() => [
  { key: 'made', items: made.value },
  ...(changed.value.length > 0 ? [{ key: 'changed', items: changedOpen.value ? changed.value : [] }] : []),
])
const failed = ref(new Set<string>())

function tone(item: MadeItem): string {
  return item.url ? 'page' : item.preview ?? 'file'
}

function picture(item: MadeItem): boolean {
  return (item.preview === 'image' || item.preview === 'svg') && !failed.value.has(item.id)
}

function icon(item: MadeItem) {
  if (item.url) return Globe
  return item.preview ? ICONS[item.preview] : FileText
}

function task(item: MadeItem): string {
  return item.todoId && props.taskTitle ? props.taskTitle(item.todoId) : ''
}

function onPictureError(item: MadeItem): void {
  failed.value = new Set([...failed.value, item.id])
}
</script>

<template>
  <div class="made-rows" data-made-rows>
    <template v-for="group in groups" :key="group.key">
      <button
        v-if="group.key === 'changed'"
        type="button"
        class="made-rows-changed"
        :aria-expanded="changedOpen"
        data-made-changed
        @click="changedOpen = !changedOpen"
      >
        <span>Changed files</span>
        <span class="made-rows-count">{{ changed.length }}</span>
        <ChevronDown class="made-rows-chevron" aria-hidden="true" />
      </button>
      <ul v-if="group.items.length > 0" class="made-rows-list">
        <li v-for="item in group.items" :key="item.id">
          <button
            type="button"
            class="made-row"
            :data-kind="tone(item)"
            :aria-label="`Open ${item.label}, ${item.kind === 'changed' ? 'changed, ' : ''}${madeFileType(item)}`"
            data-made-row
            @click="emit('open', item)"
          >
            <span class="made-row-tile" aria-hidden="true">
              <img v-if="picture(item)" class="made-row-picture" :src="madePreviewUrl(scope, item.id)" alt="" loading="lazy" decoding="async" @error="onPictureError(item)">
              <component :is="icon(item)" v-else class="made-row-icon" />
            </span>
            <span class="made-row-text">
              <span class="made-row-name">{{ item.label }}</span>
              <span class="made-row-line">{{ madeItemLine(item, now) }}</span>
              <span v-if="task(item)" class="made-row-task">{{ task(item) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.made-rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.made-rows-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* As the brief's resources: a tile, then the name over a quieter line. */
.made-row {
  --made-tone: var(--brand);
  display: flex;
  width: 100%;
  min-height: 56px;
  align-items: center;
  gap: 12px;
  margin: 0 -8px;
  padding: 6px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
  box-sizing: content-box;
}

.made-row[data-kind='html'],
.made-row[data-kind='page'] { --made-tone: var(--status-working); }
.made-row[data-kind='code'] { --made-tone: var(--status-attention); }
.made-row[data-kind='pdf'] { --made-tone: var(--status-danger); }
.made-row[data-kind='image'],
.made-row[data-kind='svg'] { --made-tone: var(--status-ready); }

.made-row:active {
  background: var(--surface-hover);
}

.made-row:focus-visible,
.made-rows-changed:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.made-row-tile {
  position: relative;
  display: inline-flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 11px;
  background: color-mix(in srgb, var(--made-tone) 14%, var(--content-bg));
  color: var(--made-tone);
}

/* The tile's edge, drawn over a picture too, so a white one keeps its shape on a light page. */
.made-row-tile::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--made-tone) 26%, transparent);
  pointer-events: none;
}

.made-row-icon {
  width: 20px;
  height: 20px;
}

.made-row-picture {
  width: 100%;
  height: 100%;
  background: #fff;
  object-fit: cover;
  object-position: top left;
}

.made-row-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.made-row-name,
.made-row-line,
.made-row-task {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.made-row-name {
  font-size: 15.5px;
  line-height: 21px;
}

.made-row-line {
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

/* In a channel's list, the task it was made for. */
.made-row-task {
  color: var(--text-faint);
  font-size: 13px;
  line-height: 17px;
}

.made-rows-changed {
  display: flex;
  min-height: 44px;
  align-items: center;
  gap: 8px;
  margin: 0 -8px;
  padding: 0 8px;
  border-radius: 12px;
  color: var(--text-secondary);
  font-size: 14px;
  -webkit-tap-highlight-color: transparent;
}

.made-rows-count {
  color: var(--text-tertiary);
}

.made-rows-chevron {
  width: 16px;
  height: 16px;
  color: var(--text-tertiary);
  transition: transform 160ms ease;
}

.made-rows-changed[aria-expanded='true'] .made-rows-chevron {
  transform: rotate(180deg);
}

@media (hover: hover) and (pointer: fine) {
  .made-row:hover,
  .made-rows-changed:hover {
    background: var(--surface-hover);
  }
}

@media (prefers-reduced-motion: reduce) {
  .made-rows-chevron {
    transition: none;
  }
}
</style>
