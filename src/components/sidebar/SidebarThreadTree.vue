<template>
  <section ref="treeRootRef" class="thread-tree-root" :class="{ 'is-phone': isMobile }">
    <div v-if="micStatus && micStatus.phase !== 'idle'" class="chats-mic-status" :class="`is-${micStatus.phase}`" role="status" aria-label="Voice mic">
      <LoaderCircle v-if="micStatus.phase === 'working' || micStatus.phase === 'starting'" class="chats-mic-status-icon is-spinning" aria-hidden="true" />
      <CircleAlert v-else-if="micStatus.phase === 'error'" class="chats-mic-status-icon" aria-hidden="true" />
      <span v-else class="chats-mic-status-dot" aria-hidden="true" />
      <span class="chats-mic-status-text">{{ micStatus.text }}</span>
      <button v-if="micStatus.canRetry" class="chats-mic-status-retry" type="button" @click="emit('retry-voice')">Retry</button>
    </div>
    <VoiceNote
      v-if="landing?.voice"
      class="chats-landing-note"
      :lead="landing.voice.lead"
      :heard="landing.voice.heard"
      :note="landingNoteShown ? landing.voice.note : ''"
      :mic="false"
    />
    <div v-if="threadStatusFilter !== 'all' && !compact" class="chats-filter" role="status">
      <span class="chats-filter-label">{{ filterLabel }}</span>
      <button class="chats-filter-clear" type="button" @click="setThreadStatusFilter('all')">Show all</button>
    </div>

    <p v-if="isLoading && groups.length === 0" class="thread-tree-loading">Loading chats…</p>

    <!-- The desktop sidebar's Sessions, until Show all: one short list without headers, as Duet's sidebar has. -->
    <section v-else-if="compact" class="chats-section is-compact" data-section="sessions">
      <ul v-if="compactRows.length > 0" class="thread-list chats-section-list">
        <li v-for="entry in compactRows" :key="entry.row.threadId" class="thread-row-item">
          <SidebarChatRow v-bind="rowProps(entry.row, entry.pinnedIndex === null ? null : 'pinned', '', entry.pinnedIndex ?? 0)" pin-mark />
          <ThreadHelpers v-if="entry.row.helpers.length > 0" class="chat-row-helpers" :helpers="entry.row.helpers" :waiting-thread-ids="waitingThreadIdSet" @select-thread="onSelect" />
        </li>
      </ul>
      <p v-else class="thread-tree-no-results">No chats yet</p>
    </section>

    <section v-else-if="threadStatusFilter !== 'all'" class="chats-section" :class="{ 'is-landing-focus': landedSectionId === 'filtered' }" data-section="filtered">
      <ul v-if="filteredRows.length > 0" class="thread-list chats-section-list">
        <li v-for="row in filteredRows" :key="row.threadId" class="thread-row-item">
          <SidebarChatRow v-bind="rowProps(row, null)" />
        </li>
      </ul>
      <p v-else class="thread-tree-no-results">{{ noMatchingThreadsLabel }}</p>
    </section>

    <template v-else>
      <section v-for="section in shownSections" :key="section.id" class="chats-section" :class="{ 'is-landing-focus': landedSectionId === section.id }" :data-section="section.id">
        <header class="chats-section-header">
          <h2 class="chats-section-title">{{ section.title }}</h2>
          <!-- The list's options sit on its last section, which lists the rest: Folders, or Recent when newest first. -->
          <div v-if="section.id === browseSectionId" :ref="setOrganizeMenuWrapRef" class="organize-menu-wrap">
            <button class="organize-menu-trigger" type="button" :aria-expanded="isOrganizeMenuOpen" aria-label="Chat list options" title="Chat list options" @click="toggleOrganizeMenu">
              <IconTablerDots class="thread-icon" />
            </button>
            <div v-if="isOrganizeMenuOpen" class="organize-menu-panel" @click.stop>
              <p class="organize-menu-title" :title="filterShortcutHint">Show</p>
              <button v-for="option in threadStatusFilterOptions" :key="option.value" class="organize-menu-item" :data-active="threadStatusFilter === option.value" type="button" @click="setThreadStatusFilter(option.value)">
                <span>{{ option.label }} <span class="organize-menu-count">{{ option.count }}</span></span>
                <span v-if="threadStatusFilter === option.value">✓</span>
              </button>
              <p class="organize-menu-title">Organize</p>
              <button v-for="option in VIEW_MODE_OPTIONS" :key="option.value" class="organize-menu-item" :data-active="threadViewMode === option.value" type="button" @click="setThreadViewMode(option.value)">
                <span>{{ option.label }}</span>
                <span v-if="threadViewMode === option.value">✓</span>
              </button>
            </div>
          </div>
        </header>

        <template v-if="section.id !== 'folders'">
          <ul v-if="section.rows.length > 0" class="thread-list chats-section-list" :class="{ 'has-paging-row': section.id === 'recent' && showsRecentPaging }">
            <li v-for="(row, index) in section.rows" :key="row.threadId" class="thread-row-item">
              <SidebarChatRow v-bind="rowProps(row, section.id === 'pinned' ? 'pinned' : null, '', index)" />
              <ThreadHelpers v-if="row.helpers.length > 0" class="chat-row-helpers" :helpers="row.helpers" :waiting-thread-ids="waitingThreadIdSet" @select-thread="onSelect" />
            </li>
          </ul>
          <p v-else class="thread-tree-no-results">No other chats</p>
          <SidebarMenuRow v-if="section.id === 'recent' && showsRecentPaging" class="thread-show-more-row recent-paging-row" data-recent-paging>
            <template #left>
              <span class="thread-show-more-spacer" />
            </template>
            <div class="thread-show-more-actions">
              <button v-if="view.recentPaging.more > 0" class="thread-show-more-button" type="button" @click="pageRecent('more', $event)">
                Show more
              </button>
              <button v-if="view.recentPaging.fewer" class="thread-show-more-button" type="button" @click="pageRecent('fewer', $event)">
                Show fewer
              </button>
            </div>
          </SidebarMenuRow>
        </template>

        <p v-else-if="view.folders.length === 0" class="thread-tree-no-results">No chats yet</p>
        <div v-else :ref="setGroupsContainerRef" class="thread-tree-groups" :style="groupsContainerStyle">
          <article
            v-for="folder in view.folders"
            :key="folder.projectName"
            :ref="(el) => setProjectGroupRef(folder.projectName, el)"
            class="project-group"
            :data-project-name="folder.projectName"
            :data-expanded="!isCollapsed(folder.projectName)"
            :data-dragging="isDraggingProject(folder.projectName)"
            :style="projectGroupStyle(folder.projectName)"
          >
            <SidebarMenuRow
              as="div"
              class="project-header-row"
              role="button"
              tabindex="0"
              :aria-label="folderAccessibleName(folder)"
              :aria-expanded="!isCollapsed(folder.projectName)"
              @click="toggleProjectCollapse(folder.projectName)"
              @keydown="onProjectHeaderKeyDown($event, folder.projectName)"
              @keydown.enter.prevent="toggleProjectCollapse(folder.projectName)"
              @keydown.space.prevent="toggleProjectCollapse(folder.projectName)"
            >
              <template #left>
                <span class="project-icon-stack">
                  <span class="project-icon-folder">
                    <IconTablerFolder v-if="isCollapsed(folder.projectName)" class="thread-icon" />
                    <IconTablerFolderOpen v-else class="thread-icon" />
                  </span>
                  <span class="project-icon-chevron">
                    <IconTablerChevronRight v-if="isCollapsed(folder.projectName)" class="thread-icon" />
                    <IconTablerChevronDown v-else class="thread-icon" />
                  </span>
                </span>
              </template>
              <span
                class="project-main-button"
                :data-dragging-handle="isDraggingProject(folder.projectName)"
                @pointerdown="onProjectHandlePointerDown($event, folder.projectName)"
              >
                <span class="project-title">{{ getProjectDisplayName(folder.projectName) }}</span>
                <span v-if="folderCountParts(folder.counts).length > 0" class="project-counts">
                  <template v-for="(part, partIndex) in folderCountParts(folder.counts)" :key="part.text">
                    <span v-if="partIndex > 0" aria-hidden="true"> · </span>
                    <span :data-tone="part.tone">{{ part.text }}</span>
                  </template>
                </span>
              </span>
              <template #right>
                <div class="project-hover-controls">
                  <div :ref="(el) => setProjectMenuWrapRef(folder.projectName, el)" class="project-menu-wrap">
                    <button
                      class="project-menu-trigger"
                      type="button"
                      :aria-label="`Folder options for ${getProjectDisplayName(folder.projectName)}`"
                      title="Folder options"
                      @click.stop="toggleProjectMenu(folder.projectName)"
                    >
                      <IconTablerDots class="thread-icon" />
                    </button>

                    <div v-if="isProjectMenuOpen(folder.projectName)" class="project-menu-panel" @click.stop>
                      <template v-if="projectMenuMode === 'actions'">
                        <button class="project-menu-item" type="button" @click="openRenameProjectMenu(folder.projectName)">
                          Edit name
                        </button>
                        <button
                          class="project-menu-item project-menu-item-danger"
                          type="button"
                          @click="onRemoveProject(folder.projectName)"
                        >
                          Remove
                        </button>
                      </template>
                      <template v-else>
                        <label class="project-menu-label">Folder name</label>
                        <div class="project-menu-input">
                          <DictationField
                            v-model="projectRenameDraft"
                            label="Folder name"
                            autocomplete="off"
                            @input="onProjectNameInput(folder.projectName)"
                            @busy-change="$event || onProjectNameInput(folder.projectName)"
                          />
                        </div>
                      </template>
                    </div>
                  </div>

                  <button
                    class="thread-start-button"
                    type="button"
                    :aria-label="getNewThreadButtonAriaLabel(folder.projectName)"
                    :title="getNewThreadButtonAriaLabel(folder.projectName)"
                    @click.stop="onStartNewThread(folder.projectName)"
                  >
                    <IconTablerFilePencil class="thread-icon" />
                  </button>
                </div>
              </template>
            </SidebarMenuRow>

            <ul v-if="visibleThreads(folder).length > 0" class="thread-list">
              <li v-for="(row, index) in visibleThreads(folder)" :key="row.threadId" class="thread-row-item">
                <SidebarChatRow v-bind="rowProps(row, 'project', folder.projectName, index)" />
              </li>
            </ul>

            <SidebarMenuRow v-else-if="!isCollapsed(folder.projectName)" as="p" class="project-empty-row">
              <template #left>
                <span class="project-empty-spacer" />
              </template>
              <span class="project-empty">{{ folder.total > 0 ? 'No older chats' : 'No chats yet' }}</span>
            </SidebarMenuRow>

            <SidebarMenuRow v-if="hasHiddenThreads(folder) || canShowFewer(folder)" class="thread-show-more-row">
              <template #left>
                <span class="thread-show-more-spacer" />
              </template>
              <div class="thread-show-more-actions">
                <button v-if="hasHiddenThreads(folder)" class="thread-show-more-button" type="button" @click="showMoreThreads(folder.projectName)">
                  Show more
                </button>
                <button v-if="canShowFewer(folder)" class="thread-show-more-button" type="button" @click="showFewerThreads(folder.projectName)">
                  Show fewer
                </button>
              </div>
            </SidebarMenuRow>
          </article>
        </div>
      </section>
    </template>

    <BottomSheet
      v-if="isMobile"
      :open="rowMenuRow !== null"
      :title="rowMenuRow?.title ?? 'Chat'"
      @update:open="(open) => { if (!open) closeRowMenu() }"
    >
      <div v-if="rowMenuRow" class="thread-row-menu">
        <button type="button" class="thread-row-menu-item" @click="onRowMenuRename">
          <IconTablerFilePencil class="thread-row-menu-icon" />
          <span>Rename</span>
        </button>
        <button type="button" class="thread-row-menu-item" @click="onRowMenuPin">
          <IconTablerPin class="thread-row-menu-icon" />
          <span>{{ isPinned(rowMenuRow.threadId) ? 'Unpin' : 'Pin' }}</span>
        </button>
        <button type="button" class="thread-row-menu-item" data-danger="true" @click="onRowMenuArchive">
          <IconTablerArchive class="thread-row-menu-icon" />
          <span>{{ rowMenuArchiveConfirm ? 'Tap again to archive' : 'Archive' }}</span>
        </button>
        <button type="button" class="thread-row-menu-item" data-danger="true" :disabled="deleteBusy !== null" @click="onRowMenuDelete">
          <Trash2 class="thread-row-menu-icon" />
          <span>{{ deleteBusy === 'deleting' ? 'Deleting…' : rowMenuDeleteConfirm ? deleteConfirmWords('tap', channelNames[rowMenuRow.threadId]) : 'Delete chat' }}</span>
        </button>
      </div>
      <!-- Why the chat is still here, where Jo tapped Delete, with what he can do about it. -->
      <div v-if="rowMenuRow && rowMenuRefusal" class="thread-row-menu-refusal" role="alert" data-delete-refusal>
        <p>{{ rowMenuRefusal.message }}</p>
        <button v-if="rowMenuRefusal.remedy === 'stop'" type="button" class="thread-row-menu-remedy" :disabled="deleteBusy !== null" @click="onRowMenuStopAndDelete">
          {{ deleteBusy === 'stopping' ? 'Stopping…' : 'Stop and delete' }}
        </button>
        <button v-else-if="rowMenuRefusal.remedy === 'archive'" type="button" class="thread-row-menu-remedy" @click="onRowMenuArchiveInstead">
          Archive instead
        </button>
      </div>
    </BottomSheet>
    <!-- Phones: a chat archived here can come back for a few seconds. -->
    <InboxUndoToast v-if="isMobile" class="chats-undo" :offer="archiveUndoOffer(archived)" @undo="undoArchive" @expire="archived = null" />
  </section>
