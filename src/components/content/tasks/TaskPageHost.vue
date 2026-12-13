<template>
  <TaskPage
    ref="pageRef"
    :open="pageTodoId !== null"
    :todo="page.todo.value"
    :missing="page.missing.value"
    :now="now"
    :chat="page.chat.value"
    :state="page.state.value"
    :plan="page.plan.value"
    :resources="page.resources.value"
    :followed-by="page.followedBy.value"
    :by-chat="page.byChat.value"
    :repeat-line="page.repeatLine.value"
    :action="action"
    :next-run="nextRun"
    :running="running"
    :error="error"
    @close="closeTaskPage"
    @save="void save($event)"
    @toggle-done="void toggleDone()"
    @more="menuOpen = true"
    @start="page.todo.value && startTask(page.todo.value.id)"
    @run-now="void runNow()"
    @open-chat="openChat"
    @open-thread="openThread"
    @copy-path="void copyText($event)"
    @delete="void remove()"
  />
  <TaskMenu v-model:open="menuOpen" :todo="page.todo.value" :now="now" :error="error" @select="onMenu" @failed="(_todoId, message) => { error = message }" />
  <!-- A task's sheets, opened from its ⋯ or its page's lines on any task page: its due date, its repeat, the channel it moves to. -->
  <BottomSheet :open="sheetTodo !== null && taskSheet?.kind === 'due'" title="Due date" @update:open="!$event && closeTaskSheet()">
    <div v-if="sheetTodo" class="task-due-sheet">
      <p v-if="sheetDue" class="task-due-sheet-line" :class="{ 'is-overdue': sheetDue.overdue }">{{ sheetDue.text }}</p>
      <DueChips wrap :model-value="sheetTodo.dueAtIso" :now="now" label="Due date" @update:model-value="void saveDue($event)" />
    </div>
  </BottomSheet>
  <TaskRepeatSheet :open="taskSheet?.kind === 'repeat'" :todo="taskSheet?.kind === 'repeat' ? sheetTodo : null" :now="now" @update:open="!$event && closeTaskSheet()" />
  <BottomSheet :open="sheetTodo !== null && taskSheet?.kind === 'move'" title="Move to another channel" @update:open="!$event && closeTaskSheet()">
    <ChannelList variant="sheet" picking :channels="channels" :selected-id="sheetTodo ? taskHome(sheetTodo, channels) : ''" @select="void moveTask($event)" />
  </BottomSheet>
  <StartTodoSheet
    :todo="startingTodo"
    :folders="folders"
    :default-cwd="defaultCwd"
    :home-directory="homeDirectory"
    :start-chat="startChatForTodo"
    :chat-title="page.chatTitle"
    @close="closeStart"
    @started="onStarted"
  />
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import type { TodoItem } from '../../../api/chatTasks'
import { useChannels } from '../../../composables/useChannels'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useSchedules } from '../../../composables/useSchedules'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTodos } from '../../../composables/useTodos'
import { EVERYTHING_CHANNEL_ID } from '../../../types/channels'
import type { UiThread } from '../../../types/codex'
import { taskRoute } from '../../../utils/appRoutes'
import { taskHome } from '../../../utils/channelTree'
import { taskDueLine } from '../../../utils/inboxTasks'
import { plainErrorText } from '../../../utils/plainErrors'
import { nextRunLine, taskPageAction } from '../../../utils/schedulesView'
import { appLinkFromClick } from '../chat/appLinks'
import { showLatestMessage } from '../chat/latestMessage'
import { copyText } from '../chat/clipboard'
import ChannelList from '../channels/ChannelList.vue'
import DueChips from './DueChips.vue'
import StartTodoSheet from './StartTodoSheet.vue'
import type { TaskEdit } from './TaskBrief.vue'
import TaskMenu from './TaskMenu.vue'
import TaskPage from './TaskPage.vue'
import TaskRepeatSheet from './TaskRepeatSheet.vue'
import { useTaskView } from './useTaskView'

type FolderOption = { value: string; label: string }

/**
 * Tasks for the whole app. A to-do row, a link in a reply, the to-do tool's row in a chat or a
 * `/#/?todo=<id>` link (a push, a Telegram message) asks for a task with useTaskPage().openTask:
 * a started task opens as its conversation (the task route), any other as its page over the
 * current view. The host also runs the page's ⋯ and Start sheet, the sheets a task's ⋯ opens on
 * any task page (useTaskPage().openTaskSheet), and follows in-app task and chat links wherever
 * they render.
 */
const props = defineProps<{
  threads: UiThread[]
  now: number
  folders: FolderOption[]
  defaultCwd: string
  homeDirectory: string
  /** Starts a chat with this first message in this folder, as the new-chat screen does, and answers with its id. */
  startChat?: (text: string, cwd: string) => Promise<string>
}>()

const emit = defineEmits<{
  /** Open this chat where it lives: a channel's chat in its Chat tab, any other full screen. */
  (event: 'openThread', threadId: string): void
  /** A change from a task sheet failed while no task page shows that task: its conversation says why. */
  (event: 'failed', todoId: string, message: string): void
}>()

