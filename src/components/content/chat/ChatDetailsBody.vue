<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { AppWindow, Check, Copy, FileDiff, Globe, Monitor, MoreVertical, Pencil, RotateCcw, SquareTerminal, X } from '@lucide/vue'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from 'reka-ui'
import DictationField from '../DictationField.vue'
import type { ChangedFile, Decision, WorkSummary } from './chatDetails'
import type { ChatPlanStep } from './plan'
import { copyText } from './clipboard'

export type ChatDetailsView = {
  threadId: string
  title: string
  summary: string
  lastUpdated: string
  heading: string
  steps: ChatPlanStep[]
  planNote: string
  workSummary: WorkSummary | null
  decisions: Array<Decision & { time: string }>
  changes: { files: ChangedFile[]; additions: number; deletions: number }
  session: Array<{ label: string; value: string }>
  helpers: Array<{ id: string; name: string; task: string; status: string }>
  backgroundTasks: Array<{ id: string; description: string }>
  done: boolean
  doneLabel: string
  doneBusy: boolean
  doneError: string
}

const props = defineProps<{ view: ChatDetailsView; canRename: boolean }>()
const emit = defineEmits<{
  close: []
  toggleDone: []
  rename: [name: string]
  openFile: [file: ChangedFile]
}>()

const renaming = ref(false)
const draftTitle = ref('')
const copied = ref(false)
const titleField = ref<InstanceType<typeof DictationField> | null>(null)
/** The name's mic is recording or transcribing: leaving the field doesn't save until it is done. */
const titleDictating = ref(false)

async function startRename(): Promise<void> {
  draftTitle.value = props.view.title
  renaming.value = true
  await nextTick()
  titleField.value?.focus()
  ;(titleField.value?.field() as HTMLInputElement | null | undefined)?.select()
}

/** Words dictated after the field lost focus save once the mic is done. */
function onTitleDictation(busy: boolean): void {
  titleDictating.value = busy
  if (!busy && document.activeElement !== titleField.value?.field()) finishRename(true)
}

function finishRename(save: boolean): void {
  if (!renaming.value) return
  renaming.value = false
  const name = draftTitle.value.trim()
  if (save && name && name !== props.view.title) emit('rename', name)
}

async function copyChatId(): Promise<void> {
  await copyText(props.view.threadId)
  copied.value = true
  window.setTimeout(() => { copied.value = false }, 1400)
}

function baseName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path
}

function folderOf(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
}
</script>

