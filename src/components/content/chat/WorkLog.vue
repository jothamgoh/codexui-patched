<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import {
  AppWindow, Ban, Bot, Check, ChevronRight, CircleX, FilePen, FileText, Globe, History, List, ListChecks, ListTodo, ListTree,
  MessageCircleQuestion, Monitor, Search, SquareTerminal, TriangleAlert, Wrench,
} from '@lucide/vue'
import type { UiMessage } from '../../../types/codex'
import {
  segmentSummary, stepGroupTitle,
  type WorkEntry, type WorkPill, type WorkRun, type WorkSegment, type WorkStep, type WorkStepCategory,
} from './workLog'

const props = defineProps<{
  run: WorkRun
  expandedKeys: ReadonlySet<string>
  parentThreadId: string
  renderMarkdown: (text: string) => string
}>()

const emit = defineEmits<{
  /** The line's element, so the list can keep it in place while the log opens or closes. */
  toggle: [key: string, line: HTMLElement | null]
  openSteps: [payload: { title: string; steps: WorkStep[] }]
  openStep: [step: WorkStep]
  openQuestion: [message: UiMessage]
}>()

/** Steps shown under a working turn's summary line. */
const LIVE_TAIL = 3

const CATEGORY_ICONS: Record<WorkStepCategory, unknown> = {
  command: SquareTerminal,
  read: FileText,
  search: Search,
  web: Globe,
  browser: AppWindow,
  computer: Monitor,
  plan: ListChecks,
  task: ListTodo,
  tool: Wrench,
  edit: FilePen,
  other: ListTree,
}

const lastSegmentKey = computed(() => {
  const last = [...props.run.parts].reverse().find((part) => part.kind === 'segment')
  return last?.kind === 'segment' ? last.segment.key : ''
})

function isExpanded(segment: WorkSegment): boolean {
  return props.expandedKeys.has(segment.key)
}

function isLiveTail(segment: WorkSegment): boolean {
  return props.run.live && segment.key === lastSegmentKey.value && !isExpanded(segment)
}

function hasContent(segment: WorkSegment): boolean {
  return segment.entries.length > 0
}

/** The newest entries of a working segment, one row per step. */
function liveEntries(segment: WorkSegment): WorkEntry[] {
  const flat = segment.entries.flatMap((entry): WorkEntry[] => entry.kind === 'steps'
    ? entry.steps.map((step) => ({ kind: 'steps', key: step.id, category: entry.category, steps: [step] }))
    : [entry])
  return flat.slice(-LIVE_TAIL)
}

function showSummaryLine(segment: WorkSegment): boolean {
  if (!segmentSummary(segment)) return false
  // A working segment with only a few rows shows them without a summary line.
  if (isLiveTail(segment)) return liveEntries(segment).length < segment.steps + segment.replies + segment.helpers
  return true
}

/** A summary line's icon: the browser or the computer when the segment mostly drove it, else the clock. */
function lineIcon(segment: WorkSegment): unknown {
  return segment.drove ? CATEGORY_ICONS[segment.drove] : History
}

/** A step's own icon; a group of steps shows a list, except a run in the browser or on the computer. */
function entryIcon(entry: WorkEntry): unknown {
  if (entry.kind !== 'steps') return Bot
  const run = entry.category === 'browser' || entry.category === 'computer'
  return entry.steps.length > 1 && !run ? List : CATEGORY_ICONS[entry.category]
}

function openEntry(entry: WorkEntry): void {
  if (entry.kind !== 'steps') return
  if (entry.steps.length === 1) emit('openStep', entry.steps[0]!)
  else emit('openSteps', { title: stepGroupTitle(entry.category, entry.steps), steps: entry.steps })
}

function stepRunning(entry: WorkEntry): boolean {
  return entry.kind === 'steps' && entry.steps.length === 1 && entry.steps[0]!.status === 'running'
}

function canOpenHelper(message: UiMessage): boolean {
  const threadId = message.subAgentActivity?.threadId
  return Boolean(threadId && threadId !== props.parentThreadId)
}

function helperTone(message: UiMessage): string {
  const status = message.subAgentActivity?.status
  if (status === 'active') return 'working'
  if (status === 'completed') return 'done'
  if (status === 'interrupted') return 'stopped'
  return 'neutral'
}

function pillLabel(pill: WorkPill): string {
  if (pill.kind === 'question') return `Asked · ${pill.topic}`
  if (pill.kind === 'approval') return ''
  const step = pill.step
  if (pill.kind === 'declined') return `Declined · ${step.message.commandExecution?.description || step.label}`
  if (step.category !== 'command') return step.label
  return step.message.commandExecution?.description?.trim() || `Ran ${step.label}`
}

function approvalOutcome(pill: WorkPill): { label: string; allowed: boolean } {
  if (pill.kind !== 'approval') return { label: '', allowed: false }
  const decision = pill.approval.decision
  if (decision === 'accept') return { label: 'Allowed', allowed: true }
  if (decision === 'acceptForSession') return { label: 'Allowed for this chat', allowed: true }
  if (decision === 'cancel') return { label: 'Declined and stopped', allowed: false }
  return { label: 'Declined', allowed: false }
}

