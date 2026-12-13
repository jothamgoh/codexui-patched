<template>
  <div class="task-brief">
    <!-- As Duet's page: the title and note read as text; Edit makes them fields, each with its mic. -->
    <div v-if="showTitle" class="task-title" :class="{ 'is-editing': editor.editing.value }" data-task-title>
      <DictationField
        v-if="editor.editing.value"
        ref="titleField"
        v-model="editor.title.value"
        wrap
        label="Task"
        rows="1"
        placeholder="Task"
        maxlength="500"
        enterkeyhint="done"
        @keydown.enter.exact.prevent="($event.target as HTMLTextAreaElement).blur()"
        @blur="editor.save"
        @busy-change="onDictation"
      />
      <h1 v-else class="task-title-text">{{ todo.text }}</h1>
      <button
        v-if="editor.editing.value"
        type="button"
        class="task-edit-done"
        data-task-edit-done
        @pointerdown.prevent
        @click="editor.finish"
      >
        Done
      </button>
      <button v-else type="button" class="task-edit" aria-label="Edit the title and note" title="Edit" data-task-edit @click="startEditing('title')">
        <Pencil aria-hidden="true" />
      </button>
    </div>
    <div class="task-note" :class="{ 'is-editing': editor.editing.value }">
      <DictationField
        v-if="editor.editing.value"
        ref="noteField"
        v-model="editor.note.value"
        multiline
        label="Description"
        rows="1"
        :placeholder="suggested ? 'Why it matters' : 'Add a note'"
        maxlength="1000"
        @blur="editor.save"
        @busy-change="onDictation"
      />
      <p v-else-if="todo.note" class="task-note-text">{{ todo.note }}</p>
      <button v-else type="button" class="task-note-add" data-task-note-add @click="startEditing('note')">Add a note</button>
    </div>
    <div class="task-meta">
      <span v-if="noticed">{{ suggested ? 'Noticed' : 'Added' }} {{ noticed }}</span>
      <span v-if="byChat" class="task-followed" data-task-by-chat>
        {{ byChat.words }}
        <button type="button" class="task-followed-chat" :title="`Open ${byChat.title}`" @click="emit('openThread', byChat.threadId)">{{ byChat.title }}</button>
      </span>
      <span v-if="followedBy" class="task-followed">
        Followed by
        <button type="button" class="task-followed-chat" :title="`Open ${followedBy.title}`" @click="emit('openThread', followedBy.threadId)">{{ followedBy.title }}</button>
      </span>
      <button
        type="button"
        class="task-due"
        :class="{ 'is-set': due, 'is-overdue': due?.overdue }"
        :aria-expanded="dueOpen"
        @click="dueOpen = !dueOpen"
      >
        <CalendarDays aria-hidden="true" />
        <span>{{ due ? `Due ${due.label}` : 'Due date' }}</span>
      </button>
      <TaskRepeatControl :todo="todo" :now="now" />
    </div>
    <DueChips
      v-if="dueOpen"
      class="task-due-chips"
      :model-value="todo.dueAtIso"
      :now="now"
      label="Due date"
      @update:model-value="emit('save', { todoId: todo.id, patch: { dueAtIso: $event } })"
    />

    <section v-if="steps.length > 0" class="task-section" :aria-label="stepsTitle" data-task-steps :data-steps-phase="phase">
      <h2 class="task-section-title">{{ stepsTitle }}</h2>
      <ol class="task-steps">
        <li v-for="step in steps" :key="step.key" class="task-step" :class="`is-${step.state}`">
          <span class="task-step-glyph" aria-hidden="true">
            <svg v-if="step.state === 'done'" viewBox="0 0 20 20" class="task-glyph-done"><circle cx="10" cy="10" r="8" /><path d="M6.4 10.3l2.4 2.3 4.8-4.9" /></svg>
            <svg v-else-if="step.state === 'working'" viewBox="0 0 20 20" class="task-glyph-working"><circle cx="10" cy="10" r="7.5" /></svg>
            <svg v-else-if="step.state === 'waiting'" viewBox="0 0 20 20" class="task-glyph-waiting"><circle cx="10" cy="10" r="7.5" /></svg>
            <svg v-else-if="step.state === 'current'" viewBox="0 0 20 20" class="task-glyph-current"><circle cx="10" cy="10" r="7.5" /></svg>
            <svg v-else-if="step.state === 'skipped'" viewBox="0 0 20 20" class="task-glyph-skipped"><circle cx="10" cy="10" r="7.5" /><path d="M6.8 10h6.4" /></svg>
            <svg v-else viewBox="0 0 20 20" class="task-glyph-todo"><circle cx="10" cy="10" r="7.5" /></svg>
          </span>
          <span class="task-step-body">
            <span class="task-step-text">{{ step.text }}<span v-if="step.state !== 'todo'" class="sr-only"> ({{ STEP_STATE_WORDS[step.state] }})</span></span>
            <span v-if="step.result" class="task-step-result">{{ step.result }}</span>
          </span>
        </li>
      </ol>
    </section>

    <div v-if="steps.length > 0 && (todo.updates.length > 0 || resources.length > 0)" class="task-wave" aria-hidden="true" />

    <section v-if="todo.updates.length > 0" class="task-section" aria-label="Decisions and updates">
      <h2 class="task-section-title">Decisions and updates</h2>
      <ul class="task-updates">
        <li v-for="(update, index) in todo.updates" :key="index">
          <component
            :is="update.link ? linkTag(update.link) : 'div'"
            class="task-update"
            :class="{ 'is-link': update.link }"
            v-bind="update.link ? linkAttrs(update.link) : {}"
            @click="update.link && onLinkClick($event, update.link)"
          >
            <span class="task-update-glyph" aria-hidden="true">
              <ArrowUpRight v-if="update.link" />
              <span v-else class="task-update-dot" />
            </span>
            <span class="task-update-body">
              <span class="task-update-text">{{ update.text }}<span v-if="update.source" class="task-update-source"> · {{ update.source }}</span></span>
              <span class="task-update-time">{{ update.link && copiedKey === linkKey(update.link) ? 'Path copied' : updateTime(update.atIso) }}</span>
            </span>
          </component>
        </li>
      </ul>
    </section>

    <section v-if="resources.length > 0" class="task-section" aria-label="Resources">
      <h2 class="task-section-title">Resources</h2>
      <ul class="task-resources">
        <li v-for="resource in resources" :key="resource.key">
          <component
            :is="linkTag(resource.link)"
            class="task-resource"
            v-bind="linkAttrs(resource.link)"
            @click="onLinkClick($event, resource.link)"
          >
            <span class="task-resource-tile" aria-hidden="true">
              <MessageCircle v-if="resource.link.kind === 'chat'" />
              <FileText v-else-if="resource.link.kind === 'file'" />
              <Globe v-else />
            </span>
            <span class="task-resource-text">
              <span class="task-resource-title">{{ resource.title }}</span>
              <span v-if="resource.detail || copiedKey === linkKey(resource.link)" class="task-resource-detail">
                {{ copiedKey === linkKey(resource.link) ? 'Path copied' : resource.detail }}
              </span>
            </span>
          </component>
        </li>
      </ul>
    </section>
    <TaskMadeSection :todo="todo" :now="now" :chat="chat" @open-thread="emit('openThread', $event)" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowUpRight, CalendarDays, FileText, Globe, MessageCircle, Pencil } from '@lucide/vue'
