import type { UiMessage } from '../../../types/codex'
import { fileExtension, madeFileKind, type MadeItem, type MadePreviewKind } from '../../../types/made'
import { formatTimeAgo } from '../../../utils/relativeTime'

/**
 * The files a chat made, as Duet shows them in its chat: a card under the reply of the turn that
 * made each one ("nagano-cars.html · Web page"), and links to them that open a preview. Cards
 * go to what a reply hands Jo (pages, documents, pictures, PDFs, text), not every source file a
 * coding turn writes: code gets a card only when the reply names it.
 */

const SHOWN_KINDS = new Set<MadePreviewKind>(['markdown', 'html', 'image', 'svg', 'pdf', 'text'])
const MAX_CARDS = 4

/** What a file is, in a word, by how CodexUI shows it. */
const KIND_WORDS: Record<MadePreviewKind, string> = {
  markdown: 'Document',
  html: 'Web page',
  code: 'Code',
  text: 'Text',
  image: 'Picture',
  svg: 'Picture',
  pdf: 'PDF',
}

function extensionWords(word: string, list: string): Array<[string, string]> {
  return list.split(' ').map((extension) => [`.${extension}`, word])
}

/** Files CodexUI doesn't preview, or previews as text, that still have a word of their own. */
const OTHER_KIND_WORDS = new Map<string, string>([
  ...extensionWords('Document', 'doc docx rtf odt pages'),
  ...extensionWords('Spreadsheet', 'csv tsv xls xlsx numbers ods'),
  ...extensionWords('Slides', 'ppt pptx key odp'),
  ...extensionWords('Audio', 'mp3 m4a wav aac flac ogg'),
  ...extensionWords('Video', 'mp4 m4v mov webm mkv avi'),
  ...extensionWords('Archive', 'zip tar gz tgz bz2 xz 7z rar'),
])

/** Words a chat may give for a kind besides the word itself and its formats ("Markdown", "PNG"). */
const KIND_SYNONYMS = new Map<string, string>([
  ['doc', 'Document'],
  ['word document', 'Document'],
  ['page', 'Web page'],
  ['webpage', 'Web page'],
  ['website', 'Web page'],
  ['image', 'Picture'],
  ['photo', 'Picture'],
  ['script', 'Code'],
  ['sheet', 'Spreadsheet'],
  ['presentation', 'Slides'],
])

/** A file's kind in a word, from its name; null for a name that says nothing. */
function kindWordOfName(name: string): string | null {
  const other = OTHER_KIND_WORDS.get(fileExtension(name))
  if (other) return other
  const kind = madeFileKind(name)
  return kind ? KIND_WORDS[kind] : null
}

/** Whether a piece of a chat's words for an item only names its kind: "Markdown", "A PNG image", "HTML page". */
function namesKind(part: string, word: string): boolean {
  const plain = part.toLowerCase().replace(/^(?:a|an|the)\s+/u, '')
  if (plain === word.toLowerCase() || KIND_SYNONYMS.get(plain) === word) return true
  const format = plain.replace(/\s+(?:file|document|doc|page|image|picture|photo)$/u, '')
  return KIND_SYNONYMS.get(format) === word || (/^[a-z0-9]+$/u.test(format) && kindWordOfName(`file.${format}`) === word)
}

type KindFields = Pick<MadeItem, 'label' | 'preview'> & Partial<Pick<MadeItem, 'path' | 'url' | 'detail'>>

/** The file's own name, since a chat may name what it listed in words. */
function fileName(item: KindFields): string {
  return item.path?.split('/').at(-1) || item.label
}

/**
 * How a made item looks in its tile: a page online, else its file's kind by name whether or not
 * CodexUI can preview it, so a code file outside the task's folders still looks like code.
 */
export function madeTileKind(item: KindFields): MadePreviewKind | 'page' | 'file' {
  if (item.url) return 'page'
  return item.preview ?? madeFileKind(fileName(item)) ?? 'file'
}

/**
 * What a made item is, in a word, said once, then the chat's own words for it without the ones
 * that only repeat that word: "Document", "Document · 2 lines" for what a chat listed as
 * "Markdown, 2 lines", "PDF · 3 pages", "Web page · Live on Vercel". The word comes from the file's
 * name, whether or not CodexUI can preview it, and never repeats its extension. Every place that
 * says what an item is says it this way: a Made row, before when; the card under a task's row in
 * Tasks; a file card under a reply; its preview.
 */
