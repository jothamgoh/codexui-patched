import type { Channel } from '../types/channels'
import { INBOX_NEED_LABELS } from './inbox'
import { INBOX_STATE_LABELS, isThreadRunning, runningStepFor, type ChatActivityInput } from './notificationActivity'

/**
 * What each channel's chat is doing, shown where the channel lives: its row in the channels drawer
 * and the desktop sidebar, and the Chat tab's dot. Chats lists only Jo's own chats (chatsView.ts),
 * as Duet's Sessions does, so a channel at work or waiting on him says so here instead. Kept free
 * of Vue so the tests load it.
 */

export type ChannelActivityState = 'needs_ok' | 'needs_answer' | 'working'

export type ChannelActivity = {
  state: ChannelActivityState
  /** "Needs your OK", "Needs your answer", or what it is doing in plain words ("Searching Gmail"), else "Working". */
  label: string
}

/**
 * Each channel's live state, by channel id, for the channels whose chat is live: waiting on Jo's
 * OK or answer (a request, or an open decision card once its reply has ended), else at work. A
 * channel at rest, or without a chat yet, has none.
 */
export function channelActivity(
  channels: readonly Pick<Channel, 'id' | 'threadId'>[],
  chats: ChatActivityInput,
  /** Each chat's open decision card, by chat. */
  decisions: Readonly<Record<string, unknown>> = {},
): Record<string, ChannelActivity> {
  const { activity } = chats
  const requests = new Map(activity.requestAttention.map((item) => [item.threadId, item]))
  const threads = new Map(chats.threads.map((thread) => [thread.id, thread]))
  const live: Record<string, ChannelActivity> = {}
  for (const channel of channels) {
    if (!channel.threadId) continue
    const request = requests.get(channel.threadId)
    const thread = threads.get(channel.threadId)
    if (request) {
      live[channel.id] = request.label === 'Approval needed'
        ? { state: 'needs_ok', label: INBOX_STATE_LABELS.needs_ok }
        : { state: 'needs_answer', label: INBOX_STATE_LABELS.needs_answer }
    } else if (channel.threadId in decisions && !thread?.inProgress) {
      live[channel.id] = { state: 'needs_answer', label: INBOX_NEED_LABELS.decision }
    } else if (thread && (isThreadRunning(thread) || activity.hasWorkingHelpers(thread.id))) {
      live[channel.id] = { state: 'working', label: runningStepFor(activity, chats.liveSteps ?? {}, thread) || INBOX_STATE_LABELS.working }
    }
  }
  return live
}

export type ChatTabDot = 'attention' | 'unread' | 'working'

/**
 * The Chat tab's dot: amber while a channel's chat waits on Jo, orange while the channel the tab
 * opens has news, and Duet's working blue while a channel works. None while the Chat tab is on
 * show: the channel there says its own state in its header, and the drawer says the others'.
 */
export function chatTabDot(input: {
  /** channelActivity's states. */
  activity: Readonly<Record<string, ChannelActivity>>
  /** Whether the channel the Chat tab opens has news. */
  currentUnread: boolean
  onChatTab: boolean
}): ChatTabDot | null {
  if (input.onChatTab) return null
  const states = Object.values(input.activity).map((entry) => entry.state)
  if (states.some((state) => state !== 'working')) return 'attention'
  if (input.currentUnread) return 'unread'
  return states.length > 0 ? 'working' : null
}
