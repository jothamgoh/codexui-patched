<template>
  <section ref="screenRef" class="tasks-screen" :class="`is-${mode}`" aria-label="Tasks">
    <!-- Wide screens: Duet's "Tasks" heading over the list, with ✕ when it is a panel beside a chat. -->
    <header v-if="mode !== 'page'" class="tasks-head">
      <h2 class="tasks-head-title">Tasks</h2>
      <button v-if="mode === 'panel'" class="tasks-tool tasks-head-close" type="button" aria-label="Close Tasks" title="Close Tasks" @click="emit('close')">
        <X aria-hidden="true" />
      </button>
    </header>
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
      </template>
    </div>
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

    <!-- Wide screens: the composer heads the list, as in Duet's panel. -->
    <div v-if="mode !== 'page' && !searching" class="tasks-top-add">
      <Plus class="tasks-top-add-plus" aria-hidden="true" />
      <AddTodoField placement="top" :now="now" :channel-id="addChannelId" :placeholder="taskComposerPlaceholder(true)" @added="onAdded" />
    </div>

    <div ref="listRef" class="tasks-list" :class="{ 'is-searching': searching }">
      <p v-if="error" class="tasks-status is-error" role="alert">
        <span>{{ error }}</span>
        <button type="button" class="tasks-status-dismiss" aria-label="Dismiss" @click="clearError">
          <X aria-hidden="true" />
        </button>
      </p>

      <template v-if="listSections.length > 0">
        <p v-if="calm" class="tasks-calm">Nothing needs you now</p>
        <section v-for="section in listSections" :key="section.fold" class="tasks-group" :aria-label="section.label" :data-task-group="section.fold">
          <!-- Duet's "Important · 9 ⌄" and "Later · 4 ›": a tap folds or unfolds the group. A search shows every match unfolded, so its headers only name the groups. -->
          <h2 class="tasks-group-title">
            <button v-if="!matching" class="tasks-group-toggle" type="button" :aria-expanded="section.open" @click="toggleFold(section.fold)">
              <span class="tasks-group-name">{{ section.label }}</span><span class="tasks-group-count">· {{ section.count }}</span>
              <ChevronDown v-if="section.open" aria-hidden="true" />
              <ChevronRight v-else aria-hidden="true" />
            </button>
            <span v-else class="tasks-group-toggle">
              <span class="tasks-group-name">{{ section.label }}</span><span class="tasks-group-count">· {{ section.count }}</span>
            </span>
          </h2>
          <template v-for="entry in section.entries" :key="entry.key">
            <h3 v-if="entry.kind === 'day'" class="tasks-day" :data-task-label="section.fold">{{ entry.label }}</h3>
            <TodoRow
              v-else-if="entry.row.todo"
              :class="{ 'is-selected': entry.row.todo.item.id === selectedTodoId }"
              :row="entry.row"
              :todo="entry.row.todo"
              :time="relativeTime(entry.row.at)"
              :arriving="arrivedIds.includes(entry.row.todo.item.id)"
              :saving="isSaving(entry.row.todo.item.id)"
              :starting="isStarting(entry.row.todo.item.id)"
              :channel="channelOf(entry.row)"
              :made="section.fold !== 'resolved' ? latestMade.get(entry.row.todo.item.id) ?? null : null"
              @open="openTodo(entry.row)"
              @details="openTodo(entry.row)"
              @toggle="void toggleTodo(entry.row)"
              @start="void startNow(entry.row)"
              @delete="void deleteTodo(entry.row)"
              @dismiss="void dismissTodo(entry.row)"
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
      </template>

      <div v-else-if="searching && query.trim()" class="tasks-empty">
        <p class="tasks-empty-title">No matches</p>
        <p class="tasks-empty-text">No task mentions “{{ query.trim() }}”.</p>
      </div>

      <div v-else-if="!loaded" class="tasks-empty" role="status">
        <LoaderCircle class="tasks-empty-spinner" aria-hidden="true" />
        <p class="tasks-empty-text">Loading tasks…</p>
      </div>

      <!-- Duet's empty Tasks: a drawing, "No tasks yet", and Add a task; an empty channel also offers every channel's tasks. -->
      <div v-else class="tasks-empty is-none" data-tasks-empty>
        <svg class="tasks-empty-art" viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="13" y="13" width="31" height="41" rx="3.5" />
          <path d="M22 13v-2.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2V13" />
          <path d="M19.5 24.5l1.6 1.6 3-3.2M19.5 34l1.6 1.6 3-3.2M19.5 43.5l1.6 1.6 3-3.2" />
          <path d="M28 25h10M28 34.5h10M28 44h7" />
          <path d="M48 31V6.5" />
          <path d="M48 7h9.5l-3 4.2 3 4.3H48" />
        </svg>
        <p class="tasks-empty-title">{{ empty.title }}</p>
        <p class="tasks-empty-text">{{ empty.text }}</p>
        <div class="tasks-empty-actions">
          <button type="button" class="tasks-empty-add" @click="focusComposer">Add a task</button>
          <button v-if="empty.seeAll" type="button" class="tasks-empty-all" data-tasks-see-all @click="chooseChannel(EVERYTHING_CHANNEL_ID)">{{ empty.seeAll }}</button>
        </div>
      </div>
    </div>

    <div class="tasks-bottom">
      <InboxUndoToast class="tasks-bottom-undo" :offer="undoOffer" @undo="undo" @expire="onUndoExpired" />
      <div v-if="!searching && mode === 'page'" class="tasks-bottom-add">
        <AddTodoField placement="bottom" :now="now" :channel-id="addChannelId" @added="onAdded" />
      </div>
    </div>
    <FilePreviewSheet :file="preview" @close="preview = null" @open-chat="onPreviewChat" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Check, ChevronDown, ChevronRight, LoaderCircle, Plus, Search, X } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useChannels } from '../../../composables/useChannels'
