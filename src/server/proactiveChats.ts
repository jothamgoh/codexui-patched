import type { ReasoningEffort } from '../types/codex'
import type { AgentName } from '../utils/chatProvider'
import type { CodexChatToolSet } from './codexChatTools'
import { agentForModel, chooseProactiveModel, noRoomWhy, type ModelCheck, type ProactiveModelSettings } from './proactiveModels'

/** No agent can start the chat now; the message says why, for the user to read as is. */
export class ChatUnavailableError extends Error {}

/**
 * Why a model Jo picked can't take a new chat now, in words the page shows as they are, and the
 * first of his backups that can instead, for him to choose; null when none can.
 */
export type ModelUnavailable = { why: string; backup: string | null }

/**
 * What the page says when the model Jo picked can't run now, as he starts or moves a task: why,
 * then what he can do. Nothing is switched for him: a backup that could take it is his to pick.
 */
export function unavailableWords(unavailable: ModelUnavailable, action: 'start' | 'move'): string {
  const offer = action === 'start' ? 'start it on your backup' : 'move it to your backup'
  return `${unavailable.why} Pick another model${unavailable.backup ? `, or ${offer}` : ''}.`
}

/**
 * A chat CodexUI started, the model it runs on, and the reply its first message started: '' without
 * a message, or when the agent named none.
 */
export type StartedChat = { threadId: string; model: string; turnId: string }

/**
 * What a channel's chat gets beyond any chat CodexUI starts: its instructions, in words for the agent
 * that runs it, and whether it reads the channels under it (Everything's chat, which alone gets the
 * channels tool). A Claude chat reads its instructions at every reply instead; Codex takes them only
 * as the chat starts, and OpenCode keeps them with the chat.
 */
export type ChannelChatSetup = {
  instructions: (agent: AgentName) => Promise<string>
  readsChannels: boolean
}

/** What a chat runs on now: its model, and its effort when it has one of its own. */
export type ChatRunsOn = { model: string; effort: ReasoningEffort | null }

export type ProactiveChatStart = {
  cwd: string
  name: string
  message?: string
  effort?: ReasoningEffort
  channel?: ChannelChatSetup
  /** This model instead of the one chosen now, as a channel's next chapter keeps its model. */
  model?: string
  /** A task's chat: it starts on the model and at the effort tasks start on (taskModel, taskEffort), else on the main ones, backups after. */
  task?: boolean
  /**
   * The chat that starts this one, when the new chat runs on what it does in place of the model and
   * effort in Settings, as a task started by a chat outside the channels does. Backups still apply.
   */
  like?: ChatRunsOn
}

type ProactiveChatsOptions = {
  /** Every agent's chats, through the router: a new chat goes to the agent its model belongs to. */
  rpc: (method: string, params: unknown) => Promise<unknown>
  /** Whether each agent can take a new chat now (proactiveModels.ts). */
  check: (model: string) => Promise<ModelCheck>
  /** Jo's main model and backups, read at each start. */
  settings: () => Promise<ProactiveModelSettings>
  /** The model new Claude chats had before Jo picked a main one, and the default effort. */
  defaults: () => { model: string; effort: string }
  /** Keeps a chat's name in CodexUI's own list of chat names, which pages read, even with none open. */
  saveTitle: (threadId: string, name: string) => Promise<void>
  /**
   * thread/start params for a Codex chat with CodexUI's tools (codexChatTools.ts): a channel's chat
   * also gets the channel history tool, and Everything's the channels tool too.
   */
  codexTools: (params: Record<string, unknown>, set: CodexChatToolSet) => Record<string, unknown>
  /** Gives an OpenCode chat its instructions, which OpenCode keeps with the chat. */
  instructOpenCode: (threadId: string, text: string) => Promise<void>
  /** Every model the agents list (model/list), for the efforts each takes. */
  listModels: () => Promise<Array<Record<string, unknown>>>
  /** Whether a chat is still there: not deleted, not archived. */
  exists: (threadId: string) => Promise<boolean>
}

