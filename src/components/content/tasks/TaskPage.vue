<template>
  <DialogRoot :open="open" @update:open="!$event && close()">
    <DialogPortal>
      <DialogOverlay class="task-page-overlay" :style="overlayStyle" :data-dismissed="dismissedByDrag || undefined" />
      <DialogContent
        class="task-page"
        :data-dismissed="dismissedByDrag || undefined"
        v-bind="{ 'aria-describedby': undefined }"
        @open-auto-focus="onOpenAutoFocus"
        @keydown="onKeydown"
      >
        <header class="task-page-header">
          <button type="button" class="task-round" :aria-label="isMobile ? 'Back' : 'Close'" :title="isMobile ? 'Back' : 'Close (Esc)'" @click="closeAnimated">
            <ChevronLeft v-if="isMobile" aria-hidden="true" />
            <X v-else aria-hidden="true" />
          </button>
          <div class="task-pill">
            <span class="task-pill-tile" aria-hidden="true"><TextAlignStart /></span>
            <span class="task-pill-text">
              <DialogTitle as="span" class="task-pill-title">{{ todo?.text || (missing ? 'Task not found' : 'Task') }}</DialogTitle>
              <span v-if="todo && state" class="task-pill-state">
                <span :class="`is-${state.tone}`">{{ state.label }}</span><template v-if="state.detail"> · {{ state.detail }}</template>
              </span>
            </span>
          </div>
          <!-- The task's ⋯ and ✓ in one pill, as a started task's header has them. -->
          <div v-if="todo" class="task-tools">
            <button type="button" class="task-tool" aria-label="More for this task" title="More for this task" data-task-more @click="emit('more')">
              <Ellipsis aria-hidden="true" />
            </button>
            <button
              type="button"
              class="task-tool task-done"
              :class="{ 'is-done': done, 'is-ready': checklistDone }"
              :aria-pressed="done"
              :aria-label="done ? 'Mark not done' : 'Mark done'"
              :title="done ? 'Mark not done' : 'Mark done'"
              @click="emit('toggleDone')"
            >
              <Check :stroke-width="done ? 2.6 : 2" aria-hidden="true" />
            </button>
          </div>
          <span v-else class="task-round-space" aria-hidden="true" />
        </header>

        <div ref="scrollRef" class="task-page-scroll" tabindex="-1">
          <div v-if="todo" class="task-page-body" :class="{ 'has-next-run': nextRun, 'has-comment': commentable }">
            <TaskBrief
              ref="briefRef"
              :todo="todo"
              :now="now"
              :chat="chat"
              :plan="plan"
              :resources="resources"
              :followed-by="followedBy"
              :by-chat="byChat"
              :repeat-line="repeatLine"
              @save="emit('save', $event)"
              @open-thread="emit('openThread', $event)"
              @copy-path="emit('copyPath', $event)"
            />
          </div>

          <div v-else-if="missing" class="task-page-body task-missing">
            <p class="task-missing-title">This task is gone</p>
            <p class="task-missing-text">It was deleted, or the link is from another CodexUI.</p>
          </div>
        </div>

        <footer v-if="todo" class="task-page-bar">
          <p v-if="error" class="task-error" role="alert">{{ error }}</p>
          <!-- Before it starts, Jo's comments, which go in its brief; worked on in another chat, a reply to that chat. -->
          <TaskCommentField v-if="commentable" ref="commentRef" class="task-page-comment" :todo-id="todo.id" :reply="Boolean(todo.runHere)" />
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
            <!-- A chat's idea: Start, or keep it as Jo's own to-do without starting a chat. -->
            <button v-if="idea" type="button" class="task-secondary" title="Add to my list: yours to do, with no chat started" data-task-add-to-list @click="addToList">
              <SquareCheck aria-hidden="true" />
              Add to my list
            </button>
            <div class="task-primary-place">
              <!-- A repeating task says when it runs next, by the button that runs it now. -->
              <p v-if="nextRun" class="task-next-run" data-task-next-run>
                <Repeat aria-hidden="true" />
                <span>{{ nextRun }}</span>
              </p>
              <!-- Every item of Jo's checklist ticked: the wide button closes his to-do. -->
              <button v-if="checklistDone" type="button" class="task-primary" :title="`Mark done (${shortcutLabel('Enter', SHORTCUT_PLATFORM)})`" data-task-close-checklist @click="emit('toggleDone')">Mark done</button>
              <button v-else-if="action === 'openChat'" type="button" class="task-primary" :title="`Open chat (${shortcutLabel('Enter', SHORTCUT_PLATFORM)})`" @click="emit('openChat')">Open chat</button>
              <button v-else-if="action === 'runNow' || action === 'runStarting'" type="button" class="task-primary" :disabled="runBusy" :title="`Run it now, as its repeat does (${shortcutLabel('Enter', SHORTCUT_PLATFORM)})`" data-task-run-now @click="void runNow()">
                <Play v-if="!runBusy" aria-hidden="true" />
                {{ runBusy ? 'Starting…' : 'Run now' }}
              </button>
              <button v-else-if="action === 'startNow'" type="button" class="task-primary is-secondary" :title="`Start now, before the chat that queued it does (${shortcutLabel('Enter', SHORTCUT_PLATFORM)})`" @click="void startTask()">Start now</button>
              <button v-else type="button" class="task-primary" :title="`Start task (${shortcutLabel('Enter', SHORTCUT_PLATFORM)})`" @click="void startTask()">Start task</button>
            </div>
          </div>
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { Check, ChevronLeft, Ellipsis, Play, Repeat, SquareCheck, TextAlignStart, Trash2, X } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import { isSuggestedTodo, nextChecklistItem, stepsAreChecklist } from '../../../utils/inboxTasks'
import { useCloseOnLeave } from '../../../composables/useCloseOnLeave'
import { useMobile } from '../../../composables/useMobile'
import { useSheetDrag } from '../../../composables/useSheetDrag'
import { appScreen, recedeScreen } from '../../../utils/presentingScreen'
import type { TaskPageAction } from '../../../utils/schedulesView'
import { SHORTCUT_PLATFORM, shortcutLabel } from '../../../utils/shortcutKeys'
import type { ChatPlan } from '../chat/plan'
import TaskBrief, { type TaskChatState, type TaskEdit, type TaskResourceView } from './TaskBrief.vue'
import TaskCommentField from './TaskCommentField.vue'
import type { TaskStateLine } from './useTaskView'


