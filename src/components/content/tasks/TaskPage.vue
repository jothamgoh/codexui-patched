<template>
  <DialogRoot :open="open" @update:open="!$event && close()">
    <DialogPortal>
      <DialogOverlay class="task-page-overlay" />
      <DialogContent
        class="task-page"
        v-bind="{ 'aria-describedby': undefined }"
        @open-auto-focus="onOpenAutoFocus"
        @keydown="onKeydown"
      >
        <header class="task-page-header">
          <button type="button" class="task-round" :aria-label="isMobile ? 'Back' : 'Close'" :title="isMobile ? 'Back' : 'Close (Esc)'" @click="close">
            <ChevronLeft v-if="isMobile" aria-hidden="true" />
            <X v-else aria-hidden="true" />
          </button>
          <div class="task-pill">
            <span class="task-pill-tile" aria-hidden="true"><TextAlignStart /></span>
            <span class="task-pill-text">
              <DialogTitle as="span" class="task-pill-title">{{ todo?.text || (missing ? 'Task not found' : 'Task') }}</DialogTitle>
              <span v-if="todo && chat" class="task-pill-state">
                <span :class="`is-${chat.tone}`">{{ chat.label }}</span><template v-if="pillDetail"> · {{ pillDetail }}</template>
              </span>
            </span>
          </div>
          <button
            v-if="todo"
            type="button"
            class="task-round task-done"
            :class="{ 'is-done': done }"
            :aria-pressed="done"
            :aria-label="done ? 'Mark not done' : 'Mark done'"
            :title="done ? 'Mark not done' : 'Mark done'"
            @click="emit('toggleDone')"
          >
            <Check aria-hidden="true" />
          </button>
          <span v-else class="task-round-space" aria-hidden="true" />
        </header>

        <div ref="scrollRef" class="task-page-scroll" tabindex="-1">
          <div v-if="todo" class="task-page-body">
            <textarea
              ref="titleRef"
              v-model="title"
              class="task-title"
              rows="1"
              aria-label="Task"
              placeholder="Task"
              maxlength="500"
              enterkeyhint="done"
              @input="fit($event.target as HTMLTextAreaElement)"
              @keydown.enter.exact.prevent="($event.target as HTMLTextAreaElement).blur()"
              @blur="saveText"
            />
            <textarea
              ref="noteRef"
              v-model="note"
              class="task-note"
              rows="1"
              aria-label="Description"
              :placeholder="suggested ? 'Why it matters' : 'Add a note'"
              maxlength="1000"
              @input="fit($event.target as HTMLTextAreaElement)"
              @blur="saveText"
            />
            <div class="task-meta">
              <span v-if="noticed">{{ suggested ? 'Noticed' : 'Added' }} {{ noticed }}</span>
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
            </div>
            <DueChips
              v-if="dueOpen"
              class="task-due-chips"
              :model-value="todo.dueAtIso"
              :now="now"
              label="Due date"
              @update:model-value="emit('save', { dueAtIso: $event })"
            />

            <section v-if="stepViews.length > 0" class="task-section" :aria-label="stepsTitle">
              <h2 class="task-section-title">{{ stepsTitle }}</h2>
              <ol class="task-steps">
                <li v-for="step in stepViews" :key="step.key" class="task-step" :class="`is-${step.state}`">
                  <span class="task-step-glyph" aria-hidden="true">
                    <svg v-if="step.state === 'done'" viewBox="0 0 20 20" class="task-glyph-done"><circle cx="10" cy="10" r="8" /><path d="M6.4 10.3l2.4 2.3 4.8-4.9" /></svg>
                    <svg v-else-if="step.state === 'working'" viewBox="0 0 20 20" class="task-glyph-working"><circle cx="10" cy="10" r="7.5" /></svg>
                    <svg v-else-if="step.state === 'waiting'" viewBox="0 0 20 20" class="task-glyph-waiting"><circle cx="10" cy="10" r="7.5" /></svg>
                    <svg v-else viewBox="0 0 20 20" class="task-glyph-todo"><circle cx="10" cy="10" r="7.5" /></svg>
                  </span>
                  <span class="task-step-text">{{ step.text }}<span v-if="step.state !== 'todo'" class="sr-only"> ({{ STEP_STATE_WORDS[step.state] }})</span></span>
                </li>
              </ol>
            </section>

            <div v-if="stepViews.length > 0 && (todo.updates.length > 0 || resources.length > 0)" class="task-wave" aria-hidden="true" />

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
          </div>

          <div v-else-if="missing" class="task-page-body task-missing">
            <p class="task-missing-title">This task is gone</p>
            <p class="task-missing-text">It was deleted, or the link is from another CodexUI.</p>
          </div>
        </div>

        <footer v-if="todo" class="task-page-bar">
          <p v-if="error" class="task-error" role="alert">{{ error }}</p>
          <div class="task-actions">
            <button
              type="button"
              class="task-delete"
              :class="{ 'is-confirming': confirmingDelete }"
              :aria-label="confirmingDelete ? `Confirm: delete ${todo.text}` : `Delete ${todo.text}`"
              :title="confirmingDelete ? 'Tap again to delete' : 'Delete'"
              @click="onDelete"
              @blur="confirmingDelete = false"
            >
              <Trash2 aria-hidden="true" />
              <span v-if="confirmingDelete">Delete</span>
            </button>
            <button v-if="started" type="button" class="task-primary" title="Open chat (⌘↩)" @click="emit('openChat')">Open chat</button>
            <button v-else type="button" class="task-primary" :disabled="!title.trim()" title="Start task (⌘↩)" @click="startTask">Start task</button>
          </div>
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { ArrowUpRight, CalendarDays, Check, ChevronLeft, FileText, Globe, MessageCircle, TextAlignStart, Trash2, X } from '@lucide/vue'
import type { TodoItem, TodoLink, TodoPatch } from '../../../api/chatTasks'
import { useMobile } from '../../../composables/useMobile'
import { isSuggestedTodo, taskTimeLabel, todoDue } from '../../../utils/inboxTasks'
import type { InboxTone } from '../../../utils/notificationActivity'
import { planProgress, type ChatPlan } from '../chat/plan'
import DueChips from './DueChips.vue'