</template>

<script lang="ts">
import { shallowRef } from 'vue'
import { RECENT_CHAT_LIMIT } from '../../utils/chatsView'

/**
 * How many chats Recent lists. It lives outside the list, which closes each time Jo opens a chat,
 * so Show more holds until the app reloads, and the Chats page reopens where it was scrolled.
 */
const recentLimit = shallowRef(RECENT_CHAT_LIMIT)
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import { CircleAlert, LoaderCircle, Trash2 } from '@lucide/vue'
import type { ChatsLanding } from '../../utils/voiceLanding'
import type { VoiceMicStatus } from '../../utils/voiceMic'
import VoiceNote from '../content/VoiceNote.vue'
import { useMobile } from '../../composables/useMobile'
import { useRelativeTimeClock } from '../../composables/useRelativeTimeClock'
import { readThreadSummaryOnce } from '../../api/threadSummaryCache'
import { togglePinIntent, type SetThreadPinnedIntent } from '../../utils/pinnedThreads'
import type { UiProjectGroup, UiThread } from '../../types/codex'
import { deleteConfirmWords, type DeleteRefusal } from '../../utils/chatDelete'
import { hasPrimaryModifier, SHORTCUT_PLATFORM, shortcutLabel } from '../../utils/shortcutKeys'
import type { ChatActivityInput } from '../../utils/notificationActivity'
import {
  buildChatsView,
  chatRowLine,
  filterChatRows,
  folderCountParts,
  mergeSubsetOrder,
  nextRecentLimit,
  sessionRows,
  type ChatRow,
  type ChatsFilter,
  type ChatsFolder,
  type RecentStep,
} from '../../utils/chatsView'
import IconTablerArchive from '../icons/IconTablerArchive.vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'
import IconTablerChevronRight from '../icons/IconTablerChevronRight.vue'
import IconTablerDots from '../icons/IconTablerDots.vue'
import IconTablerFilePencil from '../icons/IconTablerFilePencil.vue'
import IconTablerFolder from '../icons/IconTablerFolder.vue'
import IconTablerFolderOpen from '../icons/IconTablerFolderOpen.vue'
import IconTablerPin from '../icons/IconTablerPin.vue'
import DictationField from '../content/DictationField.vue'
import ThreadHelpers from '../content/ThreadHelpers.vue'
import InboxUndoToast from '../content/inbox/InboxUndoToast.vue'
import BottomSheet from '../ui/sheet/BottomSheet.vue'
import { archivedChat, archiveUndoOffer, undoArchivePins, type ArchivedChat } from './archiveUndo'
import SidebarChatRow from './SidebarChatRow.vue'
import SidebarMenuRow from './SidebarMenuRow.vue'

/**
 * The Chats list, Duet's way (see chatsView.ts): Needs you, Unread, Running, Pinned and Recent,
 * then the other chats in their collapsible folders, each with its counts. The desktop sidebar shows it as
 * rows; the phone's Chats tab shows each section as a card.
 */
const props = defineProps<{
  groups: UiProjectGroup[]
  projectDisplayNameById: Record<string, string>
  pinnedThreadIds: string[]
  /** How each chat is doing: waiting on Jo, replying (and its step), finished, unread. */
  chatActivity: ChatActivityInput
  /** Each chat's open decision card. */
  decisions: Record<string, { title: string; at: string }>
  /** Channels' chats, by the channel's name: Chats never lists them. */
  channelNames: Record<string, string>
  /** Started tasks' chats. */
  taskThreadIds: string[]
  selectedThreadId: string
  isLoading: boolean
  showShortcutHints: boolean
  /**
   * A link or a voice command opened Chats on a section (`?activity=`): brought into view, with what
   * the voice command heard. `key` changes each time, so the same section can land twice.
   */
  landing?: (ChatsLanding & { key: number }) | null
  /** What Chats' voice command mic is doing, said at the top while it records or works. */
  micStatus?: VoiceMicStatus | null
  /**
   * The desktop sidebar's Sessions before Show all: the chats that need Jo, the unread ones, the ones
   * replying, his pinned chats and his 6 latest, in one list (sessionRows), without folders or section headers.
   */
  compact?: boolean
  /** Deletes a chat for good: null once it's gone, else why not and what Jo can do (chatDelete.ts). */
  deleteChat?: (threadId: string) => Promise<DeleteRefusal | null>
  /** Stop and delete, offered when a chat couldn't be deleted while it works. */
  stopAndDeleteChat?: (threadId: string) => Promise<DeleteRefusal | null>
}>()

const { isMobile } = useMobile()
const relativeTimeNow = useRelativeTimeClock()

const emit = defineEmits<{
  select: [threadId: string]
  'shortcut-threads-change': [threadIds: string[]]
  'set-thread-pinned': [intent: SetThreadPinnedIntent]
  'set-pinned-threads-order': [threadIds: string[]]
  archive: [threadId: string]
  /** Undo of an archive on a phone: the chat comes back. */
  unarchive: [threadId: string]
  'rename-thread': [payload: { threadId: string; name: string }]
  'start-new-thread': [projectName: string]
  'rename-project': [payload: { projectName: string; displayName: string }]
  'remove-project': [projectName: string]
  'reorder-project': [payload: { projectName: string; toIndex: number }]
  'reorder-thread': [payload: { threadId: string; toIndex: number; projectName?: string; threadIds?: string[] }]
  /** Send the Chats mic's last recording again, after it failed. */
  'retry-voice': []
}>()

type PendingProjectDrag = {
  projectName: string
  fromIndex: number
  startClientX: number
  startClientY: number
  pointerOffsetY: number
  groupLeft: number
  groupWidth: number
  groupHeight: number
  groupOuterHeight: number
}

type ActiveProjectDrag = {
  projectName: string
  fromIndex: number
  pointerOffsetY: number
  groupLeft: number
  groupWidth: number
  groupHeight: number
  groupOuterHeight: number
  ghostTop: number
  dropTargetIndexFull: number | null
}

type DragPointerSample = {
  clientX: number
  clientY: number
}

/** Rows that can be dragged into a new order: the pinned chats, and a folder's chats. */
type ThreadDragScope = 'pinned' | 'project'
type ThreadDropPosition = 'before' | 'after'
type ThreadViewMode = 'project' | 'chronological'

type ActiveThreadDrag = {
  threadId: string
  scopeKey: string
  projectName: string
}

type ThreadDropTarget = {
  scopeKey: string
  index: number
  position: ThreadDropPosition
}

const VIEW_MODE_OPTIONS: Array<{ value: ThreadViewMode; label: string }> = [
  { value: 'project', label: 'By folder' },
  { value: 'chronological', label: 'Newest first' },
]