/**
 * A to-do's task page, as in Claude Duet: a round back button, the title in a pill with the
 * task's state under it, as its row says it, and the task's ⋯ (TaskMenu, which the host opens)
 * beside a round ✓ (mark done); then the task's brief
 * (TaskBrief). A wide "Start task" stays pinned at the bottom beside a round Delete; a task a chat
 * queued offers a lesser "Start now", and a task that repeats offers "Run now", with when it runs
 * next above it (`action`, see taskPageAction). Once every item of Jo's checklist is ticked, the ✓
 * stands out and the wide button is "Mark done": ticking the last item never closes it for him. A
 * chat's idea also offers "Add to my list", which makes it his own to-do without starting a chat.
 * Above the bar, "Add a comment" takes Jo's words for the brief before the task starts (a reply to
 * the chat working on it, for a task worked on in another chat). A started task opens as its conversation instead
 * (the task route); this page still shows one that a link names before its chat is known, and a
 * task a chat works on here, each with "Open chat". Full screen on a phone, a centred panel on a
 * wider screen. TaskPageHost gives it its data and carries out what it asks.
 */
const props = withDefaults(defineProps<{
  open: boolean
  todo: TodoItem | null
  /** The page was opened for a to-do the list does not have. */
  missing?: boolean
  now: number
  /** A started to-do's chat. */
  chat?: TaskChatState | null
  /** Where the task is, as its row says it, under the title. */
  state?: TaskStateLine | null
  /** The started chat's plan, when it published one. */
  plan?: ChatPlan | null
  resources?: TaskResourceView[]
  /** The chat that follows this started task and hears how it goes. */
  followedBy?: { threadId: string; title: string } | null
  /** The chat it waits on or runs in: "Queued by Everything". */
  byChat?: { words: string; threadId: string; title: string } | null
  /** What the wide button does. */
  action?: TaskPageAction
  /** How it repeats, under "Noticed": "Repeats daily at 8:45 AM". */
  repeatLine?: string
  /** For a task that repeats: "Next run tomorrow 8:45 AM", by its Run now. */
  nextRun?: string
  /** Run now was tapped and its run is on its way. */
  running?: boolean
  error?: string
}>(), { missing: false, chat: null, state: null, plan: null, resources: () => [], followedBy: null, byChat: null, action: 'start', repeatLine: '', nextRun: '', running: false, error: '' })

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'save', edit: TaskEdit): void
  (event: 'toggleDone'): void
  /** The ⋯: the task's menu, which the host shows. */
  (event: 'more'): void
  (event: 'start'): void
  (event: 'runNow'): void
  (event: 'openChat'): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
  (event: 'delete'): void
}>()