const route = useRoute()
const router = useRouter()
const { pageTodoId, startingTodoId, taskSheet, taskRequest, openTaskPage, closeTaskPage, startTask, closeStart, closeTaskSheet } = useTaskPage()
const { todos, loaded, updateTodo, removeTodo, refresh } = useTodos()
const { channels } = useChannels()
const error = ref('')
/** The page's ⋯. */
const menuOpen = ref(false)
const pageRef = ref<InstanceType<typeof TaskPage> | null>(null)
/** The task a task sheet is open for. */
const sheetTodo = computed(() => todos.value.find((item) => item.id === taskSheet.value?.todoId) ?? null)
/** Its due date as its page says it, atop the due date sheet. */
const sheetDue = computed(() => sheetTodo.value ? taskDueLine(sheetTodo.value, new Date(props.now)) : null)
/** A task asked for before the to-dos loaded, opened once they have. */
const waitingTodoId = ref('')

const page = useTaskView(pageTodoId, { threads: toRef(props, 'threads'), now: toRef(props, 'now'), homeDirectory: toRef(props, 'homeDirectory') })
const startingTodo = computed(() => todos.value.find((item) => item.id === startingTodoId.value) ?? null)

/**
 * A task that repeats runs now from its page as its repeat does, with the repeat's own prompt,
 * effort and chat, and says when it runs next; while a run is live, the page opens its chat.
 */
const schedules = useSchedules()
const pageSchedule = computed(() => page.todo.value ? schedules.taskSchedule(page.todo.value.id) : null)
const action = computed(() => page.todo.value ? taskPageAction(page.todo.value, pageSchedule.value, schedules.snapshot.value?.runs ?? []) : 'start')
const nextRun = computed(() => {
  const schedule = pageSchedule.value
  const snapshot = schedules.snapshot.value
  return schedule && snapshot ? nextRunLine(schedule, snapshot.nextRuns[schedule.id] ?? null, props.now, snapshot.timeZone) : ''
})
/** Run now asked for a run that has not started yet. */
const running = ref(false)
/** The run Run now started here: once its chat is known, the page opens it, as Start does. */
const pageRun = ref<{ todoId: string; runId: string } | null>(null)

/** Opens a task where it lives; one the list has not loaded yet waits for it. */
function open(todoId: string): void {
  const todo = todos.value.find((item) => item.id === todoId)
  if (!todo && !loaded.value) {
    waitingTodoId.value = todoId
    return
  }
  waitingTodoId.value = ''
  // A task a chat works on here is that chat's work among other things: it opens as its page.
  if (todo?.threadId && !todo.runHere) openStarted(todo.id)
  else openTaskPage(todoId)
}

/** The page's Open chat: a started task's conversation, or the chat that works on it here. */
function openChat(): void {
  const item = page.todo.value
  if (!item?.threadId) return
  if (item.runHere) openThread(item.threadId)
  else openStarted(item.id)
}

/** A started task's conversation, in place of its page; already there, its newest message. */
function openStarted(todoId: string): void {
  closeTaskPage()
  if (route.name === 'task' && route.params.todoId === todoId) {
    showLatestMessage(todos.value.find((item) => item.id === todoId)?.threadId ?? '')
    return
  }
  void whenScreenDrawn().then((drawn) => { if (drawn) void router.push(taskRoute(todoId)) })
}

/**
 * A phone shows a started task over a still copy of the screen it opens from (App.vue), so the task
 * waits for that screen to have drawn: Tasks, its list, when a link opened the app on it (a cold
 * start, see coldTaskLanding), at most a few seconds. False once the app has moved on meanwhile.
 */
const inboxCards = useInboxCards()
async function whenScreenDrawn(): Promise<boolean> {
  if (route.name !== 'tasks' || inboxCards.loaded.value) return true
  const from = route.fullPath
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, 2500)
    const stop = watch(inboxCards.loaded, (isLoaded) => { if (isLoaded) done() })
    function done(): void {
      clearTimeout(timer)
      stop()
      resolve()
    }
  })
  await nextTick()
  return route.fullPath === from
}

watch(taskRequest, (request) => { if (request) open(request.todoId) })
watch(loaded, (isLoaded) => { if (isLoaded && waitingTodoId.value) open(waitingTodoId.value) })

watch(pageTodoId, (id) => {
  error.value = ''
  menuOpen.value = false
  if (pageRun.value?.todoId !== id) pageRun.value = null
  if (id) void refresh()
})

/** Runs the page's repeating task now; its chat opens once it has started. */
async function runNow(): Promise<void> {
  const item = page.todo.value
  if (!item || running.value) return
  error.value = ''
  running.value = true
  try {
    const run = await schedules.runTaskNow(item.id)
    if (pageTodoId.value === item.id) pageRun.value = { todoId: item.id, runId: run.id }
  } catch (cause) {
    failed(cause, 'Couldn’t start the run')
  } finally {
    running.value = false
  }
}

