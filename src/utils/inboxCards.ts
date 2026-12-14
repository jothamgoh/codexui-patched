import type {
  InboxDelivery,
  InboxEvidence,
  InboxItem,
  InboxKind,
  InboxPriority,
  ResolvedInboxItem,
} from '../types/inbox'
import { INBOX_KIND_NOUNS, INBOX_NEED_LABELS } from './inbox'
import { compactNotificationText } from './notificationText'
import { notYetBackLine, putOffUntil, TASK_STATE_LABELS } from './taskStates'

export { INBOX_NEED_LABELS }

/**
 * How inbox cards read on screen, kept free of Vue so the tests can load them: the words for
 * a card's kind and outcome, the line under its title, its pictures, and the five seconds an
 * answer tapped in the list waits before it is sent.
 */

/** What a card is, as its sheet names it once answered: "Question", "Review", "Note". */
export const INBOX_KIND_LABELS = Object.fromEntries(Object.entries(INBOX_KIND_NOUNS)
  .map(([kind, noun]) => [kind, `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`])) as Record<InboxKind, string>

/** Urgent and high cards lead their group; normal and low ones say nothing about priority. */
export function isPressingInboxItem(item: Pick<InboxItem, 'priority'>): boolean {
  return item.priority === 'urgent' || item.priority === 'high'
}

export function inboxPriorityLabel(priority: InboxPriority): string {
  return priority === 'urgent' ? 'Urgent' : priority === 'high' ? 'High priority' : ''
}

/** What an open card needs, on its row: "Needs input", or "Urgent: needs input" when it is urgent. */
export function inboxRowKindLabel(item: Pick<InboxItem, 'kind' | 'priority'>): string {
  const need = INBOX_NEED_LABELS[item.kind]
  return item.priority === 'urgent' ? `Urgent: ${need.charAt(0).toLowerCase()}${need.slice(1)}` : need
}

/** The line under a card's title: its recommendation, else the first line of its summary that is not a heading. */
export function inboxCardLine(item: Pick<InboxItem, 'recommendation' | 'summary'>): string {
  const recommendation = compactNotificationText(item.recommendation, '', 220)
  if (recommendation) return recommendation
  const lines = item.summary.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
  const first = lines.find((line) => !/^#{1,6}\s/u.test(line)) ?? lines[0] ?? ''
  return compactNotificationText(first, '', 220)
}

function comparable(text: string): string {
  return text.toLowerCase().replace(/[“”"'‘’`*_]/gu, '').replace(/\s+/gu, ' ').trim()
}

/** The option a decision's recommendation names; '' when it names none. The one named first wins. */
export function recommendedInboxOption(options: readonly string[], recommendation: string): string {
  const said = comparable(recommendation)
  if (!said) return ''
  let best = ''
  let bestAt = Number.POSITIVE_INFINITY
  for (const option of options) {
    const named = comparable(option)
    if (!named) continue
    const at = said.indexOf(named)
    if (at >= 0 && at < bestAt) {
      best = option
      bestAt = at
    } else if (at < 0 && !best && named.includes(said)) {
      best = option
    }
  }
  return best
}

export type InboxOptionView = { label: string; recommended: boolean }

/** A decision's options, the recommended one first. */
export function orderedInboxOptions(options: readonly string[], recommendation: string): InboxOptionView[] {
  const recommended = recommendedInboxOption(options, recommendation)
  const views = options.map((label) => ({ label, recommended: label === recommended }))
  return [...views.filter((view) => view.recommended), ...views.filter((view) => !view.recommended)]
}

// --- Evidence ------------------------------------------------------------------------

/** The pictures /codex-local-image serves, by file extension. */
const IMAGE_FILE = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/iu

export type InboxEvidenceView =
  | { kind: 'image'; key: string; label: string; src: string }
  | { kind: 'file'; key: string; label: string; path: string }
  | { kind: 'link'; key: string; label: string; url: string; host: string }

function fileName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

function linkHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./u, '')
  } catch {
    return ''
  }
}

function isWebLink(url: string): boolean {
  return /^https?:\/\//iu.test(url) && linkHost(url) !== ''
}

function isImageLink(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && IMAGE_FILE.test(parsed.pathname)
  } catch {
    return false
  }
}

/**
 * A card's proof as the sheet lists it: pictures (local ones load through /codex-local-image,
 * as the chat's do), files by name, and web links. A link to a picture shows as a picture.
 */
export function inboxEvidenceViews(evidence: readonly InboxEvidence[]): InboxEvidenceView[] {
  return evidence.flatMap((entry, index): InboxEvidenceView[] => {
    const key = `${String(index)}:${'path' in entry ? entry.path : entry.url}`
    if ('path' in entry) {
      const label = entry.label.trim() || fileName(entry.path)
      if (IMAGE_FILE.test(entry.path)) return [{ kind: 'image', key, label, src: `/codex-local-image?path=${encodeURIComponent(entry.path)}` }]
      return [{ kind: 'file', key, label, path: entry.path }]
    }
    if (!isWebLink(entry.url)) return []
    const host = linkHost(entry.url)
    const label = entry.label.trim() || host || entry.url
    if (isImageLink(entry.url)) return [{ kind: 'image', key, label, src: entry.url }]
    return [{ kind: 'link', key, label, url: entry.url, host }]
  })
}

/** The picture a review shows under its row, as Duet's task rows do; null when it has none. */
export function inboxCardThumbnail(item: Pick<InboxItem, 'kind' | 'evidence'>): { src: string; label: string } | null {
  if (item.kind !== 'review') return null
  const image = inboxEvidenceViews(item.evidence).find((view) => view.kind === 'image')
  return image && image.kind === 'image' ? { src: image.src, label: image.label } : null
}

