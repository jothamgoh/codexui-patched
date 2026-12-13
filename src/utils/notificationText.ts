import markdownit from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { clipAtWord } from './clipText'
import { plainErrorText } from './plainErrors'

/** What a reply's alert says when the reply, or the error it stopped with, has no text. */
export const REPLY_FINISHED_TEXT = 'Finished its reply'
export const REPLY_FAILED_TEXT = 'Stopped with an error'

/** "Failed · Fix the login redirect", or "A reply failed" for a chat with no title: as a card's push puts its need first. */
export function failedReplyTitle(chatTitle: string): string {
  const title = chatTitle.trim()
  return title ? `Failed · ${title}` : 'A reply failed'
}

/** The error a reply stopped with, as an alert or a row says it: in plain words, on one line, at most `maxLength` characters. */
export function replyErrorText(error: string, maxLength = 180): string {
  return compactNotificationText(plainErrorText(error), REPLY_FAILED_TEXT, maxLength)
}

const markdown = markdownit({
  html: true,
  linkify: false,
  typographer: false,
  breaks: true,
})

const BLOCK_BOUNDARY_TYPES = new Set([
  'blockquote_close',
  'code_block',
  'fence',
  'heading_close',
  'hr',
  'list_item_close',
  'paragraph_close',
  'table_close',
  'td_close',
  'th_close',
  'tr_close',
])

export function removeWritingBlockMarkers(value: string): string {
  let inWritingBlock = false
  const lines: string[] = []
  for (const line of value.split(/\r?\n/u)) {
    if (/^ {0,3}:::writing(?:\{.*)?\s*$/u.test(line)) {
      inWritingBlock = true
      continue
    }
    if (inWritingBlock && /^ {0,3}:::\s*$/u.test(line)) {
      inWritingBlock = false
      continue
    }
    lines.push(line)
  }
  return lines.join('\n')
}

function stripHtml(value: string): string {
  return value
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, ' ')
    .replace(/<[^>]+>/gu, ' ')
}

