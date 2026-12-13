<template>
  <div class="desk-sidebar">
    <header class="desk-brand">
      <button class="desk-icon" type="button" aria-label="Collapse sidebar" title="Collapse sidebar" @click="emit('toggle-sidebar')">
        <IconTablerLayoutSidebar aria-hidden="true" />
      </button>
      <span class="desk-wordmark">CodexUI</span>
      <Popover v-model:open="menuOpen">
        <PopoverTrigger as-child>
          <button class="desk-icon desk-brand-more" type="button" aria-label="More" title="More">
            <Ellipsis aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" :side-offset="6" class="desk-menu" @close-auto-focus="onMenuCloseFocus">
          <button
            v-for="item in menuItems"
            :key="item.id"
            type="button"
            class="desk-menu-item"
            :class="{ 'is-active': activeMenu === item.id }"
            @click="choose(item.id)"
          >
            <component :is="item.icon" class="desk-menu-icon" aria-hidden="true" />
            <span class="desk-menu-label">{{ item.label }}</span>
            <kbd v-if="item.shortcut" class="desk-menu-shortcut">{{ item.shortcut }}</kbd>
          </button>
        </PopoverContent>
      </Popover>
    </header>

    <div class="desk-scroll">
      <slot name="health" />

      <nav class="desk-destinations" aria-label="Destinations">
        <button
          type="button"
          class="desk-row"
          :class="{ 'is-active': everythingActive }"
          :aria-current="everythingActive ? 'page' : undefined"
          @click="emit('open-everything')"
        >
          <ChannelIcon :icon="everything.icon" :color="everything.color" size="small" />
          <span class="desk-row-text">
            <span class="desk-row-name">{{ everything.name }}</span>
            <ChannelRowLine v-if="everythingActivity" class="desk-row-line" :activity="everythingActivity" note="" />
          </span>
          <span v-if="everythingDot" class="desk-dot" :class="`is-${everythingDot}`" role="img" :aria-label="everythingDot === 'attention' ? 'Needs you' : 'New'" />
        </button>
        <button
          type="button"
          class="desk-row"
          :class="{ 'is-active': tasksActive }"
          :aria-current="tasksActive ? 'page' : undefined"
          @click="emit('open-tasks')"
        >
          <ListChecks class="desk-row-icon" aria-hidden="true" />
          <span class="desk-row-text"><span class="desk-row-name">Tasks</span></span>
          <span v-if="tasksNeedYou > 0" class="desk-count" :aria-label="`${tasksNeedYou} need you`">{{ tasksNeedYou }}</span>
        </button>
      </nav>

      <section class="desk-section" aria-label="Channels">
        <header class="desk-section-header">
          <form v-if="channelQuery !== null" class="desk-search" role="search" @submit.prevent>
            <Search class="desk-search-icon" aria-hidden="true" />
            <input
              ref="searchInput"
              v-model="channelQuery"
              type="search"
              autocomplete="off"
              enterkeyhint="search"
              placeholder="Search channels"
              aria-label="Search channels"
              @keydown.esc.stop.prevent="endSearch"
            >
            <button class="desk-icon is-small" type="button" aria-label="Close search" title="Close search" @click="endSearch">
              <X aria-hidden="true" />
            </button>
          </form>
          <template v-else>
            <h2 class="desk-section-title">Channels</h2>
            <button class="desk-icon is-small" type="button" aria-label="Search channels" title="Search channels" @click="startSearch">
              <Search aria-hidden="true" />
            </button>
            <button class="desk-icon is-small" type="button" aria-label="New channel" title="New channel" @click="emit('create-channel')">
              <Plus aria-hidden="true" />
            </button>
          </template>
        </header>
        <slot name="channels" :query="channelQuery ?? ''" />
      </section>

      <section class="desk-section" aria-label="Chats">
        <header class="desk-section-header">
          <h2 class="desk-section-title">Chats</h2>
          <button class="desk-icon is-small" type="button" aria-label="New chat" title="New chat" @click="emit('new-chat')">
            <Plus aria-hidden="true" />
          </button>
          <button class="desk-show-all" type="button" :aria-expanded="sessionsExpanded" @click="emit('toggle-sessions')">
            {{ sessionsExpanded ? 'Show less' : 'Show all' }}
          </button>
        </header>
        <slot name="sessions" />
      </section>

      <slot v-if="sessionsExpanded" name="more" />
    </div>

    <footer class="desk-account">
      <button class="desk-account-button" type="button" aria-haspopup="dialog" :aria-label="accountLabel" :title="accountLabel" @click="emit('open-settings')">
        <span class="desk-avatar" aria-hidden="true">
          <template v-if="initial">{{ initial }}</template>
          <UserRound v-else :stroke-width="1.75" />
        </span>
        <span class="desk-account-text">
          <span class="desk-account-name">{{ line.name || 'Settings' }}</span>
          <template v-if="line.organization"><span class="desk-account-sep" aria-hidden="true"> · </span><span class="desk-account-org">{{ line.organization }}</span></template>
        </span>
      </button>
      <slot name="footer" />
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, type Component } from 'vue'
import { Blocks, Ellipsis, ListChecks, Plus, Search, Settings, UserRound, X } from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAccountIdentity } from '../../composables/useProviderHealth'
import type { Channel } from '../../types/channels'
import type { ChannelActivity } from '../../utils/channelActivity'
import { accountLine } from '../../utils/deskSidebar'
import type { ChannelDot } from '../../utils/tasksView'
import ChannelIcon from '../content/channels/ChannelIcon.vue'
import ChannelRowLine from '../content/channels/ChannelRowLine.vue'
import IconTablerLayoutSidebar from '../icons/IconTablerLayoutSidebar.vue'
import IconTablerPlug from '../icons/IconTablerPlug.vue'
import IconTablerPuzzle from '../icons/IconTablerPuzzle.vue'

