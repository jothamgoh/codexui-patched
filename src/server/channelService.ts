import { CHANNELS_UPDATED_METHOD } from '../api/channels'
import { TODOS_UPDATED_METHOD } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID, type Channel, type ChannelsSnapshot } from '../types/channels'
import type { ReasoningEffort } from '../types/codex'
import { channelOfChat, chatOnDutyFor } from '../utils/channelChats'
import { isRootChannel } from '../utils/channelTree'
import { agentNameForThreadId, type AgentName } from '../utils/chatProvider'
import { CURATE_RULE, FILE_NAMES_RULE } from '../utils/inboxTasks'
import { SILENT_REPLY } from '../utils/silentReplies'
import { ChannelRequestError, type ChannelStore, type CoverChange } from './channelStore'
import { CLOSE_CARD_RULE } from './inboxTool'
import { ChatUnavailableError, type ProactiveChats, type StartedChat } from './proactiveChats'
import type { TodoStore } from './todoStore'

type ChannelServiceOptions = {
  store: ChannelStore
  todos: Pick<TodoStore, 'clearChannel'>
  chats: Pick<ProactiveChats, 'start' | 'rename' | 'exists'>
  /** Checks the channel's folder before its chat starts there; throws a ChannelRequestError. */
  checkFolder: (path: string) => Promise<string>
  /** Tells open pages what changed: the channels, and to-dos a removed channel left. */
  publish: (method: string, params: unknown) => void
  /** Hears that a channel was removed, once it is gone, so what it owned goes too, such as its check-in. */
  removed?: (channelId: string) => Promise<void>
  /** Hears that a channel's settings changed, such as its "Let a backup cover it" switch. */
  updated?: (channelId: string) => void
  /** The user's standing rules (standingRulesStore.ts), which every channel's chat follows; none when left out. */
  standingRules?: () => Promise<string[]>
}

type OpenedChat = { threadId: string; snapshot: ChannelsSnapshot }

/**
 * A channel's next chat: on this model and effort, opened with this message (its handover; '' for
 * none), and when it covers for the channel's own chat, the cover it starts (channelCover.ts).
 */
export type NextChannelChat = { model: string; effort?: ReasoningEffort; message: string; seenUntilIso: string; cover?: CoverChange }

function warn(error: unknown): void {
  console.warn('[channels]', error instanceof Error ? error.message : error)
}

/**
 * What a chat does with what it finds on its own, such as in the user's mail: what they clearly
 * have to do by a date becomes their own to-do, and several serving one goal one checklist, each
 * item with its date; only what's optional or uncertain is a suggestion, which waits in its own
 * group on Tasks. A look that finds many things groups what belongs together. Every check-in
 * (checkIns.ts) says the same, word for word; when to ask, and how to tell, are CURATE_RULE's.
 */
export const FINDINGS_RULE =
  "Use judgment with what you find on your own: add what the user clearly has to do by a date (a deadline, a payment, a booking at risk, a reply they owe) as their own to-do (todo_update add with userDoes: true), grouping several that serve one goal into one checklist (one to-do whose steps are its items, each with its dueAtIso), and suggest (add without userDoes) only what's optional or what you're unsure they want. When a look finds many things, group the ones that belong together; put what matters now first, say in one line what you added, and don't repeat what's already on their list."

/**
 * Duet's "complete more of the steps itself": before a chat brings the user anything, it does the
 * part it can, so they get a decision with a recommendation rather than a bare to-do, and only what
 * they alone can do becomes their to-do. A channel's chat runs long legwork as a task; a check-in,
 * which can't start tasks, does the quick part and suggests the rest. Both say this, word for word.
 */
export const LEGWORK_RULE =
  'For anything that needs the user, do the part you can first (compare, check, draft, prepare), then bring them a decision with your recommendation, not a bare to-do. Only a step they alone can do, such as paying, signing, turning up or collecting a document, becomes their to-do, with everything else for it ready.'

/**
 * Duet: "If you said you'd send an update and didn't get to it, it reminds you and drafts it." What
 * the user says in a channel's chat they'll do by a time becomes their own to-do due then, which
 * every check-in brings up when it comes due (checkIns.ts).
 */