function stripCollapsedMarkdownArtifacts(value: string): string {
  return value
    .replace(/```(?:[a-z0-9_-]+)?/giu, ' ')
    .replace(/(^|\s)#{1,6}\s+(?=\S)/gu, '$1')
    .replace(/(^|\s)>\s+(?=\S)/gu, '$1')
    .replace(/(^|\s)(?:[-+*]|\d+[.)])\s+(?=\S)/gu, '$1')
    .replace(/\s*\|\s*/gu, ' ')
}

function appendTokenText(token: Token, fragments: string[]): void {
  if (token.type === 'inline' && token.children) {
    for (const child of token.children) appendTokenText(child, fragments)
    return
  }

  if (
    token.type === 'text' ||
    token.type === 'code_inline' ||
    token.type === 'code_block' ||
    token.type === 'fence' ||
    token.type === 'image'
  ) {
    fragments.push(token.content)
  } else if (token.type === 'html_inline' || token.type === 'html_block') {
    fragments.push(stripHtml(token.content))
  } else if (token.type === 'softbreak' || token.type === 'hardbreak') {
    fragments.push(' ')
  }

  if (BLOCK_BOUNDARY_TYPES.has(token.type)) fragments.push(' ')
}

export function markdownToNotificationText(value: string): string {
  const source = removeWritingBlockMarkers(value).trim()
  if (!source) return ''

  const fragments: string[] = []
  for (const token of markdown.parse(source, {})) appendTokenText(token, fragments)
  return stripCollapsedMarkdownArtifacts(fragments.join('')).replace(/\s+/gu, ' ').trim()
}

export function compactNotificationText(
  value: string,
  fallback: string,
  maxLength = 180,
): string {
  const normalized = markdownToNotificationText(value)
  const resolved = normalized || fallback
  if (resolved.length <= maxLength) return resolved
  return `${resolved.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}

/** The end of a sentence or of a lead-in such as "Here's what changed:". */
const FINISHED_LINE = /[.!?…:]["'”’)\]]*$/u

/** An inline token's text, line by line. */
function inlineLines(token: Token): string[] {
  const lines = ['']
  for (const child of token.children ?? []) {
    if (child.type === 'softbreak' || child.type === 'hardbreak') lines.push('')
    else {
      const fragments: string[] = []
      appendTokenText(child, fragments)
      lines[lines.length - 1] += fragments.join('')
    }
  }
  return lines.map((line) => line.replace(/\s+/gu, ' ').trim()).filter(Boolean)
}

/**
 * The lines of paragraphs and list items as plain text, in order; headings, code and tables are
 * not prose. A line outside a list that does not finish like a sentence ("**What changed**") is a
 * label for what follows. `joinBreaks` reads each paragraph or list item as one line, its line
 * breaks as spaces, so a sentence broken over two lines stays one.
 */
function proseLines(value: string, joinBreaks = false): Array<{ text: string; label: boolean }> {
  const lines: Array<{ text: string; label: boolean }> = []
  let skipDepth = 0
  let listDepth = 0
  for (const token of markdown.parse(removeWritingBlockMarkers(value), {})) {
    if (token.type === 'table_open' || token.type === 'heading_open') skipDepth += 1
    else if (token.type === 'table_close' || token.type === 'heading_close') skipDepth -= 1
    else if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') listDepth += 1
    else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') listDepth -= 1
    else if (token.type === 'inline' && skipDepth === 0) {
      const texts = joinBreaks ? [inlineLines(token).join(' ')].filter(Boolean) : inlineLines(token)
      for (const text of texts) lines.push({ text, label: listDepth === 0 && !FINISHED_LINE.test(text) })
    }
  }
  return lines
}

/** Words a full stop follows mid-sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'cf', 'approx', 'incl', 'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'fig', 'vol'])

/** A full stop, question or exclamation mark (and any closing quote) that a space and a new sentence follow. */
const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s+(\S))/gu

/**
 * A line of prose cut into sentences. A dot inside a word ("heat-pump.md", "S$7.90", "v2.4") or
 * before a lower-case word ("e.g. this") ends nothing.
 */
export function splitSentences(text: string): string[] {
  const sentences: string[] = []
  let start = 0
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = (match.index ?? 0) + match[0].length
    // "e.g. the", "vs. that": a sentence starts with a capital, a digit or a symbol, not lower case.
    if (/^\p{Ll}/u.test(match[1] ?? '')) continue
    const word = text.slice(start, match.index).split(/\s/u).at(-1)?.replace(/^[("'“‘[]+/u, '').toLowerCase() ?? ''
    if (match[0].startsWith('.') && ABBREVIATIONS.has(word)) continue
    // A number such as "1." leads its sentence rather than being one.
    if (!/\p{L}/u.test(text.slice(start, end))) continue
    sentences.push(text.slice(start, end).trim())
    start = end
  }
  const rest = text.slice(start).trim()
  if (rest) sentences.push(rest)
  return sentences
}

/**
 * A reply's first plain sentence, as a task's line falls back to it: headings, labels such as
 * "**What changed**", code and tables are skipped and list markers dropped, and a lead-in such as
 * "Here's the list:" takes the sentence after it. '' for a reply with no prose.
 */
export function firstPlainSentence(value: string, maxLength = 160): string {
  const sentences = proseLines(value, true).filter((line) => !line.label).flatMap((line) => splitSentences(line.text))
  const [first = '', second = ''] = sentences
  return clipAtWord(first.endsWith(':') && second ? `${first} ${second}` : first, maxLength)
}

/**
 * What a reply says happened, for an inbox row: its first sentence or two as plain text, at most
 * `maxLength` characters. A lead-in such as "Here's what changed:" takes the sentence after it.
 * Headings, labels, code and tables are skipped while there is other text; a reply with no
 * prose at all is flattened whole.
 */
export function replySummary(value: string, maxLength = 200): string {
  const lines = proseLines(value)
  const prose = lines.some((line) => !line.label) ? lines.filter((line) => !line.label) : lines
  const sentences = prose.flatMap((line) => splitSentences(line.text))
  const first = sentences[0]
  if (!first) return compactNotificationText(value, '', maxLength)
  const second = sentences[1]
  // After a lead-in anything follows; otherwise only a whole sentence that fits, not a list entry.
  const joined = second && (first.endsWith(':')
    || (/[.!?…]["'”’)\]]*$/u.test(second) && first.length + 1 + second.length <= maxLength))
  return clipAtWord(joined ? `${first} ${second}` : first, maxLength)
}