/**
 * The desktop sidebar, after Claude Duet's: the wordmark with "···" (search, the hubs, Settings),
 * Everything and Tasks, the channels with search and +, Chats (Duet's Sessions: Jo's own chats and
 * coding chats) with + and Show all, and the account at the foot, which opens Settings. App fills in the channels,
 * the chats and what Show all adds (This Mac, Accounts and usage). Phones never show it: their
 * Chats tab and channels drawer keep their own layouts.
 */
type MenuId = 'search' | 'skills' | 'mcps' | 'plugins' | 'settings'

const props = defineProps<{
  /** Everything, the first destination. */
  everything: Pick<Channel, 'name' | 'icon' | 'color'>
  everythingActive: boolean
  /** What Everything's chat is doing while it works or waits on Jo (channelActivity). */
  everythingActivity?: ChannelActivity
  everythingDot?: ChannelDot
  tasksActive: boolean
  /** Open tasks that need Jo. */
  tasksNeedYou: number
  /** Chats lists every chat, This Mac and Accounts and usage (Show all), else the short list. */
  sessionsExpanded: boolean
  /** The menu row of the page on show, if it is one of the hubs. */
  activeMenu?: MenuId | null
  /** "⌘K" or "Ctrl K", beside Search. */
  searchShortcut: string
}>()

const emit = defineEmits<{
  'toggle-sidebar': []
  'open-everything': []
  'open-tasks': []
  'create-channel': []
  'new-chat': []
  'toggle-sessions': []
  'open-settings': []
  menu: [id: MenuId]
}>()

const menuOpen = ref(false)
const menuItems = computed<Array<{ id: MenuId; label: string; icon: Component; shortcut?: string }>>(() => [
  { id: 'search', label: 'Search chats', icon: Search, shortcut: props.searchShortcut },
  { id: 'skills', label: 'Skills', icon: IconTablerPuzzle },
  { id: 'mcps', label: 'MCP servers', icon: IconTablerPlug },
  { id: 'plugins', label: 'Plugins', icon: Blocks },
  { id: 'settings', label: 'Settings', icon: Settings },
])

/** A row was chosen: what it opens (search, Settings) keeps the focus, instead of the menu's button. */
let chose = false

function choose(id: MenuId): void {
  chose = true
  menuOpen.value = false
  emit('menu', id)
}

function onMenuCloseFocus(event: Event): void {
  if (chose) event.preventDefault()
  chose = false
}

/** The search text while the channels' search field shows, else null. */
const channelQuery = ref<string | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)

function startSearch(): void {
  channelQuery.value = ''
  void nextTick(() => searchInput.value?.focus())
}

function endSearch(): void {
  channelQuery.value = null
}

const identity = useAccountIdentity()
const initial = identity.initial
const line = computed(() => accountLine({ email: identity.email.value, organization: identity.organization.value }))
const accountLabel = computed(() => (line.value.name ? `Settings, signed in as ${line.value.name}` : 'Settings'))
</script>

<style scoped>
/*
 * Duet's sidebar: a 52 px wordmark row, then 34 px rows for the destinations and channels, quiet
 * 13 px section headers with their buttons at the right, Sessions' two-line rows, and the account
 * on a hairline at the foot. Everything scrolls between the wordmark and the account.
 */
.desk-sidebar {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}

.desk-brand {
  display: flex;
  flex: none;
  min-height: 52px;
  align-items: center;
  gap: 6px;
  padding: 8px 10px 4px 10px;
}