const DRAG_START_THRESHOLD_PX = 4
const PROJECT_GROUP_EXPANDED_GAP_PX = 6
/** Chats shown per folder; "Show more" reveals one more page at a time. */
const THREAD_PAGE_SIZE = 5
const visibleLimitByProject = ref<Record<string, number>>({})
const treeRootRef = ref<HTMLElement | null>(null)
/** Folders Jo opened. They start closed: Recent holds the latest chats, a folder the older ones. */
const openFolders = ref<Record<string, boolean>>({})
const pinnedThreadIds = computed(() => normalizeThreadIdArray(props.pinnedThreadIds))
const archiveConfirmThreadId = ref('')
const renamingThreadId = ref('')
const threadRenameDraft = ref('')
const threadStatusFilter = ref<ChatsFilter>('all')
const retainedUnreadThreadIds = ref<string[]>([])
/** Phones: the chat archived last, while its Undo is on offer. */
const archived = ref<ArchivedChat | null>(null)
let archiveCount = 0
/** Chats archived here that leave the list at once, before the archive comes back from CodexUI. */
const leavingThreadIds = ref<string[]>([])
const openProjectMenuId = ref('')
const projectMenuMode = ref<'actions' | 'rename'>('actions')
const projectRenameDraft = ref('')
const groupsContainerRef = ref<HTMLElement | null>(null)
const pendingProjectDrag = ref<PendingProjectDrag | null>(null)
const activeProjectDrag = ref<ActiveProjectDrag | null>(null)
const activeThreadDrag = ref<ActiveThreadDrag | null>(null)
const threadDropTarget = ref<ThreadDropTarget | null>(null)
let pendingDragPointerSample: DragPointerSample | null = null
let dragPointerRafId: number | null = null
const suppressNextProjectToggleId = ref('')
const measuredHeightByProject = ref<Record<string, number>>({})
const projectGroupElementByName = new Map<string, HTMLElement>()
const projectMenuWrapElementByName = new Map<string, HTMLElement>()
const projectNameByElement = new WeakMap<HTMLElement, string>()
const organizeMenuWrapRef = ref<HTMLElement | null>(null)
const isOrganizeMenuOpen = ref(false)
const THREAD_VIEW_MODE_STORAGE_KEY = 'codex-web-local.thread-view-mode.v1'
const threadViewMode = ref<ThreadViewMode>(loadThreadViewMode())
const projectGroupResizeObserver =
  typeof window !== 'undefined'
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          const element = entry.target as HTMLElement
          const projectName = projectNameByElement.get(element)
          if (!projectName) continue
          updateMeasuredProjectHeight(projectName, element)
        }
      })
    : null
const OPEN_FOLDERS_STORAGE_KEY = 'codex-web-local.open-folders.v1'
let pinnedThreadsHydrateToken = 0

function normalizeThreadIdArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const next: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const threadId = item.trim()
    if (threadId.length > 0 && !next.includes(threadId)) {
      next.push(threadId)
    }
  }
  return next
}

function loadOpenFolders(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(OPEN_FOLDERS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, boolean>
  } catch {
    return {}
  }
}

function loadThreadViewMode(): ThreadViewMode {
  if (typeof window === 'undefined') return 'project'

  const raw = window.localStorage.getItem(THREAD_VIEW_MODE_STORAGE_KEY)
  return raw === 'chronological' ? 'chronological' : 'project'
}

openFolders.value = loadOpenFolders()

watch(
  openFolders,
  (value) => {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(OPEN_FOLDERS_STORAGE_KEY, JSON.stringify(value))
  },
  { deep: true },
)

watch(threadViewMode, (value) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(THREAD_VIEW_MODE_STORAGE_KEY, value)
})

const threadById = computed(() => {
  const map = new Map<string, UiThread>()

  for (const group of props.groups) {
    for (const thread of group.threads) {
      map.set(thread.id, thread)
    }
  }

  return map
})

const pinnedThreadById = ref<Record<string, UiThread>>({})

const isChronologicalView = computed(() => threadViewMode.value === 'chronological')

const view = computed(() => buildChatsView({
  chats: props.chatActivity,
  groups: leavingThreadIds.value.length === 0
    ? props.groups
    : props.groups.map((group) => ({ ...group, threads: group.threads.filter((thread) => !leavingThreadIds.value.includes(thread.id)) })),
  pinnedThreadIds: pinnedThreadIds.value,
  pinnedThreads: pinnedThreadById.value,
  decisions: props.decisions,
  channelNames: props.channelNames,
  taskThreadIds: props.taskThreadIds,
  organize: isChronologicalView.value ? 'newest' : 'folders',
  recentLimit: recentLimit.value,
}))

const showsRecentPaging = computed(() => view.value.recentPaging.more > 0 || view.value.recentPaging.fewer)

/** The desktop sidebar's short Sessions list. */
const compactRows = computed(() => sessionRows(view.value))

/**
 * Show more lists the next 10 chats under Recent. Show fewer folds it back to 6 and keeps its row
 * where it was on screen, instead of leaving Jo far down the page. When the button pressed had
 * the focus and goes away, the focus moves to the row's other button.
 */
async function pageRecent(step: RecentStep, event: MouseEvent): Promise<void> {
  const button = event.currentTarget as HTMLElement
  const row = button.closest<HTMLElement>('[data-recent-paging]')
  const hadFocus = document.activeElement === button
  const top = row?.getBoundingClientRect().top ?? 0
  recentLimit.value = nextRecentLimit(recentLimit.value, step)
  await nextTick()
  if (!row?.isConnected) return
  const column = step === 'fewer' ? scrollingColumnOf(row) : null
  if (column) column.scrollTop += row.getBoundingClientRect().top - top
  if (hadFocus && !button.isConnected) row.querySelector('button')?.focus()
}

/** The column the list scrolls in: the phone's Chats page, or the desktop sidebar. */
function scrollingColumnOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (overflowY === 'auto' || overflowY === 'scroll') return at
  }
  return null
}

type ShownSection = { id: 'needs_you' | 'unread' | 'running' | 'pinned' | 'recent' | 'folders'; title: string; rows: ChatRow[] }

/** The section that lists the rest, and carries the list's options: Folders, or Recent when newest first. */
const browseSectionId = computed(() => isChronologicalView.value ? 'recent' : 'folders')

/** The sections with chats in them, top to bottom; the one listing the rest shows even when empty. */
const shownSections = computed<ShownSection[]>(() => ([
  { id: 'needs_you', title: 'Needs you', rows: view.value.needsYou },
  { id: 'unread', title: 'Unread', rows: view.value.unread },
  { id: 'running', title: 'Running', rows: view.value.running },
  { id: 'pinned', title: 'Pinned', rows: view.value.pinned },
  { id: 'recent', title: 'Recent', rows: view.value.recent },
  { id: 'folders', title: 'Folders', rows: [] },
] satisfies ShownSection[]).filter((section) => section.id === browseSectionId.value || (section.id !== 'folders' && section.rows.length > 0)))

/** Template refs set by hand: a plain `ref` inside the sections' v-for would collect an array. */
function elementOf(element: Element | ComponentPublicInstance | null): HTMLElement | null {
  if (element instanceof HTMLElement) return element
  return element && '$el' in element && element.$el instanceof HTMLElement ? element.$el : null
}

function setOrganizeMenuWrapRef(element: Element | ComponentPublicInstance | null): void {
  organizeMenuWrapRef.value = elementOf(element)
}

function setGroupsContainerRef(element: Element | ComponentPublicInstance | null): void {
  groupsContainerRef.value = elementOf(element)
}

const waitingThreadIdSet = computed(() => new Set(view.value.needsYou.map((row) => row.threadId)))

function currentUnreadThreadIds(): string[] {
  return filterChatRows(view.value, 'unread').map((row) => row.threadId)
}

function retainUnreadThreads(threadIds: string[]): void {
  const retained = new Set(retainedUnreadThreadIds.value)
  for (const threadId of threadIds) retained.add(threadId)
  if (retained.size === retainedUnreadThreadIds.value.length) return
  retainedUnreadThreadIds.value = [...retained]
}

watch(threadStatusFilter, (filter) => {
  retainedUnreadThreadIds.value = filter === 'unread' ? currentUnreadThreadIds() : []
})

watch(currentUnreadThreadIds, (threadIds) => {
  if (threadStatusFilter.value === 'unread') retainUnreadThreads(threadIds)
})

/** With a filter on, its chats in one list instead of the sections. */
const filteredRows = computed<ChatRow[]>(() => threadStatusFilter.value === 'all'
  ? []
  : filterChatRows(view.value, threadStatusFilter.value, new Set(retainedUnreadThreadIds.value)))

const isThreadFilterActive = computed(() => threadStatusFilter.value !== 'all')

/** ⌘⌥[ and ⌘⌥] on a Mac, Ctrl+Alt+[ and Ctrl+Alt+] elsewhere, cycle the filters. */
const filterShortcutHint = `${shortcutLabel('[', SHORTCUT_PLATFORM, { alt: true })} / ${shortcutLabel(']', SHORTCUT_PLATFORM, { alt: true })} cycles them`

function onStatusFilterShortcut(event: KeyboardEvent): void {
  if (!hasPrimaryModifier(event, SHORTCUT_PLATFORM) || !event.altKey || event.shiftKey) return
  if (event.code !== 'BracketLeft' && event.code !== 'BracketRight') return

  event.preventDefault()
  const filters: ChatsFilter[] = ['all', 'running', 'unread']
  const currentIndex = filters.indexOf(threadStatusFilter.value)
  const direction = event.code === 'BracketRight' ? 1 : -1
  setThreadStatusFilter(filters[(currentIndex + direction + filters.length) % filters.length])
}

function setThreadStatusFilter(filter: ChatsFilter): void {
  threadStatusFilter.value = filter
  isOrganizeMenuOpen.value = false
}

const threadStatusFilterOptions = computed<Array<{ value: ChatsFilter; label: string; count: number }>>(() => [
  { value: 'all', label: 'All chats', count: threadById.value.size },
  { value: 'running', label: 'Running', count: filterChatRows(view.value, 'running').length },
  { value: 'unread', label: 'Unread', count: filterChatRows(view.value, 'unread').length },
])

const filterLabel = computed(() => threadStatusFilter.value === 'running' ? 'Only chats running now' : 'Only unread chats')

const noMatchingThreadsLabel = computed(() => threadStatusFilter.value === 'running' ? 'No chats are running' : 'No unread chats')

/** ⌘1–9 (Ctrl+1–9 off a Mac), top to bottom as the list shows them. */
const activeShortcutThreadIds = computed<string[]>(() => {
  const rows = props.compact
    ? compactRows.value.map((entry) => entry.row)
    : isThreadFilterActive.value
    ? filteredRows.value
    : [
        ...shownSections.value.flatMap((section) => section.rows),
        ...(isChronologicalView.value ? [] : view.value.folders.flatMap((folder) => visibleThreads(folder))),
      ]
  return [...new Set(rows.map((row) => row.threadId))].slice(0, 9)
})

const projectedDropProjectIndex = computed<number | null>(() => {
  const drag = activeProjectDrag.value
  if (!drag || drag.dropTargetIndexFull === null || props.groups.length === 0) return null

  const boundedDropIndex = Math.max(0, Math.min(drag.dropTargetIndexFull, props.groups.length))
  const projectedIndex = boundedDropIndex > drag.fromIndex ? boundedDropIndex - 1 : boundedDropIndex
  const boundedProjectedIndex = Math.max(0, Math.min(projectedIndex, props.groups.length - 1))
  return boundedProjectedIndex === drag.fromIndex ? null : boundedProjectedIndex
})

const layoutProjectOrder = computed<string[]>(() => {
  const names = view.value.folders.map((folder) => folder.projectName)
  const drag = activeProjectDrag.value
  const projectedIndex = projectedDropProjectIndex.value

  if (!drag || projectedIndex === null) {
    return names
  }

  const next = [...names]
  const [movedProject] = next.splice(drag.fromIndex, 1)
  if (!movedProject) {
    return names
  }
  next.splice(projectedIndex, 0, movedProject)
  return next
})

