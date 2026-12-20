/**
 * Whether a finished reply alerts the user's devices: Web Push, Telegram, and the open page. A
 * scheduled run's reply follows its schedule's setting and alerts under the run's title. A reply a
 * chat gave only because CodexUI handed it [Task] notes alerts only when it fails: the task's own
 * chat already alerted the user, and a chat that needs them posts an inbox card, which alerts by
 * itself. Nor does a reply that said nothing to the user (silentReplies.ts) alert, unless it failed.
 * The quiet reply that condensed a chat never alerts, even when it failed. Nor does an OpenCode reply
 * CodexUI didn't start: the OpenCode app's own chats, or a test copy of CodexUI's, share its service.
 */

/** Set on the `turn/completed` of a reply that only [Task] notes started (see chatMailbox.ts). */
export const FOLLOW_UP_TURN_FLAG = 'codexuiFollowUp'

/**
 * Set on the `turn/completed` of a reply that said nothing to the user: only NO_REPLY, or, answering
 * [Task] notes alone, no words at all (silentReplyMarker.ts). It alerts no device, and the page
 * marks no chat unread for it.
 */
export const SILENT_TURN_FLAG = 'codexuiSilent'

/**
 * Set on the `turn/started` and `turn/completed` of the quiet reply that condensed a chat
 * (chatCondenser.ts): nobody asked for it, so it alerts no device, even when it fails, marks no
 * chat unread, shows no error, and is no reply to a task or a note.
 */
export const CONDENSE_TURN_FLAG = 'codexuiCondense'

/**
 * Set on the `turn/completed` of an OpenCode reply that no message from this CodexUI started (the
 * OpenCode app's chats, another CodexUI's): it shows in the chat but alerts no device.
 */
export const EXTERNAL_TURN_FLAG = 'codexuiExternal'

/**
 * Set on the `turn/completed` of the reply a scheduled run started, matched by turn id: when it
 * alerts, the title it alerts under, such as "Check-in · Work", and any text it alerts with in
 * place of the reply's start, such as a check-in's first line.
 */
export const RUN_TURN_TAG = 'codexuiRun'

/**
 * Set on the `turn/completed` of a reply in a task's chat that wrote the task's line for the user
 * (TodoItem.headline): its alert says that line in place of the reply's start (taskLifecycle.ts).
 */
export const TASK_LINE_TAG = 'codexuiTaskLine'

/** The task line a finished reply alerts with; '' when it has none. */
export function taskAlertLine(params: unknown): string {
  const line = asRecord(params)?.[TASK_LINE_TAG]
  return typeof line === 'string' ? line.trim() : ''
}

export const RUN_NOTIFY_SETTINGS = ['always', 'failure', 'never'] as const
export type RunNotify = (typeof RUN_NOTIFY_SETTINGS)[number]
export type RunTurnTag = { notify: RunNotify; title: string; body?: string }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function isFollowUpTurn(params: unknown): boolean {
  return asRecord(params)?.[FOLLOW_UP_TURN_FLAG] === true
}

export function isCondenseTurn(params: unknown): boolean {
  return asRecord(params)?.[CONDENSE_TURN_FLAG] === true
}

export function isExternalTurn(params: unknown): boolean {
  return asRecord(params)?.[EXTERNAL_TURN_FLAG] === true
}

/** A reply that said nothing to the user, or the quiet one that condensed the chat. */
export function isSilentCompletion(params: unknown): boolean {
  return asRecord(params)?.[SILENT_TURN_FLAG] === true || isCondenseTurn(params)
}

/** A completion's run tag; null when it has none, or one without a known `notify`. */
export function readRunTag(params: unknown): RunTurnTag | null {
  const tag = asRecord(asRecord(params)?.[RUN_TURN_TAG])
  const notify = RUN_NOTIFY_SETTINGS.find((setting) => setting === tag?.notify)
  if (!notify) return null
  const body = typeof tag?.body === 'string' ? tag.body.trim() : ''
  return { notify, title: typeof tag?.title === 'string' ? tag.title.trim() : '', ...(body ? { body } : {}) }
}

/** The title a scheduled run's reply alerts under; '' for any other reply. */
export function runAlertTitle(params: unknown): string {
  return readRunTag(params)?.title ?? ''
}

/** The text a scheduled run's finished reply alerts with in place of the reply's start; '' when it has none. */
export function runAlertBody(params: unknown): string {
  return readRunTag(params)?.body ?? ''
}

/** For a `turn/completed`'s params and its turn's status. */
export function turnAlerts(params: unknown, status: string): boolean {
  if (isCondenseTurn(params) || isExternalTurn(params)) return false
  const policy = readRunTag(params)?.notify ?? (isFollowUpTurn(params) ? 'failure' : 'always')
  if (policy === 'never') return false
  if (status === 'failed') return true
  return policy === 'always' && !isSilentCompletion(params)
}