import type { TodoItem, TodoLink } from '../../../api/chatTasks'
import { isSuggestedTodo, taskTimeLabel, todoDue } from '../../../utils/inboxTasks'
import { capitalized } from '../../../utils/relativeTime'
import type { InboxTone } from '../../../utils/notificationActivity'
import type { TaskState } from '../../../utils/tasksView'
import type { ChatPlan } from '../chat/plan'
import DictationField from '../DictationField.vue'
import { createBriefEditor, type TaskEdit as BriefEdit } from './taskBriefEditor'
import { stepsHeading, stepsPhase, stepViews, type StepState } from './taskSteps'
import TaskRepeatControl from './TaskRepeatControl.vue'
import DueChips from './DueChips.vue'
import TaskMadeSection from './TaskMadeSection.vue'

export type TaskChatState = { label: string; state: TaskState; tone: InboxTone; update: string; agent: 'Claude' | 'Codex' }
export type TaskResourceView = { key: string; title: string; detail: string; link: TodoLink }
/** An edit to one task, named by id (taskBriefEditor.ts). */
export type TaskEdit = BriefEdit

const STEP_STATE_WORDS: Record<Exclude<StepState, 'todo'>, string> = {
  working: 'in progress',
  waiting: 'waiting for you',
  current: 'next',
  done: 'done',
  skipped: 'skipped',
}

