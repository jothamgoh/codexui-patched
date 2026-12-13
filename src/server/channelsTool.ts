import type { ThreadOutcome } from '../api/threadOutcomes'
import type { TodoItem } from '../api/chatTasks'
import type { Channel } from '../types/channels'
import type { InboxItem } from '../types/inbox'
import { findChannel, homesByChat, isRootChannel, subChannels, taskHome } from '../utils/channelTree'
import { parseChatMail } from '../utils/chatMail'
import { checkInWhen } from '../utils/checkIns'
import { clipAtWord } from '../utils/clipText'
import { isSuggestedTodo } from '../utils/inboxTasks'
import { isSilentReply } from '../utils/silentReplies'
import { taskMessageText } from '../utils/taskMessages'
import type { TaskProgress, TaskState } from './taskFollower'
import { MAX_TASK_MESSAGE_LENGTH } from './todoTool'

/**
 * Everything reads its sub-channels, as Claude Duet's main channel does: the `channels` tool its
 * chat alone gets. `list` gives each sub-channel's purpose, its open tasks and cards by state, and
 * its last activity; `read` a sub-channel's recent replies, newest first, capped; `message` sends a
 * sub-channel's chat a request or a note through the chat mailbox, headed `[From channel
 * “Everything”]`, as todo_update message reaches a task's chat. Reading flows up: sub-channels and
 * ordinary chats never get it, and a call from any of them is refused. Nothing a sub-channel does is
 * copied into Everything's chat; Everything reads it when it needs it, and in the morning brief.
 */

export const CHANNELS_TOOL_NAME = 'channels'
export const CHANNELS_ACTIONS = ['list', 'read', 'message'] as const
export type ChannelsAction = (typeof CHANNELS_ACTIONS)[number]

/** Sent with every request (alwaysLoad), so it stays short. */
export const CHANNELS_TOOL_DESCRIPTION =
  "Read the user's other channels, which sit under Everything, and hand them work. "
  + 'list: each channel\'s purpose, open tasks and cards, and last activity. read: a channel\'s recent replies, newest first. '
  + "message: send a channel's chat a request or a note; it arrives from Everything, and its answer stays in that channel. "
  + 'To put a task in a channel, use todo_update add or start with channel.'

export const CHANNELS_FIELD_DESCRIPTIONS = {
  channel: 'For read and message: the channel, by name or id.',
  message: "For message: what to tell the channel's chat.",
  limit: 'For read: how many replies, newest first, 1 to 10; 5 unless set.',
} as const

const ACTION_FIELDS: Readonly<Record<ChannelsAction, readonly string[]>> = {
  list: [],
  read: ['channel', 'limit'],
  message: ['channel', 'message'],
}

const DEFAULT_READ_LIMIT = 5
const MAX_READ_LIMIT = 10
/** One reply as read gives it, and all of them together, so a long channel can't flood Everything's chat. */
const MAX_REPLY_LENGTH = 1_500
const MAX_READ_LENGTH = 8_000
const PURPOSE_LENGTH = 300
const ACTIVITY_LENGTH = 240
const ASKED_LENGTH = 160

/**
 * How a task stands, as list counts open ones: plain words for each of the follower's states, which
 * a model can't misread; done ones aren't counted. A task whose chat finished says so: "idle" read
 * as not started yet, and "done" would read as marked done.
 */
const STATE_WORDS: Readonly<Record<Exclude<TaskState, 'done'>, string>> = {
  'waiting on the user': 'waiting on the user',
  failed: 'failed',
  working: 'working',
  'working here': 'working',
  started: 'working',
  queued: 'queued',
  'ready for review': 'ready for review',
  finished: 'finished, nothing waiting on the user',
  suggested: 'ideas',
  'not started': 'the user\'s own to-dos',
}

const CARD_WORDS: Readonly<Record<InboxItem['kind'], string>> = { decision: 'waiting for an answer', review: 'ready for review', fyi: 'notes' }