import { useChatActivityFeed } from '../../../composables/useChatActivityFeed'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useSchedules } from '../../../composables/useSchedules'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTaskStates } from '../../../composables/useTaskStates'
import { useThreadOutcomes } from '../../../composables/useThreadOutcomes'
import { useTodos } from '../../../composables/useTodos'
import type { TodoItem } from '../../../api/chatTasks'
import type { MadeAskResult } from '../../../types/made'
import { EVERYTHING_CHANNEL_ID } from '../../../types/channels'
import { chatStatusReader } from '../../../utils/notificationActivity'
import { formatCompactRelativeTime } from '../../../utils/relativeTime'
import {
  buildTasks,
  cardInScope,
  EVERYTHING_SCOPE,
  laterByMonth,
  openTaskFolds,
  resolvedByDay,
  searchTasks,
  tasksCalm,
  todoChannelId,
  type TaskFold,
  type TaskRow,
} from '../../../utils/tasksView'
import { TASK_GROUP_LABELS } from '../../../utils/taskStates'
import { useTaskSeen } from '../../../composables/useTaskSeen'
import ChannelIcon from '../channels/ChannelIcon.vue'
import FilePreviewSheet, { type FilePreview } from '../chat/FilePreviewSheet.vue'
import { latestMadeByTask } from '../chat/madeFiles'
import { useMadeList } from '../chat/useMadeList'
import InboxCardOptions from '../inbox/InboxCardOptions.vue'
import InboxCardThumb from '../inbox/InboxCardThumb.vue'
import InboxRow from '../inbox/InboxRow.vue'
import InboxUndoToast from '../inbox/InboxUndoToast.vue'
import AddTodoField from './AddTodoField.vue'
import { taskComposerPlaceholder } from './taskComposer'
import { tasksEmptyState } from './tasksEmpty'
import TodoRow from './TodoRow.vue'