const { isMobile } = useMobile()
const confirmingDelete = ref(false)
const scrollRef = ref<HTMLElement | null>(null)
const briefRef = ref<InstanceType<typeof TaskBrief> | null>(null)
const commentRef = ref<InstanceType<typeof TaskCommentField> | null>(null)
/**
 * Where Jo's comments go before the task starts: a task with no chat of its own yet, open, or one
 * that repeats, between runs; worked on in another chat, his reply reaches that chat.
 */
const commentable = computed(() => {
  const todo = props.todo
  return Boolean(todo && (!todo.threadId || todo.runHere) && (!todo.completedAtIso || props.nextRun))
})

/** The comment in the field, saved first, so it goes in the brief; false when it couldn't be. */
async function flushComment(): Promise<boolean> {
  return (await commentRef.value?.flush()) ?? true
}
let confirmTimer: ReturnType<typeof setTimeout> | null = null

const done = computed(() => Boolean(props.todo?.completedAtIso))
/** A chat's idea nobody started: "Add to my list" makes it Jo's own to-do, with no chat started. */
const idea = computed(() => {
  const todo = props.todo
  return Boolean(todo && isSuggestedTodo(todo) && !todo.threadId && !todo.completedAtIso && !todo.queued)
})

function addToList(): void {
  if (props.todo) emit('save', { todoId: props.todo.id, patch: { userDoes: true } })
}

/** Jo's open checklist with every item ticked, for him to close. */
const checklistDone = computed(() => {
  const todo = props.todo
  return Boolean(todo && !todo.completedAtIso && todo.steps.length > 0 && stepsAreChecklist(todo) && !nextChecklistItem(todo.steps))
})
/** Run now waits for its run: while it asks, and until a new chat for it starts. */
const runBusy = computed(() => props.running || props.action === 'runStarting')

/** "3 updates" once the task has some; else the chat's latest line. */
watch(() => [props.open, props.todo?.id] as const, async ([open], previous) => {
  const opened = open && (!previous?.[0] || previous[1] !== props.todo?.id)
  if (!opened) return
  confirmingDelete.value = false
  await nextTick()
  void briefRef.value?.reset()
  if (scrollRef.value) scrollRef.value.scrollTop = 0
}, { immediate: true })

function saveText(): void {
  briefRef.value?.saveText()
}

/** The ⋯'s note row: the note becomes a field with its mic. */
function editNote(): void {
  void briefRef.value?.editNote()
}

defineExpose({ editNote })

function close(): void {
  saveText()
  emit('close')
}

