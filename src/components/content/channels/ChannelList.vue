<template>
  <nav class="channel-list" :class="`is-${variant}`" aria-label="Channels">
    <!-- The desktop sidebar: Duet's flat list of the channels under Everything, which is a destination of its own. -->
    <template v-if="variant === 'sidebar'">
      <ul v-if="shownSubs.length > 0" class="channel-list-rows">
        <li v-for="channel in shownSubs" :key="channel.id" class="channel-list-item">
          <div class="channel-list-entry">
            <button
              type="button"
              class="channel-list-row"
              :class="{ 'is-selected': channel.id === selectedId }"
              :aria-current="channel.id === selectedId ? 'page' : undefined"
              @click="emit('select', channel.id)"
            >
              <ChannelIcon :icon="channel.icon" :color="channel.color" size="small" />
              <span class="channel-list-text">
                <span class="channel-list-name">{{ channel.name }}</span>
                <ChannelRowLine v-if="activity[channel.id]" class="channel-list-note" :activity="activity[channel.id]" note="" />
              </span>
              <span v-if="dotOf(channel.id)" class="channel-list-dot" :class="`is-${dotOf(channel.id)}`" role="img" :aria-label="DOT_LABELS[dotOf(channel.id)!]" />
            </button>
            <button
              type="button"
              class="channel-list-more"
              :aria-label="`Edit ${channel.name}`"
              :title="`Edit ${channel.name}`"
              @click="emit('edit', channel)"
            >
              <Ellipsis aria-hidden="true" />
            </button>
          </div>
        </li>
      </ul>
      <p v-else-if="query.trim()" class="channel-list-none">No channel matches “{{ query.trim() }}”</p>
      <p v-else class="channel-list-none">No channels yet</p>
    </template>
    <ul v-else class="channel-list-rows">
      <li v-if="root" class="channel-list-item is-root">
        <div class="channel-list-entry">
          <button
            type="button"
            class="channel-list-row"
            :class="{ 'is-selected': root.id === selectedId }"
            :aria-current="root.id === selectedId ? 'page' : undefined"
            @click="emit('select', root.id)"
          >
            <ChannelIcon :icon="root.icon" :color="root.color" size="medium" tile />
            <span class="channel-list-text">
              <span class="channel-list-name">{{ root.name }}</span>
              <ChannelRowLine class="channel-list-note" :activity="activity[root.id]" note="Your main channel" />
            </span>
            <span v-if="dotOf(root.id)" class="channel-list-dot" :class="`is-${dotOf(root.id)}`" role="img" :aria-label="DOT_LABELS[dotOf(root.id)!]" />
          </button>
          <button
            v-if="!picking"
            type="button"
            class="channel-list-more"
            :aria-label="`Edit ${root.name}`"
            :title="`Edit ${root.name}`"
            @click="emit('edit', root)"
          >
            <Ellipsis aria-hidden="true" />
          </button>
        </div>
        <!-- Duet's tree: the channels under Everything, each on its thin └ line, then New channel. -->
        <ul class="channel-list-subs" :aria-label="`Under ${root.name}`">
          <li
            v-for="(channel, index) in subs"
            :key="channel.id"
            class="channel-list-item is-sub"
            :class="{ 'is-last': index === subs.length - 1 }"
          >
            <span class="channel-list-branch" aria-hidden="true" />
            <div class="channel-list-entry">
              <button
                type="button"
                class="channel-list-row"
                :class="{ 'is-selected': channel.id === selectedId }"
                :aria-current="channel.id === selectedId ? 'page' : undefined"
                @click="emit('select', channel.id)"
              >
                <ChannelIcon :icon="channel.icon" :color="channel.color" size="medium" tile />
                <span class="channel-list-text">
                  <span class="channel-list-name">{{ channel.name }}</span>
                  <ChannelRowLine v-if="activity[channel.id] || purposeOf(channel)" class="channel-list-note" :activity="activity[channel.id]" :note="purposeOf(channel)" />
                </span>
                <span v-if="dotOf(channel.id)" class="channel-list-dot" :class="`is-${dotOf(channel.id)}`" role="img" :aria-label="DOT_LABELS[dotOf(channel.id)!]" />
              </button>
              <button
                v-if="!picking"
                type="button"
                class="channel-list-more"
                :aria-label="`Edit ${channel.name}`"
                :title="`Edit ${channel.name}`"
                @click="emit('edit', channel)"
              >
                <Ellipsis aria-hidden="true" />
              </button>
            </div>
          </li>
          <li v-if="!picking" class="channel-list-item is-new">
            <button type="button" class="channel-list-new" @click="emit('create')">
              <span class="channel-list-new-icon" aria-hidden="true"><Plus /></span>
              <span>New channel</span>
            </button>
          </li>
        </ul>
      </li>
    </ul>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Ellipsis, Plus } from '@lucide/vue'