export type TaskChatState = { label: string; tone: InboxTone; update: string; agent: 'Claude' | 'Codex' }
export type TaskResourceView = { key: string; title: string; detail: string; link: TodoLink }

type StepState = 'todo' | 'working' | 'waiting' | 'current' | 'done'

const STEP_STATE_WORDS: Record<Exclude<StepState, 'todo'>, string> = {
  working: 'in progress',
  waiting: 'waiting for you',
  current: 'next',
  done: 'done',
}

/**
 * A to-do's task page, as in Claude Duet: a round back button, the title in a pill and a round
 * ✓ (mark done); then the title and description (both editable in place), when it was noticed,
 * the suggested steps, a wavy line, the decisions and updates behind it, and the chats, files and
 * links it came from. A wide "Start task" stays pinned at the bottom beside a round Delete. Once
 * started, the pill shows how its chat is doing, the steps become the chat's plan with the
 * current step lit, and "Open chat" takes Start's place. Full screen on a phone, a centred panel
 * on a wider screen. TaskPageHost gives it its data and carries out what it asks.
 */
const props = withDefaults(defineProps<{
  open: boolean
  todo: TodoItem | null
  /** The page was opened for a to-do the list does not have. */
  missing?: boolean
  now: number
  /** A started to-do's chat. */
  chat?: TaskChatState | null
  /** The started chat's plan, when it published one. */
  plan?: ChatPlan | null
  resources?: TaskResourceView[]
  /** The chat that follows this started task and hears how it goes. */
  followedBy?: { threadId: string; title: string } | null
  error?: string
}>(), { missing: false, chat: null, plan: null, resources: () => [], followedBy: null, error: '' })

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'save', patch: TodoPatch): void
  (event: 'toggleDone'): void
  (event: 'start'): void
  (event: 'openChat'): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
  (event: 'delete'): void
}>()

