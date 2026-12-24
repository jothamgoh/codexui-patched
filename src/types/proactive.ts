import type { ReasoningEffort } from './codex'

/**
 * How CodexUI keeps proactive work going: the channels' chats, which reply on their own all day.
 * One settings file serves the whole feature, kept on the server in CODEX_HOME:
 * - condenseAtTokens: a channel's chat condenses right after a reply that leaves its context past
 *   this many tokens, and never later than at 60% of its model's window (condenseSetPoint).
 * - mainModel, backupModels, coverPausedChannels: which model runs proactive work, and what takes
 *   over when it runs out of usage.
 * - taskModel: the model new tasks' chats start on, when it isn't the main one.
 * - mainEffort, taskEffort: the reasoning effort new channel chats and new tasks' chats start at.
 * - coverDailyCapUsd: what backups that charge per use may spend in a day covering paused channels.
 */
export type ProactiveSettings = {
  /** The set point: tokens of context after which a channel's chat condenses. */
  condenseAtTokens: number
  /** The model proactive work runs on; '' for each chat's own. */
  mainModel: string
  /** The model new tasks' chats start on; '' for the main model. */
  taskModel: string
  /** The effort new chats start at; '' for CodexUI's default. */
  mainEffort: ReasoningEffort | ''
  /** The effort new tasks' chats start at; '' for the main model's (mainEffort). */
  taskEffort: ReasoningEffort | ''
  /** Models that take over, in order, when the main one runs out of usage. */
  backupModels: string[]
  /** Whether a backup model also answers channels paused at a usage limit. */
  coverPausedChannels: boolean
  /** US dollars a day that pay-per-use backups may spend covering; past it, covering stops until the next day. */
  coverDailyCapUsd: number
  /** When they were last saved; null before the first save. */
  updatedAtIso: string | null
}

export const DEFAULT_PROACTIVE_SETTINGS: ProactiveSettings = {
  condenseAtTokens: 200_000,
  mainModel: '',
  taskModel: '',
  mainEffort: '',
  taskEffort: '',
  backupModels: [],
  coverPausedChannels: false,
  coverDailyCapUsd: 2,
  updatedAtIso: null,
}

/** The set points Settings offers. The server takes any whole number in range. */
export const CONDENSE_CHOICES = [100_000, 150_000, 200_000, 300_000, 500_000] as const
export const MIN_CONDENSE_AT_TOKENS = 1_000
export const MAX_CONDENSE_AT_TOKENS = 2_000_000
export const MAX_BACKUP_MODELS = 5
/** The daily caps Settings offers, in US dollars. The server takes any amount in range, to the cent. */
export const COVER_CAP_CHOICES = [1, 2, 5, 10, 20] as const
export const MIN_COVER_CAP_USD = 0.5
export const MAX_COVER_CAP_USD = 100

/** An amount as Settings and cards say it: "$2", "$0.50", "$2.04". */
export function dollars(usd: number): string {
  return Number.isInteger(usd) ? `$${String(usd)}` : `$${usd.toFixed(2)}`
}
/** A chat condenses by the time it fills this share of its model's window, whatever the set point. */
export const CONDENSE_WINDOW_SHARE = 0.6

/**
 * The context, in tokens, past which a chat condenses: the set point, or 60% of its model's window
 * when that is less, so a chat with a 128K window condenses at about 77K.
 */
export function condenseSetPoint(condenseAtTokens: number, contextWindow: number | null | undefined): number {
  if (!contextWindow || contextWindow <= 0) return condenseAtTokens
  return Math.min(condenseAtTokens, Math.floor(contextWindow * CONDENSE_WINDOW_SHARE))
}

/** A set point as Settings says it: "200K", "1.5K". */
export function setPointWords(tokens: number): string {
  return `${(tokens / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K`
}

/** GET reads the settings; PUT with any of their fields changes those. Both answer { data: ProactiveSettings }. */
export const PROACTIVE_SETTINGS_PATH = '/codex-api/proactive-settings'
