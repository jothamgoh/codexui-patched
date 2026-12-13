import { access } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { INBOX_TOOL_NAME } from '../api/inbox'
import { INBOX_KINDS, INBOX_PRIORITIES, type InboxEvidence } from '../types/inbox'
import { clipAtWord, shortenedNote, type Shortening } from '../utils/clipText'
import type { InboxPostRequest, InboxService } from './inboxService'
import { InboxRequestError, type InboxCloseResult } from './inboxStore'

const MAX_TITLE_LENGTH = 120
/** A closed card's reason: a few words, as its row shows them after "Closed by …". */
const MAX_CLOSE_REASON_LENGTH = 120
const MAX_SUMMARY_LENGTH = 8_000
const MAX_RECOMMENDATION_LENGTH = 1_000
const MAX_LABEL_LENGTH = 200
const MAX_OPTIONS = 6
const MAX_EVIDENCE = 12
/** Why a decision card without a recommendation is refused, and what to add. */
const DECISION_NEEDS_RECOMMENDATION = 'A decision needs a recommendation: add recommendation, saying what you suggest and why in a sentence, such as "I suggest the JR Fit, since its counter is inside the station."'

export const INBOX_DYNAMIC_TOOL_SPEC = {
  name: INBOX_TOOL_NAME,
  description:
    "Post a card on the user's Tasks list in CodexUI, which they answer from any device, often their phone. Their answer comes back later as a new message in this chat starting with [Inbox]. The call returns at once: don't wait or poll for the answer; carry on with other work, or end your turn if you can't. To close a card this chat posted, give only closeItemId and closeReason.",
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      kind: {
        type: 'string',
        enum: [...INBOX_KINDS],
        description: 'decision: a choice only the user can make, with your recommendation. review: finished work that needs sign-off, with proof. fyi: news, no answer needed. Required to post a card.',
      },
      title: { type: 'string', description: 'The question or the outcome in plain words, under 80 characters: "Which car should I book for 23 to 30 Jan?", "Release notes for 2.4 are ready to publish". Required to post a card.' },
      summary: {
        type: 'string',
        description: 'Markdown the user can decide from on a phone, without opening this chat. Lead with the outcome in one sentence, then one item per line as "Topic: plain sentence" with the real numbers and dates: what you ask or what changed, how you checked it, the trade-offs, and what you didn\'t do or couldn\'t check. Required to post a card.',
      },
      recommendation: { type: 'string', description: 'What you suggest and why, in a sentence: "I suggest the JR Fit, since its counter is inside the station." Required for a decision.' },
      options: { type: 'array', items: { type: 'string' }, description: 'For a decision: 2 to 6 short choices. Leave it out to ask for a typed answer.' },
      evidence: {
        type: 'array',
        description: 'Proof: files on this computer by absolute path (images show inline) and http(s) links, such as a pull request or CI run.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', description: 'What it shows.' },
            path: { type: 'string', description: 'Absolute path of a file on this computer.' },
            url: { type: 'string', description: 'An http(s) link.' },
          },
        },
      },
      priority: {
        type: 'string',
        enum: [...INBOX_PRIORITIES],
        description: "normal unless set. urgent only when work is blocked or something is broken for users; low for what can wait days. Low cards and fyis don't alert the user's devices.",
      },
      replacesItemId: { type: 'string', description: 'The id of an open card this chat posted earlier, to replace it with this one.' },
      closeItemId: {
        type: 'string',
        description: 'The id of an open card this chat posted, to close it without posting a new one: when the user answered its question in chat, or it no longer applies. No alert goes out and no answer comes back.',
      },
      closeReason: {
        type: 'string',
        description: 'With closeItemId: a few words why, as the user reads them on the card: "You answered in chat", "No longer needed: the trip is cancelled".',
      },
    },
  },
} satisfies Record<string, unknown>

/**
 * When a chat closes a card it posted, in the tool's instructions and a channel's: a card stays
 * until someone closes it on purpose, the user or the chat that asked, so nothing waits on the user
 * for a question already settled.
 */
export const CLOSE_CARD_RULE =
  "When the user answers a card's question in chat, or it no longer applies, close the card with a few words why instead of leaving it open. Never close a card the user still has to decide, and never answer a card for them."