// --- Outcome -------------------------------------------------------------------------

/**
 * Whether a decision's Send can go: once it has an option, words, or both. Words alone answer it
 * as typed, even on a card with options: a question back, or an answer the options miss.
 */
export function decisionCanSend(choice: string, note: string): boolean {
  return choice !== '' || note.trim() !== ''
}

/** What the answer was, in a few words: "You chose: Postgres", "Approved", "Changes requested". */
export function inboxAnswerSummary(item: Pick<ResolvedInboxItem, 'kind' | 'resolution'>): string {
  const { verdict, choice } = item.resolution
  switch (verdict) {
    case 'choose': return choice ? `You chose: ${choice}` : 'You answered'
    case 'approve': return 'Approved'
    case 'changes': return 'Changes requested'
    case 'reject': return item.kind === 'decision' ? 'None of these' : 'Rejected'
    case 'ack': return 'Got it'
  }
}

/**
 * Who closed a card, as Tasks and the card's sheet say it before why: the chat that posted it, by
 * name ("Closed by Everything"), or "Closed by its chat" when it has none.
 */
export function inboxClosedBy(chatTitle: string): string {
  return `Closed by ${chatTitle.trim() || 'its chat'}`
}

/**
 * A card's state in a few words, as the chat shows it under the card it posted: what it needs, how
 * it was answered, or that the chat closed it and why ("Closed · You answered in chat").
 */
export function inboxCardStatus(item: InboxItem | undefined, nowMs: number): string {
  if (!item) return ''
  if (item.status === 'withdrawn') return 'Replaced'
  if (item.status === 'closed') return `Closed · ${item.reason}`
  if (item.status === 'resolved') return inboxAnswerSummary(item)
  if (putOffUntil(item.snoozedUntilIso, nowMs) !== null) return `${TASK_STATE_LABELS.not_yet} · ${notYetBackLine(item.snoozedUntilIso, nowMs)}`
  return INBOX_NEED_LABELS[item.kind]
}

export type InboxDeliveryView = {
  tone: 'none' | 'waiting' | 'sent' | 'failed'
  text: string
  /** Why the last try failed, when one did. */
  detail: string
}

/** Where an answer is on its way back to the chat. An acknowledged FYI has nothing to send. */
export function inboxDeliveryView(delivery: InboxDelivery): InboxDeliveryView {
  switch (delivery.state) {
    case 'none': return { tone: 'none', text: '', detail: '' }
    case 'delivered': return { tone: 'sent', text: 'Sent to the chat', detail: '' }
    case 'waiting': return { tone: 'waiting', text: 'Sends when the chat finishes its reply', detail: delivery.lastError ? `The last try failed: ${delivery.lastError}` : '' }
    case 'failed': return { tone: 'failed', text: "Couldn't deliver", detail: delivery.lastError }
  }
}

/** An answer's first line in plain words: "Approved your review “Login fix”." without its "(card ibx_…)". */
export function plainInboxHeadline(headline: string): string {
  return headline.replace(/\s*\(card ibx_[a-z0-9]+\)/gu, '').replace(/\s+([.:,])/gu, '$1').trim()
}

// --- Answers tapped in the list --------------------------------------------------------

/** How long the note at the foot of a list offers Undo (InboxUndoToast); a task deleted from its row is sent then. */
export const UNDO_NOTE_MS = 6000

/** How long an answer tapped in the list waits, with Undo on offer, before it is sent. */
export const INLINE_ANSWER_UNDO_MS = 5000

export type DeferredTimers = {
  set: (callback: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const GLOBAL_TIMERS: DeferredTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export type DeferredSend<T> = { id: number; key: string; value: T }

/**
 * One answer at a time waits `delayMs` before `send` runs, so Undo can take it back with
 * nothing sent. A second answer sends the first one at once rather than lose it.
 */
export function createDeferredSender<T>(options: {
  delayMs: number
  send: (pending: DeferredSend<T>) => void
  /** The answer waiting now, or null; called whenever that changes. */
  onChange?: (pending: DeferredSend<T> | null) => void
  timers?: DeferredTimers
}) {
  const timers = options.timers ?? GLOBAL_TIMERS
  let count = 0
  let waiting: { pending: DeferredSend<T>; handle: unknown } | null = null

  function take(): DeferredSend<T> | null {
    if (!waiting) return null
    const { pending, handle } = waiting
    timers.clear(handle)
    waiting = null
    options.onChange?.(null)
    return pending
  }

  function flush(): void {
    const pending = take()
    if (pending) options.send(pending)
  }

  return {
    schedule(key: string, value: T): DeferredSend<T> {
      flush()
      const pending = { id: ++count, key, value }
      const handle = timers.set(() => {
        if (waiting?.pending.id === pending.id) flush()
      }, options.delayMs)
      waiting = { pending, handle }
      options.onChange?.(pending)
      return pending
    },
    /** Takes the answer back; false once it has gone. */
    undo(id: number): boolean {
      if (waiting?.pending.id !== id) return false
      take()
      return true
    },
    /** Drops the waiting answer for this key unsent, as when the card is answered another way. */
    cancel(key: string): boolean {
      if (waiting?.pending.key !== key) return false
      take()
      return true
    },
    /** Sends the waiting answer now. */
    flush,
    current: (): DeferredSend<T> | null => waiting?.pending ?? null,
  }
}
