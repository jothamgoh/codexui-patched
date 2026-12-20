import type { ChannelChat, ChannelCover } from '../types/channels'
import { agentName, providerForModelId, type ChatProvider } from './chatProvider'
import { formatWhen } from './relativeTime'

/**
 * A backup covering for a channel whose own chat ran out of usage (channelCover.ts on the server):
 * what the server and the page both read of it. Kept free of Vue so tests load it.
 */

/** A backup covers for at least this long before the channel's own chat may come back. */
export const MIN_COVER_MS = 30 * 60_000
/** However often handing back doesn't hold, a backup never covers longer than this before trying again. */
export const MAX_COVER_MS = 8 * 60 * 60_000
/** A cover that starts this soon after the last one ended covers twice as long as that one did. */
export const COVER_AGAIN_WINDOW_MS = 60 * 60_000

/** The cover that lasts now; null when the channel's own chat is on duty. */
export function activeCover(channel: { cover?: ChannelCover | null }): ChannelCover | null {
  const cover = channel.cover ?? null
  return cover && cover.endedAtIso === null ? cover : null
}

/**
 * How long a new cover lasts at least: 30 minutes, or twice the last one's when that ended less than
 * an hour ago, since handing back didn't hold. Never more than 8 hours.
 */
export function nextCoverMinMs(last: ChannelCover | null, nowMs: number): number {
  const endedMs = last?.endedAtIso ? Date.parse(last.endedAtIso) : Number.NaN
  if (!last || !Number.isFinite(endedMs) || nowMs - endedMs >= COVER_AGAIN_WINDOW_MS) return MIN_COVER_MS
  return Math.min(Math.max(last.minMs, MIN_COVER_MS) * 2, MAX_COVER_MS)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null
}

/**
 * A stored cover, kept only while it fits the channel's chats: one whose own chat left the list is
 * dropped, since there is no chat to hand back to, and one whose backup's chat is no longer on duty
 * has ended (at `fallbackEndIso`).
 */
export function readStoredCover(value: unknown, chats: readonly ChannelChat[], fallbackEndIso: string): ChannelCover | null {
  const record = asRecord(value)
  if (!record) return null
  const text = (key: string): string => (typeof record[key] === 'string' ? (record[key] as string).trim() : '')
  const mainThreadId = text('mainThreadId')
  const coverThreadId = text('coverThreadId')
  const sinceIso = isoOrNull(record.sinceIso)
  if (!mainThreadId || !coverThreadId || mainThreadId === coverThreadId || !sinceIso) return null
  if (!chats.some((chat) => chat.threadId === mainThreadId)) return null
  const minMs = typeof record.minMs === 'number' && Number.isFinite(record.minMs) && record.minMs > 0 ? Math.min(record.minMs, MAX_COVER_MS) : MIN_COVER_MS
  let endedAtIso = isoOrNull(record.endedAtIso)
  const onDuty = chats.find((chat) => chat.offDutyAtIso === null)
  if (endedAtIso === null && onDuty?.threadId !== coverThreadId) endedAtIso = fallbackEndIso
  return {
    mainThreadId,
    mainModel: text('mainModel'),
    coverThreadId,
    coverModel: text('coverModel'),
    sinceIso,
    backAtIso: isoOrNull(record.backAtIso),
    minMs,
    endedAtIso,
  }
}

/** A model as the page names it: its label from the model list, else its id. */
type ModelLabel = { id: string; label: string; provider: ChatProvider }

function labelOf(model: string, models: readonly ModelLabel[]): string {
  return models.find((entry) => entry.id === model)?.label.trim() || model.replace(/^opencode:/u, '')
}

/**
 * Who ran out, as the line says it: Claude or Codex by the agent's name, and an OpenCode model by
 * its own, since each of its providers runs out on its own.
 */
function mainName(model: string, models: readonly ModelLabel[]): string {
  const provider = providerForModelId(model, models)
  return provider === 'opencode' ? labelOf(model, models) : agentName(provider)
}

/**
 * The quiet line a channel shows while a backup covers: "DeepSeek V4.1 Flash is covering while
 * Claude is out. Back around tomorrow 8:00 AM." The time is when the main model's usage should be
 * back, when its agent could tell, in WRITING.md's words.
 */
export function coverLine(cover: ChannelCover, models: readonly ModelLabel[], nowMs: number, timeZone?: string): string {
  const head = `${labelOf(cover.coverModel, models)} is covering while ${mainName(cover.mainModel, models)} is out.`
  const backMs = cover.backAtIso ? Date.parse(cover.backAtIso) : Number.NaN
  if (!Number.isFinite(backMs) || backMs <= nowMs) return head
  const when = formatWhen(backMs, nowMs, timeZone ? { timeZone } : {})
  return when ? `${head} Back around ${when}.` : head
}
