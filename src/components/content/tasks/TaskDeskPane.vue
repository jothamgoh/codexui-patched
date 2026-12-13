<template>
  <section class="task-desk" aria-label="Task" tabindex="-1" @keydown="onKeydown">
    <div class="task-desk-scroll">
      <div class="task-desk-body">
        <p v-if="error" class="task-desk-error" role="alert">{{ error }}</p>
        <TaskDetails
          v-if="todo"
          ref="detailsRef"
          :todo="todo"
          :now="now"
          :threads="threads"
          :home-directory="homeDirectory"
          @save="emit('save', $event)"
          @open-thread="emit('openThread', $event)"
          @copy-path="emit('copyPath', $event)"
        />
        <div v-else-if="missing" class="task-desk-missing">
          <p class="task-desk-missing-title">This task is gone</p>
          <p class="task-desk-missing-text">It was deleted, or the link is from another CodexUI.</p>
        </div>
      </div>
    </div>
    <footer v-if="todo" class="task-desk-bar" :class="{ 'has-comment': commentable }">
      <!-- Before it starts, Jo's comments, which go in its brief; worked on in another chat, a reply to that chat. -->
      <TaskCommentField v-if="commentable" ref="commentRef" class="task-desk-comment" :todo-id="todo.id" :reply="Boolean(todo.runHere)" />
      <p v-if="nextRun" class="task-desk-next" data-task-next-run>
        <Repeat aria-hidden="true" />
        <span>{{ nextRun }}</span>
      </p>
      <!-- A chat's idea: Start, or keep it as Jo's own to-do without starting a chat. -->
      <button v-if="idea" type="button" class="task-desk-primary is-secondary" title="Add to my list: yours to do, with no chat started" data-task-add-to-list @click="addToList">
        <SquareCheck aria-hidden="true" />
        Add to my list
      </button>
      <!-- Every item of Jo's checklist ticked: the wide button closes his to-do. -->
      <button v-if="checklistDone" type="button" class="task-desk-primary" :title="`Mark done (${enterLabel})`" data-task-close-checklist @click="emit('toggleDone')">Mark done</button>
      <button v-else-if="action === 'openChat'" type="button" class="task-desk-primary" :title="`Open chat (${enterLabel})`" @click="openChat">Open chat</button>
      <button v-else-if="action === 'runNow' || action === 'runStarting'" type="button" class="task-desk-primary" :disabled="runBusy" :title="`Run it now, as its repeat does (${enterLabel})`" data-task-run-now @click="void runNowWithComment()">
        <Play v-if="!runBusy" aria-hidden="true" />
        {{ runBusy ? 'Starting…' : 'Run now' }}
      </button>
      <button v-else-if="action === 'startNow'" type="button" class="task-desk-primary is-secondary" :title="`Start now, before the chat that queued it does (${enterLabel})`" @click="void start()">Start now</button>
      <button v-else type="button" class="task-desk-primary" :title="`Start task (${enterLabel})`" @click="void start()">Start task</button>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue'
import { Play, Repeat, SquareCheck } from '@lucide/vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useTaskPage } from '../../../composables/useTaskPage'
import type { UiThread } from '../../../types/codex'
import { checklistReady, ideaToKeep } from '../../../utils/taskPane'
import { SHORTCUT_PLATFORM, shortcutLabel } from '../../../utils/shortcutKeys'
import type { TaskEdit } from './TaskBrief.vue'
import TaskCommentField from './TaskCommentField.vue'
import TaskDetails from './TaskDetails.vue'
import { useTaskPrimaryAction } from './useTaskPrimaryAction'

/**
 * A task that hasn't started, or one a chat works on among its other work, on the desktop's Tasks
 * page: its brief (TaskDetails, as a started task's conversation heads with it) beside the list,
 * and the task page's wide button under it, as Duet opens a task on the right. Its header (App.vue)
 * has the title, its state, ⋯ and ✓. A started task shows its conversation there instead.
 */
const props = defineProps<{
  todo: TodoItem | null
  /** The route names a task the list doesn't have. */
  missing: boolean
  now: number
  threads: UiThread[]
  homeDirectory: string
}>()

const emit = defineEmits<{
  (event: 'save', edit: TaskEdit): void
  (event: 'openThread', threadId: string): void
  (event: 'copyPath', path: string): void
  /** Mark done, once every item of Jo's checklist is ticked: the header's ✓ does the same. */
  (event: 'toggleDone'): void
}>()

