<template>
  <section class="tasks-screen" aria-label="Tasks">
    <div class="tasks-toolbar">
      <form v-if="searching" class="tasks-search" role="search" @submit.prevent>
        <label class="tasks-search-field">
          <Search aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            enterkeyhint="search"
            autocomplete="off"
            placeholder="Search tasks"
            aria-label="Search tasks"
            @keydown.esc.stop.prevent="endSearch"
          >
        </label>
        <button class="tasks-search-cancel" type="button" @click="endSearch">Cancel</button>
      </form>
      <template v-else>
        <!-- Duet's "All channels ▾": the list's title is its channel filter. -->
        <button class="tasks-scope" type="button" aria-haspopup="dialog" :aria-label="`Tasks in ${scopeName}. Change channel`" data-tasks-scope @click="channelsOpen = true">
          <ChannelIcon v-if="!allChannels" class="tasks-scope-icon" :icon="channel.icon" :color="channel.color" size="medium" />
          <span class="tasks-scope-name">{{ scopeName }}</span>
          <ChevronDown class="tasks-scope-chevron" aria-hidden="true" />
        </button>
        <button class="tasks-tool" type="button" aria-label="Search tasks" title="Search" @click="startSearch">
          <Search />
        </button>
        <button
          class="tasks-tool"
          :class="{ 'is-active': filter === 'all' }"
          type="button"
          :aria-label="`Show: ${filter === 'all' ? 'All' : 'Today'}. Change`"
          :title="filter === 'all' ? 'Showing all' : 'Showing today'"
          data-tasks-filter
          @click="filterOpen = true"
        >
          <ListFilter />
        </button>
      </template>
    </div>
    <OptionSheet v-model:open="filterOpen" title="Show" :model-value="filter" :options="FILTER_OPTIONS" @update:model-value="filter = $event as TasksFilter" />
    <BottomSheet v-model:open="channelsOpen" title="Channels">
      <div class="tasks-channels" role="listbox" aria-label="Channels">
        <button
          v-for="option in channelOptions"
          :key="option.id"
          type="button"
          role="option"
          class="tasks-channel"
          :aria-selected="option.id === channel.id"
          @click="chooseChannel(option.id)"
        >
          <ChannelIcon :icon="option.icon" :color="option.color" size="medium" tile />
          <span class="tasks-channel-text">
            <span class="tasks-channel-name">{{ option.label }}</span>
            <span class="tasks-channel-note">{{ option.note }}</span>
          </span>
          <Check v-if="option.id === channel.id" class="tasks-channel-check" aria-hidden="true" />
        </button>
      </div>
    </BottomSheet>

    <div ref="listRef" class="tasks-list" :class="{ 'is-searching': searching }">
      <p v-if="error" class="tasks-status is-error" role="alert">
        <span>{{ error }}</span>
        <button type="button" class="tasks-status-dismiss" aria-label="Dismiss" @click="clearError">
          <X aria-hidden="true" />
        </button>
      </p>

      <template v-if="listSections.length > 0">
        <section v-for="section in listSections" :key="section.key" class="tasks-group" :aria-label="section.label" :data-task-group="section.group">
          <h2 v-if="section.header" class="tasks-group-title">
            <button class="tasks-group-toggle" type="button" :aria-expanded="section.header.open" @click="section.header.toggle">
              <span class="tasks-group-name">{{ section.header.title }}</span><span class="tasks-group-count">· {{ section.header.count }}</span>
              <ChevronDown v-if="section.header.open" aria-hidden="true" />
              <ChevronRight v-else aria-hidden="true" />
            </button>
          </h2>
          <template v-for="entry in section.entries" :key="entry.key">
            <h3 v-if="entry.kind === 'day'" class="tasks-day">{{ entry.label }}</h3>
            <TodoRow
              v-else-if="entry.row.todo"
              :row="entry.row"
              :todo="entry.row.todo"
              :time="relativeTime(entry.row.at)"
              :arriving="arrivedIds.includes(entry.row.todo.item.id)"
              :saving="isSaving(entry.row.todo.item.id)"
              :starting="isStarting(entry.row.todo.item.id)"
              :channel="channelOf(entry.row)"
              :made="section.group === 'tasks' ? latestMade.get(entry.row.todo.item.id) ?? null : null"
              @open="openTodo(entry.row)"
              @details="openTodo(entry.row)"
              @toggle="void toggleTodo(entry.row)"
              @start="void startNow(entry.row)"
              @delete="void deleteTodo(entry.row)"
              @open-made="openMade(entry.row)"
            />
            <InboxRow
              v-else-if="entry.row.card"
              :state="entry.row.state"
              :state-label="entry.row.stateLabel"
              :title="entry.row.title"
              :update="entry.row.update"
              :context="entry.row.context"
              :time="relativeTime(entry.row.at)"
              :unread="entry.row.unread"
              :channel="channelOf(entry.row)"
              @open="openCard(entry.row.card.item.id)"
            >
              <InboxCardOptions
                v-if="entry.row.card.item.status === 'open' && entry.row.card.options.length > 0"
                :title="entry.row.title"
                :options="entry.row.card.options"
                @choose="chooseOption(entry.row, $event)"
              />
              <InboxCardThumb
                v-else-if="entry.row.card.thumbnail"
                :src="entry.row.card.thumbnail.src"
                :label="entry.row.card.thumbnail.label"
                :title="entry.row.title"
                @open="openCard(entry.row.card.item.id)"
              />
            </InboxRow>
          </template>
        </section>
        <button v-if="filter === 'today' && !searching && view.hiddenToday > 0" class="tasks-more" type="button" @click="filter = 'all'">
          {{ view.hiddenToday }} more in All
        </button>
      </template>

      <div v-else-if="searching && query.trim()" class="tasks-empty">
        <p class="tasks-empty-title">No matches</p>
        <p class="tasks-empty-text">No task mentions “{{ query.trim() }}”.</p>
      </div>

      <div v-else-if="!loaded" class="tasks-empty" role="status">
        <LoaderCircle class="tasks-empty-spinner" aria-hidden="true" />
        <p class="tasks-empty-text">Loading tasks…</p>
      </div>

      <div v-else class="tasks-empty">
        <p class="tasks-empty-title">{{ emptyTitle }}</p>
        <p class="tasks-empty-text">{{ emptyText }}</p>
        <button v-if="filter === 'today' && view.hiddenToday > 0" class="tasks-more is-centred" type="button" @click="filter = 'all'">
          {{ view.hiddenToday }} more in All
        </button>
      </div>
    </div>

    <div class="tasks-bottom">
      <InboxUndoToast class="tasks-bottom-undo" :offer="undoOffer" @undo="undo" @expire="inboxCards.sendWaitingAnswer()" />
      <div v-if="!searching" class="tasks-bottom-add">
        <AddTodoField placement="bottom" :now="now" :channel-id="addChannelId" @added="onAdded" @start="startTask($event.id)" />
      </div>
    </div>
    <FilePreviewSheet :file="preview" @close="preview = null" @open-chat="onPreviewChat" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Check, ChevronDown, ChevronRight, ListFilter, LoaderCircle, Search, X } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useChannels } from '../../../composables/useChannels'
