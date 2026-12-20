/**
 * Channels, as in Claude Duet: each topic gets its own place for messages and tasks. A channel
 * is a Claude chat that knows the channel's purpose and coordinates its tasks: it suggests them,
 * follows them and reports back. "Everything" is the main channel and always exists. Jo's
 * ordinary chats are not channels and stay as they are.
 */

export const EVERYTHING_CHANNEL_ID = 'everything'

/** The icons a channel can pick, drawn as line icons in the channel's colour. */
export const CHANNEL_ICONS = [
  'layers', 'briefcase', 'code', 'plane', 'home', 'heart', 'book', 'chart', 'sparkles', 'leaf', 'calendar', 'wallet',
] as const
export type ChannelIcon = (typeof CHANNEL_ICONS)[number]

export const CHANNEL_COLORS = ['orange', 'pink', 'blue', 'green', 'amber', 'purple', 'grey'] as const
export type ChannelColor = (typeof CHANNEL_COLORS)[number]

export type Channel = {
  /** `everything` for the main channel, `ch_<12 hex>` for the others. */
  id: string
  name: string
  icon: ChannelIcon
  color: ChannelColor
  /** What Claude should know about this channel, as the user wrote it. '' when none. */
  purpose: string
  /** The folder the channel's chat and the tasks started from it run in. */
  cwd: string
  /**
   * The chat on duty: the one everything addressed to the channel's chat goes to. null until the
   * channel is first opened. Always the on-duty entry of `chats` (onDutyChat in utils/channelChats.ts).
   */
  threadId: string | null
  /** Every chat the channel has had, in the order they started; at most one is on duty. */
  chats: ChannelChat[]
  createdAtIso: string
  updatedAtIso: string
}

/**
 * One chat of a channel. Each provider keeps the chat's history; CodexUI keeps only this record. A
 * channel moves on to a new chat when its chat grows too big (a chapter), and the old one stays here
 * as its history.
 */
export type ChannelChat = {
  threadId: string
  /** The model it started on; '' for a chat from before channels kept this list. */
  model: string
  startedAtIso: string
  /** When it stopped being on duty; null while it is. */
  offDutyAtIso: string | null
  /**
   * How far it has seen the channel's conversation: it holds, or was handed, everything said in the
   * channel before this time. A chat coming back on duty needs only what the others said since.
   */
  seenUntilIso: string
}

export type ChannelsSnapshot = {
  version: number
  /** "Everything" first, then the others in the order they were made. */
  channels: Channel[]
}

export type ChannelDraft = Pick<Channel, 'name' | 'icon' | 'color' | 'purpose' | 'cwd'>
export type ChannelPatch = Partial<ChannelDraft>
