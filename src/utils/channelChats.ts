import type { ChannelChat } from '../types/channels'

/**
 * Marks the handover a channel's new chat is opened with (channelHandover.ts): history reads leave
 * it out, and the chat shows it as one quiet line (HANDED_OVER_NOTE in continueNotes.ts).
 */
export const HANDOVER_HEAD = '[Handover]'

/** Whether a message is a handover CodexUI wrote. */
export function isHandoverMessage(text: string): boolean {
  return text.trimStart().startsWith(`${HANDOVER_HEAD} `)
}

/**
 * How a handover that moves a task to another model names what it's for, so its chat shows it as a
 * task's handover, not a channel's (continueNotes.ts).
 */
export const TASK_HANDOVER_SUBJECT = "What it's for: the user's task"

/** Whether a handover moved a task to this chat, rather than carried on a channel. */
export function isTaskHandover(text: string): boolean {
  return isHandoverMessage(text) && text.includes(`\n\n${TASK_HANDOVER_SUBJECT} `)
}

/**
 * A channel's chats, in the order they started, with one on duty: the chat that everything
 * addressed to "the channel's chat" goes to at the moment it is sent (mail, check-ins, Everything's
 * messages, task notes). The older ones are the channel's history, read and searched where they
 * live. Shared by the server and the page, and kept free of Vue so tests load it.
 */

/**
 * A channel as these read it. A snapshot from a server that kept one chat per channel has no
 * `chats`, only `threadId`, which reads as that chat on duty: a page loaded before the server
 * restarts with this change keeps working.
 */
export type WithChats = { chats?: readonly ChannelChat[]; threadId?: string | null }

/** The channel's chats, in the order they started. */
export function chatsOf(channel: WithChats): readonly ChannelChat[] {
  if (Array.isArray(channel.chats)) return channel.chats
  return channel.threadId ? [{ threadId: channel.threadId, model: '', startedAtIso: '', offDutyAtIso: null, seenUntilIso: '' }] : []
}

/** The chat on duty now; null before the channel's first chat, or once Jo deleted it. */
export function onDutyChat(channel: WithChats): ChannelChat | null {
  const chats = chatsOf(channel)
  for (let index = chats.length - 1; index >= 0; index -= 1) {
    const chat = chats[index]
    if (chat && chat.offDutyAtIso === null) return chat
  }
  return null
}

/** Every chat of the channel, on duty or not, in the order they started. */
export function channelChatIds(channel: WithChats): string[] {
  return chatsOf(channel).map((chat) => chat.threadId)
}

/** The channel's earlier chats, newest first: every one but the chat on duty. */
export function earlierChats(channel: WithChats): ChannelChat[] {
  return chatsOf(channel).filter((chat) => chat.offDutyAtIso !== null).reverse()
}

/** The chat the channel started before this one, to read from "Earlier in this channel"; null for its first. */
export function chatBefore(channel: WithChats, threadId: string): string | null {
  const chats = chatsOf(channel)
  const index = chats.findIndex((chat) => chat.threadId === threadId)
  return index > 0 ? chats[index - 1]?.threadId ?? null : null
}

/** The channel a chat belongs to, on duty or not, with its entry; null for any other chat. */
export function channelOfChat<C extends WithChats>(channels: readonly C[], threadId: string): { channel: C; chat: ChannelChat } | null {
  if (!threadId) return null
  for (const channel of channels) {
    const chat = chatsOf(channel).find((entry) => entry.threadId === threadId)
    if (chat) return { channel, chat }
  }
  return null
}

/**
 * The chat that takes what is addressed to this one now: a channel's chat on duty for any of the
 * channel's chats, so a task note for a chat the channel has moved on from reaches the chat that
 * carries on. Any other chat, and a channel with none on duty, keep their own.
 */
export function chatOnDutyFor(channels: readonly WithChats[], threadId: string): string {
  const found = channelOfChat(channels, threadId)
  if (!found) return threadId
  return onDutyChat(found.channel)?.threadId ?? threadId
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isoOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : fallback
}

/**
 * A stored channel's chats. A channel saved before channels kept a list names one chat
 * (`threadId`): it becomes the one entry, on duty, as started when the channel was. An entry that
 * no longer fits is dropped, and a second one on duty goes off duty, so exactly one stays on duty.
 */
export function readStoredChats(record: Record<string, unknown>, channelCreatedAtIso: string): ChannelChat[] {
  if (!Array.isArray(record.chats)) {
    const threadId = typeof record.threadId === 'string' ? record.threadId.trim() : ''
    return threadId ? [{ threadId, model: '', startedAtIso: channelCreatedAtIso, offDutyAtIso: null, seenUntilIso: channelCreatedAtIso }] : []
  }
  const seen = new Set<string>()
  const chats = record.chats.flatMap((value): ChannelChat[] => {
    const entry = asRecord(value)
    const threadId = typeof entry?.threadId === 'string' ? entry.threadId.trim() : ''
    if (!entry || !threadId || seen.has(threadId)) return []
    seen.add(threadId)
    const startedAtIso = isoOr(entry.startedAtIso, channelCreatedAtIso)
    return [{
      threadId,
      model: typeof entry.model === 'string' ? entry.model : '',
      startedAtIso,
      offDutyAtIso: entry.offDutyAtIso === null ? null : isoOr(entry.offDutyAtIso, startedAtIso),
      seenUntilIso: isoOr(entry.seenUntilIso, startedAtIso),
    }]
  })
  const onDuty = onDutyChat({ chats })
  return chats.map((chat) => chat.offDutyAtIso === null && chat !== onDuty ? { ...chat, offDutyAtIso: chat.startedAtIso } : chat)
}

/**
 * The chats once `threadId` comes on duty at `nowIso`: the chat on duty goes off, having seen the
 * channel until now, and `threadId` joins the list (or, already in it, comes back on duty). A new
 * chat has seen the channel until `seenUntilIso`, what it was handed, else now.
 */
export function putChatOnDuty(
  chats: readonly ChannelChat[],
  next: { threadId: string; model: string; seenUntilIso?: string },
  nowIso: string,
): ChannelChat[] {
  const offDuty = chats.map((chat) => chat.offDutyAtIso === null && chat.threadId !== next.threadId
    ? { ...chat, offDutyAtIso: nowIso, seenUntilIso: nowIso }
    : chat)
  const known = offDuty.find((chat) => chat.threadId === next.threadId)
  if (known) return offDuty.map((chat) => chat === known ? { ...chat, offDutyAtIso: null } : chat)
  return [...offDuty, { threadId: next.threadId, model: next.model, startedAtIso: nowIso, offDutyAtIso: null, seenUntilIso: next.seenUntilIso ?? nowIso }]
}
