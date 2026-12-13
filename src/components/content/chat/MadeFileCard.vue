<script setup lang="ts">
import { computed, ref } from 'vue'
import { CodeXml, FileText, FileType, Globe, Image } from '@lucide/vue'
import type { MadeItem } from '../../../types/made'
import { madePreviewUrl } from '../../../api/madeFiles'
import { madeKind, madeTileKind } from './madeFiles'

/**
 * A file the chat made, under the reply of the turn that made it, as Duet's file card: a tile in
 * the file's colour (a picture shows itself), its name, and what it is ("Web page"). A tap opens
 * its preview.
 */
const props = defineProps<{ item: MadeItem; threadId: string }>()
const emit = defineEmits<{ open: [item: MadeItem] }>()

const ICONS = { markdown: FileText, html: Globe, code: CodeXml, text: FileText, pdf: FileType, image: Image, svg: Image }

const picture = computed(() => props.item.preview === 'image' || props.item.preview === 'svg')
const failed = ref(false)
const tile = computed(() => madeTileKind(props.item))
const icon = computed(() => (tile.value === 'page' ? Globe : tile.value === 'file' ? FileText : ICONS[tile.value]))
</script>

<template>
  <button
    type="button"
    class="made-card"
    :data-kind="tile"
    :aria-label="`Open ${item.label}, ${madeKind(item)}`"
    data-made-card
    @click="emit('open', item)"
  >
    <span class="made-card-tile" aria-hidden="true">
      <img v-if="picture && !failed" class="made-card-picture" :src="madePreviewUrl({ threadId }, item.id)" alt="" loading="lazy" decoding="async" @error="failed = true">
      <component :is="icon" v-else class="made-card-icon" />
    </span>
    <span class="made-card-text">
      <span class="made-card-name">{{ item.label }}</span>
      <span class="made-card-type">{{ madeKind(item) }}</span>
    </span>
  </button>
</template>

<style scoped>
.made-card {
  --made-tone: var(--brand);
  position: relative;
  display: flex;
  width: 100%;
  max-width: 420px;
  min-height: 72px;
  align-items: center;
  gap: 16px;
  overflow: hidden;
  padding: 0 16px 0 20px;
  border: 1px solid color-mix(in srgb, var(--made-tone) 22%, var(--border-strong));
  border-radius: 14px;
  background: color-mix(in srgb, var(--made-tone) 5%, var(--content-bg));
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.made-card:active {
  background: color-mix(in srgb, var(--made-tone) 10%, var(--content-bg));
}

.made-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.made-card[data-kind='html'] { --made-tone: var(--status-working); }
.made-card[data-kind='code'] { --made-tone: var(--status-attention); }
.made-card[data-kind='pdf'] { --made-tone: var(--status-danger); }
.made-card[data-kind='image'],
.made-card[data-kind='svg'] { --made-tone: var(--status-ready); }

/* Duet's tile starts near the card's top and runs off its bottom edge. */
.made-card-tile {
  position: relative;
  display: flex;
  flex: none;
  align-self: flex-end;
  width: 56px;
  height: 58px;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--made-tone) 32%, transparent);
  border-bottom: 0;
  border-radius: 9px 9px 0 0;
  background: color-mix(in srgb, var(--made-tone) 16%, var(--content-bg));
  color: var(--made-tone);
}

.made-card-icon {
  width: 22px;
  height: 22px;
  margin-bottom: 6px;
}

.made-card-picture {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top left;
  background: #fff;
}

.made-card-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.made-card-name {
  overflow: hidden;
  font-size: 0.9375rem;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.made-card-type {
  color: var(--text-secondary);
  font-size: 0.8125rem;
  line-height: 1.3;
}
</style>
