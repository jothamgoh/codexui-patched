import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  CHANNEL_COLORS,
  CHANNEL_ICONS,
  EVERYTHING_CHANNEL_ID,
  type Channel,
  type ChannelColor,
  type ChannelIcon,
  type ChannelChat,
  type ChannelCover,
  type ChannelsSnapshot,
} from '../types/channels'
import { channelOfChat, onDutyChat, putChatOnDuty, readStoredChats } from '../utils/channelChats'
import { activeCover, readStoredCover } from '../utils/channelCover'

export const MAX_CHANNEL_NAME_LENGTH = 40
export const MAX_CHANNEL_PURPOSE_LENGTH = 2000

/** "Everything" until someone changes it; it is not written down before then. */
const EVERYTHING = { id: EVERYTHING_CHANNEL_ID, name: 'Everything', icon: 'layers', color: 'orange', purpose: '' } as const
/** The times an "Everything" that was never written down reports. */
const NEVER_SAVED_ISO = new Date(0).toISOString()

/** A request the user can fix, or a service that is down; the message is shown as is. */
export class ChannelRequestError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 503) {
    super(message)
  }
}

export type ChannelFields = { name: string; icon: ChannelIcon; color: ChannelColor; purpose: string }

/** What putting a chat on duty does to the channel's cover (channelCover.ts). */
export type CoverChange =
  /** The chat put on duty covers for `covers`, the channel's own chat, which ran out of usage. */
  | { covers: { threadId: string; model: string }; sinceIso: string; backAtIso: string | null; minMs: number }
  /** The channel's own chat is back on duty: the cover ends. */
  | { ends: true }

type ChannelStoreOptions = {
  stateFilePath: string
  /** Where "Everything" runs until someone picks its folder, and so where new channels run by default. */
  defaultCwd: () => Promise<string>
  /** Checks a folder the browser sent and answers the path to keep; throws a ChannelRequestError. */
  checkFolder: (path: string) => Promise<string>
  now?: () => Date
}

type StoredState = { version: number; channels: Channel[] }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function readName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
  if (!name) throw new ChannelRequestError('Give the channel a name.', 400)
  if (name.length > MAX_CHANNEL_NAME_LENGTH) throw new ChannelRequestError(`Keep the channel name to ${String(MAX_CHANNEL_NAME_LENGTH)} characters.`, 400)
  return name
}

function readIcon(value: unknown): ChannelIcon {
  if (!isOneOf(CHANNEL_ICONS, value)) throw new ChannelRequestError('Choose one of the channel icons.', 400)
  return value
}

function readColor(value: unknown): ChannelColor {
  if (!isOneOf(CHANNEL_COLORS, value)) throw new ChannelRequestError('Choose one of the channel colours.', 400)
  return value
}

function readPurpose(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ChannelRequestError('Write the purpose as text.', 400)
  const purpose = value.trim()
  if (purpose.length > MAX_CHANNEL_PURPOSE_LENGTH) throw new ChannelRequestError('Keep the purpose to 2,000 characters.', 400)
  return purpose
}

/** '' when left out, for the default folder. */
function readCwd(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new ChannelRequestError('Choose a folder for the channel.', 400)
  return value.trim()
}

/** A new channel's fields from a request body; cwd is '' when the body leaves it out. */
export function parseChannelDraft(value: unknown): ChannelFields & { cwd: string } {
  const body = asRecord(value)
  if (!body) throw new ChannelRequestError('Send the channel as a JSON object.', 400)
  return { name: readName(body.name), icon: readIcon(body.icon), color: readColor(body.color), purpose: readPurpose(body.purpose), cwd: readCwd(body.cwd) }
}

function readBackupCovers(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ChannelRequestError('Set backupCovers to true or false.', 400)
  return value
}

