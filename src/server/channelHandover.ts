import { HANDOVER_HEAD, isHandoverMessage, TASK_HANDOVER_SUBJECT } from '../utils/channelChats'
import { parseChatMail } from '../utils/chatMail'
import { checkInWhen } from '../utils/checkIns'
import { clipAtWord } from '../utils/clipText'
import { isSilentReply, SILENT_REPLY } from '../utils/silentReplies'
import { withoutTaskNoteReminders } from '../utils/taskNotes'

/**
 * The handover: what a chat coming on duty for a channel is given, so it carries on the channel's
 * conversation, and what a task's new chat is given when the task moves to another model
 * (taskMoves.ts). CodexUI keeps no copy of conversations: each provider keeps its own chats, and
 * this reads them as they are (channelHistory.ts) into plain history, then builds the message:
 *  1. what the channel is for (its instructions reach the chat as every channel chat gets them),
 *     or the task's brief as it stands now,
 *  2. the newest condensed version of the conversation any of its chats holds, when it is newer
 *     than what the chat has seen,
 *  3. everything said after it, in time order: the user's and CodexUI's messages, the replies, and
 *     one short line per tool call, with no tool output, photos, reasoning or bookkeeping,
 *  4. sized to fit the receiving model: at most a quarter of its context window, the oldest left
 *     out first, saying how much was.
 * Its words never name an agent or a provider. Pure, so tests load it.
 */

export { HANDOVER_HEAD, isHandoverMessage }

/** The share of the receiving model's context window a handover may take. */
export const HANDOVER_WINDOW_SHARE = 0.25
/** The window assumed for a model whose window isn't known. */
export const DEFAULT_CONTEXT_WINDOW = 100_000
/** One message, reply or summary as the handover gives it, at most. */
const MAX_MESSAGE_CHARS = 6_000
/** A condensed version, at most: anything longer loses its start. */
const MAX_SUMMARY_CHARS = 120_000
/** A tool call's line, at most. */
const MAX_TOOL_LINE_CHARS = 160

/**
 * One thing said or done in a channel's chat, as plain text: the user's message, a message CodexUI
 * sent the chat (a task note, a card's answer, a check-in), a reply, one tool call, or a condensed
 * version of the conversation so far.
 */
export type HistoryEntry = {
  kind: 'user' | 'mail' | 'reply' | 'tool' | 'summary'
  text: string
  /** When it was said: its reply's start for a message, its end for the rest. 0 when not recorded. */
  atMs: number
  threadId: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function oneLine(text: string, maxLength: number): string {
  return clipAtWord(text.replace(/\s+/gu, ' ').trim(), maxLength)
}

function seconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value * 1000 : null
}

