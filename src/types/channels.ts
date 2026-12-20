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
  /**
   * Whether a backup model may answer for the channel while its chat is out of usage, when Settings ›
   * Proactive work lets backups cover paused channels. On unless Jo switched it off for this channel.
   */
  backupCovers: boolean
  /**
   * The last time a backup's chat covered for the channel's own chat, which ran out of usage: while
   * `endedAtIso` is null, the backup's chat is the one on duty. null when no backup ever covered.
   */
  cover: ChannelCover | null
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

/**
 * A backup's chat answering for a channel whose own chat ran out of usage (channelCover.ts on the
 * server). The channel's own chat comes back on duty once its model has room again.
 */
export type ChannelCover = {
  /** The chat that ran out, which gets the channel back, and its model. */
  mainThreadId: string
  mainModel: string
  /** The backup's chat that covers, on duty while the cover lasts, and its model. */
  coverThreadId: string
  coverModel: string
  /** When a backup took the channel. */
  sinceIso: string
  /** When the main model's usage should be back, when its agent could tell; null when not known. */
  backAtIso: string | null
  /** The backup hands back no sooner than this long after `sinceIso`, so the channel never flaps. */
  minMs: number
  /** When the channel's own chat came back on duty; null while the cover lasts. */
  endedAtIso: string | null
}

export type ChannelsSnapshot = {
  version: number
  /** "Everything" first, then the others in the order they were made. */
  channels: Channel[]
}

export type ChannelDraft = Pick<Channel, 'name' | 'icon' | 'color' | 'purpose' | 'cwd'>
export type ChannelPatch = Partial<ChannelDraft & Pick<Channel, 'backupCovers'>>
