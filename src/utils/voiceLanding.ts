import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import { VOICE_LIST_TYPES, type VoiceListType, type VoiceStoredResult } from '../types/voice'
import { voiceCodeFromQuery } from './voicePrefill'

/**
 * `/#/?activity=<focus>[&voice=<code>]` opens Chats on a section: the links pushes, Telegram and
 * voice results carried while the bell listed chats, which keep working. Voice lists and "didn't
 * catch that" land in Chats, the app's list of chats. `?activity=todos`, and `&card=<id>` from a
 * card's push, open Tasks instead (appRoutes' landingRoute).
 */

/**
 * A Chats section to bring into view, or `all` for the top. `todos` is the old To do group, which
 * opens Tasks.
 */
export type ActivityFocus = VoiceListType | 'todos' | 'all'

export type ActivityLink = { focus: ActivityFocus; code: string; card?: string }

/** What Chats says about the voice command that opened it. */
export type VoiceActivityNote = { lead: string; heard: string; note: string }

/** Chats opened on a section, with what a voice command heard when one opened it. */
export type ChatsLanding = { focus: Exclude<ActivityFocus, 'todos'>; voice: VoiceActivityNote | null }

const EMPTY_NOTES: Record<VoiceListType, string> = {
  needs_you: 'Nothing needs you ✓',
  running: 'Nothing running ✓',
  unread: 'Nothing unread ✓',
  recent: 'No recent chats',
}

export const EXPIRED_VOICE_NOTE: VoiceActivityNote = { lead: 'That voice link has expired. Say it again.', heard: '', note: '' }

function isActivityFocus(value: string): value is ActivityFocus {
  return value === 'all' || value === 'todos' || (VOICE_LIST_TYPES as readonly string[]).includes(value)
}

export function activityLinkFromQuery(query: LocationQuery): ActivityLink | null {
  const value = query.activity
  if (typeof value !== 'string') return null
  const card = typeof query.card === 'string' ? query.card.trim() : ''
  return { focus: isActivityFocus(value) ? value : 'all', code: voiceCodeFromQuery(query), ...(card ? { card } : {}) }
}

export function queryWithoutActivityLink(query: LocationQuery): LocationQueryRaw {
  const next: LocationQueryRaw = { ...query }
  delete next.activity
  delete next.voice
  delete next.card
  return next
}

/** The Chats section a voice result belongs on, or null when it needs its own chooser. */
export function voiceActivityFocus(result: Pick<VoiceStoredResult, 'action' | 'outcome' | 'listType'>): ActivityFocus | null {
  if (result.outcome === 'steps') return null
  if (result.action === 'list_chats') return result.listType ?? 'all'
  if (result.outcome === 'not_understood') return 'all'
  return null
}

export function voiceActivityQuery(focus: ActivityFocus, code: string): LocationQueryRaw {
  return { activity: focus, voice: code }
}

export function voiceActivityNote(result: Pick<VoiceStoredResult, 'heard' | 'outcome' | 'listType'>): VoiceActivityNote {
  const lead = result.outcome === 'not_understood' ? "Didn't catch that" : ''
  const note = result.outcome === 'empty' && result.listType ? EMPTY_NOTES[result.listType] : ''
  return { lead, heard: result.heard, note }
}

/**
 * Where a command said into Chats' own mic lands. Lists and "didn't catch that" stay in Chats (it
 * is already the list of chats); everything else, including a list with one chat, goes to the page
 * the result's link opens.
 */
export type ChatsVoiceLanding = { kind: 'chats'; landing: ChatsLanding } | { kind: 'page'; url: string }

export function planChatsVoiceLanding(result: Pick<VoiceStoredResult, 'action' | 'outcome' | 'listType' | 'heard'>, url: string): ChatsVoiceLanding {
  const staysInChats = result.outcome === 'not_understood' || (result.action === 'list_chats' && (result.outcome === 'picker' || result.outcome === 'empty'))
  const focus = staysInChats ? voiceActivityFocus(result) : null
  if (!focus || focus === 'todos') return { kind: 'page', url }
  const voice = voiceActivityNote(result)
  // The mic is right there; say how to try again.
  if (result.outcome === 'not_understood') voice.note = 'Tap the mic to say it again.'
  return { kind: 'chats', landing: { focus, voice } }
}