/** The first of these arguments that holds words, as a call's detail. */
function firstWords(args: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

const DETAIL_KEYS = ['query', 'q', 'title', 'text', 'subject', 'name', 'url', 'path', 'file_path', 'filePath', 'pattern', 'description', 'command', 'prompt', 'message', 'channel', 'id']

/** What one of CodexUI's own tools did, in a few words; '' for a call that only looked. */
function codexuiToolWords(tool: string, args: Record<string, unknown>): string | null {
  const action = readString(args.action)
  const quoted = (value: unknown): string => (typeof value === 'string' && value.trim() ? ` "${oneLine(value, 90)}"` : '')
  if (tool === 'todo_update') {
    const verbs: Record<string, string> = { add: 'added', start: 'started', update: 'updated', complete: 'finished', reopen: 'reopened', delete: 'deleted', message: 'messaged the chat of', repeat: 'set a repeat for' }
    const verb = verbs[action]
    // A list only looks.
    if (!verb) return ''
    const what = quoted(args.text) || ' a task'
    if (action === 'message') return `${verb}${what}${quoted(args.message) ? `:${quoted(args.message)}` : ''}`
    return `${verb}${what}${action === 'add' && args.userDoes === true ? " as the user's own to-do" : ''}`
  }
  if (tool === 'inbox_post') {
    if (typeof args.closeItemId === 'string' && args.closeItemId) return 'closed a card'
    const kind = readString(args.kind)
    return `posted ${kind ? `a ${kind}` : 'a'} card${quoted(args.title)}`
  }
  if (tool === 'channels') {
    if (action === 'message') return `messaged the channel${quoted(args.channel)}:${quoted(args.message)}`
    return ''
  }
  if (tool === 'channel_history') return `searched earlier messages for${quoted(args.query)}`
  return null
}

const CODEXUI_TOOLS = new Set(['todo_update', 'inbox_post', 'channels', 'channel_history', 'automation_update'])
/** Tool labels that only keep a chat's own plan or load its tools: bookkeeping, never a line. */
const BOOKKEEPING_TOOLS = new Set(['Update plan', 'Check plan', 'Load tools', 'To-dos', 'todowrite', 'todoread', 'TodoWrite'])

/** A tool call's line, `[used …: …]`, or null for an item that isn't one, or is only bookkeeping. */
export function toolLine(item: Record<string, unknown>): string | null {
  const type = readString(item.type)
  const clip = (text: string): string => `[${oneLine(text, MAX_TOOL_LINE_CHARS - 2)}]`
  switch (type) {
    case 'commandExecution': {
      const what = readString(item.description) || readString(item.command).split('\n')[0] || 'a command'
      return clip(`ran a command: ${what}`)
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes.map(asRecord) : []
      const names = changes.map((change) => readString(change?.path).split('/').pop() ?? '').filter(Boolean)
      if (names.length === 0) return null
      const shown = names.slice(0, 3).join(', ')
      return clip(`changed ${shown}${names.length > 3 ? ` and ${String(names.length - 3)} more` : ''}`)
    }
    case 'webSearch': {
      const action = asRecord(item.action)
      if (action?.type === 'openPage') return clip(`opened ${readString(action.url) || readString(item.query)}`)
      return clip(`searched the web: ${readString(item.query)}`)
    }
    case 'subAgentActivity':
      return clip(`asked a helper: ${readString(item.prompt) || readString(item.name)}`)
    case 'askedQuestions': {
      const questions = Array.isArray(item.questions) ? item.questions.map(asRecord) : []
      const asked = questions.flatMap((question) => {
        const words = readString(question?.question) || readString(question?.header)
        if (!words) return []
        const answer = readString(question?.answer)
        return [`"${oneLine(words, 80)}"${answer ? `, answered "${oneLine(answer, 60)}"` : ''}`]
      })
      return asked.length > 0 ? clip(`asked the user ${asked.join('; ')}`) : null
    }
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      const tool = readString(item.tool)
      if (!tool || BOOKKEEPING_TOOLS.has(tool)) return null
      const args = asRecord(item.arguments) ?? {}
      if (CODEXUI_TOOLS.has(tool)) {
        const words = codexuiToolWords(tool, args)
        if (words === '') return null
        if (words !== null) return clip(`used ${tool}: ${words}`)
      }
      const server = readString(item.server)
      const detail = firstWords(args, DETAIL_KEYS) || (server && server !== tool && server !== 'codexui' ? server : '')
      return clip(`used ${tool}${detail ? `: ${detail}` : ''}`)
    }
    default:
      return null
  }
}

/** The text a user message item holds, photos left out. */
function userText(item: Record<string, unknown>): string {
  const content = Array.isArray(item.content) ? item.content.map(asRecord) : []
  return content.filter((part) => part?.type === 'text').map((part) => readString(part?.text)).join('\n').trim()
}

/**
 * A chat's history as plain entries, from its turns as thread/read gives them (Claude, Codex and
 * OpenCode chats alike): what was said and each tool call, at its reply's time, and each condensed
 * version a turn carries (`contextCompaction` with its `summary`). `summaries` adds condensed
 * versions read elsewhere, with their times, such as a Codex chat's from its rollout. A handover
 * CodexUI sent, a silent reply (NO_REPLY) and a task note's reminders are bookkeeping, left out, as is
 * the error a failed reply shows as its text, such as a usage limit's: it was never an answer.
 */