export const COMMITMENTS_RULE =
  'When the user says they\'ll do something by a time, such as "I\'ll send it tomorrow", add it as their own to-do due then (userDoes: true with dueAtIso) and say so in one line, so they\'re reminded when it\'s due.'

/** How a channel's chat searches the user's mail when asked, as the morning brief does. */
const MAIL_SEARCH_RULE = "Retry a failed search with a simpler query, and start your reply with anything you still couldn't check."

/**
 * Duet reads the calendar with the mail: it flags a clash ahead of time (a meeting over a trip to the
 * airport) and prepares for what's coming. In a channel's instructions and every morning brief's
 * look at mail and the calendar, word for word.
 */
export const CALENDAR_RULE =
  'Read the calendar with the mail: flag a clash ahead of time, such as a meeting during a flight or a trip, and for a trip or event in the coming weeks, check what\'s still unbooked or undone, such as "Japan trip in 40 days; the rental car isn\'t booked yet".'

/**
 * Duet's "draft, don't send": a reply the user owes becomes a draft in its thread, in the account the
 * mail came to, and their to-do says it's ready; sending stays their tap. Mail tools' reply commands
 * send at once, so it says to use a create-draft call. No account is named here: each chat's folder
 * says how it reaches the user's mail. In a channel's instructions and every morning brief's mail
 * rules, word for word.
 */
export const DRAFT_RULE =
  'Draft, don\'t send: for a reply the user owes, create a draft reply in its thread, in the mail account it came to, with a create-draft call (send, reply and forward commands send at once), and add their to-do to send it, such as "Send the reply to Isabel (draft ready)". Never send, archive or delete anything without their explicit OK.'

/**
 * What a channel's chat does when the user asks it to check their mail or what they have to do.
 * Everything's, whose check-in is the morning brief, reads mail since it last looked, or takes the
 * brief's first look when it never has.
 */
function mailLine(root: boolean): string {
  const look = root
    ? ' and read mail since you last looked here, such as at the last [Check-in]; if you never have, take a first look: 6 months back for anything still ahead, 4 weeks back for mail awaiting their reply, and the calendar 3 months ahead'
    : ''
  return `- When the user asks you to check their mail or what they have to do, check their calendar too${look}. ${MAIL_SEARCH_RULE}`
}

/**
 * What heads the user's standing rules (types/standingRules.ts) in a channel's instructions: they win
 * over the lines before them, except that no rule loosens product principle 10, never to spend, send
 * or delete without the user's explicit OK. A task's chat gets no channel instructions, so the
 * channel passes on the rules that apply to a task it starts.
 */
export const STANDING_RULES_INTRO =
  "The user's standing rules, in their own words: what you may do without asking, and what to leave alone. Follow them over the lines above where the two differ, but no rule lets you spend, send or delete anything for the user without their explicit OK. Pass on the ones that apply to a task you start, in its instructions."

/**
 * What Everything's chat is told beyond any channel's: every other channel sits under it, it reads
 * them with the channels tool, and hands a topic with its own channel to that channel.
 */
const EVERYTHING_LINES = [
  "- Every other channel sits under you, one topic each. The channels tool lists them with their tasks, cards and last activity, and reads their recent replies: use it when the user asks how a topic is going.",
  '- When the user asks for something that belongs to a topic with its own channel, hand it to that channel: put the task there with todo_update add or start and channel, or send its chat a message with the channels tool. Say so in one line, such as "I\'ve handed this to holiday plans."',
  '- When a new topic looks likely to keep coming back, suggest a channel for it, with a name and a one-line purpose.',
]

/**
 * What a channel's chat is told, as its system prompt: who it is (by the name of the agent that
 * runs it, Claude unless said), the channel's purpose, how it coordinates the channel's work, and
 * how it checks the user's mail when asked. Everything's chat is told it is the main channel over
 * the others; every other channel's, that it is part of Everything (named `rootName`), which reads it
 * and may hand it work. The user's standing rules come last, in their words. Kept short and in line
 * with the tools' descriptions, which carry the details.
 */