<template>
  <div class="details" data-chat-details-body>
    <header class="details-header">
      <div v-if="renaming" class="details-title-input">
        <DictationField
          ref="titleField"
          v-model="draftTitle"
          label="Chat name"
          autocomplete="off"
          enterkeyhint="done"
          @keydown.enter.prevent="finishRename(true)"
          @keydown.esc.stop.prevent="finishRename(false)"
          @blur="titleDictating || finishRename(true)"
          @busy-change="onTitleDictation"
        />
      </div>
      <h2 v-else class="details-title">{{ view.title }}</h2>
      <div class="details-header-actions">
        <DropdownMenuRoot :modal="false">
          <DropdownMenuTrigger as-child>
            <button type="button" class="details-icon-button" aria-label="More chat actions">
              <MoreVertical aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent class="message-more-menu details-menu" align="end" :side-offset="4" :collision-padding="12">
              <DropdownMenuItem v-if="view.done" class="message-more-item" @select="emit('toggleDone')">
                <RotateCcw class="message-more-item-icon" aria-hidden="true" />
                <span>Mark not done</span>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="canRename" class="message-more-item" @select="startRename">
                <Pencil class="message-more-item-icon" aria-hidden="true" />
                <span>Rename</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
        <button type="button" class="details-icon-button" aria-label="Close" @click="emit('close')">
          <X aria-hidden="true" />
        </button>
      </div>
    </header>

    <p v-if="view.summary" class="details-summary">{{ view.summary }}</p>
    <p class="details-updated">{{ view.lastUpdated }}</p>

    <section v-if="view.steps.length || view.workSummary" class="details-section" aria-labelledby="details-steps">
      <h3 id="details-steps" class="details-heading">{{ view.heading }}</h3>
      <ol class="details-steps">
        <li
          v-for="(step, index) in view.steps"
          :key="`${index}:${step.text}`"
          class="details-step"
          :data-status="step.status"
        >
          <span v-if="step.status === 'completed'" class="step-glyph step-glyph--done" aria-label="Done">
            <Check aria-hidden="true" />
          </span>
          <span v-else-if="step.status === 'inProgress'" class="step-glyph step-glyph--working" aria-label="Working" />
          <span v-else class="step-glyph step-glyph--pending" aria-label="Not started" />
          <span class="details-step-text">
            <span>{{ step.status === 'inProgress' && step.activeText ? step.activeText : step.text }}</span>
          </span>
        </li>
        <li v-if="view.workSummary" class="details-step details-step--tools">
          <span class="step-glyph step-glyph--icon" aria-hidden="true">
            <SquareTerminal v-if="view.workSummary.kind === 'command'" />
            <AppWindow v-else-if="view.workSummary.kind === 'browser'" />
            <Monitor v-else-if="view.workSummary.kind === 'computer'" />
            <Globe v-else />
          </span>
          <span class="details-step-text">{{ view.workSummary.text }}</span>
        </li>
      </ol>
      <p v-if="view.planNote" class="details-note">{{ view.planNote }}</p>
    </section>

    <div v-if="(view.steps.length || view.workSummary) && view.decisions.length" class="details-wave" aria-hidden="true" />

    <section v-if="view.decisions.length" class="details-section" aria-labelledby="details-decisions">
      <h3 id="details-decisions" class="details-heading">Decisions and updates</h3>
      <ul class="details-decisions">
        <li v-for="decision in view.decisions" :key="decision.turnId" class="details-decision">
          <span class="details-decision-text">{{ decision.text }}</span>
          <span v-if="decision.time" class="details-decision-time">{{ decision.time }}</span>
        </li>
      </ul>
    </section>

    <section v-if="view.changes.files.length" class="details-section" aria-labelledby="details-changes">
      <h3 id="details-changes" class="details-heading">Changes</h3>
      <p class="details-changes-total">
        <FileDiff class="details-row-icon" aria-hidden="true" />
        <span>Changed {{ view.changes.files.length === 1 ? '1 file' : `${view.changes.files.length} files` }}</span>
        <span class="details-stats"><span class="is-added">+{{ view.changes.additions }}</span> <span class="is-removed">−{{ view.changes.deletions }}</span></span>
      </p>
      <ul class="details-files">
        <li v-for="file in view.changes.files" :key="file.path">
          <button type="button" class="details-file" :title="file.path" @click="emit('openFile', file)">
            <span class="details-file-name">{{ baseName(file.path) }}</span>
            <span class="details-file-folder">{{ folderOf(file.path) }}</span>
            <span class="details-stats"><span class="is-added">+{{ file.additions }}</span> <span class="is-removed">−{{ file.deletions }}</span></span>
          </button>
        </li>
      </ul>
    </section>

    <section class="details-section" aria-labelledby="details-session">
      <h3 id="details-session" class="details-heading">About this chat</h3>
      <dl class="details-session">
        <template v-for="row in view.session" :key="row.label">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}</dd>
        </template>
        <dt>Chat ID</dt>
        <dd class="details-chat-id">
          <code>{{ view.threadId }}</code>
          <button type="button" class="details-icon-button details-copy" :aria-label="copied ? 'Copied' : 'Copy chat ID'" @click="copyChatId">
            <Check v-if="copied" aria-hidden="true" />
            <Copy v-else aria-hidden="true" />
          </button>
        </dd>
      </dl>
      <template v-if="view.helpers.length">
        <h4 class="details-subheading">Helpers</h4>
        <ul class="details-list">
          <li v-for="helper in view.helpers" :key="helper.id">
            <span class="details-list-main">{{ helper.name }}<template v-if="helper.task"> · {{ helper.task }}</template></span>
            <span class="details-list-meta">{{ helper.status }}</span>
          </li>
        </ul>
      </template>
      <template v-if="view.backgroundTasks.length">
        <h4 class="details-subheading">In the background</h4>
        <ul class="details-list">
          <li v-for="task in view.backgroundTasks" :key="task.id">
            <span class="details-list-main">{{ task.description }}</span>
            <span class="details-list-meta">Running</span>
          </li>
        </ul>
      </template>
    </section>

    <footer class="details-footer">
      <p v-if="view.doneError" class="details-error" role="alert">{{ view.doneError }}</p>
      <button
        type="button"
        class="details-done"
        :class="{ 'is-done': view.done }"
        :disabled="view.doneBusy"
        data-mark-done
        @click="emit('toggleDone')"
      >
        <Check v-if="!view.done" aria-hidden="true" />
        <span>{{ view.done ? 'Mark as not done' : 'Mark done' }}</span>
      </button>
      <p v-if="view.doneLabel" class="details-done-note">{{ view.doneLabel }}</p>
    </footer>
  </div>
</template>

<style scoped>
.details {
  display: flex;
  flex-direction: column;
  color: var(--text-primary);
}

.details-header {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 0 10px;
}