function onPill(pill: WorkPill): void {
  if (pill.kind === 'question') emit('openQuestion', pill.message)
  else if (pill.kind === 'failure' || pill.kind === 'declined') emit('openStep', pill.step)
}
</script>

<template>
  <div class="work-log" :class="{ 'work-log--live': run.live }" data-work-log>
    <template v-for="part in run.parts" :key="part.kind === 'segment' ? part.segment.key : part.pill.key">
      <div v-if="part.kind === 'segment'" class="work-segment">
        <button
          v-if="showSummaryLine(part.segment)"
          type="button"
          class="work-line"
          :class="{ 'is-static': !hasContent(part.segment) }"
          :disabled="!hasContent(part.segment)"
          :aria-expanded="hasContent(part.segment) ? isExpanded(part.segment) : undefined"
          data-work-line
          @click="emit('toggle', part.segment.key, $event.currentTarget as HTMLElement | null)"
        >
          <component :is="lineIcon(part.segment)" class="work-line-icon" aria-hidden="true" />
          <span class="work-line-text">{{ segmentSummary(part.segment) }}</span>
          <ChevronRight
            v-if="hasContent(part.segment)"
            class="work-line-chevron"
            :class="{ 'is-open': isExpanded(part.segment) }"
            aria-hidden="true"
          />
        </button>
        <div
          v-if="isExpanded(part.segment) || isLiveTail(part.segment)"
          class="work-entries"
          :class="{ 'work-entries--live': isLiveTail(part.segment) }"
        >
          <template
            v-for="entry in (isLiveTail(part.segment) ? liveEntries(part.segment) : part.segment.entries)"
            :key="entry.key"
          >
            <div
              v-if="entry.kind === 'narration'"
              class="work-narration"
              data-response-selection-surface
              :data-response-message-id="entry.message.id"
              v-html="renderMarkdown(entry.message.text)"
            />
            <button
              v-else-if="entry.kind === 'steps'"
              type="button"
              class="work-row"
              :class="{ 'is-running': stepRunning(entry) }"
              data-work-group
              @click="openEntry(entry)"
            >
              <component :is="entryIcon(entry)" class="work-row-icon" aria-hidden="true" />
              <span
                class="work-row-text"
                :class="{ 'is-code': entry.steps.length === 1 && entry.steps[0]!.code }"
              >{{ stepGroupTitle(entry.category, entry.steps) }}</span>
              <span v-if="stepRunning(entry)" class="work-row-spinner" aria-label="Running" />
              <ChevronRight v-else class="work-row-chevron" aria-hidden="true" />
            </button>
            <component
              :is="canOpenHelper(entry.message) ? RouterLink : 'div'"
              v-else
              :to="canOpenHelper(entry.message) ? { name: 'thread', params: { threadId: entry.message.subAgentActivity?.threadId } } : undefined"
              class="work-row work-helper"
              :data-tone="helperTone(entry.message)"
              :data-agent-status="entry.message.subAgentActivity?.status"
              :data-agent-thread-id="entry.message.subAgentActivity?.threadId ?? undefined"
              :aria-label="canOpenHelper(entry.message) ? `Open the helper ${entry.message.subAgentActivity?.name}` : undefined"
            >
              <Bot class="work-row-icon" aria-hidden="true" />
              <span class="work-row-text">
                <span class="work-helper-name">{{ entry.message.subAgentActivity?.name }}</span>
                <template v-if="entry.message.subAgentActivity?.task"> · {{ entry.message.subAgentActivity.task }}</template>
              </span>
              <span class="work-helper-status">{{ entry.message.subAgentActivity?.statusLabel }}</span>
            </component>
          </template>
        </div>
      </div>

      <div v-else-if="part.pill.kind === 'approval'" class="work-approval">
        <details class="work-approval-asked">
          <summary class="work-approval-row">
            <ChevronRight class="work-approval-chevron" aria-hidden="true" />
            <span class="work-approval-text">Asked: {{ part.pill.approval.subject }}</span>
          </summary>
          <pre class="work-approval-subject">{{ part.pill.approval.subject }}</pre>
        </details>
        <p class="work-approval-row work-approval-outcome" :data-allowed="approvalOutcome(part.pill).allowed">
          <Check v-if="approvalOutcome(part.pill).allowed" class="work-approval-mark" aria-hidden="true" />
          <CircleX v-else class="work-approval-mark" aria-hidden="true" />
          <span>{{ approvalOutcome(part.pill).label }}</span>
        </p>
      </div>

      <button
        v-else
        type="button"
        class="work-pill"
        :data-kind="part.pill.kind"
        data-work-pill
        @click="onPill(part.pill)"
      >
        <TriangleAlert v-if="part.pill.kind === 'failure'" class="work-pill-icon" aria-hidden="true" />
        <Ban v-else-if="part.pill.kind === 'declined'" class="work-pill-icon" aria-hidden="true" />
        <MessageCircleQuestion v-else class="work-pill-icon" aria-hidden="true" />
        <span class="work-pill-text">{{ pillLabel(part.pill) }}</span>
        <ChevronRight class="work-pill-chevron" aria-hidden="true" />
      </button>
    </template>
  </div>