export function channelInstructions(channel: Pick<Channel, 'id' | 'name' | 'purpose'>, rootName = 'Everything', standingRules: string[] = [], agent: AgentName = 'Claude'): string {
  const root = isRootChannel(channel)
  return [
    `You are ${agent} in the user's CodexUI channel “${channel.name}”${root ? ', their main channel' : ''}. A channel is one topic's place for messages and tasks, and you coordinate this topic's work.`,
    ...(channel.purpose ? [`What the user wants you to know about this channel:\n${channel.purpose}`] : []),
    '- Answer quick questions yourself.',
    ...(root ? EVERYTHING_LINES : [
      `- You're part of ${rootName}, the user's main channel. ${rootName} can read your tasks and recent replies, and may hand you work: a task it puts here, which you follow, or a message headed [From channel “${rootName}”], which you act on as the user's ask.`,
    ]),
    "- Tasks are the user's: one for each thing they ask for that's worth tracking, their own to-dos, and ideas for them. Your own steps, checks and follow-ups go in the task you're working on, not in new tasks.",
    '- Run work the user asks for yourself, as a task: start it in its own chat with todo_update start (you follow it), work on it here with start and here: true, or queue it with add, queue: true and a reason, and start it once it can go.',
    "- The user reads a task's title and note as written: title it as their outcome in plain words, with no file names or paths, and write the note to them (\"your …\"). Put how its chat should do the work in instructions, which only that chat reads.",
    "- Route the user's follow-ups about a started task to its chat with todo_update message, instead of doing that work here.",
    "- Add an idea with todo_update add only for work nobody asked for that the user would want. When something needs the user's explicit permission (spending money, sending messages for them, anything that can't be undone), suggest it and say why in its note, or post a decision card.",
    mailLine(root),
    `- ${CALENDAR_RULE}`,
    `- ${DRAFT_RULE}`,
    `- ${FINDINGS_RULE}`,
    `- ${CURATE_RULE}`,
    `- ${LEGWORK_RULE} Run real legwork, such as comparing rental cars, as a task with todo_update start, whose instructions say to end with a decision card and a recommendation; don't do long work in this chat.`,
    `- ${COMMITMENTS_RULE}`,
    root
      ? "- todo_update list shows each task's channel; tasks you add or start here stay in this channel unless you hand them to another."
      : "- todo_update list shows each task's channel; tasks you add or start here belong to this channel.",
    `- Post decisions and reviews with inbox_post. ${CLOSE_CARD_RULE}`,
    `- A [Task] note shows the user the task's reply as a card in this chat, so never restate it, re-check the task's work, or say that you checked it. Write only to add what the card doesn't give, such as a decision, a review card or a next step; otherwise reply with only ${SILENT_REPLY}, which the user never sees.`,
    `- Every message from the user gets an answer: ${SILENT_REPLY} is only for [Task] notes. When a message looks meant for another chat, say so and offer to pass it on.`,
    "- Reply with the result, not the bookkeeping: when you start or add a task, say so in one line with its link; never describe the Tasks list, task states (Working, Ready for review) or clearing a task.",
    '- Keep replies short and easy to read on a phone, in plain everyday words. Lead with the outcome in one sentence ("Your list for today is ready, led by the insurance deal that ends Monday."), then give one item per line as "Topic: plain sentence" with the real numbers, dates and deadlines.',
    `- ${FILE_NAMES_RULE}`,
    '- Say who does what ("buying it is yours to do") and what you didn\'t do or couldn\'t see ("I didn\'t send anything." "Your calendar isn\'t connected, so it\'s not in here."). Suggest as "I suggest X, since Y", and offer more as "I can check whether…".',
    '- When you ask the user to choose, say which you suggest and why, then end the reply with the question and the choices as a short numbered list: each shows as a button the user taps to answer.',
    ...(standingRules.length > 0 ? [`- ${STANDING_RULES_INTRO}`, ...standingRules.map((rule) => `  - ${rule}`)] : []),
  ].join('\n')
}

/**
 * Channels, as in Claude Duet: each gives a topic its own chat that knows the channel's purpose and
 * coordinates its tasks. Every change is published to open pages.
 */