.details-title {
  flex: 1;
  min-width: 0;
  margin: 2px 0 0;
  font-size: 1.5rem;
  font-weight: 500;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.details-title-input {
  flex: 1;
  min-width: 0;
}

.details-title-input :deep([data-dictation-target]) {
  height: auto;
  min-height: 44px;
  padding: 4px 48px 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 1.25rem;
  line-height: 1.3;
}

.details-title-input :deep(.dictation-field-mic) {
  top: 0;
  right: 0;
  width: 44px;
  height: 44px;
  border-radius: 10px;
}

.details-title-input :deep(.dictation-field-mic svg) {
  width: 20px;
  height: 20px;
}

.details-header-actions {
  display: flex;
  flex: none;
  gap: 2px;
}

.details-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.details-icon-button:hover,
.details-icon-button[data-state='open'] {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.details-icon-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.details-icon-button :deep(svg) {
  width: 20px;
  height: 20px;
}

.details-summary {
  margin: 0;
  font-size: 1rem;
  line-height: 1.5;
}

.details-updated {
  margin: 8px 0 0;
  color: var(--text-tertiary);
  font-size: 0.875rem;
}

.details-section {
  margin-top: 26px;
}

.details-heading {
  margin: 0 0 12px;
  font-size: 0.9375rem;
  font-weight: 600;
}

.details-subheading {
  margin: 16px 0 6px;
  color: var(--text-secondary);
  font-size: 0.8125rem;
  font-weight: 600;
}

.details-steps,
.details-decisions,
.details-files,
.details-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.details-step {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 5px 0;
  font-size: 1rem;
  line-height: 1.45;
}

.details-step[data-status='completed'] .details-step-text {
  color: var(--text-secondary);
}

.details-step[data-status='inProgress'] .details-step-text {
  font-weight: 600;
}

.details-step--tools .details-step-text {
  color: var(--text-secondary);
}

.step-glyph {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-top: 2px;
  border-radius: 999px;
}

.step-glyph--done {
  background: var(--text-tertiary);
  color: var(--surface-sheet);
}

.step-glyph--done :deep(svg) {
  width: 12px;
  height: 12px;
  stroke-width: 3;
}

.step-glyph--working {
  border: 2px solid color-mix(in srgb, var(--status-working, #6da7ec) 25%, transparent);
  border-top-color: var(--status-working, #6da7ec);
  border-right-color: var(--status-working, #6da7ec);
  animation: step-spin 0.9s linear infinite;
}

.step-glyph--pending {
  border: 1.5px dashed var(--text-faint);
}

.step-glyph--icon {
  color: var(--text-tertiary);
}

.step-glyph--icon :deep(svg) {
  width: 17px;
  height: 17px;
}

@keyframes step-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .step-glyph--working { animation: none; }
}

.details-note {
  margin: 8px 0 0 32px;
  color: var(--text-tertiary);
  font-size: 0.875rem;
  line-height: 1.4;
}

.details-wave {
  height: 8px;
  margin-top: 22px;
  background: var(--border-strong);
  -webkit-mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='8' viewBox='0 0 16 8'><path d='M0 4 Q4 0.5 8 4 T16 4' fill='none' stroke='black' stroke-width='1.2'/></svg>") repeat-x left center / 16px 8px;
  mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='8' viewBox='0 0 16 8'><path d='M0 4 Q4 0.5 8 4 T16 4' fill='none' stroke='black' stroke-width='1.2'/></svg>") repeat-x left center / 16px 8px;
}

.details-decision {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 0 6px 32px;
}

.details-decision::before {
  content: '';
  position: absolute;
  left: 7px;
  top: 15px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--text-secondary);
}

.details-decision-text {
  font-size: 1rem;
  line-height: 1.45;
}

.details-decision-time {
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
}

.details-changes-total {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 0 4px;
  font-size: 1rem;
}

.details-row-icon {
  width: 18px;
  height: 18px;
  color: var(--text-tertiary);
}

.details-stats {
  margin-left: auto;
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.8125rem;
  white-space: nowrap;
}

.details-stats .is-added {
  color: var(--status-ready);
}

.details-stats .is-removed {
  color: var(--status-danger);
}

.details-file {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  padding: 8px 10px 8px 30px;
  border-radius: 10px;
  text-align: left;
}

.details-file:hover {
  background: var(--surface-hover);
}

.details-file:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.details-file-name {
  font-size: 0.9375rem;
  font-weight: 500;
}

.details-file-folder {
  min-width: 0;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.details-session {
  display: grid;
  grid-template-columns: 7.5rem 1fr;
  gap: 10px 12px;
  margin: 0;
  font-size: 0.9375rem;
}

.details-session dt {
  color: var(--text-tertiary);
}

.details-session dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.details-chat-id {
  display: flex;
  align-items: center;
  gap: 4px;
}

.details-chat-id code {
  min-width: 0;
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}

.details-copy {
  flex: none;
  width: 32px;
  height: 32px;
}

.details-copy :deep(svg) {
  width: 16px;
  height: 16px;
}

.details-list li {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 5px 0;
  font-size: 0.9375rem;
}

.details-list-main {
  flex: 1;
  min-width: 0;
}

.details-list-meta {
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  white-space: nowrap;
}

.details-footer {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  margin-top: 28px;
  padding-bottom: 4px;
}

.details-done {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 48px;
  border: 1px solid var(--surface-inverse);
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 1rem;
  font-weight: 600;
}

.details-done :deep(svg) {
  width: 18px;
  height: 18px;
  stroke-width: 2.5;
}

.details-done.is-done {
  border-color: var(--border-strong);
  background: transparent;
  color: var(--text-primary);
  font-weight: 500;
}

.details-done:disabled {
  opacity: 0.6;
}

.details-done:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.details-done-note,
.details-error {
  margin: 0;
  text-align: center;
  font-size: 0.8125rem;
}

.details-done-note {
  color: var(--text-tertiary);
}

.details-error {
  color: var(--status-danger);
}
</style>