</template>

<style scoped>
.work-log {
  /* Tinted rows stand out from the page: a warm grey in light, Duet's dark grey in dark. */
  --work-tint-bg: var(--surface-muted);
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  min-width: 0;
  font-size: 1rem;
}

html[data-theme='dark'] .work-log {
  --work-tint-bg: var(--bubble-assistant-bg);
}

.work-segment {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.work-line,
.work-row,
.work-pill {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 6px 0;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
  font: inherit;
  line-height: 1.35;
  text-align: left;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
}

.work-line {
  min-height: 44px;
}

.work-line.is-static {
  cursor: default;
}

.work-line:not(.is-static):active,
.work-row:active,
.work-pill:active {
  opacity: 0.7;
}

.work-line:focus-visible,
.work-row:focus-visible,
.work-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 10px;
}

.work-line-icon,
.work-row-icon,
.work-pill-icon {
  flex: none;
  width: 18px;
  height: 18px;
  stroke-width: 1.75;
}

.work-line-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.work-line-chevron,
.work-row-chevron,
.work-pill-chevron {
  flex: none;
  width: 16px;
  height: 16px;
  stroke-width: 2;
  transition: transform 160ms ease;
}

.work-line-chevron.is-open {
  transform: rotate(90deg);
}

.work-entries {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 2px 0 6px;
}

.work-narration {
  margin: 8px 0 4px;
  color: var(--text-secondary);
  font-size: 1rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.work-narration :deep(p) {
  margin: 0 0 8px;
}

.work-narration :deep(p:last-child) {
  margin-bottom: 0;
}

.work-narration :deep(code) {
  padding: 1px 5px;
  border-radius: 6px;
  background: var(--code-inline-bg);
  color: var(--text-primary);
  font-size: 0.875em;
}

.work-narration :deep(a) {
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.work-narration :deep(ul),
.work-narration :deep(ol) {
  margin: 0 0 8px;
  padding-left: 1.25rem;
}

.work-row-text {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.work-row-text.is-code {
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.875rem;
}

.work-row.is-running {
  color: var(--text-secondary);
}

.work-row-spinner {
  flex: none;
  width: 14px;
  height: 14px;
  border: 2px solid color-mix(in srgb, var(--status-ready) 30%, transparent);
  border-top-color: var(--status-ready);
  border-radius: 999px;
  animation: work-spin 900ms linear infinite;
}

.work-helper-name {
  color: var(--text-secondary);
  font-weight: 500;
}

.work-helper-status {
  flex: none;
  margin-left: auto;
  padding-left: 8px;
  font-size: 0.875rem;
}

.work-helper[data-tone='working'] .work-helper-status {
  color: var(--status-ready);
}

.work-helper[data-tone='done'] .work-helper-status {
  color: var(--text-tertiary);
}

.work-helper[data-tone='stopped'] .work-helper-status {
  color: var(--text-faint);
}

.work-pill {
  margin: 4px 0;
  padding: 8px 12px;
  border-radius: 12px;
}

.work-pill[data-kind='failure'] {
  background: color-mix(in srgb, var(--status-danger) 13%, var(--content-bg));
  color: var(--status-danger);
}

.work-pill[data-kind='declined'] {
  background: var(--work-tint-bg);
  color: var(--text-tertiary);
}

.work-pill[data-kind='question'] {
  margin: 0;
  padding: 6px 0;
  border-radius: 0;
  background: transparent;
}

.work-pill-text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.work-pill[data-kind='question'] .work-pill-text {
  flex: 0 1 auto;
}

.work-approval {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 6px 0;
}

.work-approval-asked {
  border-radius: 10px;
  background: var(--work-tint-bg);
}

.work-approval-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  margin: 0;
  padding: 8px 14px;
  border-radius: 10px;
  background: var(--work-tint-bg);
  color: var(--text-secondary);
  font-size: 0.9375rem;
  list-style: none;
  cursor: pointer;
}

.work-approval-row::-webkit-details-marker {
  display: none;
}

.work-approval-chevron {
  flex: none;
  width: 16px;
  height: 16px;
  transition: transform 160ms ease;
}

.work-approval-asked[open] .work-approval-chevron {
  transform: rotate(90deg);
}

.work-approval-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.work-approval-subject {
  margin: 0;
  padding: 0 14px 12px 40px;
  color: var(--text-tertiary);
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 0.8125rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.work-approval-outcome {
  cursor: default;
  color: var(--text-primary);
  font-weight: 600;
}

.work-approval-outcome[data-allowed='false'] {
  color: var(--text-secondary);
}

.work-approval-mark {
  flex: none;
  width: 16px;
  height: 16px;
  stroke-width: 2.25;
}

@keyframes work-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .work-row-spinner { animation-duration: 2.4s; }
}
</style>