export function historyOfTurns(threadId: string, turns: readonly unknown[], summaries: ReadonlyArray<{ atMs: number; text: string }> = []): HistoryEntry[] {
  const entries: HistoryEntry[] = []
  for (const raw of turns) {
    const turn = asRecord(raw)
    if (!turn) continue
    const startedAtMs = seconds(turn.startedAt) ?? seconds(turn.completedAt) ?? 0
    const endedAtMs = seconds(turn.completedAt) ?? startedAtMs
    const items = Array.isArray(turn.items) ? turn.items.map(asRecord) : []
    const failure = turn.status === 'failed' ? readString(asRecord(turn.error)?.message).trim() : ''
    for (const item of items) {
      if (!item) continue
      const type = readString(item.type)
      if (type === 'userMessage') {
        const text = userText(item)
        if (!text || isHandoverMessage(text)) continue
        const mail = parseChatMail(text).length > 0
        entries.push({ kind: mail ? 'mail' : 'user', text: mail ? withoutTaskNoteReminders(text) : text, atMs: startedAtMs, threadId })
      } else if (type === 'agentMessage') {
        const text = readString(item.text).trim()
        if (!text || isSilentReply(text) || (failure && text === failure)) continue
        entries.push({ kind: 'reply', text, atMs: endedAtMs, threadId })
      } else if (type === 'contextCompaction') {
        const text = readString(item.summary).trim()
        if (text) entries.push({ kind: 'summary', text, atMs: endedAtMs, threadId })
      } else {
        const line = toolLine(item)
        if (line) entries.push({ kind: 'tool', text: line, atMs: endedAtMs, threadId })
      }
    }
  }
  for (const summary of summaries) {
    if (!summary.text.trim()) continue
    // In its place in time: after what was said before it, before what was said after.
    const at = entries.findIndex((entry) => entry.atMs > summary.atMs)
    const entry: HistoryEntry = { kind: 'summary', text: summary.text.trim(), atMs: summary.atMs, threadId }
    if (at < 0) entries.push(entry)
    else entries.splice(at, 0, entry)
  }
  return entries
}

/**
 * A Codex chat's condensed versions, from its rollout file: each `compacted` line's message, at the
 * line's time. Codex keeps some only in a form no one else can read; those have no message and are
 * left out.
 */
export function codexCompactionSummaries(rollout: string): Array<{ atMs: number; text: string }> {
  const summaries: Array<{ atMs: number; text: string }> = []
  for (const line of rollout.split('\n')) {
    if (!line.includes('"compacted"')) continue
    let record: Record<string, unknown> | null
    try {
      record = asRecord(JSON.parse(line))
    } catch {
      continue
    }
    if (record?.type !== 'compacted') continue
    const text = readString(asRecord(record.payload)?.message).trim()
    const atMs = Date.parse(readString(record.timestamp))
    if (text) summaries.push({ atMs: Number.isFinite(atMs) ? atMs : 0, text })
  }
  return summaries
}

/**
 * A channel's chats' histories as one, in time order: each chat's entries keep their own order, and
 * entries at the same moment follow the order the chats started.
 */
export function mergeHistories(histories: ReadonlyArray<readonly HistoryEntry[]>): HistoryEntry[] {
  return histories
    .flatMap((entries, chatIndex) => entries.map((entry, index) => ({ entry, chatIndex, index })))
    .sort((left, right) => left.entry.atMs - right.entry.atMs || left.chatIndex - right.chatIndex || left.index - right.index)
    .map(({ entry }) => entry)
}

/** Tokens a text costs, roughly: four characters each. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

function wordCount(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length
}

/**
 * What the conversation is for: a channel, by its name and purpose, or a task, by its title and its
 * brief as its chat would start from it now (todoChatMessage).
 */
type HandoverSubject = { channel: { name: string; purpose: string } } | { task: { name: string; brief: string } }

export type HandoverInput = HandoverSubject & {
  /** Each of the channel's (or the task's) chats' history (historyOfTurns), in the order the chats started. */
  histories: ReadonlyArray<readonly HistoryEntry[]>
  /** The chat being handed the conversation: its own history is left out, since it holds it. '' for a new chat. */
  forThreadId: string
  /** What that chat has seen of the channel: only what was said after this goes in. 0 for a new chat. */
  seenUntilMs: number
  /** The receiving model's context window; null when unknown (DEFAULT_CONTEXT_WINDOW). */
  contextWindow: number | null
  timeZone: string
  /**
   * The chat is to answer what still waits for an answer, as a backup covering a chat that ran out
   * of usage does (channelCover.ts); otherwise it only takes the conversation in, with NO_REPLY.
   */
  answer?: boolean
}

export type Handover = {
  text: string
  /** Whether a condensed version went in. */
  condensed: boolean
  /** Messages, replies and tool lines that went in, and those left out to fit. */
  kept: number
  leftOut: number
  /** The handover's size, as estimateTokens counts it, and the most it could take. */
  tokens: number
  budget: number
}

const SPEAKERS: Record<Exclude<HistoryEntry['kind'], 'tool' | 'summary'>, string> = { user: 'User', mail: 'CodexUI', reply: 'Assistant' }

function entryLine(entry: HistoryEntry, timeZone: string): string {
  if (entry.kind === 'tool') return entry.text
  const when = entry.atMs > 0 ? `[${checkInWhen(entry.atMs, timeZone)}] ` : ''
  return `${when}${SPEAKERS[entry.kind as keyof typeof SPEAKERS]}: ${clipAtWord(entry.text, MAX_MESSAGE_CHARS)}`
}

