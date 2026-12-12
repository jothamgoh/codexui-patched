<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, X } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { MadeItem } from '../../../types/made'
import { madePreviewUrl } from '../../../api/madeFiles'
import { renderChatMarkdown } from './chatMarkdown'
import { madeFileType } from './madeFiles'

/**
 * A file a chat made or changed, opened from its card or a link in a reply, as Duet opens a doc:
 * Markdown read as a document, a page drawn with its scripts and network off, code and text as
 * they are, pictures, and PDFs to download. The server serves it by id only, from the chat's own
 * list. A link to any other file says why it can't be shown.
 */
export type FilePreview = { threadId: string; item: MadeItem } | { threadId: string; missing: string }

const props = defineProps<{ file: FilePreview | null }>()
const emit = defineEmits<{ close: [] }>()

/** Nothing a page brings in reaches the network, and its own styles still apply. */
const PAGE_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">`

const text = ref('')
const loading = ref(false)
const error = ref('')

const item = computed(() => (props.file && 'item' in props.file ? props.file.item : null))
const title = computed(() => item.value?.label ?? (props.file && 'missing' in props.file ? props.file.missing.split('/').at(-1) || props.file.missing : ''))
const url = computed(() => (props.file && item.value ? madePreviewUrl(props.file.threadId, item.value.id) : ''))
const kind = computed(() => item.value?.preview ?? null)
const page = computed(() => `${PAGE_POLICY}${text.value}`)
const documentHtml = computed(() => (kind.value === 'markdown' ? renderChatMarkdown(text.value) : ''))

watch(() => props.file, async (file) => {
  text.value = ''
  error.value = ''
  if (!file || !('item' in file) || !['markdown', 'html', 'code', 'text'].includes(file.item.preview ?? '')) return
  loading.value = true
  try {
    const response = await fetch(madePreviewUrl(file.threadId, file.item.id))
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null
      throw new Error(body?.error || `It could not be read (${String(response.status)}).`)
    }
    const body = await response.text()
    if (props.file === file) text.value = body
  } catch (cause) {
    if (props.file === file) error.value = cause instanceof Error ? cause.message : 'It could not be read.'
  } finally {
    if (props.file === file) loading.value = false
  }
}, { immediate: true })

function onOpenChange(open: boolean): void {
  if (!open) emit('close')
}
</script>

<template>
  <BottomSheet :open="file !== null" :title="title" hide-header max-height="92dvh" width="760px" @update:open="onOpenChange">
    <div class="file-preview" data-file-preview>
      <header class="file-preview-header">
        <button type="button" class="file-preview-close" aria-label="Close" @click="emit('close')">
          <X aria-hidden="true" />
        </button>
        <div class="file-preview-heading">
          <p class="file-preview-title">{{ title }}</p>
          <p v-if="item" class="file-preview-type">{{ madeFileType(item) }}<template v-if="item.kind === 'changed'"> · changed by this chat</template></p>
        </div>
        <a v-if="item && kind !== null" class="file-preview-close" :href="url" :download="item.label" :aria-label="`Download ${item.label}`">
          <Download aria-hidden="true" />
        </a>
        <span v-else class="file-preview-spacer" aria-hidden="true" />
      </header>

      <p v-if="file && 'missing' in file" class="file-preview-note">
        This chat didn’t make or change that file, so CodexUI can’t show it here.
      </p>
      <p v-else-if="item && kind === null" class="file-preview-note">CodexUI can’t show this kind of file.</p>
      <p v-else-if="error" class="file-preview-note" role="alert">{{ error }}</p>
      <p v-else-if="loading" class="file-preview-note" role="status">Opening…</p>
      <img v-else-if="kind === 'image' || kind === 'svg'" class="file-preview-picture" :src="url" :alt="title">
      <div v-else-if="kind === 'markdown'" class="file-preview-doc" v-html="documentHtml" />
      <template v-else-if="kind === 'html'">
        <iframe class="file-preview-page" sandbox="" :srcdoc="page" :title="title" />
        <p class="file-preview-small">Shown with its scripts off.</p>
      </template>
      <pre v-else-if="kind === 'code' || kind === 'text'" class="file-preview-code">{{ text }}</pre>
      <p v-else-if="kind === 'pdf'" class="file-preview-note">
        <a class="file-preview-download" :href="url" :download="item?.label">Download the PDF</a>
      </p>
    </div>
  </BottomSheet>