/**
 * A task's brief, as Duet's task page lists it: the title and description, read as text with an
 * Edit action that makes them fields (taskBriefEditor.ts), when it was noticed, who follows it and when it is due, its steps (taskSteps.ts:
 * suggested, then what Claude is doing and did, ticked as its chat goes), a wavy line, the
 * decisions and updates behind it, and the chats, files and links it came from. The task page shows it for a task not
 * started; a started task's conversation shows it under "Details".
 */
const props = withDefaults(defineProps<{
  todo: TodoItem
  now: number
  /** A started to-do's chat. */
  chat?: TaskChatState | null
  /** The started chat's plan, when it published one. */
  plan?: ChatPlan | null
  resources?: TaskResourceView[]
  /** The chat that follows this started task and hears how it goes. */
  followedBy?: { threadId: string; title: string } | null
  /** The chat a task waits on or runs in, which its row doesn't name: "Queued by Everything". */
  byChat?: { words: string; threadId: string; title: string } | null
  /** Show the editable title; a started task's header shows it instead. */
  showTitle?: boolean
}>(), { chat: null, plan: null, resources: () => [], followedBy: null, byChat: null, showTitle: true })

const emit = defineEmits<{
  (event: 'save', edit: TaskEdit): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
}>()

const editor = createBriefEditor({ todo: () => props.todo, showTitle: () => props.showTitle, save: (edit) => emit('save', edit) })
const dueOpen = ref(false)
const copiedKey = ref('')
const titleField = ref<InstanceType<typeof DictationField> | null>(null)
const noteField = ref<InstanceType<typeof DictationField> | null>(null)
const titleBox = () => titleField.value?.field() as HTMLTextAreaElement | null | undefined
const noteBox = () => noteField.value?.field() as HTMLTextAreaElement | null | undefined
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const started = computed(() => Boolean(props.todo.threadId))
const suggested = computed(() => isSuggestedTodo(props.todo))
const nowDate = computed(() => new Date(props.now))
const due = computed(() => todoDue(props.todo.dueAtIso, nowDate.value))
const noticed = computed(() => taskTimeLabel(props.todo.createdAtIso, nowDate.value))
const phase = computed(() => stepsPhase({ started: started.value, done: Boolean(props.todo.completedAtIso), state: props.chat?.state ?? null }))
const stepsTitle = computed(() => stepsHeading(phase.value, props.chat?.agent ?? 'Claude'))
const steps = computed(() => stepViews({ steps: props.todo.steps, plan: started.value ? props.plan : null, phase: phase.value, tone: props.chat?.tone ?? null }))

