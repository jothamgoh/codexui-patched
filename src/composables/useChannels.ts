import { computed, ref, shallowRef } from 'vue'
import {
  CHANNELS_UPDATED_METHOD,
  createChannel,
  deleteChannel,
  ensureChannelChat,
  listChannels,
  updateChannel,
} from '../api/channels'
import { subscribeCodexInPageNotifications } from '../api/codexGateway'
import { EVERYTHING_CHANNEL_ID, type Channel, type ChannelDraft, type ChannelPatch, type ChannelsSnapshot } from '../types/channels'
import { channelOfChat, onDutyChat } from '../utils/channelChats'

/**
 * Jo's channels, one copy for the page: the server's list kept live by `codexui/channels/updated`,
 * the channel he is in (the Chat and Tasks tabs show it; remembered on this device), and each
 * channel's chat as it is being opened. Opening a channel asks the server for its Claude chat,
 * which makes one when the channel has none; that fails while Claude is signed out.
 */

const CURRENT_KEY = 'codexui.channels.current.v1'

export type ChannelChatState =
  | { status: 'opening' }
  | { status: 'ready'; threadId: string }
  | { status: 'failed'; error: string }

/** Everything as the app shows it before the server has answered. */
const EVERYTHING_FALLBACK: Channel = {
  id: EVERYTHING_CHANNEL_ID,
  name: 'Everything',
  icon: 'layers',
  color: 'orange',
  purpose: '',
  cwd: '',
  threadId: null,
  chats: [],
  backupCovers: true,
  cover: null,
  createdAtIso: '',
  updatedAtIso: '',
}

const snapshot = shallowRef<ChannelsSnapshot | null>(null)
const loaded = ref(false)
const currentId = ref(readCurrentChannelId())
const chatStates = ref<Record<string, ChannelChatState>>({})
let started = false

/** The channel Jo was last in on this device; Everything until he picks another. */
export function readCurrentChannelId(): string {
  if (typeof window === 'undefined') return EVERYTHING_CHANNEL_ID
  try {
    return window.localStorage.getItem(CURRENT_KEY)?.trim() || EVERYTHING_CHANNEL_ID
  } catch {
    return EVERYTHING_CHANNEL_ID
  }
}

function saveCurrent(id: string): void {
  currentId.value = id
  try {
    window.localStorage.setItem(CURRENT_KEY, id)
  } catch {
    // Private browsing: the app opens on Everything next time.
  }
}

/** A newer snapshot replaces the one shown; the same or an older one, arriving late, is ignored. */
function apply(next: ChannelsSnapshot): void {
  const current = snapshot.value
  if (current && next.version <= current.version) return
  snapshot.value = next
  loaded.value = true
  // A chat the server now names is the one to show.
  const states = { ...chatStates.value }
  let changed = false
  for (const channel of next.channels) {
    const state = states[channel.id]
    if (channel.threadId && state?.status === 'ready' && state.threadId !== channel.threadId) {
      states[channel.id] = { status: 'ready', threadId: channel.threadId }
      changed = true
    }
  }
  if (changed) chatStates.value = states
}

async function refresh(): Promise<void> {
  try {
    apply(await listChannels())
  } catch {
    // A server without channels yet: the app shows Everything alone.
    loaded.value = true
  }
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  subscribeCodexInPageNotifications((notification) => {
    if (notification.method !== CHANNELS_UPDATED_METHOD) return
    const next = (notification.params as { snapshot?: unknown } | null)?.snapshot as ChannelsSnapshot | undefined
    if (next && typeof next.version === 'number' && Array.isArray(next.channels)) apply(next)
  })
  void refresh()
}

const channels = computed<Channel[]>(() => {
  const list = snapshot.value?.channels ?? []
  return list.some((channel) => channel.id === EVERYTHING_CHANNEL_ID) ? list : [EVERYTHING_FALLBACK, ...list]
})

const current = computed<Channel>(() => channels.value.find((channel) => channel.id === currentId.value) ?? channels.value[0] ?? EVERYTHING_FALLBACK)

function setChatState(id: string, state: ChannelChatState): void {
  chatStates.value = { ...chatStates.value, [id]: state }
}

/**
 * The channel's chat: the one it has at once, while the server is asked to make sure it is there
 * (and to make one if it has none). Answers with its id, or '' when it could not be opened.
 */
const opening = new Map<string, Promise<string>>()

function openChat(id: string): Promise<string> {
  const pending = opening.get(id)
  if (pending) return pending
  const opened = openChatNow(id).finally(() => opening.delete(id))
  opening.set(id, opened)
  return opened
}

async function openChatNow(id: string): Promise<string> {
  const channel = channels.value.find((entry) => entry.id === id)
  if (!channel) return ''
  if (chatStates.value[id]?.status !== 'ready') setChatState(id, channel.threadId ? { status: 'ready', threadId: channel.threadId } : { status: 'opening' })
  try {
    const result = await ensureChannelChat(id)
    apply(result.snapshot)
    const state = chatStates.value[id]
    if (state?.status !== 'ready' || state.threadId !== result.threadId) setChatState(id, { status: 'ready', threadId: result.threadId })
    return result.threadId
  } catch (error) {
    // A chat the channel already has stays open; the error matters only when there is none.
    if (channel.threadId) return channel.threadId
    setChatState(id, { status: 'failed', error: error instanceof Error ? error.message : 'Couldn’t open the channel’s chat.' })
    return ''
  }
}

async function create(draft: ChannelDraft): Promise<Channel> {
  const result = await createChannel(draft)
  apply(result.snapshot)
  return result.channel
}

async function update(id: string, patch: ChannelPatch): Promise<void> {
  apply(await updateChannel(id, patch))
}

/** Removes a channel; its chat and tasks stay, its tasks moving to Everything. */
async function remove(id: string): Promise<void> {
  apply(await deleteChannel(id))
  if (currentId.value === id) saveCurrent(EVERYTHING_CHANNEL_ID)
}

export function useChannels() {
  start()
  return {
    channels,
    loaded: computed(() => loaded.value),
    /** The channel the Chat and Tasks tabs show. */
    current,
    setCurrent: (id: string) => saveCurrent(id.trim() || EVERYTHING_CHANNEL_ID),
    /** Each channel's chat: opening, ready with its id, or why it could not open. */
    chatStates: computed(() => chatStates.value),
    channelById: (id: string): Channel | null => channels.value.find((channel) => channel.id === id) ?? null,
    /** The channel whose chat this is, if any: its chat on duty, or one it had before. */
    channelForThread: (threadId: string): Channel | null => channelOfChat(channels.value, threadId)?.channel ?? null,
    /**
     * The channel this chat was on duty for earlier, when it is one of a channel's earlier chats; null
     * for its chat on duty and every other chat.
     */
    earlierChannelOf: (threadId: string): Channel | null => {
      const found = channelOfChat(channels.value, threadId)
      return found && onDutyChat(found.channel)?.threadId !== threadId && found.channel.threadId !== threadId ? found.channel : null
    },
    refresh,
    openChat,
    create,
    update,
    remove,
  }
}