export class ChannelService {
  private readonly store: ChannelStore
  private readonly todos: ChannelServiceOptions['todos']
  private readonly chats: ChannelServiceOptions['chats']
  private readonly checkFolder: (path: string) => Promise<string>
  private readonly publish: (method: string, params: unknown) => void
  private readonly removed: ChannelServiceOptions['removed']
  private readonly updated: ChannelServiceOptions['updated']
  private readonly standingRules: () => Promise<string[]>
  /** Chats being made, by channel, so two opens at once make one chat. */
  private readonly ensuring = new Map<string, Promise<OpenedChat>>()

  constructor(options: ChannelServiceOptions) {
    this.store = options.store
    this.todos = options.todos
    this.chats = options.chats
    this.checkFolder = options.checkFolder
    this.publish = options.publish
    this.removed = options.removed
    this.updated = options.updated
    this.standingRules = options.standingRules ?? (async () => [])
  }

  read(): Promise<ChannelsSnapshot> {
    return this.store.read()
  }

  /** The channel whose chat this is, on duty or one it had before, or null for any other chat. */
  forChat(threadId: string): Promise<Channel | null> {
    return this.store.forChat(threadId)
  }

  /**
   * The chat that takes what is sent to this one now (chatOnDutyFor): a channel's chat on duty for
   * any of its chats, every other chat itself.
   */
  async onDutyFor(threadId: string): Promise<string> {
    return chatOnDutyFor((await this.store.read()).channels, threadId)
  }

  /**
   * A channel chat's instructions (channelInstructions), with the user's standing rules as they are
   * now, or null for any other chat. An earlier chat of a channel keeps them too, for a reply it
   * finishes after it went off duty. Rules that can't be read leave the chat its other instructions.
   */
  async instructionsFor(threadId: string): Promise<string | null> {
    if (!threadId) return null
    const { channels } = await this.store.read()
    const channel = channelOfChat(channels, threadId)?.channel
    if (!channel) return null
    return this.instructionsOf(channel, channels, agentNameForThreadId(threadId))
  }

  /** A chat that was deleted leaves its channel's list; the channel's next open makes one if it was on duty. */
  async chatDeleted(threadId: string): Promise<void> {
    const dropped = await this.store.dropChat(threadId)
    if (dropped) this.publishChannels(dropped.snapshot)
  }

  /** The instructions of a channel's chat run by `agent`, with the standing rules as they are now. */
  private async instructionsOf(channel: Channel, channels: Channel[], agent: AgentName): Promise<string> {
    const rules = await this.standingRules().catch((error: unknown) => {
      warn(error)
      return []
    })
    return channelInstructions(channel, channels.find(isRootChannel)?.name, rules, agent)
  }

  async create(body: unknown): Promise<{ snapshot: ChannelsSnapshot; channel: Channel }> {
    const created = await this.store.create(body)
    this.publishChannels(created.snapshot)
    return created
  }

  /** A new name also renames the channel's chat. A new folder is for chats started later. */
  async update(id: string, body: unknown): Promise<ChannelsSnapshot> {
    const { snapshot, before, channel, changed } = await this.store.update(id, body)
    if (!changed) return snapshot
    this.publishChannels(snapshot)
    if (channel.threadId && channel.name !== before.name) void this.chats.rename(channel.threadId, channel.name).catch(warn)
    if (channel.backupCovers !== before.backupCovers) this.updated?.(id)
    return snapshot
  }

  /**
   * Keeps the channel's chat, which becomes an ordinary chat, and moves its tasks to Everything.
   * What else it owned, such as its check-in, goes with it.
   */
  async remove(id: string): Promise<ChannelsSnapshot> {
    if (id === EVERYTHING_CHANNEL_ID) return (await this.store.remove(id)).snapshot
    if (!(await this.store.read()).channels.some((channel) => channel.id === id)) {
      throw new ChannelRequestError('This channel no longer exists.', 404)
    }
    const todos = await this.todos.clearChannel(id)
    if (todos) this.publish(TODOS_UPDATED_METHOD, { todos })
    const { snapshot } = await this.store.remove(id)
    this.publishChannels(snapshot)
    try {
      await this.removed?.(id)
    } catch (error) {
      warn(error)
    }
    return snapshot
  }

