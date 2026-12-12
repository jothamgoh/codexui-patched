import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, isAbsolute } from 'node:path'
import { pipeline } from 'node:stream'
import type { MadeList, MadePreviewKind } from '../types/made'
import {
  isTextPreview,
  MadePreviewError,
  openMadePreview,
  openRegularFile,
  previewOf,
  type MadeReader,
  type MadeSource,
  type OpenedPreview,
} from './madeFiles'

/**
 * The routes that serve files from the host to the page: a task's Made list and its previews
 * (src/types/made.ts), and the local images chats' markdown names by path. Whatever the file
 * says, the browser never sniffs its type, and SVG, text and PDFs come sandboxed with no sources,
 * so nothing a chat wrote can run as a page of CodexUI's origin.
 */

type MadeRouteOptions = {
  reader: MadeReader
  /** The chats a task's list draws on; null for an unknown task. */
  todoSources: (todoId: string) => Promise<MadeSource[] | null>
  /** The chats a channel's list draws on; null for an unknown channel. Without it, a channel lists nothing. */
  channelSources?: (channelId: string) => Promise<MadeSource[] | null>
}

const LIST_PATH = '/codex-api/made'
const PREVIEW_PATH = '/codex-api/made/preview'
const MAX_ID_LENGTH = 200
const SANDBOX = "default-src 'none'; sandbox"

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** For a download's Content-Disposition: the name in ASCII, and in full as RFC 5987 allows. */
function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/gu, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/** The headers a host file goes out with: its type, never sniffed; all but raster images sandboxed; PDFs downloaded. */
function fileHeaders(file: { kind: MadePreviewKind; contentType: string; name: string }): Record<string, string> {
  return {
    'Content-Type': file.contentType,
    'X-Content-Type-Options': 'nosniff',
    ...(file.kind === 'image' ? {} : { 'Content-Security-Policy': SANDBOX }),
    ...(file.kind === 'pdf' ? { 'Content-Disposition': attachment(file.name) } : {}),
  }
}

/** Streams an opened file, at most the size it was checked at, and closes it however the response ends. */
function streamFile(res: ServerResponse, file: OpenedPreview, headers: Record<string, string>, head: boolean): void {
  res.writeHead(200, { ...headers, 'Content-Length': String(file.size) })
  if (head || file.size === 0) {
    res.end()
    void file.handle.close()
    return
  }
  // A failed read or a client that goes away destroys both ends, which closes the file.
  pipeline(file.handle.createReadStream({ start: 0, end: file.size - 1 }), res, () => undefined)
}

/** Text goes out whole, and only if it is text: a NUL byte means a binary file with a text name. */
async function sendText(res: ServerResponse, file: OpenedPreview, headers: Record<string, string>, head: boolean): Promise<void> {
  try {
    const buffer = Buffer.alloc(file.size)
    const { bytesRead } = await file.handle.read(buffer, 0, file.size, 0)
    const text = buffer.subarray(0, bytesRead)
    if (text.includes(0)) throw new MadePreviewError('This file is not text.', 415)
    res.writeHead(200, { ...headers, 'Content-Length': String(text.length) })
    res.end(head ? undefined : text)
  } finally {
    await file.handle.close()
  }
}

type Scope = { todoId: string } | { channelId: string } | { threadId: string }

function readScope(url: URL): Scope | { error: string } {
  const ids = {
    todoId: url.searchParams.get('todo')?.trim() ?? '',
    channelId: url.searchParams.get('channel')?.trim() ?? '',
    threadId: url.searchParams.get('thread')?.trim() ?? '',
  }
  const given = Object.entries(ids).filter(([, id]) => id)
  if (given.length !== 1 || given[0]![1].length > MAX_ID_LENGTH) {
    return { error: 'Send one of todo, channel or thread: the id of a task, a channel or a chat.' }
  }
  const [key, id] = given[0]!
  return { [key]: id } as Scope
}