/** The fields an edit sets; fields it leaves out stay as they are. */
export function parseChannelPatch(value: unknown): Partial<ChannelFields & { cwd: string; backupCovers: boolean }> {
  const body = asRecord(value)
  if (!body) throw new ChannelRequestError('Send the changes as a JSON object.', 400)
  const cwd = body.cwd === undefined ? undefined : readCwd(body.cwd)
  if (cwd === '') throw new ChannelRequestError('Choose a folder for the channel.', 400)
  return {
    ...(body.name === undefined ? {} : { name: readName(body.name) }),
    ...(body.icon === undefined ? {} : { icon: readIcon(body.icon) }),
    ...(body.color === undefined ? {} : { color: readColor(body.color) }),
    ...(body.purpose === undefined ? {} : { purpose: readPurpose(body.purpose) }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(body.backupCovers === undefined ? {} : { backupCovers: readBackupCovers(body.backupCovers) }),
  }
}

function storedString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** One stored channel; one that no longer fits the shape is dropped, never the file. */
function readStoredChannel(value: unknown): Channel | null {
  const record = asRecord(value)
  const id = storedString(record?.id)
  const name = storedString(record?.name).trim()
  const cwd = storedString(record?.cwd)
  if (!record || !id || !name || !cwd || !isOneOf(CHANNEL_ICONS, record.icon) || !isOneOf(CHANNEL_COLORS, record.color)) return null
  const createdAtIso = storedString(record.createdAtIso) || NEVER_SAVED_ISO
  const updatedAtIso = storedString(record.updatedAtIso) || createdAtIso
  const chats = readStoredChats(record, createdAtIso)
  return {
    id,
    name,
    icon: record.icon,
    color: record.color,
    purpose: storedString(record.purpose),
    cwd,
    threadId: onDutyChat({ chats })?.threadId ?? null,
    chats,
    // Saved before channels had the switch: on, as for every channel until Jo switches it off.
    backupCovers: record.backupCovers !== false,
    cover: readStoredCover(record.cover, chats, updatedAtIso),
    createdAtIso,
    updatedAtIso,
  }
}

/** Null when the text is not channel state at all. */
function parseState(raw: string): StoredState | null {
  let record: Record<string, unknown> | null
  try {
    record = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!record || !Array.isArray(record.channels)) return null
  const seen = new Set<string>()
  const channels = record.channels.map(readStoredChannel).filter((channel): channel is Channel => {
    if (!channel || seen.has(channel.id)) return false
    seen.add(channel.id)
    return true
  })
  return { version: typeof record.version === 'number' ? record.version : 0, channels }
}

/** A channel's new chats, with the chat on duty they name. */
function withChats(chats: ChannelChat[]): Pick<Channel, 'chats' | 'threadId'> {
  return { chats, threadId: onDutyChat({ chats })?.threadId ?? null }
}

/** The channel's cover once `next` is on duty, as `change` says; without a change it stays. */
function coverAfter(channel: Channel, next: { threadId: string; model: string }, change: CoverChange | undefined, nowIso: string): ChannelCover | null {
  if (!change) return channel.cover
  if ('ends' in change) return channel.cover ? { ...channel.cover, endedAtIso: channel.cover.endedAtIso ?? nowIso } : null
  return {
    mainThreadId: change.covers.threadId,
    mainModel: change.covers.model,
    coverThreadId: next.threadId,
    coverModel: next.model,
    sinceIso: change.sinceIso,
    backAtIso: change.backAtIso,
    minMs: change.minMs,
    endedAtIso: null,
  }
}

/**
 * A channel's chats and cover once a chat is gone. Its own chat gone, a cover has no chat to hand
 * back to and is dropped: the backup's chat carries on as the channel's. The backup's chat gone while
 * it covers, the channel's own chat comes back on duty, to wait for usage as before.
 */
function withoutChat(channel: Channel, threadId: string, nowIso: string): Pick<Channel, 'chats' | 'threadId' | 'cover'> {
  const chats = channel.chats.filter((chat) => chat.threadId !== threadId)
  const cover = channel.cover
  if (cover?.mainThreadId === threadId) return { ...withChats(chats), cover: null }
  const covering = activeCover(channel)
  if (covering?.coverThreadId === threadId && !onDutyChat({ chats })) {
    const back = putChatOnDuty(chats, { threadId: covering.mainThreadId, model: covering.mainModel }, nowIso)
    return { ...withChats(back), cover: { ...covering, endedAtIso: nowIso } }
  }
  return { ...withChats(chats), cover }
}

function newChannelId(): string {
  return `ch_${randomUUID().replace(/-/gu, '').slice(0, 12)}`
}

function sameName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

/**
 * Channels, as in Claude Duet: one JSON file written atomically and read on every call. "Everything"
 * is always there, from defaults until someone changes it. Every change goes through one queue;
 * a damaged file is never overwritten.
 */
export class ChannelStore {
  private readonly stateFilePath: string
  private readonly defaultCwd: () => Promise<string>
  private readonly checkFolder: (path: string) => Promise<string>
  private readonly now: () => Date
  private operationQueue: Promise<void> = Promise.resolve()

  constructor(options: ChannelStoreOptions) {
    this.stateFilePath = options.stateFilePath
    this.defaultCwd = options.defaultCwd
    this.checkFolder = options.checkFolder
    this.now = options.now ?? (() => new Date())
  }

  read(): Promise<ChannelsSnapshot> {
    return this.enqueue(async () => this.snapshot(await this.load()))
  }

  /** The channel whose chat this is, on duty or one it had before, or null for any other chat. */
  async forChat(threadId: string): Promise<Channel | null> {
    if (!threadId) return null
    return channelOfChat((await this.read()).channels, threadId)?.channel ?? null
  }

  async create(body: unknown): Promise<{ snapshot: ChannelsSnapshot; channel: Channel }> {
    const draft = parseChannelDraft(body)
    const cwd = draft.cwd ? await this.checkFolder(draft.cwd) : ''
    return this.mutate(async (channels, nowIso) => {
      const everything = await this.everything(channels)
      this.assertFreeName([everything, ...channels], draft.name)
      const channel: Channel = {
        id: newChannelId(),
        name: draft.name,
        icon: draft.icon,
        color: draft.color,
        purpose: draft.purpose,
        cwd: cwd || everything.cwd,
        threadId: null,
        chats: [],
        backupCovers: true,
        cover: null,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      }
      return { channels: [...channels, channel], result: channel }
    }).then(({ snapshot, result }) => ({ snapshot, channel: result }))
  }

  /** `changed` is false when the edit sets what is already there; nothing is saved then. */
  async update(id: string, body: unknown): Promise<{ snapshot: ChannelsSnapshot; before: Channel; channel: Channel; changed: boolean }> {
    const patch = parseChannelPatch(body)
    const cwd = patch.cwd === undefined ? undefined : await this.checkFolder(patch.cwd)
    return this.enqueue(async () => {
      const state = await this.load()
      const current = await this.withEverything(state.channels)
      const before = current.find((channel) => channel.id === id)
      if (!before) throw new ChannelRequestError('This channel no longer exists.', 404)
      if (patch.name !== undefined) this.assertFreeName(current.filter((channel) => channel !== before), patch.name)
      const fields = { ...patch, ...(cwd === undefined ? {} : { cwd }) }
      const changed = (Object.keys(fields) as Array<keyof typeof fields>).some((key) => fields[key] !== before[key])
      if (!changed) return { snapshot: { version: state.version, channels: current }, before, channel: before, changed }
      const channel = this.changed(before, fields)
      const snapshot = await this.save(state, this.replace(state.channels, channel))
      return { snapshot, before, channel, changed }
    })
  }

  async remove(id: string): Promise<{ snapshot: ChannelsSnapshot; channel: Channel }> {
    if (id === EVERYTHING_CHANNEL_ID) throw new ChannelRequestError('“Everything” is the main channel, so it can’t be deleted.', 400)
    return this.mutate(async (channels) => {
      const channel = channels.find((entry) => entry.id === id)
      if (!channel) throw new ChannelRequestError('This channel no longer exists.', 404)
      return { channels: channels.filter((entry) => entry !== channel), result: channel }
    }).then(({ snapshot, result }) => ({ snapshot, channel: result }))
  }

  /**
   * Puts a chat on duty for the channel (putChatOnDuty): the chat on duty goes off and stays in the
   * list as the channel's history, and this one joins it, or comes back on duty. `cover` starts or
   * ends a backup's cover in the same write, so a restart finds the two agreeing.
   */
  async putOnDuty(id: string, next: { threadId: string; model: string; seenUntilIso?: string }, cover?: CoverChange): Promise<{ snapshot: ChannelsSnapshot; channel: Channel }> {
    return this.enqueue(async () => {
      const state = await this.load()
      const current = (await this.withEverything(state.channels)).find((channel) => channel.id === id)
      if (!current) throw new ChannelRequestError('This channel was deleted.', 404)
      const nowIso = this.now().toISOString()
      const channel = this.changed(current, { ...withChats(putChatOnDuty(current.chats, next, nowIso)), cover: coverAfter(current, next, cover, nowIso) })
      return { snapshot: await this.save(state, this.replace(state.channels, channel)), channel }
    })
  }

  /**
   * Takes a chat that is gone (deleted, or archived while on duty) off its channel's list; the
   * channel's next open starts a new one when it was on duty, unless a backup's chat covering for the
   * channel's own chat was the one gone, which brings that chat back (withoutChat). Null when no
   * channel had it.
   */
  async dropChat(threadId: string): Promise<{ snapshot: ChannelsSnapshot; channel: Channel } | null> {
    return this.enqueue(async () => {
      const state = await this.load()
      const found = channelOfChat(await this.withEverything(state.channels), threadId)
      if (!found) return null
      const channel = this.changed(found.channel, withoutChat(found.channel, threadId, this.now().toISOString()))
      return { snapshot: await this.save(state, this.replace(state.channels, channel)), channel }
    })
  }

  private assertFreeName(others: Channel[], name: string): void {
    const taken = others.find((channel) => sameName(channel.name, name))
    if (taken) throw new ChannelRequestError(`There is already a channel called “${taken.name}”.`, 409)
  }

  /** The stored "Everything", or its defaults. */
  private async everything(channels: Channel[]): Promise<Channel> {
    const stored = channels.find((channel) => channel.id === EVERYTHING_CHANNEL_ID)
    if (stored) return stored
    return { ...EVERYTHING, cwd: await this.defaultCwd(), threadId: null, chats: [], backupCovers: true, cover: null, createdAtIso: NEVER_SAVED_ISO, updatedAtIso: NEVER_SAVED_ISO }
  }

  /** "Everything" first, then the others in the order they were made. */
  private async withEverything(channels: Channel[]): Promise<Channel[]> {
    return [await this.everything(channels), ...channels.filter((channel) => channel.id !== EVERYTHING_CHANNEL_ID)]
  }

  private async snapshot(state: StoredState): Promise<ChannelsSnapshot> {
    return { version: state.version, channels: await this.withEverything(state.channels) }
  }

  /** A channel with new fields, stamped now; "Everything" saved for the first time is made now too. */
  private changed(channel: Channel, fields: Partial<Channel>): Channel {
    const nowIso = this.now().toISOString()
    return { ...channel, ...fields, ...(channel.createdAtIso === NEVER_SAVED_ISO ? { createdAtIso: nowIso } : {}), updatedAtIso: nowIso }
  }

  /** Puts a changed channel in place, adding "Everything" the first time it changes. */
  private replace(channels: Channel[], channel: Channel): Channel[] {
    return channels.some((entry) => entry.id === channel.id)
      ? channels.map((entry) => entry.id === channel.id ? channel : entry)
      : [channel, ...channels]
  }

  private async mutate<T>(
    mutator: (channels: Channel[], nowIso: string) => Promise<{ channels: Channel[]; result: T }>,
  ): Promise<{ snapshot: ChannelsSnapshot; result: T }> {
    return this.enqueue(async () => {
      const state = await this.load()
      const { channels, result } = await mutator(state.channels, this.now().toISOString())
      return { snapshot: await this.save(state, channels), result }
    })
  }

  private async save(state: StoredState, channels: Channel[]): Promise<ChannelsSnapshot> {
    const next: StoredState = { version: state.version + 1, channels }
    await this.write(next)
    return this.snapshot(next)
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.operationQueue.then(operation)
    this.operationQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  private async load(): Promise<StoredState> {
    let raw: string
    try {
      raw = await readFile(this.stateFilePath, 'utf8')
    } catch (error) {
      if (asRecord(error)?.code === 'ENOENT') return { version: 0, channels: [] }
      throw error
    }
    const state = parseState(raw)
    if (!state) throw new Error(`${basename(this.stateFilePath)} is not valid channel state; fix it or move it aside.`)
    return state
  }

  private async write(state: StoredState): Promise<void> {
    const temporaryPath = `${this.stateFilePath}.tmp-${String(process.pid)}-${randomUUID()}`
    try {
      await writeFile(temporaryPath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      await rename(temporaryPath, this.stateFilePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
