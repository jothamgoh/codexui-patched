<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowUp, ArrowUpRight, CircleCheck, Download, X } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { MAX_MADE_ASK_LENGTH, type MadeAskResult, type MadeItem } from '../../../types/made'
import { askMadeChange, madePreviewUrl, type MadeAskScope, type MadeScope } from '../../../api/madeFiles'
import DictationField from '../DictationField.vue'
import { renderChatMarkdown } from './chatMarkdown'
import { madeFileType } from './madeFiles'

/**
 * A file a chat made or changed, opened from its card or a link in a reply, or from a task's or
 * a channel's Made list, as Duet opens a doc: Markdown read as a document, a page drawn with its
 * scripts and network off, code and text as they are, pictures, and PDFs to download; a page
 * online opens in the browser. The server serves it by id only, from the list it is in. A link to
 * any other file says why it can't be shown. From a Made list, "Ask for a change" sends the chat
 * that made it Jo's words, as Duet's Make sheet does with "Reply to Claude".
 */
export type FilePreview =
  | { threadId: string; item: MadeItem }
  | { threadId: string; missing: string }
  | { scope: MadeAskScope; item: MadeItem }

const props = defineProps<{ file: FilePreview | null }>()
const emit = defineEmits<{ close: []; openChat: [result: MadeAskResult] }>()

/** Nothing a page brings in reaches the network, and its own styles still apply. */
const PAGE_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">`

const text = ref('')
const loading = ref(false)
const error = ref('')

function scopeOf(file: FilePreview): MadeScope {
  return 'scope' in file ? file.scope : { threadId: file.threadId }
}

const item = computed(() => (props.file && 'item' in props.file ? props.file.item : null))
const title = computed(() => item.value?.label ?? (props.file && 'missing' in props.file ? props.file.missing.split('/').at(-1) || props.file.missing : ''))
const url = computed(() => (props.file && item.value && !item.value.url ? madePreviewUrl(scopeOf(props.file), item.value.id) : ''))
const kind = computed(() => item.value?.preview ?? null)
const page = computed(() => `${PAGE_POLICY}${text.value}`)
const documentHtml = computed(() => (kind.value === 'markdown' ? renderChatMarkdown(text.value) : ''))
/** A task's or a channel's list, whose chats Jo can ask for a change. */
const askScope = computed(() => (props.file && 'scope' in props.file ? props.file.scope : null))

const change = ref('')
const asking = ref(false)
const askError = ref('')
const asked = ref<MadeAskResult | null>(null)
/** The mic is recording or transcribing: sending now would leave its words behind. */
const dictating = ref(false)
const changeField = ref<InstanceType<typeof DictationField> | null>(null)
const canAsk = computed(() => change.value.trim() !== '' && !asking.value && !dictating.value)

async function sendChange(): Promise<void> {
  const scope = askScope.value
  const target = item.value
  if (!scope || !target || !canAsk.value) return
  asking.value = true
  askError.value = ''
  try {
    asked.value = await askMadeChange(scope, target.id, change.value.trim())
    if (item.value?.id === target.id) change.value = ''
  } catch (cause) {
    askError.value = cause instanceof Error ? cause.message : 'Couldn’t send your change.'
  } finally {
    asking.value = false
  }
}

/** Return sends, as in Duet's reply box; Shift+Return adds a line, and a word being composed is left alone. */
function onChangeEnter(event: KeyboardEvent): void {
  if (event.isComposing) return
  event.preventDefault()
  void sendChange()
}

/** "Sent to “Daily list”. The task is open again." */
const askedLine = computed(() => {
  const result = asked.value
  if (!result) return ''
  const to = result.chatTitle ? `Sent to “${result.chatTitle}”.` : 'Sent to the chat that made it.'
  return result.reopened ? `${to} The task is open again.` : to
})