import type { Channel } from '../../../types/channels'
import type { ChannelActivity } from '../../../utils/channelActivity'
import { isRootChannel, searchSubChannels, subChannels } from '../../../utils/channelTree'
import type { ChannelDot } from '../../../utils/tasksView'
import ChannelIcon from './ChannelIcon.vue'
import ChannelRowLine from './ChannelRowLine.vue'

/**
 * The channels as Duet's drawer draws them: Everything on top, "Your main channel", and every other
 * channel under it on a thin └ line, with its purpose and a dot when something there needs Jo or
 * has news, then "New channel", which makes one under Everything. While a channel's chat works or
 * waits on Jo, its row says so in place of its purpose (ChannelRowLine), since Chats doesn't list
 * a channel's chat. Each one can be edited, or deleted from its edit sheet. The phone drawer and the
 * desktop picker use it; a task's "Move to another channel" picks from it (`picking`), without edit
 * buttons or New channel. The desktop sidebar (`sidebar`) lists the channels under Everything flat,
 * as Duet's sidebar does: no purpose lines, only a live state line, and its header's search.
 */
const props = withDefaults(defineProps<{
  channels: Channel[]
  /** The channel on show, if one is. */
  selectedId: string
  variant?: 'drawer' | 'sidebar' | 'sheet'
  /** Each channel's dot, by id: something in it needs Jo, or it has news; a channel with neither has none. */
  dots?: Record<string, ChannelDot>
  /** What each channel's chat is doing while it works or waits on Jo, by id (channelActivity). */
  activity?: Record<string, ChannelActivity>
  /** Only picks a channel: no edit buttons, and no New channel. */
  picking?: boolean
  /** The desktop sidebar: the search typed in its Channels header, which the list keeps to. */
  query?: string
}>(), { variant: 'drawer', dots: () => ({}), activity: () => ({}), picking: false, query: '' })

const emit = defineEmits<{
  (event: 'select', channelId: string): void
  (event: 'edit', channel: Channel): void
  (event: 'create'): void
}>()

const DOT_LABELS: Record<ChannelDot, string> = { attention: 'Needs you', unread: 'New' }

const root = computed(() => props.channels.find(isRootChannel) ?? null)
const subs = computed(() => subChannels(props.channels))
/** The desktop sidebar's channels, as its search keeps them. */
const shownSubs = computed(() => searchSubChannels(props.channels, props.query))

function purposeOf(channel: Channel): string {
  return channel.purpose.replace(/\s+/gu, ' ').trim()
}

/** A channel whose chat waits on Jo needs him, whatever its tasks say; else its dot as given. */
function dotOf(channelId: string): ChannelDot | undefined {
  const live = props.activity[channelId]
  return live && live.state !== 'working' ? 'attention' : props.dots[channelId]
}
</script>

<style scoped>
.channel-list {
  /* The tree's geometry: where its line runs (under Everything's icon), how far a channel under it
     sits in, and the gap between rows, which the line bridges. */
  --tree-x: 30px;
  --tree-indent: 48px;
  --tree-gap: 6px;
  /* Opaque, so where two pieces of the line meet it shows no seam. */
  --tree-line: color-mix(in srgb, var(--text-tertiary) 45%, var(--sidebar-bg));
  --row-pad: 12px;
  --icon-box: 36px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.channel-list-rows,
.channel-list-subs {
  display: flex;
  flex-direction: column;
  gap: var(--tree-gap);
  margin: 0;
  padding: 0;
  list-style: none;
}

.channel-list-subs {
  margin-top: var(--tree-gap);
}

.channel-list-item {
  position: relative;
}

.channel-list-item.is-sub,
.channel-list-item.is-new {
  padding-left: var(--tree-indent);
}

/* The └ from the line under Everything's icon into the row; it bridges the gap above it. */
.channel-list-branch {
  position: absolute;
  top: calc(var(--tree-gap) * -1);
  left: var(--tree-x);
  width: calc(var(--tree-indent) - var(--tree-x) - 2px);
  height: calc(50% + var(--tree-gap));
  border-bottom: 1.5px solid var(--tree-line);
  border-left: 1.5px solid var(--tree-line);
  border-bottom-left-radius: 12px;
  pointer-events: none;
}

/* A channel with more below it carries the line straight on past its └ to the next one's, which spans the gap (├). */
.channel-list-item.is-sub:not(.is-last)::after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: var(--tree-x);
  border-left: 1.5px solid var(--tree-line);
  content: '';
  pointer-events: none;
}

