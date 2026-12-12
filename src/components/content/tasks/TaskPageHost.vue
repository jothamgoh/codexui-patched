<template>
  <TaskPage
    :open="pageTodoId !== null"
    :todo="page.todo.value"
    :missing="page.missing.value"
    :now="now"
    :chat="page.chat.value"
    :state="page.state.value"
    :plan="page.plan.value"
    :resources="page.resources.value"
    :followed-by="page.followedBy.value"
    :error="error"
    @close="closeTaskPage"
    @save="void save($event)"
    @toggle-done="void toggleDone()"
    @start="page.todo.value && startTask(page.todo.value.id)"
    @open-chat="openChat"
    @open-thread="openThread"
    @copy-path="void copyText($event)"
    @delete="void remove()"
  />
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
import { computed, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { TodoItem } from '../../../api/chatTasks'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useThreadDone } from '../../../composables/useThreadDone'
import { useTodos } from '../../../composables/useTodos'
import type { UiThread } from '../../../types/codex'
import { taskRoute } from '../../../utils/appRoutes'
import { appLinkFromClick } from '../chat/appLinks'
import { copyText } from '../chat/clipboard'
import StartTodoSheet from './StartTodoSheet.vue'
import type { TaskEdit } from './TaskBrief.vue'
import TaskPage from './TaskPage.vue'
import { useTaskView } from './useTaskView'

type FolderOption = { value: string; label: string }

/**
 * Tasks for the whole app. A to-do row, a link in a reply, the to-do tool's row in a chat or a
 * `/#/?todo=<id>` link (a push, a Telegram message) asks for a task with useTaskPage().openTask:
 * a started task opens as its conversation (the task route), any other as its page over the
 * current view. The host also runs the page's Start sheet, and follows in-app task and chat links
 * wherever they render.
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
}>()

const route = useRoute()
const router = useRouter()
const { pageTodoId, startingTodoId, taskRequest, openTaskPage, closeTaskPage, startTask, closeStart } = useTaskPage()
const { todos, loaded, updateTodo, removeTodo, refresh } = useTodos()
const { doneAtByThreadId, setDone } = useThreadDone()
const error = ref('')
/** A task asked for before the to-dos loaded, opened once they have. */
const waitingTodoId = ref('')

const page = useTaskView(pageTodoId, { threads: toRef(props, 'threads'), now: toRef(props, 'now'), homeDirectory: toRef(props, 'homeDirectory') })
const startingTodo = computed(() => todos.value.find((item) => item.id === startingTodoId.value) ?? null)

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

/** A started task's conversation, in place of its page. */
function openStarted(todoId: string): void {
  closeTaskPage()
  void router.push(taskRoute(todoId))
}

watch(taskRequest, (request) => { if (request) open(request.todoId) })
watch(loaded, (isLoaded) => { if (isLoaded && waitingTodoId.value) open(waitingTodoId.value) })

watch(pageTodoId, (id) => {
  error.value = ''
  if (id) void refresh()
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

async function save(edit: TaskEdit): Promise<void> {
  error.value = ''
  try {
    await updateTodo(edit.todoId, edit.patch)
  } catch (cause) {
    failed(cause, 'Could not save the task')
  }
}

/** Done also marks its chat done, and closes the page; bringing it back brings the chat back. */
async function toggleDone(): Promise<void> {
  const item = page.todo.value
  if (!item) return
  const completing = !item.completedAtIso
  error.value = ''
  try {
    await updateTodo(item.id, { completed: completing })
    if (completing) closeTaskPage()
    if (!item.threadId) return
    if (completing) await setDone(item.threadId, true)
    else if (doneAtByThreadId.value[item.threadId]) await setDone(item.threadId, false)
  } catch (cause) {
    failed(cause, completing ? 'Could not mark the task done' : 'Could not bring the task back')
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
    failed(cause, 'Could not delete the task')
  }
}

function openThread(threadId: string): void {
  closeTaskPage()
  emit('openThread', threadId)
}

function startChatForTodo(text: string, cwd: string): Promise<string> {
  if (!props.startChat) return Promise.reject(new Error('Chats cannot start from here.'))
  return props.startChat(text, cwd)
}

/** The task remembers its chat and where it started, then opens as that conversation. */
function onStarted(payload: { todo: TodoItem; threadId: string; cwd: string }): void {
  closeStart()
  closeTaskPage()
  const linking = updateTodo(payload.todo.id, { threadId: payload.threadId, cwd: payload.cwd || null })
    .catch((cause: unknown) => failed(cause, 'The chat started, but the task could not be linked to it'))
  void router.push(taskRoute(payload.todo.id))
  void linking
}
</script>