export type ChannelsToolOptions = {
  channels: () => Promise<Channel[]>
  todos: () => Promise<TodoItem[]>
  /** How each task is going (taskFollower.progress). */
  progress: (todos: TodoItem[]) => Promise<Map<string, TaskProgress>>
  /** Every card, open or not. */
  cards: () => Promise<InboxItem[]>
  /** Chats' last replies, by chat (threadOutcomes.read). */
  lastReplies: (threadIds: string[]) => Promise<Record<string, ThreadOutcome>>
  /** A chat's turns, oldest first, as thread/read gives them. */
  readTurns: (threadId: string) => Promise<unknown[]>
  /** When each channel whose own check-in is on checks in, by channel id ("daily at 9:00 AM"). */
  checkIns?: () => Promise<Map<string, string>>
  /** A channel's chat, made if it has none yet (ChannelService.ensureChat). */
  channelChat: (channelId: string) => Promise<string>
  /** Queues a message for a chat; the chat mailbox sends it once that chat is not replying. */
  send: (message: { threadId: string; todoId: string; fromThreadId: string; text: string }) => Promise<void>
  /** The home time zone, for when things happened. */
  timeZone: () => string
}

export type ChannelsTool = ReturnType<typeof createChannelsTool>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function oneLine(text: string, maxLength: number): string {
  return clipAtWord(text.replace(/\s+/gu, ' ').trim(), maxLength)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function listed(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`
}

function isAction(value: string): value is ChannelsAction {
  return (CHANNELS_ACTIONS as readonly string[]).includes(value)
}

/** How an open task stands when the follower can't say. */
function plainState(todo: TodoItem): TaskState {
  if (todo.readyAtIso) return 'ready for review'
  if (todo.queued) return 'queued'
  if (todo.threadId) return todo.runHere ? 'working here' : 'started'
  return isSuggestedTodo(todo) ? 'suggested' : 'not started'
}

/** Counts by word, without the ones at zero. */
function counted(words: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const word of words) counts[word] = (counts[word] ?? 0) + 1
  return counts
}

/** A turn's text items of one type, as thread/read gives them. */
function textsOf(turn: Record<string, unknown>, type: 'userMessage' | 'agentMessage'): string[] {
  const items = Array.isArray(turn.items) ? turn.items.map(asRecord) : []
  return items.filter((item) => item?.type === type).map((item) => {
    if (type === 'agentMessage') return readString(item?.text).trim()
    const content = Array.isArray(item?.content) ? item.content.map(asRecord) : []
    return content.filter((part) => part?.type === 'text').map((part) => readString(part?.text)).join('\n').trim()
  }).filter(Boolean)
}

/** What a reply answered, in a few words: what the user wrote, or what CodexUI sent the chat. */
export function askedWords(message: string): string {
  const parts = parseChatMail(message)
  if (parts.length === 0) return message ? `the user wrote “${oneLine(message, ASKED_LENGTH)}”` : 'nothing the user wrote'
  return listed(parts.map((part) => {
    switch (part.kind) {
      case 'task': return `a note on the task “${part.note.title}”`
      case 'inbox': return "the user's answer to a card"
      case 'message': return `a message from “${part.message.from.name}”: “${oneLine(part.message.text, ASKED_LENGTH)}”`
      case 'repeat': return 'a repeat run'
      case 'checkIn': return 'its check-in'
    }
  }))
}

/** A chat's recent replies, newest first, each capped and all of them together, as read answers. */
export function recentReplies(turns: readonly unknown[], limit: number, timeZone: string): { shown: string[]; total: number } {
  const replies = turns.map(asRecord).flatMap((turn) => {
    if (!turn) return []
    const reply = textsOf(turn, 'agentMessage').at(-1) ?? ''
    // A reply that said only NO_REPLY told the user nothing (silentReplies.ts).
    if (isSilentReply(reply)) return []
    const seconds = typeof turn.completedAt === 'number' ? turn.completedAt : typeof turn.startedAt === 'number' ? turn.startedAt : null
    const when = seconds === null ? 'At a time not recorded' : checkInWhen(seconds * 1000, timeZone)
    const failed = turn.status === 'failed' ? ' It stopped with an error.' : ''
    return [`${when}, after ${askedWords(textsOf(turn, 'userMessage')[0] ?? '')}:${failed}\n${clipAtWord(reply, MAX_REPLY_LENGTH)}`]
  }).reverse()
  const shown: string[] = []
  let length = 0
  for (const reply of replies.slice(0, limit)) {
    if (shown.length > 0 && length + reply.length > MAX_READ_LENGTH) break
    shown.push(length + reply.length > MAX_READ_LENGTH ? clipAtWord(reply, MAX_READ_LENGTH) : reply)
    length += reply.length
  }
  return { shown, total: replies.length }
}

/** The channels tool: availableIn says which chat gets it (Everything's), run carries out a call. */
export function createChannelsTool(options: ChannelsToolOptions) {
  /** Whether this chat is Everything's, the only one that reads and messages other channels. */
  const availableIn = async (threadId: string): Promise<boolean> => (
    Boolean(threadId) && (await options.channels()).some((channel) => isRootChannel(channel) && channel.threadId === threadId)
  )

  /** Why a chat that isn't Everything's can't use the tool. */
  const refusal = (channels: Channel[], threadId: string): string => {
    const own = threadId ? channels.find((channel) => channel.threadId === threadId) : null
    return "Only Everything, the user's main channel, reads and messages other channels."
      + (own ? ` This chat is the channel "${own.name}": work with its own tasks through todo_update.` : '')
  }

  /** A sub-channel a call names; throws, naming them, when none matches or it names Everything. */
  const subChannelNamed = (channels: Channel[], given: unknown): Channel => {
    if (typeof given !== 'string' || !given.trim()) throw new Error("channel is required: the channel's name or id.")
    const found = findChannel(channels, given)
    if (found && isRootChannel(found)) throw new Error('That is Everything itself, this chat.')
    if (!found) {
      const names = subChannels(channels).map((channel) => `"${channel.name}"`)
      throw new Error(`No channel is called "${given.trim()}". ${names.length > 0 ? `The channels under Everything are ${listed(names)}.` : 'Everything has no channels under it yet.'}`)
    }
    return found
  }

  const list = async (channels: Channel[]): Promise<string> => {
    const subs = subChannels(channels)
    if (subs.length === 0) return 'Everything has no channels under it yet. When a topic keeps coming back, suggest a channel for it.'
    const [todos, cards, checkIns] = await Promise.all([
      options.todos(),
      options.cards(),
      options.checkIns?.().catch(() => new Map<string, string>()) ?? new Map<string, string>(),
    ])
    const open = todos.filter((todo) => !todo.completedAtIso)
    const inSubs = open.filter((todo) => !isRootChannel({ id: taskHome(todo, channels) }))
    const progress = await options.progress(inSubs).catch(() => new Map<string, TaskProgress>())
    const replies = await options.lastReplies(subs.flatMap((channel) => (channel.threadId ? [channel.threadId] : []))).catch(() => ({} as Record<string, ThreadOutcome>))
    const homes = homesByChat(channels, todos)
    const zone = options.timeZone()
    return JSON.stringify({
      channels: subs.map((channel) => {
        const tasks = inSubs.filter((todo) => taskHome(todo, channels) === channel.id)
        const states = tasks.flatMap((todo) => {
          const state = progress.get(todo.id)?.state ?? plainState(todo)
          return state === 'done' ? [] : [STATE_WORDS[state]]
        })
        const openCards = cards.filter((card) => card.status === 'open' && homes.get(card.threadId) === channel.id)
        // The newest of its chat's last reply and its tasks' last results.
        const events = [
          ...(channel.threadId && replies[channel.threadId] ? [{ atMs: Date.parse(replies[channel.threadId]!.completedAt), where: 'its chat', said: replies[channel.threadId]!.body }] : []),
          ...tasks.flatMap((todo) => {
            const known = progress.get(todo.id)
            return known?.atIso && known.outcome ? [{ atMs: Date.parse(known.atIso), where: `the task “${oneLine(todo.text, 80)}”`, said: known.outcome }] : []
          }),
        ].filter((event) => Number.isFinite(event.atMs)).sort((left, right) => right.atMs - left.atMs)
        const latest = events[0]
        return {
          name: channel.name,
          id: channel.id,
          ...(channel.purpose ? { purpose: oneLine(channel.purpose, PURPOSE_LENGTH) } : {}),
          tasks: counted(states),
          cards: counted(openCards.map((card) => CARD_WORDS[card.kind])),
          lastActivity: latest ? `${checkInWhen(latest.atMs, zone)}, ${latest.where}: ${oneLine(latest.said, ACTIVITY_LENGTH)}` : 'Nothing yet.',
          ...(checkIns.has(channel.id) ? { checksIn: checkIns.get(channel.id) } : {}),
        }
      }),
    })
  }

  const read = async (channels: Channel[], args: Record<string, unknown>): Promise<string> => {
    const channel = subChannelNamed(channels, args.channel)
    if (args.limit !== undefined && (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1)) throw new Error('limit must be a whole number from 1 to 10.')
    const limit = Math.min(typeof args.limit === 'number' ? args.limit : DEFAULT_READ_LIMIT, MAX_READ_LIMIT)
    if (!channel.threadId) return `"${channel.name}" has no replies yet: its chat hasn't been opened.`
    let turns: unknown[]
    try {
      turns = await options.readTurns(channel.threadId)
    } catch (error) {
      throw new Error(`The chat of "${channel.name}" couldn't be read: ${errorMessage(error)}`)
    }
    const { shown, total } = recentReplies(turns, limit, options.timeZone())
    if (shown.length === 0) return `"${channel.name}" has no replies yet.`
    return [`Recent replies in "${channel.name}", newest first (${String(shown.length)} of ${String(total)}):`, ...shown].join('\n\n')
  }

  const message = async (channels: Channel[], threadId: string, args: Record<string, unknown>): Promise<string> => {
    const channel = subChannelNamed(channels, args.channel)
    if (typeof args.message !== 'string' || !args.message.trim()) throw new Error("message is required: what to tell the channel's chat.")
    const text = args.message.trim()
    if (text.length > MAX_TASK_MESSAGE_LENGTH) throw new Error(`message is longer than ${String(MAX_TASK_MESSAGE_LENGTH)} characters.`)
    let chatId: string
    try {
      chatId = await options.channelChat(channel.id)
    } catch (error) {
      throw new Error(`Nothing was sent: the chat of "${channel.name}" couldn't open: ${errorMessage(error)}`)
    }
    const everything = channels.find(isRootChannel)
    await options.send({ threadId: chatId, todoId: '', fromThreadId: threadId, text: taskMessageText({ from: { kind: 'channel', name: everything?.name ?? 'Everything' }, text }) })
    return `Sent to "${channel.name}": it goes out once its chat isn't replying. Its answer stays in that channel; read it there later with read.`
  }

  /** Carries out one call from the chat `threadId`, and answers with what to tell the model. */
  const run = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    const action = typeof args.action === 'string' ? args.action : ''
    if (!isAction(action)) throw new Error(`Unsupported channels action: ${action || '(missing)'}. Use one of ${CHANNELS_ACTIONS.join(', ')}.`)
    const extra = Object.keys(args).filter((key) => key !== 'action' && args[key] !== undefined && args[key] !== null && !ACTION_FIELDS[action].includes(key))
    if (extra.length > 0) {
      const takes = ACTION_FIELDS[action].length > 0 ? `It takes ${listed(ACTION_FIELDS[action])}.` : 'It takes no other fields.'
      throw new Error(`${action} doesn't take ${listed(extra)}. ${takes}`)
    }
    const channels = await options.channels()
    if (!channels.some((channel) => isRootChannel(channel) && channel.threadId === threadId && Boolean(threadId))) throw new Error(refusal(channels, threadId))
    if (action === 'list') return list(channels)
    if (action === 'read') return read(channels, args)
    return message(channels, threadId, args)
  }

  return { availableIn, run }
}
