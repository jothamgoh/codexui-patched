import markdownit from 'markdown-it'

/**
 * The answers a reply offers when it ends by asking Jo to pick: a question followed by a short
 * list ("Which car should I hold for you?" then "1. JR Fit at S$419 …"), or such a list followed
 * by a question that asks for a choice ("… Which one should I book?"). Each option becomes a chip
 * that sends it as Jo's answer, so he can reply with a tap. A list item written "Topic: details"
 * offers its topic when the whole line is too long for a chip. Anything else offers nothing.
 */

export type ReplyOptions = { question: string; options: string[] }

type Token = ReturnType<ReturnType<typeof markdownit>['parse']>[number]
type Block = { kind: 'paragraph'; text: string } | { kind: 'list'; items: string[] | null } | { kind: 'other' }

const MIN_OPTIONS = 2
const MAX_OPTIONS = 5
const MAX_OPTION_CHARS = 60
const MAX_TOPIC_CHARS = 40
/** A question after the list must ask for a choice; "Want me to check…?" after a list of facts offers nothing. */
const ASKS_TO_CHOOSE = /\b(?:which|pick|choose|prefer)\b/iu

const md = markdownit({ html: false, linkify: false })

/** An inline token's words without their markup: emphasis, code marks and link targets drop out. */
function plainText(inline: Token | undefined): string {
  if (!inline?.children) return inline?.content.trim() ?? ''
  return inline.children
    .map((child) => (child.type === 'text' || child.type === 'code_inline' ? child.content : child.type === 'softbreak' || child.type === 'hardbreak' ? ' ' : ''))
    .join('')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** The bold lead of an item ("**JR Fit:** S$419 …"), else the words before its first colon. */
function topicOf(inline: Token | undefined, text: string): string {
  const children = inline?.children ?? []
  if (children[0]?.type === 'strong_open') {
    const close = children.findIndex((child) => child.type === 'strong_close')
    const bold = children.slice(1, close).map((child) => child.content).join('').trim().replace(/[:.]$/u, '').trim()
    if (bold) return bold
  }
  const colon = text.indexOf(': ')
  return colon > 0 ? text.slice(0, colon).trim() : ''
}

function optionLabel(inline: Token | undefined): string | null {
  const text = plainText(inline)
  if (!text) return null
  if (text.length <= MAX_OPTION_CHARS) return text
  const topic = topicOf(inline, text)
  return topic && topic.length <= MAX_TOPIC_CHARS ? topic : null
}

/** The document's top-level blocks: paragraphs, lists (null items when one is not a single short line) and the rest. */
function topLevelBlocks(tokens: Token[]): Block[] {
  const blocks: Block[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (token.level !== 0 || token.nesting === -1) continue
    if (token.type === 'paragraph_open') {
      blocks.push({ kind: 'paragraph', text: plainText(tokens[index + 1]) })
      continue
    }
    if (token.type !== 'bullet_list_open' && token.type !== 'ordered_list_open') {
      if (token.nesting === 1 || token.type !== 'inline') blocks.push({ kind: 'other' })
      continue
    }
    const closeType = token.type.replace('_open', '_close')
    let items: string[] | null = []
    let depth = 0
    for (index += 1; index < tokens.length; index += 1) {
      const inner = tokens[index]!
      if (inner.type === closeType && inner.level === 0) break
      if (inner.type === 'list_item_open') {
        depth += 1
        // An item with more than one line of its own, or with a list inside, is not a choice.
        const paragraphs = tokens.slice(index + 1).findIndex((next) => next.type === 'list_item_close' && next.level === inner.level)
        const body = tokens.slice(index + 1, index + 1 + paragraphs)
        const single = body.length === 3 && body[0]!.type === 'paragraph_open'
        const label = single ? optionLabel(body[1]) : null
        if (!label) items = null
        else items?.push(label)
      }
      if (inner.type === 'list_item_close') depth -= 1
    }
    blocks.push({ kind: 'list', items: depth === 0 ? items : null })
  }
  return blocks
}

/** The paragraph's last sentence that asks something, or '' when none does. */
function lastQuestion(text: string): string {
  // A sentence ends at a stop and a space, so "3.5 m" stays inside its sentence.
  const sentences = text.split(/(?<=[.!?]["”’)]*)\s+/u)
  return sentences.filter((sentence) => isQuestion(sentence)).at(-1)?.trim() ?? ''
}

function isQuestion(text: string): boolean {
  return /\?["”’)]*$/u.test(text.trim())
}

function choices(block: Block | undefined): string[] | null {
  if (block?.kind !== 'list' || !block.items) return null
  const { items } = block
  if (items.length < MIN_OPTIONS || items.length > MAX_OPTIONS) return null
  return new Set(items.map((item) => item.toLowerCase())).size === items.length ? items : null
}

export function replyOptions(text: string): ReplyOptions | null {
  if (!text.includes('?')) return null
  const blocks = topLevelBlocks(md.parse(text, {}))
  const last = blocks.at(-1)
  const before = blocks.at(-2)
  const listLast = choices(last)
  if (listLast && before?.kind === 'paragraph') {
    // "Which car should I hold? Booking needs your yes." still asks; "Did it fit? The specs:" does not.
    const question = lastQuestion(before.text)
    if (question && (isQuestion(before.text) || ASKS_TO_CHOOSE.test(question))) return { question, options: listLast }
  }
  const listBefore = choices(before)
  if (listBefore && last?.kind === 'paragraph' && isQuestion(last.text)) {
    const question = lastQuestion(last.text)
    if (ASKS_TO_CHOOSE.test(question)) return { question, options: listBefore }
  }
  return null
}
