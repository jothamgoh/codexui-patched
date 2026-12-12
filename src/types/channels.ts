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
  /** The channel's Claude chat; null until it is first opened. */
  threadId: string | null
  createdAtIso: string
  updatedAtIso: string
}

export type ChannelsSnapshot = {
  version: number
  /** "Everything" first, then the others in the order they were made. */
  channels: Channel[]
}

export type ChannelDraft = Pick<Channel, 'name' | 'icon' | 'color' | 'purpose' | 'cwd'>
export type ChannelPatch = Partial<ChannelDraft>