watch(change, () => void nextTick(() => {
  const field = changeField.value?.field()
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${String(field.scrollHeight)}px`
}))

watch(() => props.file, async (file) => {
  text.value = ''
  error.value = ''
  change.value = ''
  askError.value = ''
  asked.value = null
  if (!file || !('item' in file) || !['markdown', 'html', 'code', 'text'].includes(file.item.preview ?? '')) return
  loading.value = true
  try {
    const response = await fetch(madePreviewUrl(scopeOf(file), file.item.id))
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null
      throw new Error(body?.error || `It couldn’t be read (${String(response.status)}).`)
    }
    const body = await response.text()
    if (props.file === file) text.value = body
  } catch (cause) {
    if (props.file === file) error.value = cause instanceof Error ? cause.message : 'It couldn’t be read.'
  } finally {
    if (props.file === file) loading.value = false
  }
}, { immediate: true })

function onOpenChange(open: boolean): void {
  if (!open) emit('close')
}

/** Open chat leaves the preview for the chat: focus stays off the row that opened it, which would scroll back to it. */
const returnFocus = ref(true)
watch(() => props.file, (file) => { if (file) returnFocus.value = true })

function openChat(result: MadeAskResult): void {
  returnFocus.value = false
  emit('openChat', result)
}
</script>

<template>
  <BottomSheet :open="file !== null" :title="title" hide-header max-height="92dvh" width="760px" :return-focus="returnFocus" @update:open="onOpenChange">
    <div class="file-preview" :class="{ 'has-ask': askScope }" data-file-preview>
      <header class="file-preview-header">
        <button type="button" class="file-preview-close" aria-label="Close" @click="emit('close')">
          <X aria-hidden="true" />
        </button>
        <div class="file-preview-heading">
          <p class="file-preview-title">{{ title }}</p>
          <p v-if="item" class="file-preview-type">{{ item.detail || madeFileType(item) }}<template v-if="item.kind === 'changed'"> · changed by {{ askScope ? 'its chat' : 'this chat' }}</template></p>
        </div>
        <a v-if="item?.url" class="file-preview-close" :href="item.url" target="_blank" rel="noreferrer noopener" :aria-label="`Open ${item.label} in a new tab`">
          <ArrowUpRight aria-hidden="true" />
        </a>
        <a v-else-if="item && kind !== null" class="file-preview-close" :href="url" :download="item.label" :aria-label="`Download ${item.label}`">
          <Download aria-hidden="true" />
        </a>
        <span v-else class="file-preview-spacer" aria-hidden="true" />
      </header>

      <p v-if="file && 'missing' in file" class="file-preview-note">
        This chat didn’t make or change that file, so CodexUI can’t show it here.
      </p>
      <div v-else-if="item?.url" class="file-preview-note">
        <p class="file-preview-site">{{ item.url }}</p>
        <a class="file-preview-open" :href="item.url" target="_blank" rel="noreferrer noopener">Open the page</a>
      </div>
      <div v-else-if="item && kind === null" class="file-preview-note">
        <p>CodexUI can’t show this file here.</p>
        <p class="file-preview-path">{{ item.path }}</p>
      </div>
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

      <footer v-if="askScope && item" class="file-preview-ask" data-made-ask>
        <p v-if="asked" class="file-preview-asked" role="status">
          <CircleCheck class="file-preview-asked-icon" aria-hidden="true" />
          <span class="file-preview-asked-text">{{ askedLine }}</span>
          <button type="button" class="file-preview-open-chat" @click="openChat(asked)">Open chat</button>
        </p>
        <p v-if="askError" class="file-preview-ask-error" role="alert">{{ askError }}</p>
        <form class="file-preview-ask-row" @submit.prevent="void sendChange()">
          <div class="file-preview-ask-field">
            <DictationField
              ref="changeField"
              v-model="change"
              multiline
              label="Ask for a change"
              rows="1"
              :maxlength="MAX_MADE_ASK_LENGTH"
              placeholder="Ask for a change"
              enterkeyhint="send"
              :disabled="asking"
              @busy-change="dictating = $event"
              @keydown.enter.exact="onChangeEnter"
            />
          </div>
          <button type="submit" class="file-preview-send" :disabled="!canAsk" :aria-label="asking ? 'Sending' : 'Send'" title="Send">
            <ArrowUp aria-hidden="true" />
          </button>
        </form>
      </footer>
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

.file-preview-note p {
  margin: 0;
}

.file-preview-site,
.file-preview-path {
  margin-top: 6px !important;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}

.file-preview-path {
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
}

.file-preview-open {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  margin-top: 14px;
  padding: 0 20px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-weight: 600;
}

/* Ask for a change stays at the foot of the sheet while the file above scrolls, as Duet's reply box. */
.file-preview-ask {
  position: sticky;
  z-index: 1;
  bottom: -16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 -4px -16px;
  padding: 10px 4px 16px;
  background: var(--surface-sheet);
  box-shadow: 0 -14px 14px -6px var(--surface-sheet);
}

.file-preview-ask-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.file-preview-ask-field {
  min-width: 0;
  flex: 1;
}

.file-preview-ask-field :deep([data-dictation-target]) {
  width: 100%;
  min-height: 48px;
  max-height: 160px;
  padding: 13px 52px 13px 18px;
  border: 0;
  border-radius: 24px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 22px;
  resize: none;
}

.file-preview-ask-field :deep([data-dictation-target]::placeholder) {
  color: var(--text-tertiary);
}

.file-preview-ask-field :deep([data-dictation-target]:focus),
.file-preview-ask-field :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: inset 0 0 0 1.5px var(--text-tertiary);
}

.file-preview-ask-field :deep(.dictation-field-mic) {
  top: 2px;
  right: 4px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.file-preview-ask-field :deep(.dictation-field-mic svg) {
  width: 21px;
  height: 21px;
}

.file-preview-ask-field :deep(.dictation-field-status) {
  padding: 0 8px;
  font-size: 13px;
}

.file-preview-send {
  display: inline-flex;
  width: 48px;
  height: 48px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  -webkit-tap-highlight-color: transparent;
}

.file-preview-send svg {
  width: 22px;
  height: 22px;
}

.file-preview-send:disabled {
  opacity: 0.35;
}

.file-preview-send:focus-visible,
.file-preview-open-chat:focus-visible,
.file-preview-open:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.file-preview-asked {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 0 4px;
  color: var(--text-secondary);
  font-size: 0.875rem;
  line-height: 1.35;
}

.file-preview-asked-icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--status-ready);
}

.file-preview-asked-text {
  min-width: 0;
  flex: 1;
}

.file-preview-open-chat {
  display: inline-flex;
  min-height: 36px;
  flex: none;
  align-items: center;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-weight: 600;
}

.file-preview-ask-error {
  margin: 0;
  padding: 0 4px;
  color: var(--status-danger);
  font-size: 0.875rem;
  line-height: 1.35;
}

@media (hover: hover) and (pointer: fine) {
  .file-preview-open-chat:hover {
    background: var(--surface-hover);
  }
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

/* Room for Ask for a change below it. */
.file-preview.has-ask .file-preview-page {
  height: min(60dvh, 640px);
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