import { useChatActivityFeed } from '../../../composables/useChatActivityFeed'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useSchedules } from '../../../composables/useSchedules'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTaskStates } from '../../../composables/useTaskStates'
import { useThreadDone } from '../../../composables/useThreadDone'
import { useThreadOutcomes } from '../../../composables/useThreadOutcomes'
import { useTodos } from '../../../composables/useTodos'
import type { TodoItem } from '../../../api/chatTasks'
import type { MadeAskResult } from '../../../types/made'
import { EVERYTHING_CHANNEL_ID } from '../../../types/channels'
import { todoDue } from '../../../utils/inboxTasks'
import { chatStatusReader } from '../../../utils/notificationActivity'
import { formatCompactRelativeTime } from '../../../utils/relativeTime'
import {
  buildTasks,
  cardInScope,
  resolvedByDay,
  searchTasks,
  todoChannelId,
  type TaskRow,
  type TasksFilter,
} from '../../../utils/tasksView'
import ChannelIcon from '../channels/ChannelIcon.vue'
import FilePreviewSheet, { type FilePreview } from '../chat/FilePreviewSheet.vue'
import OptionSheet, { type SheetOption } from '../chrome/OptionSheet.vue'
import { latestMadeByTask } from '../chat/madeFiles'
import { useMadeList } from '../chat/useMadeList'
import InboxCardOptions from '../inbox/InboxCardOptions.vue'
import InboxCardThumb from '../inbox/InboxCardThumb.vue'
import InboxRow from '../inbox/InboxRow.vue'
import InboxUndoToast from '../inbox/InboxUndoToast.vue'
import AddTodoField from './AddTodoField.vue'
import TodoRow from './TodoRow.vue'