export function madeKind(item: KindFields): string {
  const word = item.url ? 'Web page' : kindWordOfName(fileName(item)) ?? (item.preview ? KIND_WORDS[item.preview] : 'File')
  const words = (item.detail ?? '').split(/\s*·\s*|,\s+/u).map((part) => part.trim()).filter((part) => part && !namesKind(part, word))
  return [word, words.join(', ')].filter(Boolean).join(' · ')
}

/** A row's second line in a Made list, as Duet's Make list says it: "Document · 2 h ago", "PDF · 3 pages · yesterday". */
export function madeItemLine(item: MadeItem, nowMs: number): string {
  const when = item.atIso ? formatTimeAgo(item.atIso, nowMs) : ''
  return [madeKind(item), when].filter(Boolean).join(' · ')
}

/**
 * The newest thing each task made that its row in Tasks shows under it, as Duet's small card
 * ("Christmas ideas in Singapore… · Document"): a page, document, picture, PDF or text it made or
 * listed, never a file it only changed nor code. By task id.
 */
export function latestMadeByTask(items: readonly MadeItem[]): Map<string, MadeItem> {
  const latest = new Map<string, MadeItem>()
  for (const item of items) {
    const shown = Boolean(item.url) || (item.preview !== null && SHOWN_KINDS.has(item.preview))
    if (!item.todoId || item.kind !== 'made' || !shown) continue
    const known = latest.get(item.todoId)
    if (!known || (item.atIso ?? '') > (known.atIso ?? '')) latest.set(item.todoId, item)
  }
  return latest
}

/** A link's path names the file: the whole path, the part after `~`, or a relative path's end. */
function samePath(itemPath: string, path: string): boolean {
  const written = path.trim()
  if (written.startsWith('~/')) return itemPath.endsWith(written.slice(1))
  if (written.startsWith('/')) return itemPath === written
  const relative = written.replace(/^\.\//u, '')
  return Boolean(relative) && itemPath.endsWith(`/${relative}`)
}

/**
 * For each turn's answer, the files that turn made which get a card: from the turn's changes card
 * (its added files) and the chat's list (which knows each file's id and preview).
 */
export function madeCardsByMessage(rows: readonly UiMessage[], items: readonly MadeItem[]): Map<string, MadeItem[]> {
  const cards = new Map<string, MadeItem[]>()
  if (items.length === 0) return cards
  const made = items.filter((item) => item.kind === 'made' && item.preview)
  for (const row of rows) {
    if (row.messageType !== 'turnDiff' || !row.turnId || !row.reviewChanges) continue
    const answer = rows.filter((candidate) => candidate.turnId === row.turnId && candidate.role === 'assistant' && candidate.text.trim()).at(-1)
    if (!answer) continue
    const added = row.reviewChanges.files.filter((file) => file.kind === 'add').map((file) => file.path)
    const shown = made.filter((item) => added.some((path) => samePath(item.path, path))
      && (SHOWN_KINDS.has(item.preview!) || answer.text.includes(item.label)))
    if (shown.length > 0) cards.set(answer.id, shown.slice(0, MAX_CARDS))
  }
  return cards
}

/**
 * The changes cards (turnDiff rows) whose every file shows as a Made card under the same reply
 * (`cards`, from madeCardsByMessage): there the card would only repeat them. A card that leaves
 * files unlisted, or has a file with no Made card, such as an edit or a deletion, is not one.
 */
export function changesShownAsMade(rows: readonly UiMessage[], cards: ReadonlyMap<string, readonly MadeItem[]>): Set<string> {
  const ids = new Set<string>()
  for (const row of rows) {
    const changes = row.reviewChanges
    if (row.messageType !== 'turnDiff' || !row.turnId || !changes) continue
    if (changes.filesTruncated || changes.files.length === 0 || changes.files.length !== changes.fileCount) continue
    const answer = rows.filter((candidate) => candidate.turnId === row.turnId && candidate.role === 'assistant' && candidate.text.trim()).at(-1)
    const shown = answer ? cards.get(answer.id) ?? [] : []
    if (changes.files.every((file) => shown.some((item) => samePath(item.path, file.path)))) ids.add(row.id)
  }
  return ids
}

/** The file of the chat's list a link names: by its path, or by its end when the link is relative. */
export function madeItemForPath(items: readonly MadeItem[], path: string): MadeItem | null {
  const plain = path.replace(/^file:\/\//u, '').replace(/[?#].*$/u, '')
  return items.find((item) => samePath(item.path, plain)) ?? null
}