const layoutTopByProject = computed<Record<string, number>>(() => {
  const topByProject: Record<string, number> = {}
  let currentTop = 0

  for (const projectName of layoutProjectOrder.value) {
    topByProject[projectName] = currentTop
    currentTop += getProjectOuterHeight(projectName)
  }

  return topByProject
})

const groupsContainerStyle = computed<Record<string, string>>(() => {
  let totalHeight = 0
  for (const projectName of layoutProjectOrder.value) {
    totalHeight += getProjectOuterHeight(projectName)
  }

  return {
    height: `${Math.max(0, totalHeight)}px`,
  }
})

function isPinned(threadId: string): boolean {
  return pinnedThreadIds.value.includes(threadId)
}

function getShortcutLabel(threadId: string): string {
  const index = activeShortcutThreadIds.value.indexOf(threadId)
  return index >= 0 && index < 9 ? shortcutLabel(String(index + 1), SHORTCUT_PLATFORM) : ''
}

function normalizeThreadLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** Where a row's chat lives, after its line: its folder, or a helper's parent. Nothing inside its own folder. */
function rowWhere(row: ChatRow, inFolder: boolean): string {
  if (row.kind === 'helper') return row.parentTitle
  if (inFolder || !row.projectName) return ''
  return getProjectDisplayName(row.projectName)
}

/** Everything a row shows and answers to; `scope` is where it can be dragged to a new place. */
function rowProps(row: ChatRow, scope: ThreadDragScope | null, projectName = '', index = 0) {
  const threadId = row.threadId
  const reorder = scope !== null && isThreadReorderEnabled()
  return {
    row,
    line: chatRowLine(row, relativeTimeNow.value),
    where: rowWhere(row, scope === 'project'),
    active: threadId === props.selectedThreadId,
    shortcut: props.showShortcutHints ? getShortcutLabel(threadId) : '',
    actions: row.thread !== null && row.kind !== 'helper',
    renaming: renamingThreadId.value === threadId,
    renameDraft: threadRenameDraft.value,
    'onUpdate:renameDraft': (value: string) => { threadRenameDraft.value = value },
    archiveConfirm: isArchiveConfirming(threadId),
    draggable: reorder,
    'data-thread-dragging': isThreadDragging(threadId),
    'data-thread-drop-position': scope ? getThreadDropPosition(scope, projectName, index) : null,
    onDragstart: (event: DragEvent) => { if (scope) onThreadDragStart(event, threadId, scope, projectName) },
    onDragover: (event: DragEvent) => { if (scope) onThreadDragOver(event, scope, projectName, index) },
    onDrop: (event: DragEvent) => { if (scope) onThreadDrop(event, scope, projectName) },
    onDragend: resetThreadDragState,
    onOpen: () => onSelect(threadId),
    onPin: () => togglePin(threadId),
    onRename: () => beginThreadRename(row),
    onRenameCommit: () => commitThreadRename(row),
    onRenameCancel: cancelThreadRename,
    onRenameBlur: () => { if (!renameDictating.value) commitThreadRename(row) },
    onRenameBusy: (busy: boolean) => onRenameDictation(row, busy),
    onArchive: () => onArchiveClick(row),
    deleteConfirm: !isMobile.value && deleteConfirmThreadId.value === threadId,
    channelName: props.channelNames[threadId],
    refusal: isMobile.value ? null : deleteRefusals.value[threadId] ?? null,
    deleting: deletingThreadId.value === threadId,
    onDelete: () => void onDeleteClick(row),
    onStopAndDelete: () => void stopAndDelete(row),
    onArchiveInstead: () => archiveInstead(row),
    onDismissRefusal: () => dismissRefusal(threadId),
    onMenu: () => openRowMenu(row),
    onLeave: () => onThreadRowLeave(threadId),
    onKeydown: (event: KeyboardEvent) => { if (scope) onThreadKeyDown(event, threadId, scope, projectName) },
  }
}

function cacheVisiblePinnedThreads(): void {
  const pinnedSet = new Set(pinnedThreadIds.value)
  const next: Record<string, UiThread> = {}
  let changed = false

  for (const threadId of pinnedThreadIds.value) {
    const visibleThread = threadById.value.get(threadId)
    const cachedThread = pinnedThreadById.value[threadId]
    const thread = visibleThread ?? cachedThread
    if (!thread) continue
    next[threadId] = thread
    if (pinnedThreadById.value[threadId] !== thread) changed = true
  }

  for (const threadId of Object.keys(pinnedThreadById.value)) {
    if (!pinnedSet.has(threadId)) {
      changed = true
      break
    }
  }

  if (changed || Object.keys(next).length !== Object.keys(pinnedThreadById.value).length) {
    pinnedThreadById.value = next
  }
}

async function hydratePinnedThreadSummaries(): Promise<void> {
  const token = ++pinnedThreadsHydrateToken
  cacheVisiblePinnedThreads()

  const missingThreadIds = pinnedThreadIds.value.filter(
    (threadId) => !threadById.value.has(threadId) && !pinnedThreadById.value[threadId],
  )
  if (missingThreadIds.length === 0) return

  const summaries = await Promise.all(
    missingThreadIds.map((threadId) => readThreadSummaryOnce(threadId)),
  )
  if (token !== pinnedThreadsHydrateToken) return

  const next = { ...pinnedThreadById.value }
  let changed = false
  for (const summary of summaries) {
    if (!summary || !pinnedThreadIds.value.includes(summary.id)) continue
    next[summary.id] = summary
    changed = true
  }
  if (changed) pinnedThreadById.value = next
}

function togglePin(threadId: string): void {
  emit('set-thread-pinned', togglePinIntent(threadId, pinnedThreadIds.value))
}

function onSelect(threadId: string): void {
  emit('select', threadId)
}

function beginThreadRename(row: ChatRow): void {
  archiveConfirmThreadId.value = ''
  renamingThreadId.value = row.threadId
  threadRenameDraft.value = row.title
  void nextTick(() => {
    const input = [...document.querySelectorAll<HTMLInputElement>('[data-thread-rename-input]')]
      .find((candidate) => candidate.dataset.threadRenameInput === row.threadId)
    input?.focus()
    input?.select()
  })
}

function cancelThreadRename(): void {
  renamingThreadId.value = ''
  threadRenameDraft.value = ''
}

/** The new name's mic is recording or transcribing: leaving the field doesn't save until it is done. */
const renameDictating = ref(false)

/** Words dictated after the field lost focus save once the mic is done. */
function onRenameDictation(row: ChatRow, busy: boolean): void {
  renameDictating.value = busy
  if (busy) return
  const input = document.querySelector(`[data-thread-rename-input="${CSS.escape(row.threadId)}"]`)
  if (document.activeElement !== input) commitThreadRename(row)
}

function commitThreadRename(row: ChatRow): void {
  if (renamingThreadId.value !== row.threadId) return
  const name = normalizeThreadLabel(threadRenameDraft.value)
  cancelThreadRename()
  if (!name || name === row.title) return
  emit('rename-thread', { threadId: row.threadId, name })
}

function isArchiveConfirming(threadId: string): boolean {
  return !isMobile.value && archiveConfirmThreadId.value === threadId
}

/** How long a chat archived here stays out of the list while CodexUI archives it. */
const LEAVING_MS = 8000

function archiveThread(row: ChatRow): void {
  const { threadId } = row
  archiveConfirmThreadId.value = ''
  if (isMobile.value) {
    archived.value = archivedChat(++archiveCount, threadId, row.title, pinnedThreadIds.value)
    leavingThreadIds.value = [...leavingThreadIds.value, threadId]
    setTimeout(() => { leavingThreadIds.value = leavingThreadIds.value.filter((id) => id !== threadId) }, LEAVING_MS)
  }
  if (isPinned(threadId)) {
    emit('set-thread-pinned', { threadId, pinned: false })
  }
  emit('archive', threadId)
}

/** Undo brings the chat back, pinned where it was if it was pinned. */
function undoArchive(): void {
  const last = archived.value
  if (!last) return
  archived.value = null
  leavingThreadIds.value = leavingThreadIds.value.filter((id) => id !== last.threadId)
  emit('unarchive', last.threadId)
  const pins = undoArchivePins(last, pinnedThreadIds.value)
  if (!pins) return
  emit('set-thread-pinned', pins.pin)
  if (pins.order) emit('set-pinned-threads-order', pins.order)
}

/** A phone archives with a swipe to the left, Undo on offer; a mouse clicks Archive twice. */
function onArchiveClick(row: ChatRow): void {
  if (isMobile.value) {
    archiveThread(row)
    return
  }

  if (archiveConfirmThreadId.value !== row.threadId) {
    archiveConfirmThreadId.value = row.threadId
    return
  }

  archiveThread(row)
}

/**
 * Phones: a long press on a row opens Rename, Pin, Archive and Delete in a sheet; archiving and
 * deleting take a second tap there.
 */
const rowMenuRow = ref<ChatRow | null>(null)
const rowMenuArchiveConfirm = ref(false)
const rowMenuDeleteConfirm = ref(false)

/** Why the chat in the row menu is still here after Delete, until the menu closes. */
const rowMenuRefusal = ref<DeleteRefusal | null>(null)

function openRowMenu(row: ChatRow): void {
  rowMenuArchiveConfirm.value = false
  rowMenuDeleteConfirm.value = false
  rowMenuRefusal.value = null
  rowMenuRow.value = row
}

function closeRowMenu(): void {
  rowMenuRow.value = null
  rowMenuArchiveConfirm.value = false
  rowMenuDeleteConfirm.value = false
  rowMenuRefusal.value = null
}

// ── Deleting ────────────────────────────────────────────────────────────

/** A delete under way, from the row menu or a desktop row: deleting, or stopping the chat first. */
const deleteBusy = ref<'deleting' | 'stopping' | null>(null)
const deletingThreadId = ref('')
/** With a mouse, Delete waits for a second click, as Archive does. */
const deleteConfirmThreadId = ref('')
/** Desktop rows a delete was refused for, with why: said under the row until dismissed. */
const deleteRefusals = ref<Record<string, DeleteRefusal>>({})

/**
 * Deletes the chat, or stops it and deletes it, and answers with why not. Its pin goes only once
 * it's gone, so a chat the server keeps stays pinned.
 */
async function runDelete(row: ChatRow, how: 'delete' | 'stop'): Promise<DeleteRefusal | null> {
  const remove = how === 'stop' ? props.stopAndDeleteChat : props.deleteChat
  if (!remove || deleteBusy.value) return null
  deleteBusy.value = how === 'stop' ? 'stopping' : 'deleting'
  deletingThreadId.value = row.threadId
  try {
    const refusal = await remove(row.threadId)
    if (!refusal && isPinned(row.threadId)) emit('set-thread-pinned', { threadId: row.threadId, pinned: false })
    return refusal
  } finally {
    deleteBusy.value = null
    deletingThreadId.value = ''
  }
}