/**
 * Duet's Tasks screen for the channel Jo is in: its title is the channel filter ("All channels ▾"
 * for Everything's, which holds every channel's tasks), then search. Then every open task in one
 * list, in the groups buildTasks makes (on Everything's screen every channel's, each from another
 * channel tagged with it), each under a header with its count that folds it ("Needs input · 1 ⌄"):
 * Needs input, Ready for review, To do, In progress and Suggested open; Later, by month, Repeating
 * and Resolved, by day, folded; each group stays as Jo last left it on this device, and an empty one
 * is left out. With nothing that needs him, the list says so calmly first. "Add a task…" sits at the foot. Each row says its own state, and a
 * task's newest page, document or picture shows as a small card under it, which opens its preview.
 * Rows open the task (its conversation once started, its page before) or a card's sheet; an idea's
 * Start starts it at once; a decision can be answered from its row, with a few seconds to undo.
 * `/#/tasks?card=<id>`, a card's push, opens that card's sheet here, and `?channel=<id>` that
 * channel's tasks.
 */
const props = withDefaults(defineProps<{
  /** The time now, in ms. */
  now: number
  /** A chat's title by id, for the chat a card came from. */
  chatTitle: (threadId: string) => string
  /**
   * `page`: the phone's Tasks tab. On a wide screen, `panel` is Duet's Tasks panel beside a chat and
   * `column` the list beside the task it opens; both head the list with "Tasks" and the composer.
   */
  mode?: 'page' | 'panel' | 'column'
  /** The task open beside the list, marked in it. */
  selectedTodoId?: string | null
}>(), { mode: 'page', selectedTodoId: null })

const emit = defineEmits<{
  /** The panel's ✕. */
  (event: 'close'): void
}>()

/** Where this device keeps which groups Jo left open: one setting for every channel's list. */
const FOLDS_KEY = 'codexui.tasks.folds.v1'

function readFolds(): Record<TaskFold, boolean> {
  try {
    return openTaskFolds(window.localStorage.getItem(FOLDS_KEY))
  } catch {
    return openTaskFolds(null)
  }
}

const route = useRoute()
const router = useRouter()
const { todos, loaded: todosLoaded, arrivedIds, isSaving, isStarting, startTask: startTodoNow, updateTodo, removeTodo, refresh: refreshTodos } = useTodos()
const inboxCards = useInboxCards()
const { openTask, openTaskPage } = useTaskPage()
const taskStates = useTaskStates()
const taskSeen = useTaskSeen()
const channels = useChannels()
const schedules = useSchedules()
const { outcomes: lookedUpOutcomes, want: wantOutcomes } = useThreadOutcomes()

const channelsOpen = ref(false)
/** The search text while the search field shows, else null. */
const search = ref<string | null>(null)
/** Which groups are open, as Jo last left each one on this device. */
const folds = ref(readFolds())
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

/** What buildTasks reads, but the scope. */
const tasksInput = computed(() => ({
  todos: todos.value,
  cards: inboxCards.items.value,
  openedCardIds: inboxCards.openedIds.value,
  seenKeys: taskSeen.seenKeys.value,
  answeringCardIds: inboxCards.answeringIds.value,
  chatStatus: chatStatus.value,
  chatTitle: props.chatTitle,
  channels: channels.channels.value,
  repeats: schedules.repeatTimings.value,
  timeZone: schedules.snapshot.value?.timeZone,
  now: props.now,
}))
const view = computed(() => buildTasks({ ...tasksInput.value, scope: scope.value }))
const shown = computed(() => searching.value ? searchTasks(view.value, query.value) : view.value)
const matching = computed(() => searching.value && query.value.trim() !== '')
/** Nothing needs Jo now (tasksCalm): the list says so calmly, above the groups. */
const calm = computed(() => !matching.value && tasksCalm(shown.value))

type ListEntry = { kind: 'day'; key: string; label: string } | { kind: 'row'; key: string; row: TaskRow }
/** A group on the list: its header's name and count, whether it's open, and the rows it shows then. */
type ListSection = { fold: TaskFold; label: string; count: number; open: boolean; entries: ListEntry[] }

const rowEntries = (rows: TaskRow[]): ListEntry[] => rows.map((row) => ({ kind: 'row', key: row.key, row }))

/** Rows under labels, each label a quiet heading: Later's months, Resolved's days. One label alone shows none. */
const labelledEntries = (runs: Array<{ label: string; rows: TaskRow[] }>, always = false): ListEntry[] =>
  runs.flatMap((run): ListEntry[] => [...(always || runs.length > 1 ? [{ kind: 'day' as const, key: `label:${run.label}`, label: run.label }] : []), ...rowEntries(run.rows)])