/**
 * Duet's Tasks screen for the channel Jo is in: its title is the channel filter ("All channels ▾"
 * for Everything's, which holds every channel's tasks), then search and a filter icon that holds
 * Today and All. Then the rows buildTasks orders in one list (on Everything's screen every channel's, each from another channel tagged with it),
 * tasks that repeat waiting between runs with when they run next, Resolved folded at the end, and
 * "Add a task…" at the foot. Each row says its own state, and a task's newest page, document or
 * picture shows as a small card under it, which opens its preview. Rows open the task (its
 * conversation once started, its page before) or a card's sheet; an idea's Start starts it at
 * once; a decision can be answered from its row, with a few seconds to undo. `/#/tasks?card=<id>`,
 * a card's push, opens that card's sheet here, and `?channel=<id>` that channel's tasks.
 */
const props = defineProps<{
  /** The time now, in ms. */
  now: number
  /** A chat's title by id, for the chat a card came from. */
  chatTitle: (threadId: string) => string
}>()

/**
 * Today and All, behind the filter icon as in Duet's newest Tasks: Today, the default, keeps what
 * matters today and says how many more All holds at the end of the list.
 */
const FILTER_OPTIONS: SheetOption[] = [
  { value: 'today', label: 'Today', description: 'What needs you, what’s at work, and what moved today' },
  { value: 'all', label: 'All', description: 'Every open task, and Resolved by day' },
]

const route = useRoute()
const router = useRouter()
const { todos, loaded: todosLoaded, arrivedIds, isSaving, isStarting, startTask: startTodoNow, updateTodo, removeTodo, refresh: refreshTodos } = useTodos()
const inboxCards = useInboxCards()
const { doneAtByThreadId, setDone } = useThreadDone()
const { openTask, openTaskPage, startTask } = useTaskPage()
const taskStates = useTaskStates()
const channels = useChannels()
const schedules = useSchedules()
const { outcomes: lookedUpOutcomes, want: wantOutcomes } = useThreadOutcomes()

const filter = ref<TasksFilter>('today')
const filterOpen = ref(false)
const channelsOpen = ref(false)
/** The search text while the search field shows, else null. */
const search = ref<string | null>(null)
const resolvedOpen = ref(false)
const error = ref('')
const listRef = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)

const searching = computed(() => search.value !== null)
const query = computed({
  get: () => search.value ?? '',
  set: (value: string) => { search.value = value },
})
const loaded = computed(() => todosLoaded.value && inboxCards.loaded.value)
const channel = computed(() => channels.current.value)
const scope = computed(() => ({ channelId: channel.value.id, channelThreadId: channel.value.threadId }))
/** Everything's Tasks hold every channel's: Duet's "All channels". */
const allChannels = computed(() => channel.value.id === EVERYTHING_CHANNEL_ID)
const scopeName = computed(() => allChannels.value ? 'All channels' : channel.value.name)
/** The title's choices: every channel's tasks, then each channel's own. */
const channelOptions = computed(() => channels.channels.value.map((option) => (option.id === EVERYTHING_CHANNEL_ID
  ? { id: option.id, label: 'All channels', note: 'Every channel’s tasks', icon: option.icon, color: option.color }
  : { id: option.id, label: option.name, note: option.purpose.replace(/\s+/gu, ' ').trim() || 'This channel’s tasks', icon: option.icon, color: option.color })))

function chooseChannel(id: string): void {
  channelsOpen.value = false
  channels.setCurrent(id)
}

/** A task added here belongs to this channel; in Everything it belongs to Everything alone. */
const addChannelId = computed(() => channel.value.id === EVERYTHING_CHANNEL_ID ? null : channel.value.id)