async function onRowMenuDelete(): Promise<void> {
  const row = rowMenuRow.value
  if (!row) return
  if (!rowMenuDeleteConfirm.value) {
    rowMenuDeleteConfirm.value = true
    return
  }
  await finishRowMenuDelete(row, 'delete')
}

async function onRowMenuStopAndDelete(): Promise<void> {
  const row = rowMenuRow.value
  if (row) await finishRowMenuDelete(row, 'stop')
}

/** The row menu stays open while it deletes: closed once the chat is gone, else saying why. */
async function finishRowMenuDelete(row: ChatRow, how: 'delete' | 'stop'): Promise<void> {
  rowMenuRefusal.value = null
  const refusal = await runDelete(row, how)
  if (rowMenuRow.value?.threadId !== row.threadId) return
  if (refusal) {
    rowMenuDeleteConfirm.value = false
    rowMenuRefusal.value = refusal
  } else {
    closeRowMenu()
  }
}

function onRowMenuArchiveInstead(): void {
  const row = rowMenuRow.value
  if (!row) return
  closeRowMenu()
  archiveThread(row)
}

async function onDeleteClick(row: ChatRow): Promise<void> {
  if (deleteConfirmThreadId.value !== row.threadId) {
    archiveConfirmThreadId.value = ''
    deleteConfirmThreadId.value = row.threadId
    return
  }
  dismissRefusal(row.threadId)
  const refusal = await runDelete(row, 'delete')
  deleteConfirmThreadId.value = ''
  if (refusal) deleteRefusals.value = { ...deleteRefusals.value, [row.threadId]: refusal }
}

async function stopAndDelete(row: ChatRow): Promise<void> {
  const refusal = await runDelete(row, 'stop')
  dismissRefusal(row.threadId)
  if (refusal) deleteRefusals.value = { ...deleteRefusals.value, [row.threadId]: refusal }
}

function archiveInstead(row: ChatRow): void {
  dismissRefusal(row.threadId)
  archiveThread(row)
}

function dismissRefusal(threadId: string): void {
  if (!(threadId in deleteRefusals.value)) return
  const { [threadId]: _dismissed, ...rest } = deleteRefusals.value
  deleteRefusals.value = rest
}

// ── Landing ─────────────────────────────────────────────────────────────

/** The section a landing brings into view; unread chats show as the Unread filter's list instead. */
const LANDING_SECTIONS = { needs_you: 'needs_you', running: 'running', recent: 'recent' } as const

/** Whether the landing's section is empty, so a voice command's "Nothing needs you ✓" shows. */
const landingNoteShown = computed(() => {
  const focus = props.landing?.focus
  if (focus === 'needs_you') return view.value.needsYou.length === 0
  if (focus === 'running') return view.value.running.length === 0
  if (focus === 'recent') return view.value.recent.length === 0
  if (focus === 'unread') return filterChatRows(view.value, 'unread').length === 0
  return true
})

/** The section the last landing brought into view, marked until the landing ends. */
const landedSectionId = ref<string | null>(null)
/** A landing whose section is still to be brought into view: Chats was still loading when it came. */
let unscrolledLandingKey: number | null = null

watch(() => props.landing?.key, async () => {
  const landing = props.landing
  unscrolledLandingKey = null
  if (!landing) {
    landedSectionId.value = null
    return
  }
  setThreadStatusFilter(landing.focus === 'unread' ? 'unread' : 'all')
  await nextTick()
  // A phone's Chats page puts back where it was scrolled as it opens; land after that.
  await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })
  if (props.landing?.key !== landing.key) return
  const section = landing.focus in LANDING_SECTIONS ? LANDING_SECTIONS[landing.focus as keyof typeof LANDING_SECTIONS] : null
  landedSectionId.value = landing.focus === 'unread' ? 'filtered' : section
  unscrolledLandingKey = landing.key
  scrollToLanding()
}, { immediate: true })