.channel-list-entry {
  position: relative;
  display: flex;
  align-items: center;
}

.channel-list-row {
  display: flex;
  min-width: 0;
  min-height: 60px;
  flex: 1;
  align-items: center;
  gap: 12px;
  padding: 8px 52px 8px var(--row-pad);
  border-radius: 18px;
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.channel-list-row.is-selected {
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-strong);
}

.channel-list-row:active {
  background: var(--surface-hover);
}

.channel-list-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.channel-list-name {
  overflow: hidden;
  font-size: 17px;
  font-weight: 600;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.channel-list-note {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Duet's dot: its orange for news, the attention colour for something that needs Jo. */
.channel-list-dot {
  width: 9px;
  height: 9px;
  flex: none;
  border-radius: var(--radius-pill);
}

.channel-list-dot.is-unread {
  background: var(--status-unread, var(--brand));
}

.channel-list-dot.is-attention {
  background: var(--status-attention);
}

.channel-list-more {
  position: absolute;
  right: 4px;
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-tertiary);
}

.channel-list-more svg {
  width: 20px;
  height: 20px;
}

.channel-list-new {
  display: flex;
  width: 100%;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  padding: 0 var(--row-pad);
  border-radius: 18px;
  color: var(--text-primary);
  font-size: 17px;
  -webkit-tap-highlight-color: transparent;
}

/* The + sits where a channel's icon does, and the words where its name does. */
.channel-list-new-icon {
  display: inline-flex;
  width: var(--icon-box);
  flex: none;
  justify-content: center;
}

.channel-list-new svg {
  width: 22px;
  height: 22px;
  stroke-width: 1.75;
}

.channel-list-new:active,
.channel-list-more:active {
  background: var(--surface-hover);
}

.channel-list-row:focus-visible,
.channel-list-more:focus-visible,
.channel-list-new:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* The desktop sidebar: Duet's flat rows, 34 px like its destinations, the edit button on hover. */
.channel-list.is-sidebar {
  --row-pad: 10px;
  --icon-box: 18px;
  gap: 0;
}

.channel-list.is-sidebar .channel-list-rows {
  gap: 2px;
}

.channel-list.is-sidebar .channel-list-row {
  min-height: 34px;
  gap: 10px;
  padding: 4px 36px 4px var(--row-pad);
  border-radius: 10px;
}

.channel-list.is-sidebar .channel-list-row.is-selected {
  background: var(--sidebar-row-active);
  box-shadow: var(--sidebar-row-active-shadow);
}

.channel-list.is-sidebar .channel-list-row:hover {
  background: var(--sidebar-row-hover);
}

.channel-list.is-sidebar .channel-list-name {
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
}

.channel-list.is-sidebar .channel-list-note {
  font-size: 12px;
  line-height: 16px;
}

.channel-list.is-sidebar .channel-list-dot {
  width: 8px;
  height: 8px;
}

.channel-list.is-sidebar .channel-list-more {
  right: 2px;
  width: 30px;
  height: 30px;
  opacity: 0;
}

/* The dot steps aside for the edit button while the pointer is on the row. */
.channel-list.is-sidebar .channel-list-entry:hover .channel-list-dot {
  visibility: hidden;
}

.channel-list.is-sidebar .channel-list-entry:hover .channel-list-more,
.channel-list.is-sidebar .channel-list-more:focus-visible {
  opacity: 1;
}

.channel-list.is-sidebar .channel-list-more:hover {
  background: var(--sidebar-row-hover);
  color: var(--text-primary);
}

.channel-list.is-sidebar .channel-list-more svg {
  width: 16px;
  height: 16px;
}

.channel-list-none {
  margin: 0;
  padding: 6px 10px;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
}
</style>