// The page covers the screen it opened over: leaving that screen closes it, keeping what was typed.
useCloseOnLeave(() => props.open, close)

/**
 * Phones show the page as an iOS page sheet over the screen it came from, which recedes behind
 * it; a pull down from its header, or from its brief scrolled to the top, closes it.
 */
const page = computed(() => scrollRef.value?.closest<HTMLElement>('.task-page') ?? null)
/** The page was dragged away, so it leaves where the finger let it go, without its own slide. */
const dismissedByDrag = ref(false)
const overlayStyle = ref<Record<string, string>>({})
const RECEDE = '360ms cubic-bezier(0.32, 0.72, 0, 1)'

const drag = useSheetDrag({
  sheet: page,
  scroller: () => scrollRef.value,
  isHandle: (target) => Boolean(target.closest('.task-page-header')),
  enabled: () => props.open && isMobile.value,
  onDismiss: () => {
    dismissedByDrag.value = true
    close()
  },
  onProgress: (progress, transition) => {
    overlayStyle.value = { opacity: String(1 - progress), transition: transition === 'none' ? 'none' : `opacity ${transition}` }
    recedeScreen(appScreen(), 1 - progress, transition)
  },
})

/** Back slides the sheet down on a phone, as a drag would; a wider screen just closes the panel. */
function closeAnimated(): void {
  if (isMobile.value) void drag.dismiss()
  else close()
}

watch(() => props.open && isMobile.value, (sheet, wasSheet) => {
  if (sheet) {
    dismissedByDrag.value = false
    overlayStyle.value = {}
    recedeScreen(appScreen(), 1, RECEDE)
  } else if (wasSheet) {
    recedeScreen(appScreen(), 0, dismissedByDrag.value ? 'none' : '260ms cubic-bezier(0.4, 0, 1, 1)')
  }
})

async function startTask(): Promise<void> {
  saveText()
  if (await flushComment()) emit('start')
}