/** Brings the landed section into view, or the top of Chats; waits while the section isn't shown yet. */
function scrollToLanding(): void {
  if (unscrolledLandingKey === null || props.landing?.key !== unscrolledLandingKey) return
  const sectionId = landedSectionId.value
  const target = sectionId ? treeRootRef.value?.querySelector<HTMLElement>(`[data-section="${sectionId}"]`) : null
  if (sectionId && !target) return
  unscrolledLandingKey = null
  ;(target ?? treeRootRef.value)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  target?.animate?.([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 2px transparent' }], { duration: 1800, easing: 'ease-out', delay: 250 })
}

// A link that came while the chats were loading lands once its section shows.
watch(() => [props.isLoading, props.groups.length, shownSections.value.map((entry) => entry.id).join()], () => {
  if (unscrolledLandingKey !== null) void nextTick(scrollToLanding)
}, { flush: 'post' })

function onRowMenuRename(): void {
  const row = rowMenuRow.value
  closeRowMenu()
  if (row) beginThreadRename(row)
}

function onRowMenuPin(): void {
  const row = rowMenuRow.value
  closeRowMenu()
  if (row) togglePin(row.threadId)
}

function onRowMenuArchive(): void {
  const row = rowMenuRow.value
  if (!row) return
  if (!rowMenuArchiveConfirm.value) {
    rowMenuArchiveConfirm.value = true
    return
  }
  closeRowMenu()
  archiveThread(row)
}

function getNewThreadButtonAriaLabel(projectName: string): string {
  return `New chat in ${getProjectDisplayName(projectName)}`
}

function onStartNewThread(projectName: string): void {
  emit('start-new-thread', projectName)
}

function onThreadRowLeave(threadId: string): void {
  if (archiveConfirmThreadId.value === threadId) {
    archiveConfirmThreadId.value = ''
  }
  if (deleteConfirmThreadId.value === threadId && deletingThreadId.value !== threadId) {
    deleteConfirmThreadId.value = ''
  }
}

function getThreadScopeKey(scope: ThreadDragScope, projectName: string): string {
  return scope === 'project' ? `project:${projectName}` : scope
}

function isThreadReorderEnabled(): boolean {
  return !isThreadFilterActive.value
}

/** The rows on show in a scope; a pinned chat listed under Needs you, Unread or Running is not among them. */
function getThreadIdsForScope(scope: ThreadDragScope, projectName: string): string[] {
  if (scope === 'pinned') return view.value.pinned.map((row) => row.threadId)
  const folder = view.value.folders.find((entry) => entry.projectName === projectName)
  return folder ? folder.rows.map((row) => row.threadId) : []
}

function reorderLocalThreadIds(threadIds: string[], fromIndex: number, toIndex: number): string[] {
  if (fromIndex < 0 || fromIndex >= threadIds.length || toIndex < 0 || toIndex >= threadIds.length) {
    return threadIds
  }
  if (fromIndex === toIndex) return threadIds

  const next = [...threadIds]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

function moveThreadInScope(scope: ThreadDragScope, projectName: string, threadId: string, toIndex: number): void {
  if (!isThreadReorderEnabled()) return

  const scopeThreadIds = getThreadIdsForScope(scope, projectName)
  const fromIndex = scopeThreadIds.indexOf(threadId)
  if (fromIndex < 0) return

  const clampedToIndex = Math.max(0, Math.min(toIndex, scopeThreadIds.length - 1))
  if (fromIndex === clampedToIndex) return

  if (scope === 'pinned') {
    // The server takes the whole pinned list; the ones listed elsewhere keep their places.
    emit(
      'set-pinned-threads-order',
      mergeSubsetOrder(pinnedThreadIds.value, reorderLocalThreadIds(scopeThreadIds, fromIndex, clampedToIndex)),
    )
    return
  }

  emit('reorder-thread', {
    threadId,
    toIndex: clampedToIndex,
    projectName,
    threadIds: scopeThreadIds,
  })
}

function onThreadDragStart(event: DragEvent, threadId: string, scope: ThreadDragScope, projectName: string): void {
  if (!isThreadReorderEnabled()) {
    event.preventDefault()
    return
  }

  activeThreadDrag.value = {
    threadId,
    scopeKey: getThreadScopeKey(scope, projectName),
    projectName,
  }
  threadDropTarget.value = null
  event.dataTransfer?.setData('text/plain', threadId)
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
  }
}

function onThreadDragOver(event: DragEvent, scope: ThreadDragScope, projectName: string, index: number): void {
  const drag = activeThreadDrag.value
  const scopeKey = getThreadScopeKey(scope, projectName)
  if (!drag || drag.scopeKey !== scopeKey) return

  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }

  const target = event.currentTarget
  const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : null
  const position: ThreadDropPosition = rect && event.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
  threadDropTarget.value = {
    scopeKey,
    index,
    position,
  }
}

function onThreadDrop(event: DragEvent, scope: ThreadDragScope, projectName: string): void {
  const drag = activeThreadDrag.value
  const target = threadDropTarget.value
  const scopeKey = getThreadScopeKey(scope, projectName)
  if (!drag || !target || drag.scopeKey !== scopeKey || target.scopeKey !== scopeKey) {
    resetThreadDragState()
    return
  }

  event.preventDefault()
  const scopeThreadIds = getThreadIdsForScope(scope, projectName)
  const fromIndex = scopeThreadIds.indexOf(drag.threadId)
  if (fromIndex < 0) {
    resetThreadDragState()
    return
  }

  const insertionIndex = target.index + (target.position === 'after' ? 1 : 0)
  const toIndex = insertionIndex > fromIndex ? insertionIndex - 1 : insertionIndex
  moveThreadInScope(scope, projectName, drag.threadId, toIndex)
  resetThreadDragState()
}

function resetThreadDragState(): void {
  activeThreadDrag.value = null
  threadDropTarget.value = null
}

function isThreadDragging(threadId: string): boolean {
  return activeThreadDrag.value?.threadId === threadId
}

function getThreadDropPosition(scope: ThreadDragScope, projectName: string, index: number): ThreadDropPosition | null {
  const target = threadDropTarget.value
  if (!target) return null
  if (target.scopeKey !== getThreadScopeKey(scope, projectName)) return null
  return target.index === index ? target.position : null
}

function onThreadKeyDown(event: KeyboardEvent, threadId: string, scope: ThreadDragScope, projectName: string): void {
  if (!event.altKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return

  const scopeThreadIds = getThreadIdsForScope(scope, projectName)
  const fromIndex = scopeThreadIds.indexOf(threadId)
  if (fromIndex < 0) return

  const delta = event.key === 'ArrowUp' ? -1 : 1
  const toIndex = Math.max(0, Math.min(fromIndex + delta, scopeThreadIds.length - 1))
  if (toIndex === fromIndex) return

  event.preventDefault()
  moveThreadInScope(scope, projectName, threadId, toIndex)
}

function getProjectDisplayName(projectName: string): string {
  return props.projectDisplayNameById[projectName] ?? projectName
}

/** Read aloud as "web-app, 1 running, 1 unread", without the folder's buttons. */
function folderAccessibleName(folder: ChatsFolder): string {
  return [getProjectDisplayName(folder.projectName), ...folderCountParts(folder.counts).map((part) => part.text)].join(', ')
}

function isProjectMenuOpen(projectName: string): boolean {
  return openProjectMenuId.value === projectName
}

function closeProjectMenu(): void {
  openProjectMenuId.value = ''
  projectMenuMode.value = 'actions'
  projectRenameDraft.value = ''
}

function toggleOrganizeMenu(): void {
  isOrganizeMenuOpen.value = !isOrganizeMenuOpen.value
}

function setThreadViewMode(mode: ThreadViewMode): void {
  threadViewMode.value = mode
  isOrganizeMenuOpen.value = false
}

function toggleProjectMenu(projectName: string): void {
  if (openProjectMenuId.value === projectName) {
    closeProjectMenu()
    return
  }

  openProjectMenuId.value = projectName
  projectMenuMode.value = 'actions'
  projectRenameDraft.value = getProjectDisplayName(projectName)
}

function openRenameProjectMenu(projectName: string): void {
  openProjectMenuId.value = projectName
  projectMenuMode.value = 'rename'
  projectRenameDraft.value = getProjectDisplayName(projectName)
}

function onProjectNameInput(projectName: string): void {
  emit('rename-project', {
    projectName,
    displayName: projectRenameDraft.value,
  })
}

function onRemoveProject(projectName: string): void {
  emit('remove-project', projectName)
  closeProjectMenu()
}

function onProjectHeaderKeyDown(event: KeyboardEvent, projectName: string): void {
  if (!event.altKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return

  const currentIndex = props.groups.findIndex((group) => group.projectName === projectName)
  if (currentIndex < 0) return

  const delta = event.key === 'ArrowUp' ? -1 : 1
  const targetIndex = Math.max(0, Math.min(currentIndex + delta, props.groups.length - 1))
  if (targetIndex === currentIndex) return

  event.preventDefault()
  emit('reorder-project', {
    projectName,
    toIndex: targetIndex,
  })
}

function visibleLimit(projectName: string): number {
  return visibleLimitByProject.value[projectName] ?? THREAD_PAGE_SIZE
}

function setVisibleLimit(projectName: string, limit: number): void {
  visibleLimitByProject.value = { ...visibleLimitByProject.value, [projectName]: limit }
}

function isCollapsed(projectName: string): boolean {
  return openFolders.value[projectName] !== true
}

function showMoreThreads(projectName: string): void {
  setVisibleLimit(projectName, visibleLimit(projectName) + THREAD_PAGE_SIZE)
}

function showFewerThreads(projectName: string): void {
  setVisibleLimit(projectName, THREAD_PAGE_SIZE)
}

function toggleProjectCollapse(projectName: string): void {
  if (suppressNextProjectToggleId.value === projectName) {
    suppressNextProjectToggleId.value = ''
    return
  }

  openFolders.value = {
    ...openFolders.value,
    [projectName]: isCollapsed(projectName),
  }
}

function getProjectOuterHeight(projectName: string): number {
  const measuredHeight = measuredHeightByProject.value[projectName] ?? 0
  const drag = activeProjectDrag.value
  const dragHeight = drag?.projectName === projectName ? drag.groupHeight : null
  const baseHeight = dragHeight ?? measuredHeight
  const gap = isCollapsed(projectName) ? 0 : PROJECT_GROUP_EXPANDED_GAP_PX
  return Math.max(0, baseHeight + gap)
}

function setProjectMenuWrapRef(projectName: string, element: Element | ComponentPublicInstance | null): void {
  const htmlElement = elementOf(element)
  if (htmlElement) {
    projectMenuWrapElementByName.set(projectName, htmlElement)
    return
  }

  projectMenuWrapElementByName.delete(projectName)
}

function isEventInsideOpenProjectMenu(event: Event): boolean {
  const projectName = openProjectMenuId.value
  if (!projectName) return false

  const openMenuWrapElement = projectMenuWrapElementByName.get(projectName)
  if (!openMenuWrapElement) return false

  const eventPath = typeof event.composedPath === 'function' ? event.composedPath() : []
  if (eventPath.includes(openMenuWrapElement)) return true

  const target = event.target
  return target instanceof Node ? openMenuWrapElement.contains(target) : false
}

function onProjectMenuPointerDown(event: PointerEvent): void {
  if (isOrganizeMenuOpen.value) {
    const organizeElement = organizeMenuWrapRef.value
    const eventPath = typeof event.composedPath === 'function' ? event.composedPath() : []
    const isInsideOrganizeMenu =
      !!organizeElement &&
      (eventPath.includes(organizeElement) || (event.target instanceof Node && organizeElement.contains(event.target)))

    if (!isInsideOrganizeMenu) {
      isOrganizeMenuOpen.value = false
    }
  }

  if (!openProjectMenuId.value) return
  if (isEventInsideOpenProjectMenu(event)) return
  closeProjectMenu()
}

function onProjectMenuFocusIn(event: FocusEvent): void {
  if (!openProjectMenuId.value) return
  if (isEventInsideOpenProjectMenu(event)) return
  closeProjectMenu()
}

function onWindowBlurForProjectMenu(): void {
  if (isOrganizeMenuOpen.value) {
    isOrganizeMenuOpen.value = false
  }
  if (!openProjectMenuId.value) return
  closeProjectMenu()
}

function bindProjectMenuDismissListeners(): void {
  window.addEventListener('pointerdown', onProjectMenuPointerDown, { capture: true })
  window.addEventListener('focusin', onProjectMenuFocusIn, { capture: true })
  window.addEventListener('blur', onWindowBlurForProjectMenu)
}

function unbindProjectMenuDismissListeners(): void {
  window.removeEventListener('pointerdown', onProjectMenuPointerDown, { capture: true })
  window.removeEventListener('focusin', onProjectMenuFocusIn, { capture: true })
  window.removeEventListener('blur', onWindowBlurForProjectMenu)
}

function updateMeasuredProjectHeight(projectName: string, element: HTMLElement): void {
  const nextHeight = element.getBoundingClientRect().height
  if (!Number.isFinite(nextHeight) || nextHeight <= 0) return

  const previousHeight = measuredHeightByProject.value[projectName]
  if (previousHeight !== undefined && Math.abs(previousHeight - nextHeight) < 0.5) {
    return
  }

  measuredHeightByProject.value = {
    ...measuredHeightByProject.value,
    [projectName]: nextHeight,
  }
}

function setProjectGroupRef(projectName: string, element: Element | ComponentPublicInstance | null): void {
  const previousElement = projectGroupElementByName.get(projectName)
  if (previousElement && previousElement !== element && projectGroupResizeObserver) {
    projectGroupResizeObserver.unobserve(previousElement)
  }

  const htmlElement = elementOf(element)
  if (htmlElement) {
    projectGroupElementByName.set(projectName, htmlElement)
    projectNameByElement.set(htmlElement, projectName)
    updateMeasuredProjectHeight(projectName, htmlElement)
    projectGroupResizeObserver?.observe(htmlElement)
    return
  }

  if (previousElement) {
    projectGroupResizeObserver?.unobserve(previousElement)
  }

  projectGroupElementByName.delete(projectName)
}

function onProjectHandlePointerDown(event: PointerEvent, projectName: string): void {
  if (event.button !== 0) return
  if (pendingProjectDrag.value || activeProjectDrag.value) return

  const fromIndex = props.groups.findIndex((group) => group.projectName === projectName)
  const projectGroupElement = projectGroupElementByName.get(projectName)
  if (fromIndex < 0 || !projectGroupElement) return

  const groupRect = projectGroupElement.getBoundingClientRect()
  const groupGap = isCollapsed(projectName) ? 0 : PROJECT_GROUP_EXPANDED_GAP_PX
  pendingProjectDrag.value = {
    projectName,
    fromIndex,
    startClientX: event.clientX,
    startClientY: event.clientY,
    pointerOffsetY: event.clientY - groupRect.top,
    groupLeft: groupRect.left,
    groupWidth: groupRect.width,
    groupHeight: groupRect.height,
    groupOuterHeight: groupRect.height + groupGap,
  }

  event.preventDefault()
  bindProjectDragListeners()
}

function bindProjectDragListeners(): void {
  window.addEventListener('pointermove', onProjectDragPointerMove, { passive: false })
  window.addEventListener('pointerup', onProjectDragPointerUp)
  window.addEventListener('pointercancel', onProjectDragPointerCancel)
  window.addEventListener('keydown', onProjectDragKeyDown)
}

function unbindProjectDragListeners(): void {
  window.removeEventListener('pointermove', onProjectDragPointerMove)
  window.removeEventListener('pointerup', onProjectDragPointerUp)
  window.removeEventListener('pointercancel', onProjectDragPointerCancel)
  window.removeEventListener('keydown', onProjectDragKeyDown)
}

function onProjectDragPointerMove(event: PointerEvent): void {
  if (!pendingProjectDrag.value && !activeProjectDrag.value) return
  event.preventDefault()
  pendingDragPointerSample = {
    clientX: event.clientX,
    clientY: event.clientY,
  }
  scheduleProjectDragPointerFrame()
}

function onProjectDragPointerUp(event: PointerEvent): void {
  processProjectDragPointerSample({
    clientX: event.clientX,
    clientY: event.clientY,
  })

  const drag = activeProjectDrag.value
  if (drag && projectedDropProjectIndex.value !== null) {
    const currentProjectIndex = props.groups.findIndex((group) => group.projectName === drag.projectName)
    if (currentProjectIndex >= 0) {
      const toIndex = projectedDropProjectIndex.value
      if (toIndex !== currentProjectIndex) {
        emit('reorder-project', {
          projectName: drag.projectName,
          toIndex,
        })
      }
    }
  }

  resetProjectDragState()
}

function onProjectDragPointerCancel(): void {
  resetProjectDragState()
}

function onProjectDragKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (!pendingProjectDrag.value && !activeProjectDrag.value) return

  event.preventDefault()
  resetProjectDragState()
}

function resetProjectDragState(): void {
  if (dragPointerRafId !== null) {
    window.cancelAnimationFrame(dragPointerRafId)
    dragPointerRafId = null
  }
  pendingDragPointerSample = null
  pendingProjectDrag.value = null
  activeProjectDrag.value = null
  suppressNextProjectToggleId.value = ''
  unbindProjectDragListeners()
}

function scheduleProjectDragPointerFrame(): void {
  if (dragPointerRafId !== null) return

  dragPointerRafId = window.requestAnimationFrame(() => {
    dragPointerRafId = null
    if (!pendingDragPointerSample) return

    const sample = pendingDragPointerSample
    pendingDragPointerSample = null
    processProjectDragPointerSample(sample)
  })
}

function processProjectDragPointerSample(sample: DragPointerSample): void {
  const pending = pendingProjectDrag.value
  if (!activeProjectDrag.value && pending) {
    const deltaX = sample.clientX - pending.startClientX
    const deltaY = sample.clientY - pending.startClientY
    const distance = Math.hypot(deltaX, deltaY)
    if (distance < DRAG_START_THRESHOLD_PX) {
      return
    }

    closeProjectMenu()
    suppressNextProjectToggleId.value = pending.projectName
    activeProjectDrag.value = {
      projectName: pending.projectName,
      fromIndex: pending.fromIndex,
      pointerOffsetY: pending.pointerOffsetY,
      groupLeft: pending.groupLeft,
      groupWidth: pending.groupWidth,
      groupHeight: pending.groupHeight,
      groupOuterHeight: pending.groupOuterHeight,
      ghostTop: sample.clientY - pending.pointerOffsetY,
      dropTargetIndexFull: null,
    }
  }

  if (!activeProjectDrag.value) return
  updateProjectDropTarget(sample)
}

function updateProjectDropTarget(sample: DragPointerSample): void {
  const drag = activeProjectDrag.value
  if (!drag) return

  drag.ghostTop = sample.clientY - drag.pointerOffsetY
  if (!isPointerInProjectDropZone(sample)) {
    drag.dropTargetIndexFull = null
    return
  }

  const cursorY = sample.clientY
  const groupsContainer = groupsContainerRef.value
  if (!groupsContainer) {
    drag.dropTargetIndexFull = null
    return
  }

  const containerRect = groupsContainer.getBoundingClientRect()
  const projectIndexByName = new Map(props.groups.map((group, index) => [group.projectName, index]))
  const nonDraggedProjectNames = props.groups
    .map((group) => group.projectName)
    .filter((projectName) => projectName !== drag.projectName)

  let accumulatedTop = 0
  let nextDropTarget = props.groups.length

  for (const projectName of nonDraggedProjectNames) {
    const originalIndex = projectIndexByName.get(projectName)
    if (originalIndex === undefined) continue

    const groupOuterHeight = getProjectOuterHeight(projectName)
    const groupMiddleY = containerRect.top + accumulatedTop + groupOuterHeight / 2
    if (cursorY < groupMiddleY) {
      nextDropTarget = originalIndex
      break
    }

    accumulatedTop += groupOuterHeight
  }

  drag.dropTargetIndexFull = nextDropTarget
}

function isPointerInProjectDropZone(sample: DragPointerSample): boolean {
  const groupsContainer = groupsContainerRef.value
  if (!groupsContainer) return false

  const bounds = groupsContainer.getBoundingClientRect()
  const xInBounds = sample.clientX >= bounds.left && sample.clientX <= bounds.right
  const yInBounds = sample.clientY >= bounds.top - 32 && sample.clientY <= bounds.bottom + 32
  return xInBounds && yInBounds
}

function isDraggingProject(projectName: string): boolean {
  return activeProjectDrag.value?.projectName === projectName
}

function projectGroupStyle(projectName: string): Record<string, string> | undefined {
  const drag = activeProjectDrag.value
  const targetTop = layoutTopByProject.value[projectName] ?? 0
  const shouldElevateForMenu = openProjectMenuId.value === projectName

  if (!drag || drag.projectName !== projectName) {
    return {
      position: 'absolute',
      top: '0',
      left: '0',
      right: '0',
      zIndex: shouldElevateForMenu ? '40' : '1',
      transform: `translate3d(0, ${targetTop}px, 0)`,
      willChange: 'transform',
      transition: 'transform 180ms ease',
    }
  }

  return {
    position: 'fixed',
    top: '0',
    left: `${drag.groupLeft}px`,
    width: `${drag.groupWidth}px`,
    height: `${drag.groupHeight}px`,
    zIndex: '50',
    pointerEvents: 'none',
    transform: `translate3d(0, ${drag.ghostTop}px, 0)`,
    willChange: 'transform',
    transition: 'transform 0ms linear',
  }
}

/** A folder's older chats on show: none while it is closed, a page at a time while open. */
function visibleThreads(folder: ChatsFolder): ChatRow[] {
  if (isCollapsed(folder.projectName)) return []
  return folder.rows.slice(0, visibleLimit(folder.projectName))
}

function hasHiddenThreads(folder: ChatsFolder): boolean {
  return !isCollapsed(folder.projectName) && folder.rows.length > visibleLimit(folder.projectName)
}

function canShowFewer(folder: ChatsFolder): boolean {
  if (isCollapsed(folder.projectName)) return false
  return visibleLimit(folder.projectName) > THREAD_PAGE_SIZE && folder.rows.length > THREAD_PAGE_SIZE
}

// A chat opened elsewhere (search, a push, a link) shows in the list: its folder opens to the
// page that holds it, and a filter that hides it turns off. Its folder stays as Jo leaves it later.
// A channel's chat lives in its channel, never in this list, so opening it changes nothing here.
watch(
  () => props.selectedThreadId,
  (threadId) => {
    if (!threadId || props.channelNames[threadId] !== undefined) return
    if (isThreadFilterActive.value && !filteredRows.value.some((row) => row.threadId === threadId)) setThreadStatusFilter('all')
    const folder = view.value.folders.find((entry) => entry.rows.some((row) => row.threadId === threadId))
    if (folder) {
      if (isCollapsed(folder.projectName)) openFolders.value = { ...openFolders.value, [folder.projectName]: true }
      const index = folder.rows.findIndex((row) => row.threadId === threadId)
      if (index >= visibleLimit(folder.projectName)) {
        setVisibleLimit(folder.projectName, Math.ceil((index + 1) / THREAD_PAGE_SIZE) * THREAD_PAGE_SIZE)
      }
    }
    void nextTick(() => {
      if (props.selectedThreadId !== threadId) return
      treeRootRef.value?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(threadId)}"]`)?.scrollIntoView({ block: 'nearest' })
    })
  },
  { immediate: true },
)

watch(
  () => props.groups.map((group) => group.projectName),
  (projectNames) => {
    const dragProjectName = activeProjectDrag.value?.projectName ?? pendingProjectDrag.value?.projectName ?? ''
    if (dragProjectName && !props.groups.some((group) => group.projectName === dragProjectName)) {
      resetProjectDragState()
    }

    const projectNameSet = new Set(projectNames)
    const nextMeasuredHeights = Object.fromEntries(
      Object.entries(measuredHeightByProject.value).filter(([projectName]) => projectNameSet.has(projectName)),
    ) as Record<string, number>

    if (Object.keys(nextMeasuredHeights).length !== Object.keys(measuredHeightByProject.value).length) {
      measuredHeightByProject.value = nextMeasuredHeights
    }
  },
)

watch(
  [pinnedThreadIds, () => props.groups],
  () => {
    void hydratePinnedThreadSummaries()
  },
  { immediate: true },
)

watch(
  activeShortcutThreadIds,
  (threadIds) => emit('shortcut-threads-change', [...threadIds]),
  { immediate: true, flush: 'sync' },
)

const hasOpenDismissableMenu = computed(() => isOrganizeMenuOpen.value || openProjectMenuId.value !== '')

watch(hasOpenDismissableMenu, (isOpen) => {
  if (isOpen) {
    bindProjectMenuDismissListeners()
    return
  }

  unbindProjectMenuDismissListeners()
})

onMounted(() => {
  window.addEventListener('keydown', onStatusFilterShortcut)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onStatusFilterShortcut)
  for (const element of projectGroupElementByName.values()) {
    projectGroupResizeObserver?.unobserve(element)
  }
  projectGroupElementByName.clear()
  projectMenuWrapElementByName.clear()
  unbindProjectMenuDismissListeners()
  resetThreadDragState()
  resetProjectDragState()
})
</script>