const chatStatus = computed(() => {
  const base = taskStates?.chatActivity.value
  if (!base) return () => ({ state: 'started' as const, update: '', unread: false, at: '' })
  return chatStatusReader({ ...base, lookedUpOutcomes: lookedUpOutcomes.value })
})

const view = computed(() => buildTasks({
  todos: todos.value,
  cards: inboxCards.items.value,
  openedCardIds: inboxCards.openedIds.value,
  answeringCardIds: inboxCards.answeringIds.value,
  chatStatus: chatStatus.value,
  chatTitle: props.chatTitle,
  channels: channels.channels.value,
  repeats: schedules.repeatTimings.value,
  timeZone: schedules.snapshot.value?.timeZone,
  scope: scope.value,
  // The search looks through everything.
  filter: searching.value ? 'all' : filter.value,
  now: props.now,
}))
const shown = computed(() => searching.value ? searchTasks(view.value, query.value) : view.value)
const matching = computed(() => searching.value && query.value.trim() !== '')
const resolvedShown = computed(() => resolvedOpen.value || matching.value)

type ListEntry = { kind: 'day'; key: string; label: string } | { kind: 'row'; key: string; row: TaskRow }
type ListHeader = { title: string; count: number; open: boolean; toggle: () => void }
type ListSection = { key: string; label: string; group: 'tasks' | 'resolved'; header: ListHeader | null; entries: ListEntry[] }

const rowEntries = (rows: TaskRow[]): ListEntry[] => rows.map((row) => ({ kind: 'row', key: row.key, row }))

/**
 * What the list shows, top to bottom: the open rows in one list, as Duet's, then Resolved, folded
 * until opened, and in All by the day each was resolved. A search opens the fold.
 */
const listSections = computed<ListSection[]>(() => {
  const sections: ListSection[] = shown.value.sections.map((section) => ({ key: `tasks:${section.channelId}`, label: 'Tasks', group: 'tasks', header: null, entries: rowEntries(section.rows) }))
  const resolved = shown.value.resolved
  if (resolved.length > 0) {
    const byDay = filter.value === 'all' && !searching.value ? resolvedByDay(resolved, props.now) : [{ label: '', rows: resolved }]
    const entries = byDay.flatMap((day): ListEntry[] => [...(byDay.length > 1 ? [{ kind: 'day' as const, key: `day:${day.label}`, label: day.label }] : []), ...rowEntries(day.rows)])
    sections.push({
      key: 'resolved',
      label: 'Resolved',
      group: 'resolved',
      header: { title: 'Resolved', count: resolved.length, open: resolvedShown.value, toggle: () => { resolvedOpen.value = !resolvedOpen.value } },
      entries: resolvedShown.value ? entries : [],
    })
  }
  return sections
})
const shownRows = computed(() => [...shown.value.sections.flatMap((section) => section.rows), ...shown.value.resolved])

/** A row's channel tag on Everything's list: the channel of a task or card from another channel. */
function channelOf(row: TaskRow) {
  return row.channelId ? channels.channelById(row.channelId) : null
}

/**
 * What the screen's tasks made, from its channel's Made list (Everything's: every task's), loaded
 * again as tasks change and their chats finish replies: each task's newest page, document or
 * picture shows as a card under its row.
 */
const madeScope = computed(() => ({ channelId: channel.value.id }))
const { items: madeItems } = useMadeList(madeScope, () => [
  todos.value.map((todo) => `${todo.id}:${todo.updatedAtIso}:${todo.threadId ?? ''}`).join('|'),
  shownRows.value.map((row) => `${row.key}:${row.state}`).join('|'),
].join('#'))
const latestMade = computed(() => latestMadeByTask(madeItems.value))
const preview = ref<FilePreview | null>(null)

function openMade(row: TaskRow): void {
  const todo = row.todo?.item
  const item = todo ? latestMade.value.get(todo.id) : undefined
  if (todo && item) preview.value = { scope: { todoId: todo.id }, item }
}

/** "Ask for a change" went to the task's chat: open the task, where its answer comes. */
function onPreviewChat(result: MadeAskResult): void {
  preview.value = null
  if (result.todoId) openTask(result.todoId)
}