/**
 * What the list shows, top to bottom: each group under its header, open or folded as Jo left it;
 * Later under the month each row comes back or is due in, and Resolved by the day each was
 * resolved. A search shows every match, in its group, unfolded.
 */
const listSections = computed<ListSection[]>(() => {
  const section = (fold: TaskFold, count: number, entries: () => ListEntry[]): ListSection => {
    const open = matching.value || folds.value[fold]
    return { fold, label: TASK_GROUP_LABELS[fold], count, open, entries: open ? entries() : [] }
  }
  const sections = shown.value.groups.map((group) => section(group.id, group.rows.length, () => (
    group.id === 'later' && !matching.value ? labelledEntries(laterByMonth(group.rows, props.now), true) : rowEntries(group.rows)
  )))
  const resolved = shown.value.resolved
  if (resolved.length > 0) {
    sections.push(section('resolved', resolved.length, () => (matching.value ? rowEntries(resolved) : labelledEntries(resolvedByDay(resolved, props.now)))))
  }
  return sections
})
const shownRows = computed(() => [...shown.value.groups.flatMap((group) => group.rows), ...shown.value.resolved])

function toggleFold(fold: TaskFold): void {
  folds.value = { ...folds.value, [fold]: !folds.value[fold] }
  try {
    window.localStorage.setItem(FOLDS_KEY, JSON.stringify(folds.value))
  } catch {
    // Private browsing: the groups start as they do on a new device next time.
  }
}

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

// Started tasks whose chat has no known reply get it looked up.
watch(() => shownRows.value.flatMap((row) => row.lookupThreadId ? [{ threadId: row.lookupThreadId, activityAt: row.at }] : []), wantOutcomes, { immediate: true })

/**
 * A started task's line is its chat's newest reply, from the push history. Tasks reads it as it
 * shows, as the app comes back to the front, and when a task's chat starts or finishes a reply.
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

/** Open tasks in every channel, for an empty channel's "See all channels · 12 tasks"; read only while the list is empty. */
const openEverywhere = computed(() => {
  if (allChannels.value || !loaded.value || listSections.value.length > 0) return 0
  const everywhere = buildTasks({ ...tasksInput.value, scope: EVERYTHING_SCOPE })
  return everywhere.groups.reduce((count, group) => count + group.rows.length, 0)
})
const empty = computed(() => tasksEmptyState({ allChannels: allChannels.value, openEverywhere: openEverywhere.value }))

/** The empty list's Add a task: the composer, ready for words; a search steps aside for it first. */
const screenRef = ref<HTMLElement | null>(null)
async function focusComposer(): Promise<void> {
  if (searching.value) endSearch()
  await nextTick()
  screenRef.value?.querySelector<HTMLElement>('.add-todo [data-dictation-target]')?.focus()
}

/** An idea just dismissed from its row, which Undo brings back. */
const dismissed = ref<{ todoId: string; title: string } | null>(null)

/** The undo at the foot, for a few seconds: a decision answered from its row, else an idea just dismissed. */
const undoOffer = computed(() => {
  const waiting = inboxCards.waitingAnswer.value
  if (waiting) return { id: `card:${waiting.id.toString()}`, message: waiting.message }
  return dismissed.value ? { id: `dismissed:${dismissed.value.todoId}`, message: `Dismissed “${dismissed.value.title}”` } : null
})

function onUndoExpired(): void {
  if (inboxCards.waitingAnswer.value) inboxCards.sendWaitingAnswer()
  else dismissed.value = null
}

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

/** A to-do opens as its conversation once started, else as its page; its dot goes, its state stays. */
function openTodo(row: TaskRow): void {
  const todo = row.todo?.item
  if (!todo || isSaving(todo.id)) return
  taskSeen.markTaskSeen(todo, props.now)
  if (taskStates) taskStates.openTask(todo.id)
  else openTaskPage(todo.id)
}

/** A task added here shows at once: started, In progress; kept, in To do. Its group opens if Jo folded it. */
function onAdded(todo: TodoItem | null): void {
  const fold: TaskFold = todo?.threadId ? 'in_progress' : 'todo'
  if (!folds.value[fold]) toggleFold(fold)
}