<style scoped>
@reference "tailwindcss";

/*
 * The Chats list in Claude Duet's style: sections led by what needs Jo, rounded rows with a soft
 * pill for the open chat, quiet labels, and the inbox's status marks. On a phone each section is
 * a card, as Duet's Sessions screen draws them.
 */
.thread-tree-root {
  @apply flex flex-col;
}

.chats-section {
  @apply flex flex-col;
}

.chats-section-header {
  @apply flex items-center justify-between gap-2 px-2.5 pb-1 pt-3;
  min-height: 2rem;
}

.chats-section-title {
  @apply m-0 select-none text-[13px] font-medium leading-5;
  color: var(--text-tertiary);
}

.chats-mic-status,
.chats-landing-note {
  margin: 4px 6px 8px;
}

.chats-mic-status {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 6px 4px 12px;
  border-radius: 18px;
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 18px;
}

.chats-mic-status-text {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}

.chats-mic-status-icon {
  width: 16px;
  height: 16px;
  flex: none;
}

.chats-mic-status-icon.is-spinning {
  animation: chats-mic-spin 900ms linear infinite;
}

.chats-mic-status.is-error .chats-mic-status-icon {
  color: var(--status-danger);
}

.chats-mic-status-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: var(--radius-pill);
  background: #e5484d;
  animation: chats-mic-blink 1200ms ease-in-out infinite;
}

.chats-mic-status-retry {
  min-height: 36px;
  flex: none;
  padding: 0 10px;
  color: var(--text-primary);
  font-weight: 600;
}

@keyframes chats-mic-spin {
  to { transform: rotate(360deg); }
}

@keyframes chats-mic-blink {
  50% { opacity: 0.25; }
}

@media (prefers-reduced-motion: reduce) {
  .chats-mic-status-icon.is-spinning,
  .chats-mic-status-dot {
    animation: none;
  }
}

/* A phone's 44 px targets. */
.thread-tree-root.is-phone .chats-mic-status {
  min-height: 44px;
  margin: 4px 0 10px;
  padding-left: 16px;
  border-radius: 22px;
  font-size: 15px;
  line-height: 20px;
}

.thread-tree-root.is-phone .chats-mic-status-retry {
  min-height: 44px;
}

.chats-filter {
  @apply mx-1.5 mb-1 mt-2 flex items-center justify-between gap-2 rounded-full py-1 pl-3.5 pr-1 text-[13px] font-medium leading-5;
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
  color: var(--text-secondary);
}

.chats-filter-clear {
  @apply rounded-full px-3 py-1 text-[13px] font-medium;
  background: var(--text-primary);
  color: var(--content-bg);
}

.chats-section-list .chat-row-helpers {
  margin-top: -2px;
}

.organize-menu-wrap {
  @apply relative;
}

.organize-menu-trigger,
.thread-start-button,
.project-menu-trigger {
  @apply flex h-7 w-7 items-center justify-center rounded-full p-0 transition;
  color: var(--text-tertiary);
}