async function runNow(): Promise<void> {
  if (runBusy.value) return
  saveText()
  if (await flushComment()) emit('runNow')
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

/** ⌘↩ (Ctrl+↩) does what the wide button does: starts the task, runs it now, or opens its chat. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !props.todo) return
  event.preventDefault()
  if (checklistDone.value) emit('toggleDone')
  else if (props.action === 'openChat') emit('openChat')
  else if (props.action === 'runNow' || props.action === 'runStarting') void runNow()
  else void startTask()
}

/** Nothing is focused on the way in (a phone would open its keyboard); the page itself is, for the keys. */
function onOpenAutoFocus(event: Event): void {
  event.preventDefault()
  scrollRef.value?.focus({ preventScroll: true })
}

onBeforeUnmount(() => {
  if (confirmTimer) clearTimeout(confirmTimer)
  if (props.open) recedeScreen(appScreen(), 0)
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

/*
 * Phones: an iOS page sheet. It rises over the screen it came from, which recedes behind it
 * (presentingScreen.ts), leaving that screen's top showing above the sheet's rounded corners.
 */
@media (max-width: 767px) {
  .task-page-overlay {
    display: block;
  }

  .task-page-overlay[data-state='open'] {
    animation: task-fade-in 360ms ease-out;
  }

  .task-page-overlay[data-state='closed'] {
    animation: task-fade-out 260ms ease-in;
  }

  .task-page {
    /* As iOS: just below the status bar; --sheet-top-gap stands in for it where there is none. */
    top: var(--sheet-top-gap, calc(env(safe-area-inset-top, 0px) + 10px));
    padding-top: 6px;
    overflow: hidden;
    border-radius: 14px 14px 0 0;
    box-shadow: 0 -1px 0 var(--border-subtle), var(--shadow-float);
  }

  .task-page[data-state='open'] {
    animation: task-page-up 360ms cubic-bezier(0.32, 0.72, 0, 1);
  }

  .task-page[data-state='closed'] {
    animation: task-page-down 260ms cubic-bezier(0.4, 0, 1, 1);
  }

  .task-page[data-dismissed][data-state='closed'],
  .task-page-overlay[data-dismissed][data-state='closed'] {
    animation: none;
  }
}

@keyframes task-page-up {
  from {
    transform: translateY(100%);
  }
}

@keyframes task-page-down {
  to {
    transform: translateY(100%);
  }
}

@keyframes task-fade-out {
  to {
    opacity: 0;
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

/* ⋯ and ✓ side by side in one pill, as on a started task's page. */
.task-tools {
  display: flex;
  height: 48px;
  flex: none;
  align-items: center;
  padding: 0 2px;
  border-radius: var(--radius-pill);
  background: var(--float-bg);
  box-shadow: inset 0 0 0 1px var(--float-border);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
}

.task-tool {
  display: inline-flex;
  width: 44px;
  height: 48px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
}

.task-tool svg {
  width: 22px;
  height: 22px;
  stroke-width: 1.75;
}

.task-tool:active {
  background: var(--surface-active);
}

/* Done: the ✓ on a filled disc, as the started task's header draws it. */
.task-done.is-done {
  padding: 4px 2px;
  background-color: var(--text-primary);
  background-clip: content-box;
  color: var(--content-bg);
}

/* Every item of the checklist ticked: the ✓ stands out in the ready colour, for Jo to close it. */
.task-done.is-ready {
  padding: 4px 2px;
  background-color: var(--status-ready);
  background-clip: content-box;
  color: var(--content-bg);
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

.task-page-body.has-next-run {
  padding-bottom: calc(154px + env(safe-area-inset-bottom, 0px));
}

/* The comment pill above the buttons takes another row. */
.task-page-body.has-comment {
  padding-bottom: calc(186px + env(safe-area-inset-bottom, 0px));
}

.task-page-body.has-comment.has-next-run {
  padding-bottom: calc(212px + env(safe-area-inset-bottom, 0px));
}

.task-round:focus-visible,
.task-tool:focus-visible,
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
  align-items: flex-end;
  gap: 12px;
}

/* "Add to my list" on an idea: the lesser way, outlined, beside Start. */
.task-secondary {
  display: inline-flex;
  min-height: 52px;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  background: var(--task-page-bg);
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}

.task-secondary svg {
  width: 18px;
  height: 18px;
}

.task-secondary:active {
  background: var(--surface-hover);
}

.task-secondary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.task-primary-place {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 6px;
}

/* "Next run tomorrow 8:45 AM", centred over the button that runs it now. */
.task-next-run {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 20px;
  text-align: center;
}

.task-next-run svg {
  width: 15px;
  height: 15px;
  flex: none;
}

.task-next-run span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  width: 100%;
  min-height: 52px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 17px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.task-primary svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
}

.task-primary:disabled {
  opacity: 0.5;
}

/* "Start now" on a queued task: the chat that queued it starts it, so this is the lesser way. */
.task-primary.is-secondary {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
}

.task-primary:active:not(:disabled) {
  opacity: 0.88;
}

@media (hover: hover) and (pointer: fine) {
  .task-round:hover,
  .task-tool:not(.is-done):hover {
    background: var(--surface-hover);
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

  .task-round svg,
  .task-tool svg {
    width: 21px;
    height: 21px;
  }

  .task-pill,
  .task-tools,
  .task-tool {
    height: 44px;
  }

  .task-tool {
    width: 40px;
  }

  .task-page-body {
    padding-bottom: 120px;
  }

  .task-page-body.has-next-run {
    padding-bottom: 146px;
  }

  .task-page-body.has-comment {
    padding-bottom: 178px;
  }

  .task-page-body.has-comment.has-next-run {
    padding-bottom: 204px;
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
  .task-page[data-state],
  .task-page-overlay[data-state] {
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