function fit(field: HTMLTextAreaElement | null | undefined): void {
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight.toString()}px`
}

/** Reads the task afresh, as when the page opens on it: text, not fields. */
async function reset(): Promise<void> {
  editor.reset()
  dueOpen.value = false
  copiedKey.value = ''
}

watch(() => props.todo.id, () => void reset(), { immediate: true })

/** Edit turns the title and note into fields, and puts the caret in the one asked for. */
async function startEditing(field: 'title' | 'note'): Promise<void> {
  editor.edit()
  await nextTick()
  fit(titleBox())
  fit(noteBox())
  const box = field === 'title' ? titleBox() : noteBox()
  box?.focus({ preventScroll: true })
  box?.setSelectionRange(box.value.length, box.value.length)
}

// A chat or another device may change the text while it shows; taken unless it is being typed in.
watch(() => props.todo.text, () => editor.take('title', document.activeElement === titleBox()))
watch(() => props.todo.note, () => editor.take('note', document.activeElement === noteBox()))
// Each field grows with its text, typed, dictated or changed elsewhere.
watch(editor.title, () => void nextTick(() => fit(titleBox())))
watch(editor.note, () => void nextTick(() => fit(noteBox())))

/** Words dictated with the field unfocused never blur it, so they save when the mic is done. */
function onDictation(busy: boolean): void {
  if (!busy) editor.save()
}

/** Text and description save when they lose focus, on Done, and when the page closes. */
function saveText(): void {
  editor.save()
}

/** The title as it reads or is typed, so Start can wait for one. */
const typedTitle = editor.typedTitle

function linkKey(link: TodoLink): string {
  return `${link.kind}:${link.target}`
}

/** Web pages open in a new tab as links do; chats open here; a file's path is copied. */
function linkTag(link: TodoLink): string {
  return link.kind === 'url' ? 'a' : 'button'
}

function linkAttrs(link: TodoLink): Record<string, string> {
  if (link.kind === 'url') return { href: link.target, target: '_blank', rel: 'noreferrer noopener' }
  return { type: 'button', title: link.kind === 'file' ? `Copy ${link.target}` : 'Open the chat' }
}

function onLinkClick(event: MouseEvent, link: TodoLink): void {
  if (link.kind === 'url') return
  event.preventDefault()
  if (link.kind === 'chat') {
    emit('openThread', link.target)
    return
  }
  emit('copyPath', link.target)
  copiedKey.value = linkKey(link)
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => { copiedKey.value = '' }, 1800)
}

/** An update's time on its own line: "Yesterday 2:27 PM". */
function updateTime(iso: string): string {
  return capitalized(taskTimeLabel(iso, nowDate.value))
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})

defineExpose({ saveText, reset, typedTitle })
</script>

<style scoped>
.task-brief {
  display: flex;
  flex-direction: column;
}

/* Read: the title as Duet's page has it, with Edit (a pencil) where Duet keeps its refresh. */
.task-title {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.task-title > :deep(.dictation-field) {
  min-width: 0;
  flex: 1;
}

.task-title-text {
  min-width: 0;
  flex: 1;
  margin: 0;
  padding: 7px 0;
  color: var(--text-primary);
  font-size: 23px;
  font-weight: 500;
  line-height: 1.25;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
  user-select: text;
}

.task-edit {
  display: inline-flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  margin: 0 -10px 0 0;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
  -webkit-tap-highlight-color: transparent;
}

.task-edit svg {
  width: 19px;
  height: 19px;
}

.task-edit-done {
  display: inline-flex;
  min-height: 34px;
  flex: none;
  align-items: center;
  margin-top: 5px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 14px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.task-note-text {
  margin: 0;
  padding: 6px 0 2px;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.42;
  white-space: pre-line;
  overflow-wrap: anywhere;
  user-select: text;
}

.task-note-add {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  color: var(--text-tertiary);
  font-size: 15px;
  -webkit-tap-highlight-color: transparent;
}

.task-edit:focus-visible,
.task-edit-done:focus-visible,
.task-note-add:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .task-edit:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }

  .task-note-add:hover {
    color: var(--text-secondary);
  }
}

/* Edit: the text becomes fields in place, with CodexUI's mic at the right of each. */
.task-title :deep([data-dictation-target]),
.task-note :deep([data-dictation-target]) {
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 0 48px 0 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  resize: none;
  overflow: hidden;
}

.task-title :deep([data-dictation-target]) {
  min-height: 44px;
  padding-top: 7px;
  padding-bottom: 7px;
  font-size: 23px;
  font-weight: 500;
  line-height: 1.25;
  letter-spacing: -0.01em;
}

.task-note {
  margin-top: 6px;
}

.task-note :deep([data-dictation-target]) {
  min-height: 44px;
  padding-top: 10px;
  padding-bottom: 10px;
  font-size: 16px;
  line-height: 1.42;
}

.task-note:first-child {
  margin-top: 0;
}

.task-title :deep([data-dictation-target]::placeholder),
.task-note :deep([data-dictation-target]::placeholder) {
  color: var(--text-faint);
}

.task-title :deep([data-dictation-target]:focus-visible),
.task-note :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: 0 2px 0 var(--border-strong);
}

.task-title :deep(.dictation-field-mic),
.task-note :deep(.dictation-field-mic) {
  top: 0;
  right: -6px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

.task-title :deep(.dictation-field-mic svg),
.task-note :deep(.dictation-field-mic svg) {
  width: 20px;
  height: 20px;
}

.task-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-top: 8px;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
}

.task-followed {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: baseline;
  gap: 4px;
}

/* The chat's name, in the link colour; a 44 px tall target around one line. */
.task-followed-chat {
  min-width: 0;
  min-height: 44px;
  margin: -12px 0;
  padding: 12px 0;
  overflow: hidden;
  border: 0;
  background: none;
  color: var(--status-working);
  font: inherit;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.task-followed-chat:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -8px;
  border-radius: 6px;
}

@media (hover: hover) and (pointer: fine) {
  .task-followed-chat:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
}

/* A quiet chip; a 44 px target on phones without looking it. */
.task-due {
  position: relative;
  display: inline-flex;
  height: 26px;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-soft);
  color: var(--text-tertiary);
  font-size: 13px;
  -webkit-tap-highlight-color: transparent;
}

.task-due::before {
  content: '';
  position: absolute;
  inset: -9px -4px;
}

.task-due svg {
  width: 14px;
  height: 14px;
}

.task-due.is-set {
  color: var(--text-secondary);
}

.task-due.is-overdue {
  color: var(--status-attention);
}

.task-due-chips {
  margin-top: 12px;
}

.task-section {
  margin-top: 28px;
}

.task-section-title {
  margin: 0 0 8px;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.task-steps,
.task-updates,
.task-resources {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.task-steps {
  gap: 8px;
}

/* Duet's indent: the text starts 48 px in, after a 20 px glyph. */
.task-step {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  color: var(--text-secondary);
  font-size: 16px;
  line-height: 1.38;
}

.task-step-glyph {
  display: inline-flex;
  width: 20px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
}

.task-step-glyph svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke-width: 1.6;
}

.task-glyph-todo {
  stroke: var(--text-faint);
  stroke-dasharray: 2.9 2.99;
}

.task-glyph-working {
  stroke: var(--status-working);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-dasharray: 30 47.1;
  transform-origin: 50% 50%;
  animation: task-spin 1.1s linear infinite;
}

.task-glyph-waiting {
  stroke: var(--status-attention);
  stroke-width: 2;
}

.task-glyph-current {
  stroke: var(--text-secondary);
  stroke-width: 2;
}

/* Duet's done step: a grey filled circle with the tick cut out in the page's colour. */
.task-glyph-done circle {
  fill: var(--text-tertiary);
  stroke: none;
}

.task-glyph-done path {
  stroke: var(--task-page-bg, var(--content-bg));
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.task-glyph-skipped circle,
.task-glyph-skipped path {
  stroke: var(--text-faint);
  stroke-linecap: round;
}

@keyframes task-spin {
  to {
    transform: rotate(360deg);
  }
}

.task-step.is-working,
.task-step.is-waiting,
.task-step.is-current {
  color: var(--text-primary);
  font-weight: 600;
}

.task-step.is-done {
  color: var(--text-secondary);
}

.task-step.is-skipped {
  color: var(--text-tertiary);
}

.task-step-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

/* What came of a done step, as Duet's grey line under it. */
.task-step-result {
  color: var(--text-tertiary);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.38;
  overflow-wrap: anywhere;
}

/* Duet's wavy rule between what Claude will do and what it knows. */
.task-wave {
  height: 8px;
  margin: 28px 0 0;
  background: var(--text-faint);
  opacity: 0.7;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='8'%3E%3Cpath d='M0 4.6 Q3.75 1.4 7.5 4 T15 4' fill='none' stroke='black' stroke-width='1.2'/%3E%3C/svg%3E") repeat-x 0 50% / 15px 8px;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='8'%3E%3Cpath d='M0 4.6 Q3.75 1.4 7.5 4 T15 4' fill='none' stroke='black' stroke-width='1.2'/%3E%3C/svg%3E") repeat-x 0 50% / 15px 8px;
}

.task-wave + .task-section {
  margin-top: 24px;
}

.task-updates {
  gap: 4px;
}

.task-update {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 12px;
  margin: 0 -8px;
  padding: 5px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.38;
  text-align: left;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
  box-sizing: content-box;
}

.task-update.is-link:active,
.task-resource:active {
  background: var(--surface-hover);
}

.task-update-glyph {
  display: inline-flex;
  width: 20px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
}

.task-update-glyph svg {
  width: 18px;
  height: 18px;
}

.task-update-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--text-tertiary);
}

.task-update-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.task-update-text {
  overflow-wrap: anywhere;
}

.task-update-source {
  color: var(--text-tertiary);
}

.task-update-time {
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

.task-resources {
  gap: 4px;
}

.task-resource {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  margin: 0 -8px;
  padding: 6px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-align: left;
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
  box-sizing: content-box;
}

.task-resource-tile {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 11px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
}

.task-resource-tile svg {
  width: 18px;
  height: 18px;
}

.task-resource-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.task-resource-title,
.task-resource-detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-resource-title {
  font-size: 15.5px;
  line-height: 21px;
}

.task-resource-detail {
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

.task-update:focus-visible,
.task-resource:focus-visible,
.task-due:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .task-update.is-link:hover,
  .task-resource:hover {
    background: var(--surface-hover);
  }

  .task-due:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

@media (min-width: 768px) {
  .task-title :deep([data-dictation-target]),
  .task-title-text {
    font-size: 24px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .task-glyph-working {
    animation: none;
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