.organize-menu-trigger:hover,
.thread-start-button:hover,
.project-menu-trigger:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* Menus float as small cards, like the composer's popovers. */
.organize-menu-panel,
.project-menu-panel {
  @apply absolute right-0 top-full z-30 mt-1 flex min-w-48 flex-col gap-0.5 p-1.5;
  border-radius: 14px;
  background: var(--surface-card);
  box-shadow: var(--shadow-popover);
  color: var(--text-primary);
}

.organize-menu-title,
.project-menu-label {
  @apply px-2.5 pb-0.5 pt-1 text-xs;
  color: var(--text-tertiary);
}

.organize-menu-item,
.project-menu-item {
  @apply flex w-full items-center justify-between rounded-[10px] px-2.5 py-1.5 text-left text-sm leading-6;
  color: var(--text-primary);
}

.organize-menu-item:hover,
.project-menu-item:hover {
  background: var(--surface-hover);
}

.organize-menu-item[data-active='true'] {
  background: var(--surface-active);
}

.organize-menu-count {
  @apply tabular-nums;
  color: var(--text-tertiary);
}

.project-menu-item-danger {
  color: var(--status-danger);
}

.project-menu-item-danger:hover {
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
}

.project-menu-input {
  @apply mx-1 mb-1;
}

.project-menu-input :deep([data-dictation-target]) {
  @apply h-auto rounded-[10px] border-0 py-1.5 pl-2.5 pr-9 text-sm leading-6 outline-none;
  background: var(--surface-muted);
  color: var(--text-primary);
}

.project-menu-input :deep([data-dictation-target]:focus-visible) {
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.project-menu-input :deep(.dictation-field-mic) {
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
}

.thread-tree-loading,
.thread-tree-no-results {
  @apply px-2.5 py-2 text-sm leading-6;
  color: var(--text-tertiary);
}

.thread-tree-groups {
  @apply relative pr-0.5;
}

.project-group {
  @apply m-0 transition-shadow;
}

.project-group[data-dragging='true'] {
  border-radius: 14px;
  background: var(--sidebar-bg);
  box-shadow: var(--shadow-float);
}

.project-header-row {
  @apply mt-1 cursor-pointer;
  min-height: 2.125rem;
  border-radius: 12px;
}

.project-header-row:hover {
  background: var(--sidebar-row-hover);
}

.project-header-row:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}

.project-main-button {
  @apply flex min-h-5 w-full min-w-0 cursor-grab flex-col items-start justify-center rounded px-0 py-0 text-left;
  touch-action: none;
}

.project-main-button[data-dragging-handle='true'] {
  @apply cursor-grabbing;
}

.project-icon-stack {
  @apply relative flex h-4 w-4 items-center justify-center;
  color: var(--text-tertiary);
}

.project-icon-folder {
  @apply absolute inset-0 flex items-center justify-center opacity-100;
}

.project-icon-chevron {
  @apply absolute inset-0 hidden items-center justify-center opacity-0;
}

.project-title {
  @apply max-w-full select-none truncate text-[13.5px] font-semibold leading-6;
  color: var(--text-secondary);
}

/* "1 needs you · 2 running · 3 unread": what the folder holds, in the inbox's colours. */
.project-counts {
  @apply -mt-0.5 block max-w-full truncate pb-0.5 text-xs leading-4;
  color: var(--text-tertiary);
}

.project-counts [data-tone='attention'] {
  color: var(--status-attention);
  font-weight: 600;
}

.project-counts [data-tone='working'] {
  color: var(--status-working);
}

.project-menu-wrap {
  @apply relative;
}

.project-hover-controls {
  @apply flex items-center gap-0.5;
}

/* With a mouse, a folder's menu and new-chat buttons stay quiet until the pointer reaches them. */
@media (hover: hover) and (pointer: fine) {
  .project-header-row:not(:hover):not(:focus-within):not(:has(.project-menu-panel)) :is(.project-menu-trigger, .thread-start-button) {
    color: var(--text-faint);
  }
}

.project-empty-row {
  @apply cursor-default;
}

.project-empty-spacer {
  @apply block h-4 w-4;
}

.project-empty {
  @apply text-sm leading-6;
  color: var(--text-faint);
}

.thread-list {
  @apply m-0 flex list-none flex-col gap-0.5 p-0;
}

.project-group > .thread-list {
  @apply mt-0.5;
}

.thread-row-item {
  @apply m-0;
}

.thread-icon {
  @apply h-4 w-4;
}

.thread-show-more-row {
  @apply mt-0.5;
}

.thread-show-more-spacer {
  @apply block h-4 w-4;
}

.thread-show-more-actions {
  @apply flex items-center gap-1;
}

.thread-show-more-button {
  @apply block rounded-full px-2 py-0.5 text-[13px] font-normal leading-6 transition;
  color: var(--text-tertiary);
}

.thread-show-more-button:hover {
  background: var(--sidebar-row-hover);
  color: var(--text-primary);
}

.project-header-row:hover .project-icon-folder {
  @apply opacity-0;
}

.project-header-row:hover .project-icon-chevron {
  @apply flex opacity-100;
}

.thread-row-menu {
  @apply flex flex-col overflow-hidden;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.thread-row-menu-item {
  @apply flex items-center gap-3 px-4 text-left;
  min-height: 52px;
  color: var(--text-primary);
  font-size: 16px;
}

.thread-row-menu-item + .thread-row-menu-item {
  border-top: 1px solid var(--border-subtle);
}

.thread-row-menu-item:active {
  background: var(--surface-hover);
}

.thread-row-menu-item[data-danger='true'] {
  color: var(--status-danger);
}

.thread-row-menu-icon {
  @apply h-5 w-5 shrink-0;
}

.thread-row-menu-item:disabled {
  opacity: 0.6;
}

/* Why the chat is still here, under the menu, with what Jo can do instead. */
.thread-row-menu-refusal {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  margin-top: 12px;
  padding: 14px 16px;
  border-radius: var(--radius-card);
  background: color-mix(in srgb, var(--status-danger) 10%, var(--surface-card));
  color: var(--text-primary);
  font-size: 15px;
  line-height: 21px;
}

.thread-row-menu-refusal p {
  margin: 0;
}

.thread-row-menu-remedy {
  min-height: 44px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  background: var(--text-primary);
  color: var(--content-bg);
  font-size: 15px;
  font-weight: 600;
}

.thread-row-menu-remedy:disabled {
  opacity: 0.6;
}

/*
 * Phones: Duet's Sessions screen. Each section's label sits above a rounded card of rows split by
 * hairlines; the folders are one card of folder rows, each opening onto its older chats.
 */
.thread-tree-root.is-phone .chats-section-header {
  padding: 22px 14px 8px;
}

/* A section a link lands on stops below the floating header. */
.thread-tree-root.is-phone,
.thread-tree-root.is-phone .chats-section {
  scroll-margin-top: 64px;
}

.thread-tree-root.is-phone .chats-section-title {
  font-size: 15px;
  font-weight: 400;
  line-height: 20px;
}

.thread-tree-root.is-phone .chats-filter {
  margin: 14px 0 12px;
  padding: 6px 6px 6px 16px;
  font-size: 14px;
}

.thread-tree-root.is-phone .chats-section-list {
  gap: 0;
  overflow: hidden;
  border-radius: 18px;
  background: var(--surface-card);
}

.thread-tree-root.is-phone .chats-section-list > .thread-row-item + .thread-row-item {
  border-top: 1px solid var(--border-subtle);
}

.thread-tree-root.is-phone .chats-section-list .chat-row-helpers {
  margin: -10px 0 0;
  padding: 0 16px 4px 50px;
  font-size: 14px;
}

.thread-tree-root.is-phone .thread-tree-no-results,
.thread-tree-root.is-phone .thread-tree-loading {
  padding: 8px 14px;
  font-size: 15px;
}

.thread-tree-root.is-phone .thread-tree-groups {
  padding-right: 0;
  border-radius: 18px;
  background: var(--surface-card);
}

.thread-tree-root.is-phone .project-group + .project-group {
  border-top: 1px solid var(--border-subtle);
}

.thread-tree-root.is-phone .project-group[data-dragging='true'] {
  background: var(--surface-card);
}

.thread-tree-root.is-phone .project-header-row {
  margin-top: 0;
  min-height: 60px;
  gap: 14px;
  padding: 8px 8px 8px 16px;
  border-radius: 18px;
}

.thread-tree-root.is-phone .project-header-row:hover {
  background: transparent;
}

.thread-tree-root.is-phone .project-icon-stack,
.thread-tree-root.is-phone .project-icon-stack .thread-icon {
  width: 20px;
  height: 20px;
}

.thread-tree-root.is-phone .project-title {
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 500;
  line-height: 22px;
}

.thread-tree-root.is-phone .project-counts {
  margin-top: 1px;
  font-size: 14px;
  line-height: 19px;
}

.thread-tree-root.is-phone .project-menu-trigger,
.thread-tree-root.is-phone .thread-start-button {
  width: 40px;
  height: 40px;
}

.thread-tree-root.is-phone .project-group > .thread-list {
  gap: 0;
  margin: 0;
}

.thread-tree-root.is-phone .project-group > .thread-list > .thread-row-item {
  border-top: 1px solid var(--border-subtle);
}

.thread-tree-root.is-phone .project-empty-row,
.thread-tree-root.is-phone .thread-show-more-row {
  min-height: 44px;
  padding-left: 16px;
}

.thread-tree-root.is-phone .project-empty {
  font-size: 15px;
}

.thread-tree-root.is-phone .thread-show-more-button {
  min-height: 36px;
  font-size: 15px;
}

/* Recent's Show more closes its card: the card's last row, under a hairline, with 44 px buttons. */
.thread-tree-root.is-phone .chats-section-list.has-paging-row {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}

.thread-tree-root.is-phone .recent-paging-row {
  gap: 14px;
  margin-top: 0;
  padding-top: 0;
  padding-bottom: 0;
  border-top: 1px solid var(--border-subtle);
  border-radius: 0 0 18px 18px;
  background: var(--surface-card);
}

/* "Show more" lines up with the chat titles above it; the button's padding hangs to its left. */
.thread-tree-root.is-phone .recent-paging-row .thread-show-more-actions {
  margin-left: -8px;
}

.thread-tree-root.is-phone .recent-paging-row .thread-show-more-button {
  min-height: 44px;
  -webkit-tap-highlight-color: transparent;
}

/* A tap leaves no hover behind on a phone; the press shows instead. */
.thread-tree-root.is-phone .recent-paging-row .thread-show-more-button:hover {
  background: transparent;
  color: var(--text-tertiary);
}

.thread-tree-root.is-phone .recent-paging-row .thread-show-more-button:active {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* The Undo note floats above the tab bar, as the Tasks tab's does. */
.chats-undo {
  position: fixed;
  z-index: 30;
  right: 0;
  bottom: calc(env(safe-area-inset-bottom, 0px) + 84px);
  left: 0;
  padding: 0 16px;
}
</style>
