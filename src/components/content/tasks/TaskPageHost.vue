<template>
  <TaskPage
    :open="pageTodoId !== null"
    :todo="todo"
    :missing="missing"
    :now="now"
    :chat="chat"
    :plan="plan"
    :resources="resources"
    :followed-by="followedBy"
    :error="error"
    @close="closeTaskPage"
    @save="void save($event)"
    @toggle-done="void toggleDone()"
    @start="todo && startTask(todo.id)"
    @open-chat="todo?.threadId && openThread(todo.threadId)"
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
    :chat-title="chatTitle"
    @close="closeStart"
    @started="onStarted"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isFollowedTodo, type TodoItem, type TodoPatch } from '../../../api/chatTasks'
import { readThreadSummaryOnce } from '../../../api/threadSummaryCache'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useThreadDone } from '../../../composables/useThreadDone'
import { useTodos } from '../../../composables/useTodos'
import type { UiThread } from '../../../types/codex'
import { chatResourceDetail, todoResources } from '../../../utils/inboxTasks'
import type { InboxTone } from '../../../utils/notificationActivity'
import { displayFolderPath } from '../../../utils/phoneChrome'
import { linkFallbackLabel } from '../../../utils/taskLinks'
import { appLinkFromClick } from '../chat/appLinks'
import { copyText } from '../chat/clipboard'
import StartTodoSheet from './StartTodoSheet.vue'
import TaskPage, { type TaskChatState, type TaskResourceView } from './TaskPage.vue'
import { useTaskChatPlan } from './useTaskChatPlan'

type FolderOption = { value: string; label: string }

/**
 * The task page and its Start sheet, for the whole app: a to-do row, a link in a reply, the
 * to-do tool's row in a chat or a `/#/?todo=<id>` link (a push, a Telegram message) opens the
 * page through useTaskPage. It finds the to-do, its chat's state and plan, and the names of the
 * chats it links to, and carries out what the page asks. It also follows in-app task and chat
 * links wherever they render.
 */
const props = defineProps<{
  threads: UiThread[]
  /** A started to-do's chat state, as its inbox row shows it. */
  chatStateFor: (todoId: string) => { label: string; tone: InboxTone; update: string } | null
  now: number
  folders: FolderOption[]
  defaultCwd: string
  homeDirectory: string
  startChat?: (text: string, cwd: string) => Promise<string>
}>()

const emit = defineEmits<{
  /** Open this chat, the inbox making way. */
  (event: 'openThread', threadId: string): void
  /** A to-do just started as this chat, which is now open. */
  (event: 'started', threadId: string): void
}>()

const route = useRoute()
const router = useRouter()
const { pageTodoId, startingTodoId, openTaskPage, closeTaskPage, startTask, closeStart } = useTaskPage()
const { todos, loaded, updateTodo, removeTodo, refresh } = useTodos()
const { doneAtByThreadId, setDone } = useThreadDone()
const error = ref('')
/** Chats a task links to that the loaded list does not have, read once. */
const fetchedThreads = ref<Record<string, UiThread>>({})

const todo = computed(() => todos.value.find((item) => item.id === pageTodoId.value) ?? null)
const missing = computed(() => pageTodoId.value !== null && loaded.value && !todo.value)
const startingTodo = computed(() => todos.value.find((item) => item.id === startingTodoId.value) ?? null)
const startedThreadId = computed(() => todo.value?.threadId ?? '')
const plan = useTaskChatPlan(startedThreadId)

function threadFor(threadId: string): UiThread | null {
  return props.threads.find((thread) => thread.id === threadId) ?? fetchedThreads.value[threadId] ?? null
}

function chatTitle(threadId: string): string {
  return threadFor(threadId)?.title.trim() || ''
}

const chat = computed<TaskChatState | null>(() => {
  const item = todo.value
  if (!item?.threadId) return null
  const state = props.chatStateFor(item.id) ?? { label: 'Started', tone: 'quiet' as const, update: '' }
  return { ...state, agent: item.threadId.startsWith('claude-') ? 'Claude' : 'Codex' }
})

/** A started task the chat that suggested it follows: that chat, by name. */
const followedBy = computed(() => {
  const item = todo.value
  if (!item?.threadId || !item.suggestedByThreadId || !isFollowedTodo(item)) return null
  return { threadId: item.suggestedByThreadId, title: chatTitle(item.suggestedByThreadId) || 'the chat that suggested it' }
})

/** Each resource with the name and second line it shows: a chat's title and "Claude Code, 11 Dec". */
const resources = computed<TaskResourceView[]>(() => {
  const item = todo.value
  if (!item) return []
  const nowDate = new Date(props.now)
  return todoResources(item).map((resource) => {
    const { link } = resource
    const key = `${link.kind}:${link.target}`
    if (link.kind === 'chat') {
      const thread = threadFor(link.target)
      return {
        key,
        link,
        title: resource.label ?? (thread?.title.trim() || 'A chat'),
        detail: resource.detail ?? chatResourceDetail(link.target, thread?.createdAtIso, nowDate),
      }
    }
    const title = resource.label ?? linkFallbackLabel(link)
    const shown = link.kind === 'file' ? displayFolderPath(link.target, props.homeDirectory) : link.target.replace(/^https?:\/\/(www\.)?/u, '')
    return { key, link, title, detail: resource.detail ?? (shown === title ? '' : shown) }
  })
})

// The chats a shown task links to, when the sidebar has not loaded them.
watch(() => todo.value ? todoResources(todo.value).flatMap((resource) => resource.link.kind === 'chat' ? [resource.link.target] : []) : [], async (threadIds) => {
  const missingIds = threadIds.filter((threadId) => !threadFor(threadId))
  if (missingIds.length === 0) return
  const summaries = await Promise.all(missingIds.map((threadId) => readThreadSummaryOnce(threadId)))
  const next = { ...fetchedThreads.value }
  for (const summary of summaries) if (summary) next[summary.id] = summary
  fetchedThreads.value = next
}, { immediate: true })

watch(pageTodoId, (id) => {
  error.value = ''
  if (id) void refresh()
})

// `/#/?todo=<id>` opens the page wherever the app is, then leaves the address as it was.
watch(() => route.query.todo, (value) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) return
  openTaskPage(id)
  const query = { ...route.query }
  delete query.todo
  void router.replace({ query })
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
  if (link.kind === 'todo') openTaskPage(link.todoId)
  else openThread(link.threadId)
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick))

function failed(cause: unknown, fallback: string): void {
  error.value = cause instanceof Error ? cause.message : fallback
}

async function save(patch: TodoPatch): Promise<void> {
  const id = todo.value?.id
  if (!id) return
  error.value = ''
  try {
    await updateTodo(id, patch)
  } catch (cause) {
    failed(cause, 'Could not save the task')
  }
}

/** Done also marks its chat done, and closes the page; bringing it back brings the chat back. */
async function toggleDone(): Promise<void> {
  const item = todo.value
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
  const item = todo.value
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

/** The chat is open; the to-do remembers it, and where it started. */
function onStarted(payload: { todo: TodoItem; threadId: string; cwd: string }): void {
  closeStart()
  closeTaskPage()
  emit('started', payload.threadId)
  void updateTodo(payload.todo.id, { threadId: payload.threadId, cwd: payload.cwd || null })
    .catch((cause: unknown) => failed(cause, 'The chat started, but the task could not be linked to it'))
}
</script>