/** What the handover says the conversation is for. */
function subjectWords(input: HandoverSubject): string {
  if ('task' in input) return `${TASK_HANDOVER_SUBJECT} “${input.task.name}”. Its brief, as it stands now:\n${input.task.brief.trim()}`
  return `What it's for: the user's channel “${input.channel.name}”.${input.channel.purpose.trim() ? ` ${input.channel.purpose.trim()}` : ''}`
}

/**
 * The handover for a chat coming on duty, or null when there is nothing it hasn't seen; a task's
 * always has its brief. Generic words only: it never names an agent, a provider or why the chat
 * changed.
 */
export function buildHandover(input: HandoverInput): Handover | null {
  const unseen = mergeHistories(input.histories.map((entries) => entries.filter((entry) => entry.threadId !== input.forThreadId)))
    .filter((entry) => input.seenUntilMs <= 0 || entry.atMs > input.seenUntilMs)
  const lastSummary = unseen.map((entry) => entry.kind).lastIndexOf('summary')
  const summary = lastSummary >= 0 ? unseen[lastSummary] ?? null : null
  const since = unseen.slice(lastSummary + 1).filter((entry) => entry.kind !== 'summary')
  const forTask = 'task' in input
  if (!summary && since.length === 0 && !forTask) return null

  const budget = Math.floor((input.contextWindow && input.contextWindow > 0 ? input.contextWindow : DEFAULT_CONTEXT_WINDOW) * HANDOVER_WINDOW_SHARE)
  const reply = input.answer
    ? `If the latest messages end with something the user or CodexUI asked that has no answer yet, answer it now, as your reply to this message, with the tools you have. If nothing waits for an answer, reply with only ${SILENT_REPLY}; the user doesn't see it.`
    : `Reply to this message with only ${SILENT_REPLY}; the user doesn't see it.`
  const parts = summary ? 'a condensed version of earlier messages, and the latest messages' : since.length > 0 ? 'and the latest messages' : ''
  const head = [
    `${HANDOVER_HEAD} You're picking up an ongoing conversation. Here's what it's for${parts ? `, ${parts}` : ''}. Carry on from where it left off: you are the assistant in it now, and lines marked Assistant are its earlier replies. ${reply}`,
    subjectWords(input),
  ].join('\n\n')
  // Room for the note on what was left out, said last.
  const reserve = 60
  let room = budget - estimateTokens(head) - reserve
  let summaryText = summary?.text ?? ''
  let summaryCut = false
  if (summaryText) {
    const summaryRoom = Math.min(MAX_SUMMARY_CHARS, Math.max(0, room - 20) * 4)
    if (summaryText.length > summaryRoom) {
      // The oldest part goes first: a condensed version runs from the start of the conversation.
      summaryText = `…${summaryText.slice(summaryText.length - summaryRoom + 1)}`
      summaryCut = true
    }
    room -= estimateTokens(summaryText) + 20
  }
  const lines = since.map((entry) => entryLine(entry, input.timeZone))
  const kept: string[] = []
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? ''
    const cost = estimateTokens(line) + 1
    if (cost > room) break
    kept.unshift(line)
    room -= cost
  }
  const leftOutLines = lines.slice(0, lines.length - kept.length)
  const leftOutWords = leftOutLines.reduce((total, line) => total + wordCount(line), 0)
  const notes = [
    ...(summaryCut ? ['The start of the condensed version was left out to fit.'] : []),
    ...(leftOutLines.length > 0 ? [`The ${String(leftOutLines.length)} oldest of the latest messages (about ${leftOutWords.toLocaleString('en-US')} words) were left out to fit.`] : []),
  ]
  const text = [
    head,
    ...(summaryText ? [`A condensed version of earlier messages:\n${summaryText}`] : []),
    ...(kept.length > 0 ? [`The latest messages, oldest first:\n${kept.join('\n')}`] : []),
    // Only a channel's chats can search what was said before; a task's chats can't.
    ...(forTask ? (notes.length > 0 ? [notes.join(' ')] : []) : notes.length > 0 || summary ? [[...notes, 'Search anything earlier with the channel_history tool.'].join(' ')] : []),
  ].join('\n\n')
  return { text, condensed: Boolean(summaryText), kept: kept.length, leftOut: leftOutLines.length, tokens: estimateTokens(text), budget }
}
