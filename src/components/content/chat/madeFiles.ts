import type { UiMessage } from '../../../types/codex'
import type { MadeItem, MadePreviewKind } from '../../../types/made'
import { formatTimeAgo } from '../../../utils/relativeTime'

/**
 * The files a chat made, as Duet shows them in its chat: a card under the reply of the turn that
 * made each one ("finance-sync-runner · Code · SH"), and links to them that open a preview. Cards
 * go to what a reply hands Jo (pages, documents, pictures, PDFs, text), not every source file a
 * coding turn writes: code gets a card only when the reply names it.
 */

const SHOWN_KINDS = new Set<MadePreviewKind>(['markdown', 'html', 'image', 'svg', 'pdf', 'text'])
const MAX_CARDS = 4

const KIND_NAMES: Record<MadePreviewKind, string> = {
  markdown: 'Document',
  html: 'Page',
  code: 'Code',
  text: 'Text',
  image: 'Picture',
  svg: 'Picture',
  pdf: 'PDF',
}

/** A page's site, as people say it: "cars.example.com". */
export function madeSite(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, '') || url
  } catch {
    return url
  }
}

/**
 * "Page · HTML", "Code · SH", "PDF": what a file is, as Duet's file card says it, from its own
 * name, since a chat may name what it listed in words; a page online, its site.
 */
export function madeFileType(item: Pick<MadeItem, 'label' | 'preview'> & Partial<Pick<MadeItem, 'path' | 'url'>>): string {
  if (item.url) return madeSite(item.url)
  const fileName = item.path?.split('/').at(-1) || item.label
  const extension = fileName.includes('.') ? fileName.split('.').at(-1)!.toUpperCase() : ''
  const name = item.preview ? KIND_NAMES[item.preview] : 'File'
  return extension && extension !== name ? `${name} · ${extension}` : name
}

/**
 * A row's second line in a Made list, as Duet's Make list says it: "Document · MD · 2 h ago", or
 * the chat's own words for what it listed ("PDF, 3 pages · yesterday").
 */
export function madeItemLine(item: MadeItem, nowMs: number): string {
  const when = item.atIso ? formatTimeAgo(item.atIso, nowMs) : ''
  return [item.detail || madeFileType(item), when].filter(Boolean).join(' · ')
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

/** What a made item is, in a word, on the card under a task's row: the chat's own words, else "Document", "Page", "Picture", "PDF". */
export function madeKind(item: Pick<MadeItem, 'detail' | 'url' | 'preview'>): string {
  if (item.detail) return item.detail
  if (item.url) return 'Page'
  return item.preview ? KIND_NAMES[item.preview] : 'File'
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