export type ProactiveChats = ReturnType<typeof createProactiveChats>

const NO_SETTINGS: ProactiveModelSettings = { mainModel: '', backupModels: [] }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a model row (model/list) lists this effort. */
function takesEffort(rows: ReadonlyArray<Record<string, unknown>>, model: string, effort: string): boolean {
  const row = rows.find((entry) => entry.id === model || entry.model === model)
  const efforts = Array.isArray(row?.supportedReasoningEfforts) ? row.supportedReasoningEfforts : []
  return efforts.some((entry) => asRecord(entry)?.reasoningEffort === effort)
}

/**
 * The chats CodexUI makes itself, a channel's and a task's, on any agent: Jo's main model when it
 * can run now, else his first backup that can (chooseProactiveModel). Until he picks one, the main
 * model is the one new Claude chats always had, so nothing changes. Only a new chat is placed so:
 * a chat that exists stays on its model.
 */
export function createProactiveChats(options: ProactiveChatsOptions) {
  const { rpc, check, saveTitle, defaults } = options

  const canRun = async (model: string): Promise<boolean> => {
    const verdict = await check(model)
    return verdict.canStart && await verdict.hasRoom()
  }

  const readSettings = (): Promise<ProactiveModelSettings> => options.settings().catch((error: unknown) => {
    console.warn('[proactive-chats] Could not read the main and backup models; using the default:', errorMessage(error))
    return NO_SETTINGS
  })

  /** The model a new chat starts on now: its starter's with `like`, else a task's on the model tasks start on, when Jo picked one. */
  const choose = async ({ task, like }: Pick<ProactiveChatStart, 'task' | 'like'>, settings: ProactiveModelSettings): Promise<string> => {
    const mainModel = like?.model || (task ? settings.taskModel?.trim() : '') || settings.mainModel.trim() || defaults().model
    return chooseProactiveModel({ mainModel, backupModels: settings.backupModels }, canRun)
  }

  /** Throws a ChatUnavailableError saying why unless the model's agent can start a chat now. */
  const readyFor = async (model: string): Promise<void> => {
    const verdict = await check(model)
    if (!verdict.canStart) throw new ChatUnavailableError(verdict.why)
  }

  /** Throws a ChatUnavailableError saying why unless a new chat, or a task's with `task`, can start now. */
  const ready = async (input: Pick<ProactiveChatStart, 'task' | 'like'> = {}): Promise<void> => {
    await readyFor(await choose(input, await readSettings()))
  }

  /**
   * Whether a model Jo picks himself, for a task as he starts or moves it, can take a new chat now:
   * null when it can, else why not and the backup that could. Nothing is switched for him.
   */
  const unavailable = async (model: string): Promise<ModelUnavailable | null> => {
    const verdict = await check(model)
    if (verdict.canStart && await verdict.hasRoom()) return null
    const settings = await options.settings().catch(() => NO_SETTINGS)
    let backup: string | null = null
    for (const candidate of settings.backupModels.map((entry) => entry.trim()).filter((entry) => entry && entry !== model)) {
      if (await canRun(candidate).catch(() => false)) {
        backup = candidate
        break
      }
    }
    return { why: verdict.canStart ? noRoomWhy(model) : verdict.why, backup }
  }

  /** Names the chat in its agent and in CodexUI's list of names. */
  const rename = async (threadId: string, name: string): Promise<void> => {
    await rpc('thread/name/set', { threadId, name })
    await saveTitle(threadId, name)
  }

  /**
   * The effort a new chat starts at: the one asked for, else its starter's with `like` (the model's
   * default when that chat has none), else the one Jo picked (a task's own first), else the default.
   * Claude takes it as it always did, falling back to the model's default itself; another agent only
   * an effort its model lists, else its own default.
   */
  const effortFor = async (model: string, agent: AgentName, input: ProactiveChatStart, settings: ProactiveModelSettings): Promise<string> => {
    const picked = (input.task ? settings.taskEffort : '') || settings.mainEffort || defaults().effort
    const wanted = input.effort ?? (input.like ? input.like.effort ?? '' : picked)
    if (!wanted || agent === 'Claude') return wanted
    const rows = await options.listModels().catch(() => [])
    return takesEffort(rows, model, wanted) ? wanted : ''
  }

  /** thread/start for the agent, with a channel's instructions and tools where the agent takes them then. */
  const startThread = async (model: string, agent: AgentName, input: ProactiveChatStart, effort: string): Promise<string> => {
    const base = { model, cwd: input.cwd }
    let params: Record<string, unknown>
    if (agent === 'Codex') {
      const instructions = input.channel ? await input.channel.instructions(agent) : ''
      // Codex takes the effort with the first message, for that reply and the ones after.
      const set: CodexChatToolSet = input.channel ? (input.channel.readsChannels ? 'everything' : 'channel') : null
      params = options.codexTools(instructions ? { ...base, developerInstructions: instructions } : base, set)
    } else {
      params = { ...base, ...(effort ? { effort } : {}) }
    }
    const started = asRecord(await rpc('thread/start', params))
    const threadId = asRecord(started?.thread)?.id
    if (typeof threadId !== 'string' || !threadId) throw new Error(`${agent} did not return the new chat.`)
    if (agent === 'OpenCode' && input.channel) {
      try {
        await options.instructOpenCode(threadId, await input.channel.instructions(agent))
      } catch (error) {
        await rpc('thread/delete', { threadId }).catch(() => undefined)
        throw error
      }
    }
    return threadId
  }

  /**
   * Starts a chat in `cwd` on the model chosen now, at `effort` or else the one Jo picked, named
   * `name`, and sends it `message` when one is given. A chat that cannot take its first message is
   * deleted again.
   */
  const start = async (input: ProactiveChatStart): Promise<StartedChat> => {
    const settings = await readSettings()
    const model = input.model?.trim() || await choose(input, settings)
    await readyFor(model)
    const agent = agentForModel(model)
    const effort = await effortFor(model, agent, input, settings)
    const threadId = await startThread(model, agent, input, effort)
    await rename(threadId, input.name).catch((error: unknown) => {
      console.warn(`[proactive-chats] Could not name chat ${threadId}:`, errorMessage(error))
    })
    if (!input.message) return { threadId, model, turnId: '' }
    let turn: unknown
    try {
      turn = await rpc('turn/start', { threadId, input: [{ type: 'text', text: input.message }], ...(agent === 'Codex' && effort ? { effort } : {}) })
    } catch (error) {
      await rpc('thread/delete', { threadId }).catch(() => undefined)
      throw error
    }
    const turnId = asRecord(asRecord(turn)?.turn)?.id
    return { threadId, model, turnId: typeof turnId === 'string' ? turnId : '' }
  }

  return { ready, start, rename, unavailable, exists: options.exists }
}

/**
 * Whether a Codex chat is still there: Codex can read it and hasn't archived it. A chat Codex has
 * no record of is gone; any other failure is passed on, so a chat isn't replaced while Codex is down.
 */
export async function codexChatListed(rpc: (method: string, params: unknown) => Promise<unknown>, threadId: string): Promise<boolean> {
  let thread: Record<string, unknown> | null
  try {
    thread = asRecord(asRecord(await rpc('thread/read', { threadId, includeTurns: false }))?.thread)
  } catch (error) {
    if (/not found|no rollout/iu.test(errorMessage(error))) return false
    throw error
  }
  if (!thread) return false
  const cwd = typeof thread.cwd === 'string' && thread.cwd ? thread.cwd : null
  const archived = asRecord(await rpc('thread/list', { archived: true, limit: 100, useStateDbOnly: true, ...(cwd ? { cwd } : {}) }))?.data
  return !(Array.isArray(archived) && archived.some((entry) => asRecord(entry)?.id === threadId))
}