const { startTask, openTask } = useTaskPage()
const error = ref('')
const detailsRef = ref<InstanceType<typeof TaskDetails> | null>(null)
const commentRef = ref<InstanceType<typeof TaskCommentField> | null>(null)
const enterLabel = shortcutLabel('Enter', SHORTCUT_PLATFORM)

const { action, nextRun, running, runNow } = useTaskPrimaryAction(toRef(props, 'todo'), {
  now: toRef(props, 'now'),
  error,
  openRunChat: () => openChat(),
})
const runBusy = computed(() => running.value || action.value === 'runStarting')
/** Where Jo's comments go before it starts, as on the phone's task page (TaskPage.vue). */
const commentable = computed(() => {
  const todo = props.todo
  return Boolean(todo && (!todo.threadId || todo.runHere) && (!todo.completedAtIso || nextRun.value))
})

/** The comment in the field, saved first, so it goes in the brief; false when it couldn't be. */
async function flushComment(): Promise<boolean> {
  return (await commentRef.value?.flush()) ?? true
}

/** Run now, with the comment in the field saved first. */
async function runNowWithComment(): Promise<void> {
  if (await flushComment()) await runNow()
}
/** A chat's idea nobody started, which Add to my list makes Jo's own to-do. */
const idea = computed(() => Boolean(props.todo && ideaToKeep(props.todo)))
/** Jo's open checklist with every item ticked, for him to close. */
const checklistDone = computed(() => Boolean(props.todo && checklistReady(props.todo)))

function addToList(): void {
  if (props.todo) emit('save', { todoId: props.todo.id, patch: { userDoes: true } })
}

watch(() => props.todo?.id, () => { error.value = '' })

/** The Start sheet, over the page, as the phone's task page opens it; the comment in the field is saved first. */
async function start(): Promise<void> {
  const todo = props.todo
  if (todo && await flushComment()) startTask(todo.id)
}

/** A task a chat works on here opens that chat; a started task, its own conversation. */
function openChat(): void {
  const todo = props.todo
  if (!todo?.threadId) return
  if (todo.runHere) emit('openThread', todo.threadId)
  else openTask(todo.id)
}

/** ⌘↩ (Ctrl+Enter off a Mac) does what the wide button does. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !props.todo) return
  event.preventDefault()
  if (checklistDone.value) emit('toggleDone')
  else if (action.value === 'openChat') openChat()
  else if (action.value === 'runNow' || action.value === 'runStarting') void runNowWithComment()
  else void start()
}

/** The ⋯'s note row: the note becomes a field with its mic. */
function editNote(): void {
  detailsRef.value?.editNote()
}

defineExpose({ editNote })
</script>

<style scoped>
.task-desk {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  outline: none;
}

.task-desk-scroll {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.task-desk-body {
  width: 100%;
  max-width: calc(var(--chat-column-width, 760px) + 2.5rem);
  margin: 0 auto;
  padding: 4px 1.25rem 24px;
}

.task-desk-error {
  margin: 0 0 10px;
  padding: 10px 14px;
  border-radius: var(--radius-card);
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
  color: var(--status-danger);
  font-size: 14px;
}

.task-desk-missing {
  padding: 14vh 0 0;
  text-align: center;
}

.task-desk-missing-title {
  margin: 0;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 24px;
}

.task-desk-missing-text {
  margin: 8px 0 0;
  color: var(--text-tertiary);
  font-size: 14px;
}

/* The wide button at the foot, in the composer's column, as the phone's task page pins it. */
.task-desk-bar {
  display: flex;
  width: 100%;
  max-width: calc(var(--chat-column-width, 760px) + 2.5rem);
  flex: none;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  margin: 0 auto;
  padding: 10px 1.25rem 18px;
}

.task-desk-next {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: 0;
  color: var(--text-tertiary);
  font-size: 13px;
}

.task-desk-next svg {
  width: 14px;
  height: 14px;
}

.task-desk-primary {
  display: inline-flex;
  min-height: 46px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-size: 15px;
  font-weight: 600;
}

.task-desk-primary svg {
  width: 16px;
  height: 16px;
}

.task-desk-primary.is-secondary {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
}

.task-desk-primary.is-secondary:hover:not(:disabled) {
  background: var(--surface-hover);
  opacity: 1;
}

.task-desk-primary:disabled {
  opacity: 0.6;
}

.task-desk-primary:hover:not(:disabled) {
  opacity: 0.9;
}

.task-desk-primary:focus-visible {
  outline: 2px solid var(--focus-ring, var(--accent));
  outline-offset: 2px;
}
</style>