// Started tasks whose chat has no known reply get it looked up, as the bell does for chats.
watch(() => shownRows.value.flatMap((row) => row.lookupThreadId ? [{ threadId: row.lookupThreadId, activityAt: row.at }] : []), wantOutcomes, { immediate: true })

/**
 * A started task's line is its chat's newest reply, from the push history, which the bell reads
 * again only while it is open. Tasks reads it as it shows, as the app comes back to the front,
 * and when a task's chat starts or finishes a reply.
 */
const feed = useChatActivityFeed()
let repliesTimer: ReturnType<typeof setTimeout> | null = null
function refreshReplies(): void {
  if (repliesTimer) clearTimeout(repliesTimer)
  repliesTimer = setTimeout(() => {
    repliesTimer = null
    void feed.refreshHistory()
  }, 350)
}
function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') refreshReplies()
}
watch(() => shownRows.value.flatMap((row) => row.todo?.started ? [`${row.key}:${row.state}`] : []).join(), refreshReplies)
onMounted(() => {
  void feed.refreshHistory()
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (repliesTimer) clearTimeout(repliesTimer)
})

const emptyTitle = computed(() => channel.value.id === EVERYTHING_CHANNEL_ID ? 'Nothing to do' : `No tasks in ${channel.value.name}`)
const emptyText = computed(() => channel.value.id === EVERYTHING_CHANNEL_ID
  ? 'Your to-dos, the work you ask chats for, their ideas for you and the cards they post show up here. Add one below.'
  : 'Ask this channel’s chat to suggest some, or add one below.')

/** The undo at the foot: a decision answered from its row, for a few seconds. */
const undoOffer = computed(() => {
  const waiting = inboxCards.waitingAnswer.value
  return waiting ? { id: `card:${waiting.id.toString()}`, message: waiting.message } : null
})

watch(() => inboxCards.inlineError.value, (message) => { if (message) error.value = message })

function clearError(): void {
  error.value = ''
  inboxCards.clearInlineError()
}

function relativeTime(value: string): string {
  const formatted = formatCompactRelativeTime(value, props.now)
  return formatted === 'n/a' ? '' : formatted
}

function startSearch(): void {
  search.value = ''
  void nextTick(() => searchInput.value?.focus())
}

function endSearch(): void {
  search.value = null
}

function failed(cause: unknown, fallback: string): void {
  error.value = cause instanceof Error ? cause.message : fallback
}

/** A to-do opens as its conversation once started, else as its page. */
function openTodo(row: TaskRow): void {
  const todo = row.todo?.item
  if (!todo || isSaving(todo.id)) return
  if (taskStates) taskStates.openTask(todo.id)
  else openTaskPage(todo.id)
}

/** A task due after today would vanish from Today as it is added: show All, where it is. */
function onAdded(todo: TodoItem | null): void {
  const due = todoDue(todo?.dueAtIso, new Date(props.now))
  if (filter.value === 'today' && due && due.inDays > 0) filter.value = 'all'
}

function openCard(id: string): void {
  inboxCards.openCard(id)
}

function chooseOption(row: TaskRow, option: string): void {
  if (row.card?.item.status === 'open') inboxCards.chooseLater(row.card.item, option)
}

function undo(): void {
  const waiting = inboxCards.waitingAnswer.value
  if (waiting) inboxCards.undoWaitingAnswer(waiting.id)
}

/** Ticking a task off marks its chat done too; unticking brings the chat back. */
async function toggleTodo(row: TaskRow): Promise<void> {
  const todo = row.todo?.item
  if (!todo) return
  const completing = !todo.completedAtIso
  error.value = ''
  try {
    await updateTodo(todo.id, { completed: completing })
    if (!todo.threadId) return
    if (completing) await setDone(todo.threadId, true)
    else if (doneAtByThreadId.value[todo.threadId]) await setDone(todo.threadId, false)
  } catch (cause) {
    failed(cause, completing ? 'Couldn’t tick off the task' : 'Couldn’t bring the task back')
  }
}