/** The chats a scope's list draws on; null for an unknown task or channel. A chat's own list is its files alone. */
async function sourcesOf(scope: Scope, options: MadeRouteOptions): Promise<MadeSource[] | null> {
  if ('threadId' in scope) return [{ threadId: scope.threadId, folders: [] }]
  if ('todoId' in scope) return options.todoSources(scope.todoId)
  return options.channelSources ? options.channelSources(scope.channelId) : []
}

/**
 * GET /codex-api/made?todo=<id> (or ?channel=<id>, or ?thread=<id> for one chat, whose replies
 * show the files it made) answers `{ data: MadeList }`;
 * GET /codex-api/made/preview?todo=<id>&item=<id> answers the file. The preview takes ids only:
 * the list is built again, the item found in it, and its file checked (openMadePreview).
 * Resolves false for any other request.
 */
export function createMadeRoutes(options: MadeRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== LIST_PATH && url.pathname !== PREVIEW_PATH) return false
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Use GET.' })
      return true
    }
    const scope = readScope(url)
    if ('error' in scope) {
      sendJson(res, 400, { error: scope.error })
      return true
    }
    const sources = await sourcesOf(scope, options)
    if (!sources) {
      sendJson(res, 404, { error: 'todoId' in scope ? 'There is no such task.' : 'There is no such channel.' })
      return true
    }
    const entries = await options.reader.entries(sources)
    if (url.pathname === LIST_PATH) {
      const list: MadeList = { items: entries.map((entry) => entry.item) }
      sendJson(res, 200, { data: list })
      return true
    }
    const itemId = url.searchParams.get('item') ?? ''
    const entry = entries.find((candidate) => candidate.item.id === itemId)
    if (!entry) {
      sendJson(res, 404, { error: 'That file is not in the list.' })
      return true
    }
    try {
      const file = await openMadePreview(entry)
      const headers = { ...fileHeaders(file), 'Cache-Control': 'no-store' }
      const head = req.method === 'HEAD'
      if (isTextPreview(file.kind)) await sendText(res, file, headers, head)
      else streamFile(res, file, headers, head)
    } catch (error) {
      if (!(error instanceof MadePreviewError)) throw error
      sendJson(res, error.status, { error: error.message })
    }
    return true
  }
}

function normalizeLocalImagePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed.startsWith('file://')) return trimmed
  try {
    return decodeURIComponent(trimmed.replace(/^file:\/\//u, ''))
  } catch {
    return trimmed.replace(/^file:\/\//u, '')
  }
}

/**
 * GET /codex-local-image?path=<absolute path>: an image a chat's markdown names by its path on the
 * host, as the desktop app shows it. Image types only, with the headers above, so an SVG opened
 * by itself cannot run its scripts as this origin. Middleware for Express and Vite alike.
 */
export function createLocalImageRoute() {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
      next()
      return
    }
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname !== '/codex-local-image') {
      next()
      return
    }
    const localPath = normalizeLocalImagePath(url.searchParams.get('path') ?? '')
    if (!localPath || !isAbsolute(localPath)) {
      sendJson(res, 400, { error: 'Expected absolute local file path.' })
      return
    }
    const preview = previewOf(localPath)
    if (preview?.kind !== 'image' && preview?.kind !== 'svg') {
      sendJson(res, 415, { error: 'Unsupported image type.' })
      return
    }
    void (async () => {
      const opened = await openRegularFile(localPath, true)
      if (!opened) {
        sendJson(res, 404, { error: 'Image file not found.' })
        return
      }
      const file = { ...opened, ...preview, name: basename(localPath) }
      streamFile(res, file, { ...fileHeaders(file), 'Cache-Control': 'private, max-age=300' }, req.method === 'HEAD')
    })().catch((error: unknown) => {
      console.warn('[local-image] Could not serve an image:', error instanceof Error ? error.message : error)
      if (!res.headersSent) sendJson(res, 500, { error: 'Could not read the image.' })
      else res.destroy()
    })
  }
}
