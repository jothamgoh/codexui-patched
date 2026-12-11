<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowLeft, Check, Copy, FileText, Globe, ListChecks, ListTree, Search, SquareTerminal, TriangleAlert, Wrench, X,
} from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { UiMessage } from '../../../types/codex'
import type { WorkStep, WorkStepCategory } from './workLog'

export type WorkLogSheetView =
  | { kind: 'steps'; title: string; steps: WorkStep[] }
  | { kind: 'step'; step: WorkStep }
  | { kind: 'question'; message: UiMessage }

const props = defineProps<{ view: WorkLogSheetView | null }>()
const emit = defineEmits<{ close: [] }>()

const CATEGORY_ICONS: Record<WorkStepCategory, unknown> = {
  command: SquareTerminal,
  read: FileText,
  search: Search,
  web: Globe,
  plan: ListChecks,
  tool: Wrench,
  other: ListTree,
}
const MAX_SHOWN_CHARS = 20_000

/** A step opened from a group's list; Back returns to the list. */
const openedStep = ref<WorkStep | null>(null)
const copiedKey = ref('')
let copiedTimer = 0

watch(() => props.view, () => {
  openedStep.value = null
  copiedKey.value = ''
})

const step = computed(() => openedStep.value ?? (props.view?.kind === 'step' ? props.view.step : null))
const title = computed(() => {
  if (step.value) return step.value.label
  if (props.view?.kind === 'steps') return props.view.title
  if (props.view?.kind === 'question') return 'Questions'
  return ''
})

function statusText(item: WorkStep): string {
  const command = item.message.commandExecution
  if (item.status === 'running') return 'Running'
  if (item.status === 'declined') return 'Declined'
  if (item.status === 'interrupted') return 'Interrupted'
  if (item.status === 'failed') {
    if (command?.exitCode !== null && command?.exitCode !== undefined && command.exitCode !== 0) return `Failed · exit code ${command.exitCode}`
    return item.message.toolCall?.statusLabel?.trim() || 'Failed'
  }
  return 'Completed'
}

function clipped(text: string): string {
  return text.length > MAX_SHOWN_CHARS ? `${text.slice(0, MAX_SHOWN_CHARS)}\n… (shortened here; Copy takes all of it)` : text
}

function readPayload(message: UiMessage): Record<string, unknown> | null {
  if (!message.rawPayload) return null
  try {
    const parsed: unknown = JSON.parse(message.rawPayload)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function resultText(payload: Record<string, unknown> | null): string {
  const result = payload?.result
  if (!result || typeof result !== 'object') return ''
  const content = (result as Record<string, unknown>).content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && typeof block === 'object' && typeof (block as Record<string, unknown>).text === 'string'
      ? (block as Record<string, string>).text : ''))
    .filter(Boolean)
    .join('\n')
}

type Section = { key: string; label: string; text: string; code: boolean }

const sections = computed<Section[]>(() => {
  const item = step.value
  if (!item) return []
  const message = item.message
  const command = message.commandExecution
  if (command) {
    return [
      { key: 'command', label: 'Command', text: command.command, code: true },
      { key: 'output', label: 'Output', text: command.aggregatedOutput || (item.status === 'running' ? '' : '(no output)'), code: true },
      ...(command.cwd ? [{ key: 'cwd', label: 'Folder', text: command.cwd, code: false }] : []),
    ].filter((section) => section.text)
  }
  const toolCall = message.toolCall
  const payload = readPayload(message)
  const list: Section[] = []
  if (toolCall) {
    list.push({ key: 'tool', label: 'Tool', text: [toolCall.label, toolCall.detail].filter(Boolean).join(' · '), code: false })
    if (toolCall.description) list.push({ key: 'error', label: 'What happened', text: toolCall.description, code: false })
    if (toolCall.progress) list.push({ key: 'progress', label: 'Progress', text: toolCall.progress, code: false })
  } else if (message.text.trim()) {
    list.push({ key: 'text', label: 'Details', text: message.text, code: false })
  }
  const input = payload?.arguments
  if (input && typeof input === 'object' && Object.keys(input).length > 0) {
    list.push({ key: 'input', label: 'Input', text: JSON.stringify(input, null, 2), code: true })
  }
  const output = resultText(payload)
  if (output) list.push({ key: 'result', label: 'Result', text: output, code: true })
  return list
})

const questions = computed(() => {
  if (props.view?.kind !== 'question') return []
  const message = props.view.message
  if (message.askedQuestions) {
    const answered = message.askedQuestions.status === 'answered'
    return message.askedQuestions.questions.map((question) => ({
      header: question.header,
      question: question.question,
      answer: answered ? question.answer || 'No answer' : 'Not answered',
    }))
  }
  return (message.asyncQuestions ?? []).map((question) => ({ header: '', question: question.title, answer: '' }))
})

async function copy(key: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const field = document.createElement('textarea')
    field.value = text
    field.setAttribute('readonly', '')
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.appendChild(field)
    field.select()
    document.execCommand('copy')
    field.remove()
  }
  copiedKey.value = key
  window.clearTimeout(copiedTimer)
  copiedTimer = window.setTimeout(() => { copiedKey.value = '' }, 1500)
}

function onOpenChange(open: boolean): void {
  if (!open) emit('close')
}

function goBack(): void {
  if (openedStep.value) openedStep.value = null
  else emit('close')
}
</script>