// The run's chat opens once it is the task's chat; a run that couldn't start says why.
watch(() => {
  const asked = pageRun.value
  const run = asked ? schedules.snapshot.value?.runs.find((entry) => entry.id === asked.runId) ?? null : null
  return { asked, run, threadId: page.todo.value?.threadId ?? null }
}, ({ asked, run, threadId }) => {
  if (!asked || !run || pageTodoId.value !== asked.todoId) return
  if (run.status === 'waiting' || run.status === 'started') {
    if (run.threadId && run.threadId === threadId) {
      pageRun.value = null
      openChat()
    }
    return
  }
  pageRun.value = null
  if (run.status !== 'finished') error.value = `The run didn’t start: ${plainErrorText(run.reason) || 'it stopped with an error.'}`
})

// `/#/?todo=<id>` opens the task wherever the app is, then leaves the address as it was.
watch(() => route.query.todo, (value) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) return
  const query = { ...route.query }
  delete query.todo
  void router.replace({ query }).then(() => open(id))
}, { immediate: true })

/**
 * A task or chat link anywhere markdown renders (replies, work logs, inbox cards) opens here, in
 * place. One inside a sheet leaves the sheet, as following a link does, so the page is not hidden
 * under it: Esc closes the topmost dialog, which is that sheet.
 */
function onDocumentClick(event: MouseEvent): void {
  const link = appLinkFromClick(event)
  if (!link) return
  event.preventDefault()
  const sheet = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
  if (sheet && !sheet.classList.contains('task-page')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  if (link.kind === 'todo') open(link.todoId)
  else openThread(link.threadId)
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick))

function failed(cause: unknown, fallback: string): void {
  error.value = cause instanceof Error ? cause.message : fallback
}

/** The page's own rows in its ⋯: the note, which becomes a field on the page. */
function onMenu(id: string): void {
  if (id === 'note') pageRef.value?.editNote()
}

/** Why a task sheet's change failed: on the task's page when it shows, else on its conversation. */
function sheetFailed(todoId: string, cause: unknown, fallback: string): void {
  const message = cause instanceof Error ? cause.message : fallback
  if (pageTodoId.value === todoId) error.value = message
  else emit('failed', todoId, message)
}

/** The due date picked in its sheet, or none: saved, and the sheet closes. */
async function saveDue(dueAtIso: string | null): Promise<void> {
  const item = sheetTodo.value
  closeTaskSheet()
  if (!item || (item.dueAtIso ?? null) === dueAtIso) return
  try {
    await updateTodo(item.id, { dueAtIso })
  } catch (cause) {
    sheetFailed(item.id, cause, 'Couldn’t save the due date')
  }
}

/** Moves the task to the channel picked; its page stays open, and its row moves to that channel's Tasks. */
async function moveTask(channelId: string): Promise<void> {
  const item = sheetTodo.value
  closeTaskSheet()
  if (!item || taskHome(item, channels.value) === channelId) return
  try {
    await updateTodo(item.id, { channelId: channelId === EVERYTHING_CHANNEL_ID ? null : channelId })
  } catch (cause) {
    sheetFailed(item.id, cause, 'Couldn’t move the task')
  }
}

async function save(edit: TaskEdit): Promise<void> {
  error.value = ''
  try {
    await updateTodo(edit.todoId, edit.patch)
  } catch (cause) {
    failed(cause, 'Couldn’t save the task')
  }
}

/** Done closes the page. */
async function toggleDone(): Promise<void> {
  const item = page.todo.value
  if (!item) return
  const completing = !item.completedAtIso
  error.value = ''
  try {
    await updateTodo(item.id, { completed: completing })
    if (completing) closeTaskPage()
  } catch (cause) {
    failed(cause, completing ? 'Couldn’t mark the task done' : 'Couldn’t bring the task back')
  }
}

async function remove(): Promise<void> {
  const item = page.todo.value
  if (!item) return
  error.value = ''
  try {
    await removeTodo(item.id)
    closeTaskPage()
  } catch (cause) {
    failed(cause, 'Couldn’t delete the task')
  }
}

function openThread(threadId: string): void {
  closeTaskPage()
  emit('openThread', threadId)
}

function startChatForTodo(text: string, cwd: string): Promise<string> {
  if (!props.startChat) return Promise.reject(new Error('Chats can’t start from here.'))
  return props.startChat(text, cwd)
}

/** The task remembers its chat and where it started, then opens as that conversation. */
function onStarted(payload: { todo: TodoItem; threadId: string; cwd: string }): void {
  closeStart()
  closeTaskPage()
  const linking = updateTodo(payload.todo.id, { threadId: payload.threadId, cwd: payload.cwd || null })
    .catch((cause: unknown) => failed(cause, 'The chat started, but the task couldn’t be linked to it'))
  void router.push(taskRoute(payload.todo.id))
  void linking
}
</script>

<style scoped>
.task-due-sheet {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 8px;
}

.task-due-sheet-line {
  margin: 0;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
  text-align: center;
}

.task-due-sheet-line.is-overdue {
  color: var(--status-attention);
}
</style>
