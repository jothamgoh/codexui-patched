/**
 * Small decisions behind the phone header and composer, kept free of Vue so the tests can load
 * this file on its own.
 */

export type ComposerProvider = 'openai' | 'anthropic'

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

/** The phone composer's placeholder names the agent that will answer. */
export function composerPlaceholder(provider: ComposerProvider | undefined): string {
  return provider === 'anthropic' ? 'Message Claude' : 'Message Codex'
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

export type ChatStatusTone = 'working' | 'attention' | 'ready' | 'done'

export type ChatHeaderStatus = { label: 'Working' | 'Needs you' | 'Ready for review' | 'Done'; tone: ChatStatusTone }

/**
 * What the chat header says under the title. A chat blocked on the person's answer or approval
 * is waiting on them, not working, even while its turn is still open. A finished chat is ready
 * for review until it is marked done; `done` is left out while that isn't known yet.
 */
export function chatHeaderStatus(chat: {
  needsInput: boolean
  inProgress: boolean
  hasBackgroundTasks?: boolean
  done?: boolean
}): ChatHeaderStatus {
  if (chat.needsInput) return { label: 'Needs you', tone: 'attention' }
  if (chat.inProgress || chat.hasBackgroundTasks) return { label: 'Working', tone: 'working' }
  if (chat.done === false) return { label: 'Ready for review', tone: 'ready' }
  return { label: 'Done', tone: 'done' }
}

/**
 * Whether a chat counts as done: it was marked done, and nothing happened in it since.
 * New activity after the mark makes it live again.
 */
export function isChatDone(doneAtIso: string | undefined, updatedAtIso: string): boolean {
  if (!doneAtIso) return false
  const doneAt = Date.parse(doneAtIso)
  const updatedAt = Date.parse(updatedAtIso)
  if (!Number.isFinite(doneAt)) return false
  return !Number.isFinite(updatedAt) || updatedAt <= doneAt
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