</template>

<style scoped>
.file-preview {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 12px;
}

.file-preview-header {
  position: sticky;
  top: -4px;
  z-index: 1;
  display: grid;
  grid-template-columns: 44px 1fr 44px;
  align-items: center;
  gap: 8px;
  margin: -4px -16px 0;
  padding: 0 12px 10px;
  background: var(--surface-sheet);
}

.file-preview-close {
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
}

.file-preview-close:active {
  background: var(--surface-hover);
}

.file-preview-close :deep(svg) {
  width: 21px;
  height: 21px;
}

.file-preview-heading {
  min-width: 0;
  text-align: center;
}

.file-preview-title {
  margin: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 1.0625rem;
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-preview-type,
.file-preview-small {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  line-height: 1.35;
}

.file-preview-small {
  text-align: center;
}

.file-preview-note {
  margin: 24px 0;
  color: var(--text-secondary);
  font-size: 0.9375rem;
  line-height: 1.5;
  text-align: center;
}

.file-preview-download {
  color: var(--status-working);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.file-preview-picture {
  display: block;
  max-width: 100%;
  max-height: 72dvh;
  margin: 0 auto;
  border-radius: 12px;
  background: #fff;
  object-fit: contain;
}

/* A page keeps its own look, on white as a browser shows it. */
.file-preview-page {
  width: 100%;
  height: min(70dvh, 720px);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: #fff;
}

.file-preview-code {
  margin: 0;
  padding: 14px;
  overflow-x: auto;
  border-radius: 12px;
  background: var(--surface-code);
  color: var(--text-primary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.8125rem;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* A Markdown file reads as a document, in the chat's type. */
.file-preview-doc {
  padding: 0 4px 12px;
  color: var(--text-primary);
  font-size: 1rem;
  line-height: 1.6;
  overflow-wrap: break-word;
}

.file-preview-doc :deep(:is(h1, h2, h3, h4)) {
  margin: 1.1em 0 0.45em;
  font-weight: 600;
  line-height: 1.3;
}

.file-preview-doc :deep(h1) { font-size: 1.4em; }
.file-preview-doc :deep(h2) { font-size: 1.2em; }
.file-preview-doc :deep(:is(h3, h4)) { font-size: 1.05em; }
.file-preview-doc :deep(:first-child) { margin-top: 0; }
.file-preview-doc :deep(p) { margin: 0 0 0.8em; text-wrap: pretty; }
.file-preview-doc :deep(:is(ul, ol)) { margin: 0 0 0.8em; padding-left: 1.35em; }
.file-preview-doc :deep(li) { margin: 0.3em 0; }
.file-preview-doc :deep(ul) { list-style: disc; }
.file-preview-doc :deep(ol) { list-style: decimal; }
.file-preview-doc :deep(li::marker) { color: var(--text-secondary); font-weight: 600; }
.file-preview-doc :deep(strong) { font-weight: 600; }
.file-preview-doc :deep(blockquote) { margin: 0 0 0.8em; padding-left: 0.9em; border-left: 3px solid var(--border-strong); color: var(--text-secondary); }
.file-preview-doc :deep(:not(pre) > code) { padding: 0.1em 0.35em; border-radius: 6px; background: var(--code-inline-bg); font-size: 0.875em; }
.file-preview-doc :deep(pre) { overflow-x: auto; padding: 12px 14px; border-radius: 12px; background: var(--surface-code); font-size: 0.8125rem; }
.file-preview-doc :deep(.md-code-header) { display: none; }
.file-preview-doc :deep(.md-table) { overflow-x: auto; margin: 0 0 0.8em; border: 1px solid var(--border-strong); border-radius: 12px; }
.file-preview-doc :deep(table) { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
.file-preview-doc :deep(:is(th, td)) { padding: 8px 10px; border-bottom: 1px solid var(--border-soft); text-align: left; vertical-align: top; }
.file-preview-doc :deep(th) { background: color-mix(in srgb, var(--text-primary) 5%, transparent); font-weight: 600; }
.file-preview-doc :deep(img) { max-width: 100%; border-radius: 10px; }
.file-preview-doc :deep(a) { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
</style>
