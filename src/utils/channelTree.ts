import type { TodoItem } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID, type Channel } from '../types/channels'

/**
 * Channels as Claude Duet nests them: Everything is the root, the user's main channel, and every
 * other channel is a sub-channel of it, one level deep. The tree is implicit: no channel stores a
 * parent. Reading flows up (Everything reads its sub-channels) and work stays where it belongs:
 * each task and card lives in one channel, its home. Kept free of Vue so the server, the page and
 * the tests share it.
 */

/** Whether this is Everything, the root every other channel sits under. */
export function isRootChannel(channel: Pick<Channel, 'id'>): boolean {
  return channel.id === EVERYTHING_CHANNEL_ID
}

/** Everything's sub-channels: every other channel, in the order they were made. */
export function subChannels<T extends Pick<Channel, 'id'>>(channels: readonly T[]): T[] {
  return channels.filter((channel) => !isRootChannel(channel))
}

/**
 * The sub-channels a search in the desktop sidebar's Channels keeps: those whose name or purpose
 * holds every word typed, in any case; all of them for an empty search.
 */
export function searchSubChannels<T extends Pick<Channel, 'id' | 'name' | 'purpose'>>(channels: readonly T[], query: string): T[] {
  const words = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  return subChannels(channels).filter((channel) => {
    const text = `${channel.name} ${channel.purpose}`.toLocaleLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** A channel's name as it is matched: lower case, without a leading #, hyphens, underscores and spaces alike. */
function nameKey(name: string): string {
  return name.trim().replace(/^#/u, '').toLocaleLowerCase().replace(/[\s_-]+/gu, ' ').trim()
}

/**
 * The channel a chat names, by id or by name as people write it ("holiday plans", "#holiday-plans",
 * "Holiday-Plans"); null when none matches.
 */
export function findChannel<T extends Pick<Channel, 'id' | 'name'>>(channels: readonly T[], nameOrId: string): T | null {
  const given = nameOrId.trim()
  if (!given) return null
  const key = nameKey(given)
  return channels.find((channel) => channel.id === given) ?? channels.find((channel) => nameKey(channel.name) === key) ?? null
}

/** Where a task lives: its channel while that channel exists, else Everything. */
export function taskHome(todo: Pick<TodoItem, 'channelId'>, channels: readonly Pick<Channel, 'id'>[]): string {
  const channelId = todo.channelId ?? ''
  return channelId && channels.some((channel) => channel.id === channelId) ? channelId : EVERYTHING_CHANNEL_ID
}

/**
 * The sub-channel each chat belongs to, by chat: a sub-channel's own chat, and the chat of each of
 * its tasks. A card lives where its chat does (cardHome), so a sub-channel holds the cards its chat
 * and its tasks' chats post.
 */
export function homesByChat(
  channels: readonly Pick<Channel, 'id' | 'threadId'>[],
  todos: readonly Pick<TodoItem, 'channelId' | 'threadId'>[],
): Map<string, string> {
  const homes = new Map<string, string>()
  for (const channel of subChannels(channels)) if (channel.threadId) homes.set(channel.threadId, channel.id)
  for (const todo of todos) {
    const home = taskHome(todo, channels)
    if (todo.threadId && !isRootChannel({ id: home }) && !homes.has(todo.threadId)) homes.set(todo.threadId, home)
  }
  return homes
}

/** Where a card lives: the sub-channel its chat belongs to (homesByChat), else Everything. */
export function cardHome(card: { threadId: string }, homes: ReadonlyMap<string, string>): string {
  return homes.get(card.threadId) ?? EVERYTHING_CHANNEL_ID
}