const { isMobile } = useMobile()
const title = ref('')
const note = ref('')
const dueOpen = ref(false)
const confirmingDelete = ref(false)
const copiedKey = ref('')
const titleRef = ref<HTMLTextAreaElement | null>(null)
const noteRef = ref<HTMLTextAreaElement | null>(null)
const scrollRef = ref<HTMLElement | null>(null)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const done = computed(() => Boolean(props.todo?.completedAtIso))
const started = computed(() => Boolean(props.todo?.threadId))
const suggested = computed(() => Boolean(props.todo && isSuggestedTodo(props.todo)))
const nowDate = computed(() => new Date(props.now))
const due = computed(() => todoDue(props.todo?.dueAtIso, nowDate.value))
const noticed = computed(() => taskTimeLabel(props.todo?.createdAtIso, nowDate.value))
const stepsTitle = computed(() => started.value ? `What ${props.chat?.agent ?? 'Claude'} is doing` : 'Suggested steps')

/** "3 updates" once the task has some; else the chat's latest line. */
const pillDetail = computed(() => {
  const count = props.todo?.updates.length ?? 0
  if (count > 0) return `${count.toString()} ${count === 1 ? 'update' : 'updates'}`
  return props.chat?.update ?? ''
})

/**
 * Before the start, the suggested steps. Once started, the chat's plan when it has one, its
 * current step lit as the chat is: working, waiting for Jo, or between replies.
 */
const stepViews = computed<Array<{ key: string; text: string; state: StepState }>>(() => {
  const plan = started.value ? props.plan : null
  if (plan && plan.steps.length > 0) {
    const current = planProgress(plan).number - 1
    const tone = props.chat?.tone
    const currentState: StepState = tone === 'working' ? 'working' : tone === 'attention' ? 'waiting' : 'current'
    return plan.steps.map((step, index) => ({
      key: `plan:${index.toString()}`,
      text: step.status === 'inProgress' && step.activeText ? step.activeText : step.text,
      state: step.status === 'completed' ? 'done' : index === current ? currentState : 'todo',
    }))
  }
  return (props.todo?.steps ?? []).map((text, index) => ({ key: `step:${index.toString()}`, text, state: 'todo' }))
})