/** An idea's or his own to-do's Start: Claude starts on it now, and its row shows it working. */
async function startNow(row: TaskRow): Promise<void> {
  const todo = row.todo?.item
  if (!todo) return
  error.value = ''
  try {
    await startTodoNow({ todoId: todo.id })
  } catch (cause) {
    failed(cause, 'Couldn’t start the task')
  }
}

async function deleteTodo(row: TaskRow): Promise<void> {
  const todo = row.todo?.item
  if (!todo) return
  error.value = ''
  try {
    await removeTodo(todo.id)
  } catch (cause) {
    failed(cause, 'Couldn’t delete the task')
  }
}

/**
 * The channel a card belongs to: the channel whose chat posted it, or the channel of the task
 * whose chat posted it; Everything otherwise.
 */
function cardChannelId(threadId: string): string {
  const owner = channels.channelForThread(threadId)
  if (owner) return owner.id
  const task = todos.value.find((todo) => todo.threadId === threadId)
  return task ? todoChannelId(task) : EVERYTHING_CHANNEL_ID
}

/**
 * `?card=<id>`: a card's push. Its sheet opens here, and the list behind it moves to the card's
 * channel when the one on show would not list it.
 */
watch(() => [route.query.card, inboxCards.loaded.value] as const, ([value]) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) return
  const card = inboxCards.itemById(id)
  if (card) {
    const taskThreadIds = new Set(todos.value.flatMap((todo) => todo.threadId && todoChannelId(todo) === scope.value.channelId ? [todo.threadId] : []))
    if (!cardInScope(card, scope.value, taskThreadIds)) channels.setCurrent(cardChannelId(card.threadId))
  } else if (!inboxCards.loaded.value) {
    return
  }
  inboxCards.openCard(id)
  const next = { ...route.query }
  delete next.card
  void router.replace({ query: next })
}, { immediate: true })

/** `?channel=<id>`: Tasks for that channel, as `/#/scheduled`, where Scheduled tasks used to be, opens Everything's. */
watch(() => route.query.channel, (value) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) return
  channels.setCurrent(id)
  const next = { ...route.query }
  delete next.channel
  void router.replace({ query: next })
}, { immediate: true })

// A new channel shows from the top, on Today.
watch(() => channel.value.id, () => {
  search.value = null
  if (listRef.value) listRef.value.scrollTop = 0
})

void refreshTodos()
void inboxCards.refresh()

</script>

<style scoped>
.tasks-screen {
  --inbox-bg: var(--content-bg);
  position: relative;
  display: flex;
  width: 100%;
  max-width: calc(var(--chat-column-width, 760px) + 2rem);
  min-height: 0;
  flex: 1;
  flex-direction: column;
  margin: 0 auto;
  color: var(--text-primary);
}

.tasks-toolbar {
  display: flex;
  flex: none;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  padding: 0 16px 6px;
}

.tasks-scope {
  display: inline-flex;
  min-width: 0;
  min-height: 44px;
  align-items: center;
  gap: 8px;
  margin-right: auto;
  padding: 0 2px;
  color: var(--text-primary);
  font-size: 24px;
  font-weight: 600;
  line-height: 30px;
  letter-spacing: -0.015em;
  -webkit-tap-highlight-color: transparent;
}

.tasks-scope-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tasks-scope-chevron {
  width: 20px;
  height: 20px;
  flex: none;
  margin-top: 2px;
  color: var(--text-tertiary);
  stroke-width: 2.2;
}

.tasks-tool {
  display: inline-flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  -webkit-tap-highlight-color: transparent;
}

.tasks-tool:last-child {
  margin-right: -10px;
}

.tasks-tool svg {
  width: 21px;
  height: 21px;
}

/* All is on: the filter shows it, as a chosen chip does. */
.tasks-tool.is-active {
  background: var(--surface-active);
  color: var(--text-primary);
}

