<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronRight, Files } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useChannels } from '../../../composables/useChannels'
import { useRelativeTimeClock } from '../../../composables/useRelativeTimeClock'
import { useTaskPage } from '../../../composables/useTaskPage'
import { useTodos } from '../../../composables/useTodos'
import type { Channel } from '../../../types/channels'
import type { MadeAskResult, MadeItem } from '../../../types/made'
import { chatRoute } from '../../../utils/appRoutes'
import FilePreviewSheet, { type FilePreview } from '../chat/FilePreviewSheet.vue'
import MadeRows from '../chat/MadeRows.vue'
import { useMadeList } from '../chat/useMadeList'

/**
 * "Made in this channel" in a channel's sheet, as Duet gives each channel its files: a row that
 * opens the list of what the channel's chat and its tasks' chats made, newest first, each row
 * naming its task. A row opens the same preview as a task's list, with Ask for a change; Open chat
 * leaves the sheets for that chat.
 */
const props = defineProps<{ channel: Channel }>()
const emit = defineEmits<{ (event: 'leave'): void }>()

const router = useRouter()
const { channels } = useChannels()
const { todos } = useTodos()
const { openTask } = useTaskPage()
const now = useRelativeTimeClock()
const listOpen = ref(false)
// Read only while the list shows, and afresh each time it opens.
const scope = computed(() => (listOpen.value ? { channelId: props.channel.id } : null))
const { items, loaded, error, refresh } = useMadeList(scope)
const preview = ref<FilePreview | null>(null)

function taskTitle(todoId: string): string {
  return todos.value.find((todo) => todo.id === todoId)?.text ?? ''
}

function open(item: MadeItem): void {
  preview.value = { scope: { channelId: props.channel.id }, item }
}

/** A task's own chat opens as its conversation; any other chat where it lives. */
function openChat(result: MadeAskResult): void {
  const todo = result.todoId ? todos.value.find((entry) => entry.id === result.todoId) : null
  preview.value = null
  listOpen.value = false
  if (todo && todo.threadId === result.threadId && !todo.runHere) openTask(todo.id)
  else void router.push(chatRoute(result.threadId, channels.value))
  emit('leave')
}
</script>

<template>
  <button type="button" class="channel-made-entry" data-channel-made @click="listOpen = true">
    <span class="channel-made-tile" aria-hidden="true"><Files /></span>
    <span class="channel-made-copy">
      <span class="channel-made-name">Made in this channel</span>
      <span class="channel-made-note">Files and pages its chats made</span>
    </span>
    <ChevronRight class="channel-made-chevron" aria-hidden="true" />
  </button>
  <BottomSheet v-model:open="listOpen" :title="`Made in ${channel.name}`" max-height="88dvh" width="560px">
    <div class="channel-made-list" data-channel-made-list>
      <p v-if="!loaded" class="channel-made-state" role="status">Loading…</p>
      <div v-else-if="error && items.length === 0" class="channel-made-state" role="alert">
        <p>{{ error }}</p>
        <button type="button" class="channel-made-retry" @click="void refresh()">Try again</button>
      </div>
      <div v-else-if="items.length === 0" class="channel-made-state">
        <p class="channel-made-empty">Nothing made here yet</p>
        <p>Files and pages this channel’s chats make show up here.</p>
      </div>
      <MadeRows v-else :items="items" :scope="{ channelId: channel.id }" :now="now" :task-title="taskTitle" @open="open" />
    </div>
  </BottomSheet>
  <FilePreviewSheet :file="preview" @close="preview = null" @open-chat="openChat" />
</template>

<style scoped>
.channel-made-entry {
  display: flex;
  width: 100%;
  min-height: 60px;
  align-items: center;
  gap: 12px;
  padding: 8px 14px 8px 10px;
  border-radius: 16px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-primary);
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.channel-made-entry:active {
  background: var(--surface-hover);
}

.channel-made-entry:focus-visible,
.channel-made-retry:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.channel-made-tile {
  display: inline-flex;
  width: 40px;
  height: 40px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.channel-made-tile svg {
  width: 20px;
  height: 20px;
}

.channel-made-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.channel-made-name {
  font-size: 16px;
  font-weight: 500;
  line-height: 22px;
}

.channel-made-note {
  color: var(--text-tertiary);
  font-size: 13.5px;
  line-height: 18px;
}

.channel-made-chevron {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.channel-made-list {
  padding: 0 4px 12px;
}

.channel-made-state {
  margin: 28px 0;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1.45;
  text-align: center;
}

.channel-made-state p {
  margin: 0;
}

.channel-made-empty {
  margin-bottom: 4px !important;
  color: var(--text-primary);
  font-weight: 600;
}

.channel-made-retry {
  min-height: 44px;
  margin-top: 12px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-weight: 600;
}

@media (hover: hover) and (pointer: fine) {
  .channel-made-entry:hover {
    background: var(--surface-hover);
  }
}
</style>