<template>
  <BottomSheet :open="view !== null" :title="title" hide-header max-height="88dvh" @update:open="onOpenChange">
    <div class="work-sheet" data-work-sheet>
      <header class="work-sheet-header" :class="{ 'has-status': step }">
        <button
          type="button"
          class="work-sheet-nav"
          :aria-label="openedStep ? 'Back' : 'Close'"
          @click="goBack"
        >
          <ArrowLeft v-if="openedStep" aria-hidden="true" />
          <X v-else aria-hidden="true" />
        </button>
        <div class="work-sheet-heading">
          <p class="work-sheet-title">{{ title }}</p>
          <p v-if="step" class="work-sheet-status" :data-status="step.status">{{ statusText(step) }}</p>
        </div>
        <span class="work-sheet-nav-spacer" aria-hidden="true" />
      </header>

      <div v-if="step" class="work-sheet-detail">
        <section v-for="section in sections" :key="section.key" class="work-sheet-section">
          <div class="work-sheet-section-head">
            <h3 class="work-sheet-section-label">{{ section.label }}</h3>
            <button
              v-if="section.code"
              type="button"
              class="work-sheet-copy"
              :aria-label="`Copy ${section.label.toLowerCase()}`"
              @click="copy(section.key, section.text)"
            >
              <Check v-if="copiedKey === section.key" aria-hidden="true" />
              <Copy v-else aria-hidden="true" />
            </button>
          </div>
          <pre v-if="section.code" class="work-sheet-code">{{ clipped(section.text) }}</pre>
          <p v-else class="work-sheet-text">{{ section.text }}</p>
        </section>
      </div>

      <ol v-else-if="view?.kind === 'steps'" class="work-sheet-steps">
        <li v-for="item in view.steps" :key="item.id" class="work-sheet-step">
          <button type="button" class="work-sheet-step-button" @click="openedStep = item">
            <span class="work-sheet-step-icon" :data-status="item.status" aria-hidden="true">
              <TriangleAlert v-if="item.status === 'failed'" />
              <component :is="CATEGORY_ICONS[item.category]" v-else />
            </span>
            <span class="work-sheet-step-label" :class="{ 'is-code': item.code }">{{ item.label }}</span>
          </button>
        </li>
      </ol>

      <dl v-else-if="view?.kind === 'question'" class="work-sheet-questions">
        <div v-for="(item, index) in questions" :key="index" class="work-sheet-question">
          <dt>
            <span v-if="item.header" class="work-sheet-question-header">{{ item.header }}</span>
            <span class="work-sheet-question-text">{{ item.question }}</span>
          </dt>
          <dd v-if="item.answer" class="work-sheet-answer">{{ item.answer }}</dd>
        </div>
      </dl>
    </div>
  </BottomSheet>
</template>

<style scoped>
.work-sheet {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.work-sheet-header {
  position: sticky;
  top: -4px;
  z-index: 1;
  display: grid;
  grid-template-columns: 44px 1fr 44px;
  align-items: center;
  gap: 8px;
  margin: -4px -16px 0;
  padding: 0 12px 12px;
  background: var(--surface-sheet);
}

.work-sheet-nav {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
}

.work-sheet-nav:active {
  background: var(--surface-hover);
}

.work-sheet-nav :deep(svg) {
  width: 22px;
  height: 22px;
}

.work-sheet-heading {
  min-width: 0;
  text-align: center;
}

.work-sheet-title {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 1.0625rem;
  font-weight: 600;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}

.work-sheet-status {
  margin: 2px 0 0;
  color: var(--text-tertiary);
  font-size: 0.875rem;
}

.work-sheet-status[data-status='failed'] {
  color: var(--status-danger);
}

.work-sheet-status[data-status='running'] {
  color: var(--status-ready);
}

.work-sheet-steps {
  margin: 4px 0 8px;
  padding: 0;
  list-style: none;
}

.work-sheet-step {
  position: relative;
}

/* A thin line joins the step icons into a timeline. */
.work-sheet-step:not(:last-child)::after {
  content: '';
  position: absolute;
  left: 9px;
  top: 34px;
  bottom: -6px;
  width: 1px;
  background: var(--border-strong);
}

.work-sheet-step-button {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  width: 100%;
  min-height: 44px;
  padding: 10px 0;
  color: var(--text-primary);
  font-size: 1rem;
  line-height: 1.45;
  text-align: left;
}

.work-sheet-step-button:active {
  opacity: 0.7;
}

.work-sheet-step-icon {
  display: inline-flex;
  flex: none;
  margin-top: 2px;
  color: var(--text-secondary);
}

.work-sheet-step-icon[data-status='failed'] {
  color: var(--status-danger);
}

.work-sheet-step-icon :deep(svg) {
  width: 18px;
  height: 18px;
  stroke-width: 1.75;
}

.work-sheet-step-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.work-sheet-step-label.is-code {
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.875rem;
}

.work-sheet-detail {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 4px 0 8px;
}

.work-sheet-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
}

.work-sheet-section-label {
  margin: 0;
  color: var(--text-primary);
  font-size: 0.9375rem;
  font-weight: 600;
}

.work-sheet-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  margin-right: -8px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.work-sheet-copy:active {
  background: var(--surface-hover);
}

.work-sheet-copy :deep(svg) {
  width: 18px;
  height: 18px;
}

.work-sheet-code {
  max-height: 50dvh;
  margin: 4px 0 0;
  padding: 14px;
  overflow: auto;
  border-radius: 8px;
  background: var(--surface-code);
  color: var(--text-primary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.8125rem;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

:global(html[data-theme='dark']) .work-sheet-code {
  background: var(--surface-card);
}

.work-sheet-text {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 0.9375rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.work-sheet-questions {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin: 4px 0 8px;
}

.work-sheet-question dt {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.work-sheet-question-header {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--surface-hover);
  color: var(--text-tertiary);
  font-size: 0.75rem;
  font-weight: 500;
}

.work-sheet-question-text {
  color: var(--text-secondary);
  font-size: 0.9375rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.work-sheet-answer {
  margin: 8px 0 0;
  color: var(--text-primary);
  font-size: 1rem;
  font-weight: 500;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