function openCard(id: string): void {
  inboxCards.openCard(id)
}

function chooseOption(row: TaskRow, option: string): void {
  if (row.card?.item.status === 'open') inboxCards.chooseLater(row.card.item, option)
}

function undo(): void {
  const waiting = inboxCards.waitingAnswer.value
  if (waiting) {
    inboxCards.undoWaitingAnswer(waiting.id)
    return
  }
  const gone = dismissed.value
  dismissed.value = null
  if (gone) void updateTodo(gone.todoId, { completed: false }).catch((cause: unknown) => failed(cause, 'Couldn’t bring the idea back'))
}

/** ✕ on an idea: done, as Dismissed, under Resolved, with a few seconds to undo; never deleted. */
async function dismissTodo(row: TaskRow): Promise<void> {
  const todo = row.todo?.item
  if (!todo) return
  error.value = ''
  try {
    await updateTodo(todo.id, { dismissed: true })
    dismissed.value = { todoId: todo.id, title: row.title }
  } catch (cause) {
    failed(cause, 'Couldn’t dismiss the idea')
  }
}

/** Ticks a task off, or brings it back. Its chat stays as it is. */
async function toggleTodo(row: TaskRow): Promise<void> {
  const todo = row.todo?.item
  if (!todo) return
  const completing = !todo.completedAtIso
  error.value = ''
  try {
    await updateTodo(todo.id, { completed: completing })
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

// A new channel shows from the top.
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

/* Duet's "Important · 9 ⌄" and "Resolved · 2 ›". */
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

/* The day a resolved task was resolved. */
.tasks-day {
  margin: 0;
  padding: 10px 16px 2px 50px;
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
}

/* Nothing in Important: said once, quietly, above the folded groups. */
.tasks-calm {
  margin: 0;
  padding: 36px 32px 26px;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 22px;
  line-height: 1.25;
  text-align: center;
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

/* Duet's empty Tasks: the drawing over the words, then Add a task. */
.tasks-empty.is-none {
  gap: 6px;
  padding-top: 9vh;
}

.tasks-empty-art {
  margin-bottom: 8px;
  color: var(--text-secondary);
}

.tasks-empty.is-none .tasks-empty-title {
  font-size: 24px;
}

.tasks-empty-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin-top: 12px;
}

.tasks-empty-add {
  min-height: 44px;
  padding: 0 20px;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.tasks-empty-add:active {
  background: var(--surface-hover);
}

.tasks-empty-all {
  min-height: 44px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  font-size: 14px;
  -webkit-tap-highlight-color: transparent;
}

.tasks-empty-all:active {
  color: var(--text-primary);
}

.tasks-empty-add:focus-visible,
.tasks-empty-all:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .tasks-empty-add:hover {
    background: var(--surface-hover);
  }

  .tasks-empty-all:hover {
    color: var(--text-primary);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
}

/* Wide screens: smaller, as in Duet's panel. */
.tasks-screen:not(.is-page) .tasks-empty.is-none {
  padding-top: 32px;
}

.tasks-screen:not(.is-page) .tasks-empty.is-none .tasks-empty-title {
  font-size: 19px;
}

.tasks-screen:not(.is-page) .tasks-empty.is-none .tasks-empty-text {
  font-size: 13.5px;
}

.tasks-screen:not(.is-page) .tasks-empty-add,
.tasks-screen:not(.is-page) .tasks-empty-all {
  min-height: 32px;
  font-size: 13.5px;
}

.tasks-screen:not(.is-page) .tasks-empty-add {
  padding: 0 14px;
  border-radius: 10px;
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

  button.tasks-group-toggle:hover {
    color: var(--text-primary);
  }
}

/*
 * Wide screens, after Duet's Tasks panel and page: "Tasks" on a hairline, the channel filter and
 * search in a small row, the composer, then the list, all in a column about 400 px wide.
 */
.tasks-screen:not(.is-page) {
  --inbox-title-size: 15px;
  --inbox-line-size: 13.5px;
  max-width: none;
  margin: 0;
}

.tasks-head {
  display: flex;
  flex: none;
  min-height: 52px;
  align-items: center;
  gap: 8px;
  padding: 8px 10px 8px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.tasks-head-title {
  min-width: 0;
  flex: 1;
  margin: 0;
  color: var(--text-primary);
  font-size: 14.5px;
  font-weight: 600;
  line-height: 20px;
}

.tasks-head-close.tasks-tool {
  width: 32px;
  height: 32px;
  margin-right: 0;
  border-radius: 10px;
}

.tasks-head-close.tasks-tool svg {
  width: 18px;
  height: 18px;
}

.tasks-screen:not(.is-page) .tasks-toolbar {
  min-height: 46px;
  gap: 4px;
  padding: 6px 8px 2px 10px;
}

.tasks-screen:not(.is-page) .tasks-scope {
  min-height: 32px;
  gap: 6px;
  padding: 0 8px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  letter-spacing: 0;
}

.tasks-screen:not(.is-page) .tasks-scope-icon {
  width: 16px;
  height: 16px;
}

.tasks-screen:not(.is-page) .tasks-scope-chevron {
  width: 15px;
  height: 15px;
  margin-top: 0;
}

.tasks-screen:not(.is-page) .tasks-tool {
  width: 32px;
  height: 32px;
  border-radius: 10px;
}

.tasks-screen:not(.is-page) .tasks-tool:last-child {
  margin-right: 0;
}

.tasks-screen:not(.is-page) .tasks-tool svg {
  width: 17px;
  height: 17px;
}

.tasks-screen:not(.is-page) .tasks-search {
  gap: 6px;
}

.tasks-screen:not(.is-page) .tasks-search-field {
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
}

.tasks-screen:not(.is-page) .tasks-search-field input {
  font-size: 14px;
}

.tasks-screen:not(.is-page) .tasks-search-cancel {
  min-height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  font-size: 13.5px;
}

/* Duet's composer at the head of the panel: "+ Add a task and Claude starts on it" in a 42 px box, the mic kept. */
.tasks-top-add {
  position: relative;
  flex: none;
  padding: 6px 10px 8px;
}

.tasks-top-add-plus {
  position: absolute;
  z-index: 1;
  top: 19px;
  left: 22px;
  width: 16px;
  height: 16px;
  color: var(--text-tertiary);
  pointer-events: none;
}

.tasks-top-add :deep(.add-todo-field .dictation-field-input),
.tasks-top-add :deep(.add-todo-field [data-dictation-target]) {
  border-radius: 10px;
}

.tasks-top-add :deep(.add-todo-field [data-dictation-target]) {
  height: 42px;
  padding-left: 38px;
  font-size: 14px;
}

.tasks-top-add :deep(.add-todo-field .dictation-field-mic),
.tasks-top-add :deep(.add-todo-send) {
  top: 5px;
  right: 5px;
  width: 32px;
  height: 32px;
  border-radius: 8px;
}

.tasks-top-add :deep(.add-todo.has-text .add-todo-field .dictation-field-mic:not(.is-recording)) {
  right: 40px;
}

.tasks-top-add :deep(.add-todo-field .dictation-field-mic svg),
.tasks-top-add :deep(.add-todo-send svg) {
  width: 16px;
  height: 16px;
}

.tasks-top-add :deep(.add-todo-button) {
  min-height: 34px;
  border-radius: 10px;
  font-size: 13.5px;
}

.tasks-top-add :deep(.add-todo-hint) {
  font-size: 12.5px;
}

.tasks-screen:not(.is-page) .tasks-list {
  padding-bottom: 24px;
}

.tasks-screen:not(.is-page) .tasks-group-title {
  padding: 14px 16px 2px;
  font-size: 13px;
}

.tasks-screen:not(.is-page) .tasks-group:first-of-type .tasks-group-title {
  padding-top: 4px;
}

.tasks-screen:not(.is-page) .tasks-calm {
  padding: 24px 24px 18px;
  font-size: 18px;
}

/* The task open beside the list. */
.tasks-list :deep(.todo-row.is-selected) {
  --inbox-bg: var(--surface-hover);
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