.desk-wordmark {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 24px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-icon {
  display: inline-flex;
  width: 32px;
  height: 32px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  color: var(--text-secondary);
}

.desk-icon svg {
  width: 18px;
  height: 18px;
}

.desk-icon.is-small {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  color: var(--text-tertiary);
}

.desk-icon.is-small svg {
  width: 15px;
  height: 15px;
}

.desk-icon:hover,
.desk-icon[aria-expanded='true'] {
  background: var(--sidebar-row-hover);
  color: var(--text-primary);
}

.desk-scroll {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 8px 16px;
}

.desk-destinations {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 14px;
}

.desk-row {
  display: flex;
  width: 100%;
  min-height: 34px;
  align-items: center;
  gap: 10px;
  padding: 4px 10px;
  border-radius: 10px;
  color: var(--text-primary);
  font-size: 14px;
  line-height: 20px;
  text-align: left;
}

.desk-row:hover {
  background: var(--sidebar-row-hover);
}

.desk-row.is-active {
  background: var(--sidebar-row-active);
  box-shadow: var(--sidebar-row-active-shadow);
}

.desk-row-icon {
  width: 17px;
  height: 17px;
  flex: none;
  color: var(--text-secondary);
}

.desk-row-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.desk-row-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-row-line {
  font-size: 12px;
  line-height: 16px;
}

.desk-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--status-unread, var(--brand));
}

.desk-dot.is-attention {
  background: var(--status-attention);
}

.desk-count {
  min-width: 20px;
  flex: none;
  padding: 3px 6px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--status-attention) 18%, transparent);
  color: var(--status-attention);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.desk-section {
  display: flex;
  flex-direction: column;
  margin-bottom: 14px;
}

.desk-section-header {
  display: flex;
  min-height: 32px;
  align-items: center;
  gap: 2px;
  padding: 0 4px 2px 10px;
}

.desk-section-title {
  min-width: 0;
  flex: 1;
  margin: 0;
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}

.desk-show-all {
  height: 26px;
  flex: none;
  padding: 0 6px;
  border-radius: 8px;
  color: var(--text-tertiary);
  font-size: 13px;
}

.desk-show-all:hover {
  background: var(--sidebar-row-hover);
  color: var(--text-primary);
}

.desk-search {
  display: flex;
  min-width: 0;
  height: 30px;
  flex: 1;
  align-items: center;
  gap: 6px;
  margin-left: -4px;
  padding-left: 8px;
  border-radius: 10px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-tertiary);
}

.desk-search-icon {
  width: 14px;
  height: 14px;
  flex: none;
}

.desk-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-size: 13.5px;
  outline: none;
}

.desk-search input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.desk-account {
  display: flex;
  flex: none;
  min-height: 52px;
  align-items: center;
  gap: 4px;
  padding: 8px 10px;
  border-top: 1px solid var(--border-subtle);
}

.desk-account-button {
  display: flex;
  min-width: 0;
  min-height: 36px;
  flex: 1;
  align-items: center;
  gap: 9px;
  padding: 2px 6px;
  border-radius: 10px;
  color: var(--text-primary);
  text-align: left;
}

.desk-account-button:hover {
  background: var(--sidebar-row-hover);
}

.desk-avatar {
  display: inline-flex;
  width: 24px;
  height: 24px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
}

.desk-avatar svg {
  width: 15px;
  height: 15px;
}

.desk-account-text {
  min-width: 0;
  overflow: hidden;
  font-size: 13.5px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desk-account-sep,
.desk-account-org {
  color: var(--text-tertiary);
}

.desk-row:focus-visible,
.desk-icon:focus-visible,
.desk-show-all:focus-visible,
.desk-account-button:focus-visible {
  outline: 2px solid var(--focus-ring, var(--accent));
  outline-offset: -2px;
}

.desk-account :deep(.voice-command-mic) {
  flex: none;
}
</style>

<style>
/* The "···" menu floats in a portal, outside the sidebar's scoped styles. */
.desk-menu {
  width: 220px;
  gap: 2px;
  padding: 6px;
}

.desk-menu-item {
  display: flex;
  width: 100%;
  min-height: 34px;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  border-radius: 10px;
  color: var(--text-primary);
  font-size: 14px;
  text-align: left;
}

.desk-menu-item:hover,
.desk-menu-item:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.desk-menu-item.is-active {
  background: var(--surface-active, var(--surface-hover));
}

.desk-menu-icon {
  width: 17px;
  height: 17px;
  flex: none;
  color: var(--text-secondary);
}

.desk-menu-label {
  min-width: 0;
  flex: 1;
}

.desk-menu-shortcut {
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--surface-hover);
  color: var(--text-tertiary);
  font-family: inherit;
  font-size: 10.5px;
  line-height: 1;
}
</style>