function fit(field: HTMLTextAreaElement | null): void {
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight.toString()}px`
}

watch(() => [props.open, props.todo?.id] as const, async ([open], previous) => {
  const opened = open && (!previous?.[0] || previous[1] !== props.todo?.id)
  if (!opened) return
  title.value = props.todo?.text ?? ''
  note.value = props.todo?.note ?? ''
  dueOpen.value = false
  confirmingDelete.value = false
  copiedKey.value = ''
  await nextTick()
  fit(titleRef.value)
  fit(noteRef.value)
  if (scrollRef.value) scrollRef.value.scrollTop = 0
}, { immediate: true })

// A chat or another device may change the text while it shows; take it unless it is being edited.
watch(() => props.todo?.text, (text) => {
  if (text !== undefined && document.activeElement !== titleRef.value) {
    title.value = text
    void nextTick(() => fit(titleRef.value))
  }
})
watch(() => props.todo?.note, (value) => {
  if (value !== undefined && document.activeElement !== noteRef.value) {
    note.value = value ?? ''
    void nextTick(() => fit(noteRef.value))
  }
})

/** Text and description save when they lose focus, and when the page closes. */
function saveText(): void {
  const todo = props.todo
  if (!todo) return
  const patch: TodoPatch = {}
  const nextTitle = title.value.trim()
  if (nextTitle && nextTitle !== todo.text) patch.text = nextTitle
  if (!nextTitle) title.value = todo.text
  const nextNote = note.value.trim()
  if (nextNote !== (todo.note ?? '').trim()) patch.note = nextNote || null
  if (Object.keys(patch).length > 0) emit('save', patch)
}

function close(): void {
  saveText()
  emit('close')
}

function startTask(): void {
  saveText()
  emit('start')
}

function onDelete(): void {
  if (!confirmingDelete.value) {
    confirmingDelete.value = true
    if (confirmTimer) clearTimeout(confirmTimer)
    confirmTimer = setTimeout(() => { confirmingDelete.value = false }, 4000)
    return
  }
  confirmingDelete.value = false
  emit('delete')
}

/** ⌘↩ (Ctrl+↩) starts the task, or opens its chat once started. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !props.todo) return
  event.preventDefault()
  if (started.value) emit('openChat')
  else if (title.value.trim()) startTask()
}

/** Nothing is focused on the way in (a phone would open its keyboard); the page itself is, for the keys. */
function onOpenAutoFocus(event: Event): void {
  event.preventDefault()
  scrollRef.value?.focus({ preventScroll: true })
}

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

function updateTime(iso: string): string {
  return taskTimeLabel(iso, nowDate.value)
}

onBeforeUnmount(() => {
  if (confirmTimer) clearTimeout(confirmTimer)
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<style scoped>
.task-page-overlay {
  position: fixed;
  inset: 0;
  z-index: 56;
  display: none;
  background: var(--overlay);
}

/* Above the inbox (55), below sheets (60) such as Start. */
.task-page {
  --task-page-bg: var(--content-bg);
  --task-side: 16px;
  position: fixed;
  inset: 0;
  z-index: 57;
  display: flex;
  flex-direction: column;
  padding-top: env(safe-area-inset-top, 0px);
  background: var(--task-page-bg);
  color: var(--text-primary);
  outline: none;
}

.task-page[data-state='open'] {
  animation: task-page-in 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes task-page-in {
  from {
    opacity: 0;
    transform: translateX(28px);
  }
}

.task-page-header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  padding: 10px var(--task-side) 8px;
}

.task-round,
.task-round-space {
  display: inline-flex;
  width: 48px;
  height: 48px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
}

.task-round {
  background: var(--float-bg);
  box-shadow: inset 0 0 0 1px var(--float-border);
  color: var(--text-primary);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  -webkit-tap-highlight-color: transparent;
}

.task-round svg {
  width: 24px;
  height: 24px;
}

.task-round:active {
  background: var(--surface-active);
}

.task-done.is-done {
  background: var(--status-ready);
  box-shadow: none;
  color: #fff;
}

.task-pill {
  display: flex;
  min-width: 0;
  height: 48px;
  flex: 1;
  align-items: center;
  gap: 10px;
  padding: 0 18px 0 8px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  box-shadow: inset 0 0 0 1px var(--float-border);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
}

.task-pill-tile {
  display: inline-flex;
  width: 32px;
  height: 32px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-secondary);
}

.task-pill-tile svg {
  width: 17px;
  height: 17px;
}

.task-pill-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.task-pill-title,
.task-pill-state {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-pill-title {
  font-size: 17px;
  font-weight: 600;
  line-height: 22px;
}

.task-pill-state {
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 18px;
}

/* The state word in Duet's colours: blue while working, green when ready, amber when it needs Jo. */
.task-pill-state .is-working {
  color: var(--status-working);
}

.task-pill-state .is-ready {
  color: var(--status-ready);
}

.task-pill-state .is-attention {
  color: var(--status-attention);
}

.task-pill-state .is-danger {
  color: var(--status-danger);
}

.task-page-scroll {
  position: relative;
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  outline: none;
  -webkit-overflow-scrolling: touch;
}

.task-page-body {
  display: flex;
  flex-direction: column;
  /* Room to scroll the last resource clear of the pinned buttons. */
  padding: 14px var(--task-side) calc(128px + env(safe-area-inset-bottom, 0px));
}

.task-title,
.task-note {
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  resize: none;
  overflow: hidden;
}

.task-title {
  font-size: 23px;
  font-weight: 500;
  line-height: 1.25;
  letter-spacing: -0.01em;
}

.task-note {
  margin-top: 12px;
  font-size: 16px;
  line-height: 1.42;
}

.task-title::placeholder,
.task-note::placeholder {
  color: var(--text-faint);
}

.task-title:focus-visible,
.task-note:focus-visible {
  outline: none;
  box-shadow: 0 2px 0 var(--border-strong);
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

.task-glyph-done circle {
  fill: color-mix(in srgb, var(--status-ready) 18%, transparent);
  stroke: none;
}

.task-glyph-done path {
  stroke: var(--status-ready);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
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
  color: var(--text-tertiary);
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
.task-round:focus-visible,
.task-due:focus-visible,
.task-delete:focus-visible,
.task-primary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.task-missing {
  gap: 8px;
  padding-top: 40px;
  text-align: center;
}

.task-missing-title {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 26px;
}

.task-missing-text {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 16px;
}

/* Pinned over the end of the page, which fades out under it as in Duet. */
.task-page-bar {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 28px var(--task-side) calc(12px + env(safe-area-inset-bottom, 0px));
  background: linear-gradient(to bottom, transparent, var(--task-page-bg) 26px);
  pointer-events: none;
}

.task-page-bar > * {
  pointer-events: auto;
}

.task-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

.task-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.task-delete {
  display: inline-flex;
  min-width: 52px;
  height: 52px;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--task-page-bg);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  transition: background-color 140ms ease, color 140ms ease;
  -webkit-tap-highlight-color: transparent;
}

.task-delete svg {
  width: 20px;
  height: 20px;
}

.task-delete.is-confirming {
  background: var(--status-danger);
  box-shadow: none;
  color: #fff;
}

.task-primary {
  display: inline-flex;
  min-height: 52px;
  flex: 1;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 17px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.task-primary:disabled {
  opacity: 0.5;
}

.task-primary:active:not(:disabled) {
  opacity: 0.88;
}

@media (hover: hover) and (pointer: fine) {
  .task-round:hover {
    background: var(--surface-hover);
  }

  .task-done.is-done:hover {
    background: color-mix(in srgb, var(--status-ready) 85%, #000);
  }

  .task-update.is-link:hover,
  .task-resource:hover {
    background: var(--surface-hover);
  }

  .task-due:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }

  .task-delete:not(.is-confirming):hover {
    background: var(--surface-hover);
    color: var(--status-danger);
  }

  .task-primary:hover:not(:disabled) {
    opacity: 0.9;
  }
}

/* A centred panel on a wider screen, with the same content. */
@media (min-width: 768px) {
  .task-page-overlay {
    display: block;
  }

  .task-page-overlay[data-state='open'] {
    animation: task-fade-in 160ms ease-out;
  }

  .task-page {
    --task-page-bg: var(--surface-sheet);
    --task-side: 28px;
    inset: auto;
    top: 50%;
    left: 50%;
    width: min(620px, calc(100vw - 48px));
    height: min(860px, calc(100dvh - 64px));
    padding-top: 10px;
    overflow: hidden;
    border-radius: var(--radius-sheet);
    box-shadow: var(--shadow-float), 0 0 0 1px var(--border-subtle);
    transform: translate(-50%, -50%);
  }

  .task-page[data-state='open'] {
    animation: task-panel-in 180ms ease-out;
  }

  .task-round,
  .task-round-space {
    width: 44px;
    height: 44px;
  }

  .task-round svg {
    width: 21px;
    height: 21px;
  }

  .task-pill {
    height: 44px;
  }

  .task-title {
    font-size: 24px;
  }

  .task-page-body {
    padding-bottom: 120px;
  }

  .task-page-bar {
    padding-bottom: 20px;
  }
}

@keyframes task-fade-in {
  from {
    opacity: 0;
  }
}

@keyframes task-panel-in {
  from {
    opacity: 0;
    transform: translate(-50%, calc(-50% + 8px));
  }
}

@media (prefers-reduced-motion: reduce) {
  .task-page[data-state='open'],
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