  /**
   * The channel's chat, made if it has none or its chat was deleted or archived: a chat in the
   * channel's folder, named after the channel, on the model new work starts on (proactiveChats.ts),
   * with the channel's instructions and, for Everything, the channels tool.
   */
  ensureChat(id: string): Promise<OpenedChat> {
    const pending = this.ensuring.get(id)
    if (pending) return pending
    const ensured = this.ensureChatNow(id).finally(() => this.ensuring.delete(id))
    this.ensuring.set(id, ensured)
    return ensured
  }

  private async ensureChatNow(id: string): Promise<OpenedChat> {
    const snapshot = await this.store.read()
    const channel = snapshot.channels.find((entry) => entry.id === id)
    if (!channel) throw new ChannelRequestError('This channel no longer exists.', 404)
    if (channel.threadId) {
      if (await this.chats.exists(channel.threadId)) return { threadId: channel.threadId, snapshot }
      // Jo archived or deleted the chat on duty: it leaves the list, and a new chat starts afresh, as
      // before. A backup's chat that covered goes, and the channel's own chat comes back instead.
      const dropped = await this.store.dropChat(channel.threadId)
      if (dropped?.channel.threadId) {
        this.publishChannels(dropped.snapshot)
        return { threadId: dropped.channel.threadId, snapshot: dropped.snapshot }
      }
    }
    const started = await this.startChat(channel)
    const saved = await this.store.putOnDuty(id, { threadId: started.threadId, model: started.model })
    this.publishChannels(saved.snapshot)
    return { threadId: started.threadId, snapshot: saved.snapshot }
  }

  /**
   * Starts the channel's next chat on `next.model`, opened with its handover, and puts it on duty:
   * the chat on duty now goes off and stays in the list as the channel's history (a chapter,
   * channelChapters.ts). Throws a ChannelRequestError when the chat can't start.
   */
  async startNextChat(id: string, next: NextChannelChat): Promise<{ threadId: string; turnId: string; snapshot: ChannelsSnapshot }> {
    const channel = (await this.store.read()).channels.find((entry) => entry.id === id)
    if (!channel) throw new ChannelRequestError('This channel no longer exists.', 404)
    const started = await this.startChat(channel, next)
    const saved = await this.store.putOnDuty(id, { threadId: started.threadId, model: started.model, seenUntilIso: next.seenUntilIso }, next.cover)
    this.publishChannels(saved.snapshot)
    return { threadId: started.threadId, turnId: started.turnId, snapshot: saved.snapshot }
  }

  /**
   * Puts one of the channel's chats back on duty, such as a backup's earlier chat covering again or
   * the channel's own chat once a cover ends (`cover`, channelCover.ts). The chat on duty goes off.
   */
  async returnToDuty(id: string, chat: { threadId: string; model: string }, cover?: CoverChange): Promise<ChannelsSnapshot> {
    const saved = await this.store.putOnDuty(id, chat, cover)
    this.publishChannels(saved.snapshot)
    return saved.snapshot
  }

  /** A new chat for the channel, in its folder, named after it, with its instructions and tools. */
  private async startChat(channel: Channel, next?: NextChannelChat): Promise<StartedChat> {
    try {
      await this.checkFolder(channel.cwd)
    } catch (error) {
      if (!(error instanceof ChannelRequestError)) throw error
      throw new ChannelRequestError(`The channel’s folder, ${channel.cwd}, can’t be used: ${error.message}`, error.status)
    }
    try {
      return await this.chats.start({
        cwd: channel.cwd,
        name: channel.name,
        channel: {
          instructions: async (agent) => this.instructionsOf(channel, (await this.store.read()).channels, agent),
          readsChannels: isRootChannel(channel),
        },
        ...(next ? { model: next.model, ...(next.message ? { message: next.message } : {}), ...(next.effort ? { effort: next.effort } : {}) } : {}),
      })
    } catch (error) {
      if (error instanceof ChatUnavailableError) throw new ChannelRequestError(error.message, 503)
      throw error
    }
  }

  private publishChannels(snapshot: ChannelsSnapshot): void {
    this.publish(CHANNELS_UPDATED_METHOD, { snapshot })
  }
}