.tasks-channels {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tasks-channel {
  display: flex;
  min-height: 56px;
  align-items: center;
  gap: 12px;
  padding: 6px 8px;
  border-radius: 14px;
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.tasks-channel:active {
  background: var(--surface-hover);
}

.tasks-channel-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.tasks-channel-name {
  font-size: 16px;
  font-weight: 600;
  line-height: 21px;
}

.tasks-channel-note {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tasks-channel-check {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--text-primary);
}

.tasks-search {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
}

.tasks-search-field {
  display: flex;
  min-width: 0;
  height: 46px;
  flex: 1;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-tertiary);
}

.tasks-search-field:focus-within {
  box-shadow: inset 0 0 0 1.5px var(--text-tertiary);
}

.tasks-search-field svg {
  width: 19px;
  height: 19px;
  flex: none;
}

.tasks-search-field input {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-size: 16px;
  outline: none;
}

.tasks-search-field input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.tasks-search-cancel {
  min-height: 46px;
  flex: none;
  padding: 0 16px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
}

.tasks-list {
  position: relative;
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: 104px;
  -webkit-overflow-scrolling: touch;
}

.tasks-list.is-searching {
  padding-bottom: 24px;
}

.tasks-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 6px;
  padding: 8px 6px 8px 14px;
  border-radius: 16px;
  background: color-mix(in srgb, var(--status-danger) 12%, transparent);
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

.tasks-status span {
  min-width: 0;
  flex: 1;
}

.tasks-status-dismiss {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
}

.tasks-status-dismiss svg {
  width: 16px;
  height: 16px;
}

.tasks-group {
  position: relative;
  padding-bottom: 6px;
}

.tasks-group-title {
  min-width: 0;
  margin: 0;
  padding: 18px 16px 4px;
  color: var(--text-tertiary);
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
}

.tasks-group:first-of-type .tasks-group-title {
  padding-top: 6px;
}

.tasks-group-count {
  flex: none;
  font-weight: 400;
}

/* Duet's "Resolved · 2 ›". */
.tasks-group-toggle {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  gap: 4px;
  margin: -12px 0;
  color: inherit;
  font: inherit;
  -webkit-tap-highlight-color: transparent;
}

.tasks-group-toggle > svg {
  width: 17px;
  height: 17px;
}

.tasks-group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The day a resolved task was resolved, in All. */
.tasks-day {
  margin: 0;
  padding: 10px 16px 2px 50px;
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
}

.tasks-more {
  display: flex;
  min-height: 44px;
  align-items: center;
  padding: 0 16px 0 50px;
  color: var(--text-tertiary);
  font-size: 15px;
  -webkit-tap-highlight-color: transparent;
}

.tasks-more.is-centred {
  padding: 0 16px;
}

.tasks-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12vh 32px 32px;
  text-align: center;
}

.tasks-empty-title {
  margin: 0;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 28px;
  line-height: 1.2;
}

.tasks-empty-text {
  max-width: 340px;
  margin: 0;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.tasks-empty-spinner {
  width: 22px;
  height: 22px;
  color: var(--text-tertiary);
  animation: tasks-spin 800ms linear infinite;
}

@keyframes tasks-spin {
  to {
    transform: rotate(360deg);
  }
}

/* The foot: an undo note, then "Add a task…" floating over the end of the list, as in Duet. */
.tasks-bottom {
  position: absolute;
  z-index: 15;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  pointer-events: none;
}

.tasks-bottom-undo {
  padding: 0 16px;
}

.tasks-bottom-add {
  padding: 20px 16px 10px;
  background: linear-gradient(to bottom, transparent, var(--content-bg) 20px);
}

.tasks-bottom-add > *,
.tasks-bottom-undo :deep(*) {
  pointer-events: auto;
}

.tasks-bottom-add :deep(.add-todo) {
  --add-todo-shadow: var(--shadow-float);
}

.tasks-scope:focus-visible,
.tasks-tool:focus-visible,
.tasks-channel:focus-visible,
.tasks-search-cancel:focus-visible,
.tasks-group-toggle:focus-visible,
.tasks-more:focus-visible,
.tasks-status-dismiss:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .tasks-tool:hover,
  .tasks-channel:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }

  .tasks-group-toggle:hover,
  .tasks-more:hover {
    color: var(--text-primary);
  }
}

@media (min-width: 768px) {
  .tasks-toolbar {
    padding-top: 4px;
  }

  .tasks-scope {
    min-height: 40px;
    font-size: 21px;
  }

  .tasks-group-title {
    font-size: 14px;
  }

  .tasks-bottom-add {
    padding-bottom: 16px;
  }
}
</style>
