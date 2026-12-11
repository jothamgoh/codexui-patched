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

export type ChatStatusTone = 'working' | 'attention' | 'done'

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

export type ChatHeaderStatus = { label: 'Working' | 'Needs you' | 'Done'; tone: ChatStatusTone }

/**
 * What the phone chat header says under the title. A chat blocked on the person's answer or
 * approval is waiting on them, not working, even while its turn is still open.
 */
export function chatHeaderStatus(chat: {
  needsInput: boolean
  inProgress: boolean
  hasBackgroundTasks?: boolean
}): ChatHeaderStatus {
  if (chat.needsInput) return { label: 'Needs you', tone: 'attention' }
  if (chat.inProgress || chat.hasBackgroundTasks) return { label: 'Working', tone: 'working' }
  return { label: 'Done', tone: 'done' }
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