export const INBOX_TOOL_INSTRUCTIONS =
  `Post cards with inbox_post sparingly, for asks the user should be able to clear without reading this chat: a decision only they can make (keep working on what you can, or stop), a review of finished work that needs sign-off, with proof such as screenshots (absolute paths) and links, or an fyi with news that needs no answer. While they are chatting with you here, ask in your reply instead. ${CLOSE_CARD_RULE} A card asks for an answer that comes back to this chat; todo_update holds the user's tasks. To propose new work for the user, add it to their Tasks list with todo_update instead of posting a card. Post a review when a [Task] note shows finished work the user should sign off.`

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** One line: the answer message puts titles and choices on its first line. */
function readLine(value: unknown): string {
  return readText(value).replace(/\s+/gu, ' ')
}

/** Text past its limit is cut at a word with "…" and noted in `shortened`, so a card is never refused for length. */
function fit(text: string, name: string, maxLength: number, shortened: Shortening[]): string {
  if (text.length <= maxLength) return text
  shortened.push({ field: name, limit: maxLength })
  return clipAtWord(text, maxLength)
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function readEvidence(value: unknown, index: number, shortened: Shortening[]): InboxEvidence {
  const record = asRecord(value)
  const path = readText(record?.path)
  const url = readText(record?.url)
  const where = `evidence[${String(index)}]`
  if (Boolean(path) === Boolean(url)) throw new Error(`${where} needs exactly one of path or url.`)
  if (path) {
    if (!isAbsolute(path)) throw new Error(`${where}.path must be an absolute path.`)
    return { label: fit(readLine(record?.label) || basename(path), `${where}.label`, MAX_LABEL_LENGTH, shortened), path }
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${where}.url is not a valid URL.`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(`${where}.url must be an http(s) link.`)
  return { label: fit(readLine(record?.label) || parsed.host, `${where}.label`, MAX_LABEL_LENGTH, shortened), url: parsed.toString() }
}

/** The card a call describes; what was shortened goes in `shortened`. Each error says how to fix the call. */
export function parseInboxPostArguments(value: unknown, shortened: Shortening[] = []): InboxPostRequest {
  const args = asRecord(value) ?? {}
  if (!isOneOf(INBOX_KINDS, args.kind)) throw new Error(`kind must be one of ${INBOX_KINDS.join(', ')}.`)
  const title = readLine(args.title)
  const summary = readText(args.summary)
  if (!title) throw new Error('title is required.')
  if (!summary) throw new Error('summary is required.')
  if (args.priority !== undefined && !isOneOf(INBOX_PRIORITIES, args.priority)) {
    throw new Error(`priority must be one of ${INBOX_PRIORITIES.join(', ')}.`)
  }
  const options = args.kind === 'decision' && Array.isArray(args.options)
    ? [...new Set(args.options.map(readLine).filter(Boolean).map((option, index) => fit(option, `options[${String(index)}]`, MAX_LABEL_LENGTH, shortened)))]
    : []
  if (options.length === 1) throw new Error('Give a decision at least two options, or none to ask for a typed answer.')
  if (options.length > MAX_OPTIONS) throw new Error(`Give a decision at most ${String(MAX_OPTIONS)} options.`)
  // Every decision includes a recommendation, as Duet's do: the user decides from the card alone.
  const recommendation = readText(args.recommendation)
  if (args.kind === 'decision' && !recommendation) throw new Error(DECISION_NEEDS_RECOMMENDATION)
  const evidence = Array.isArray(args.evidence) ? args.evidence : []
  if (evidence.length > MAX_EVIDENCE) throw new Error(`Attach at most ${String(MAX_EVIDENCE)} pieces of evidence.`)
  return {
    kind: args.kind,
    priority: isOneOf(INBOX_PRIORITIES, args.priority) ? args.priority : 'normal',
    title: fit(title, 'title', MAX_TITLE_LENGTH, shortened),
    summary: fit(summary, 'summary', MAX_SUMMARY_LENGTH, shortened),
    recommendation: fit(recommendation, 'recommendation', MAX_RECOMMENDATION_LENGTH, shortened),
    options,
    evidence: evidence.map((entry, index) => readEvidence(entry, index, shortened)),
    replacesItemId: readText(args.replacesItemId),
  }
}

/** What one call asks for: a card to post, or a card this chat posted to close, with why. */
export type InboxToolRequest =
  | { action: 'post'; card: InboxPostRequest }
  | { action: 'close'; itemId: string; reason: string }

/** The arguments that describe a card to post, which a call that closes one leaves out. */
const POST_FIELDS = ['kind', 'title', 'summary', 'recommendation', 'options', 'evidence', 'priority', 'replacesItemId'] as const

function isGiven(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value)) return value.length > 0
  return value !== undefined && value !== null
}

/**
 * What a call asks for: with closeItemId, closing that card, else posting one
 * (parseInboxPostArguments). A call does one or the other; each error says how to fix it.
 */
export function parseInboxToolArguments(value: unknown, shortened: Shortening[] = []): InboxToolRequest {
  const args = asRecord(value) ?? {}
  const itemId = readText(args.closeItemId)
  if (!itemId) {
    if (isGiven(args.closeReason)) throw new Error('closeReason goes with closeItemId, the id of the card to close.')
    return { action: 'post', card: parseInboxPostArguments(args, shortened) }
  }
  const posting = POST_FIELDS.filter((field) => isGiven(args[field]))
  if (posting.length > 0) {
    throw new Error(`A call closes a card or posts one: to close ${itemId}, give only closeItemId and closeReason, and leave out ${posting.join(', ')}. To swap a card for a new one, post the new card with replacesItemId.`)
  }
  const reason = readLine(args.closeReason).replace(/\.$/u, '')
  if (!reason) throw new Error('closeReason is required: a few words why, as the user reads them, such as "You answered in chat".')
  return { action: 'close', itemId, reason: fit(reason, 'closeReason', MAX_CLOSE_REASON_LENGTH, shortened) }
}

/** What closing a card did, for the model: closed, or why nothing changed. */
function closeResultText(result: InboxCloseResult, shortened: readonly Shortening[]): string {
  const { item } = result
  const card = `${item.id} (“${item.title}”)`
  if (result.closed) return `Closed ${card}.${shortenedNote(shortened)} No alert goes out, and no answer will come.`
  switch (item.status) {
    case 'closed':
      return `${card} was already closed (“${item.reason}”), so nothing changed.`
    case 'withdrawn':
      return `${card} was replaced by ${item.replacedById}, so nothing changed. Close ${item.replacedById} instead if it no longer applies.`
    case 'resolved':
      return `${card} was already answered, so nothing changed.${item.delivery.state === 'waiting' ? ' The answer will arrive as a message in this chat starting with [Inbox].' : ''}`
  }
}

export type InboxTool = ReturnType<typeof createInboxTool>

/** The inbox_post tool, for Codex chats as a dynamic tool and for Claude chats through claudeInboxTool.ts. */
export function createInboxTool(inbox: Pick<InboxService, 'post' | 'close'>) {
  const closeCard = async (threadId: string, itemId: string, reason: string): Promise<InboxCloseResult> => {
    try {
      return await inbox.close(threadId, itemId, reason)
    } catch (error) {
      if (error instanceof InboxRequestError && error.status === 404) throw new Error(`No card has the id ${itemId}: use the id inbox_post answered with when it posted the card.`)
      throw error
    }
  }

  /** Carries out one call from the chat `threadId` and answers with what to tell the model. */
  const run = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    if (!threadId) throw new Error('inbox_post could not tell which chat called it.')
    const shortened: Shortening[] = []
    const parsed = parseInboxToolArguments(args, shortened)
    if (parsed.action === 'close') return closeResultText(await closeCard(threadId, parsed.itemId, parsed.reason), shortened)
    const request = parsed.card
    const missing: string[] = []
    for (const entry of request.evidence) {
      if ('path' in entry) await access(entry.path).catch(() => missing.push(entry.path))
    }
    if (missing.length > 0) throw new Error(`These evidence files do not exist: ${missing.join(', ')}`)
    const { item, replacedId } = await inbox.post(threadId, request)
    const replaced = replacedId
      ? ` It replaces ${replacedId}.`
      : request.replacesItemId ? ` ${request.replacesItemId} was not an open card from this chat, so nothing was replaced.` : ''
    return `Posted the card as ${item.id}.${replaced}${shortenedNote(shortened)} Their answer will arrive later as a message in this chat starting with [Inbox]; don't wait or poll for it.`
  }

  /** The item/tool/call handler: { threadId, arguments } in, a dynamic tool result out. */
  const handleDynamicToolCall = async (params: unknown) => {
    const record = asRecord(params)
    const text = await run(typeof record?.threadId === 'string' ? record.threadId : '', asRecord(record?.arguments) ?? {})
    return { contentItems: [{ type: 'inputText' as const, text }], success: true }
  }

  return { run, handleDynamicToolCall }
}
