import type { ReasoningEffort } from '../types/codex'
import type { ChatProvider } from './chatProvider'

/**
 * Small decisions behind the phone header and composer, kept free of Vue so the tests can load
 * this file on its own.
 */

export type ComposerProvider = ChatProvider

/**
 * A model's name without its provider, short enough for the phone composer's chip:
 * "Claude · Default (Opus 5.5)" and "Claude Opus 5.5" both read "Opus 5.5".
 */
export function shortModelLabel(label: string): string {
  const trimmed = label.trim()
  const withoutProvider = trimmed.replace(/^Claude(?:\s*·\s*|\s+)(?=\S)/u, '')
  const insideDefault = /^Default\s*\((.+)\)$/u.exec(withoutProvider)?.[1]
  return (insideDefault ?? withoutProvider).trim() || trimmed
}

/** The model that wrote a chat's latest reply, as the API names it, and the model choice it ran under. */
export type ReplyModel = { model: string; chosen: string }

/**
 * The model chip's name for the model that actually answered, "Claude Opus 5.5" from
 * `claude-opus-5-5`, while the chat is still on the choice that reply ran under. '' when it isn't,
 * or when the name isn't a Claude model's, so the chip names the picked model instead.
 */
export function repliedModelLabel(reply: ReplyModel | null | undefined, selectedModel: string): string {
  if (!reply || reply.chosen !== selectedModel) return ''
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/u.exec(reply.model)
  if (!match) return ''
  const [, family, major, minor] = match
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`
}

/** Each effort as the composer's picker names it, in the picker's order: "Extra high" for xhigh. */
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
}

/** An effort as the composer names it; one it doesn't know reads as it is, with a capital. */
export function effortLabel(effort: string): string {
  return REASONING_EFFORT_LABELS[effort as ReasoningEffort] ?? effort.charAt(0).toUpperCase() + effort.slice(1)
}

/**
 * The phone composer's placeholder names the agent that will answer. (The names are spelled out
 * here, not taken from chatProvider, so the tests can load this file on its own.)
 */
export function composerPlaceholder(provider: ComposerProvider | undefined): string {
  return provider === 'anthropic' ? 'Message Claude' : provider === 'opencode' ? 'Message OpenCode' : 'Message Codex'
}

/** How full a calm chat's context gets before its "+" sheet mentions it. */
export const CONTEXT_NOTE_PERCENT = 70

/**
 * Whether a chat is one of Claude Duet's conversations, with the calm composer and its replies in
 * cards: a channel's chat, or a task's own chat, whether its task is working, waiting for review or
 * done (inboxTasks' taskChatIds). Every other chat keeps its chips and the bare session look,
 * including one that took a task on itself among its other work.
 */
export function isCalmChat(threadId: string, known: { channelThreadIds: ReadonlySet<string>; taskThreadIds: ReadonlySet<string> }): boolean {
  return Boolean(threadId) && (known.channelThreadIds.has(threadId) || known.taskThreadIds.has(threadId))
}

export type ComposerSettingsLayout = {
  /**
   * The model and effort chips with the context ring: above a phone's pill, in a wide card's
   * bottom row. Without them, a "Model and effort" entry in the "+" sheet (or menu) offers both.
   */
  chips: boolean
  /** Context use as a note under that entry. */
  contextNote: boolean
}

/**
 * Where the composer offers the model, effort and context use. A calm chat (isCalmChat) gets
 * Claude Duet's calm composer, just "+", the field and the mic: the model and effort move into the
 * "+" sheet, and context use shows there once it passes 70%. Every other chat keeps its chips and
 * ring.
 */
export function composerSettingsLayout(chat: { calm: boolean; contextPercent: number | null }): ComposerSettingsLayout {
  if (!chat.calm) return { chips: true, contextNote: false }
  return { chips: false, contextNote: (chat.contextPercent ?? 0) >= CONTEXT_NOTE_PERCENT }
}

export type ComposerLook = {
  /** Duet's one-line pill of "+", the field, the mic and Send, which stacks once the message needs room. */
  pill: boolean
  /** The Skills chip in the bottom row; without it, skills sit in the "+" sheet or menu. */
  skillsChip: boolean
  /** "· @ to mention, / for commands" after the placeholder, in a wide enough card. */
  mentionHint: boolean
}

/**
 * How the composer looks. A phone always has Duet's calm pill. A wide screen gives a calm chat
 * (isCalmChat: a channel's or a task's own chat) the same pill, as Duet's desktop does, without
 * the Skills chip or the "@" hint; every other chat keeps the card with its chips and the hint. A
 * chat whose agent has no skills (OpenCode, `skills: false`) has no Skills chip anywhere.
 */
export function composerLook(chat: { phone: boolean; calm: boolean; skills?: boolean }): ComposerLook {
  if (chat.phone) return { pill: true, skillsChip: false, mentionHint: false }
  return chat.calm ? { pill: true, skillsChip: false, mentionHint: false } : { pill: false, skillsChip: chat.skills !== false, mentionHint: true }
}

/** The note a calm chat's "+" sheet shows once its context fills up: how full, and what happens next. */
export function contextNote(percent: number): string {
  return percent >= 100
    ? 'Context full. Claude sums up older messages to make room.'
    : `Context ${String(Math.round(percent))}% full. Claude sums up older messages when it fills.`
}

export type ComposerActionState = {
  /** Text, images, files or quoted selections are ready to send. */
  hasContent: boolean
  /** Recording, transcribing, or sending a message straight after transcription. */
  isDictating: boolean
  isTurnInProgress: boolean
}

export type ComposerActions = {
  send: boolean
  stop: boolean
  /** Stop shrinks to a quiet icon button while Send, the filled circle, carries a steering message. */
  quietStop: boolean
}

/**
 * The round buttons beside the composer's mic. On a phone Send appears once there is something to
 * send, so an empty composer is just the field and the mic; a wide window keeps Send in place,
 * dimmed until there is something to send. Stop takes Send's place while a turn runs, and steps
 * back to a quiet button when a steering message is ready.
 */
export function composerActions(state: ComposerActionState, options: { keepSend?: boolean } = {}): ComposerActions {
  const ready = state.hasContent || state.isDictating
  const send = ready || (options.keepSend === true && !state.isTurnInProgress)
  const stop = state.isTurnInProgress
  return { send, stop, quietStop: stop && send }
}

export type ChatHeaderStatus = { label: 'Needs input'; tone: 'attention' } | { label: 'Working'; tone: 'working' }

/**
 * What the chat header says under the title: only a live state, in the word its row, its task and
 * its channel use. A chat blocked on the person's answer or approval needs their input, not working,
 * even while its turn is still open. A chat at rest says nothing; a task's own chat shows its task's
 * ✓ instead.
 */
export function chatHeaderStatus(chat: {
  needsInput: boolean
  inProgress: boolean
  hasBackgroundTasks?: boolean
}): ChatHeaderStatus | null {
  if (chat.needsInput) return { label: 'Needs input', tone: 'attention' }
  if (chat.inProgress || chat.hasBackgroundTasks) return { label: 'Working', tone: 'working' }
  return null
}


/** A skill's own name, without the plugin it came from: "app-1f2e:activities-search" reads "activities-search". */
export function skillDisplayName(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1).trim() || name
}

/** A folder path as people say it: the home folder reads `~`. */
export function displayFolderPath(path: string, homeDirectory = ''): string {
  const trimmed = path.trim().replace(/\/+$/u, '')
  const home = homeDirectory.trim().replace(/\/+$/u, '')
  if (!home || !trimmed) return trimmed
  if (trimmed === home) return '~'
  return trimmed.startsWith(`${home}/`) ? `~${trimmed.slice(home.length)}` : trimmed
}

export type UsageLimit = {
  /** How long the limit's window is, in minutes, when known. */
  windowMinutes: number | null
  usedPercent: number
}

export type UsageWarning = { percent: number; window: string }

/** "5-hour", "weekly", "daily": a limit's window as Claude Duet's usage line names it. */
export function usageWindowName(windowMinutes: number | null): string {
  if (!windowMinutes || windowMinutes <= 0) return ''
  if (windowMinutes === 10080) return 'weekly'
  if (windowMinutes === 1440) return 'daily'
  if (windowMinutes % 1440 === 0) return `${windowMinutes / 1440}-day`
  if (windowMinutes % 60 === 0) return `${windowMinutes / 60}-hour`
  return `${windowMinutes}-minute`
}

/**
 * The usage line above the composer: the most used limit once it passes the threshold, as in
 * Duet's "You've used 90% of your 5-hour limit". Nothing below it, or without data.
 */
export function usageWarning(limits: UsageLimit[], threshold = 80): UsageWarning | null {
  let worst: UsageLimit | null = null
  for (const limit of limits) {
    if (!Number.isFinite(limit.usedPercent) || limit.usedPercent < threshold) continue
    if (!worst || limit.usedPercent > worst.usedPercent) worst = limit
  }
  if (!worst) return null
  return { percent: Math.min(100, Math.round(worst.usedPercent)), window: usageWindowName(worst.windowMinutes) }
}

/** Claude's usage API names its windows "5 hours" and "7 days". */
export function claudeLimitWindowMinutes(label: string): number | null {
  const match = /^(\d+)\s*(hour|day)s?$/iu.exec(label.trim())
  if (!match) return null
  const count = Number(match[1])
  return match[2].toLowerCase() === 'hour' ? count * 60 : count * 1440
}
