import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, isAbsolute } from 'node:path'
import { pipeline } from 'node:stream'
import { MAX_MADE_ASK_LENGTH, type MadeAskResult, type MadeItem, type MadeList, type MadePreviewKind } from '../types/made'
import {
  isTextPreview,
  MadePreviewError,
  openMadePreview,
  openRegularFile,
  previewOf,
  type MadePlan,
  type MadeReader,
  type OpenedPreview,
} from './madeFiles'
import type { SendUserMessage } from './userMessage'

/**
 * The routes that serve files from the host to the page: a task's or a channel's Made list and
 * its previews (src/types/made.ts), Ask for a change, and the local images chats' markdown names
 * by path. Whatever the file says, the browser never sniffs its type, and SVG, text and PDFs come
 * sandboxed with no sources, so nothing a chat wrote can run as a page of CodexUI's origin.
 */

/** What Ask for a change needs from the server around it. */
export type MadeAskOptions = {
  /** Sends a chat Jo's own message, as the composer does (userMessage.ts). */
  send: SendUserMessage
  /** Whether a task is done now; false for one that is gone. */
  isDone: (todoId: string) => Promise<boolean>
  /** Opens a done task again. */
  reopen: (todoId: string) => Promise<void>
  /** A chat's name, for the answer; '' when it has none. */
  chatTitle: (threadId: string) => Promise<string>
}

type MadeRouteOptions = {
  reader: MadeReader
  /** What a task's list draws on (madePlanOfTodo); null for an unknown task. */
  todoPlan: (todoId: string) => Promise<MadePlan | null>
  /** What a channel's list draws on (madePlanOfChannel); null for an unknown channel. */
  channelPlan: (channelId: string) => Promise<MadePlan | null>
  ask: MadeAskOptions
}

const LIST_PATH = '/codex-api/made'
const PREVIEW_PATH = '/codex-api/made/preview'
const ASK_PATH = '/codex-api/made/ask'
const MAX_ID_LENGTH = 200
/** Room for the longest change, in UTF-8, and the ids around it. */
const MAX_ASK_BODY_BYTES = 64 * 1024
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
type AskScope = Exclude<Scope, { threadId: string }>
type Ask = { scope: AskScope; itemId: string; text: string }

/** What Ask for a change sends the chat that made an item, as Jo's own message. */
export function madeAskMessage(item: Pick<MadeItem, 'label' | 'path' | 'url'>, text: string): string {
  return `Change “${item.label}” (${item.url ?? item.path}): ${text}`
}

/** The body, at most `limit` bytes, parsed; undefined when it is not JSON, null when it is too big. */
async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer
    size += buffer.length
    if (size > limit) return null
    chunks.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return undefined
  }
}

function readId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  return id.length <= MAX_ID_LENGTH ? id : ''
}

/** An ask's list, item and change, from ids and words only; or what is wrong with it. */
function readAsk(body: unknown): Ask | { error: string } {
  const record = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const todoId = readId(record.todoId)
  const channelId = readId(record.channelId)
  const itemId = readId(record.itemId)
  if (Boolean(todoId) === Boolean(channelId) || !itemId) {
    return { error: "Send the task's todoId or the channel's channelId, the item's itemId, and the change as text." }
  }
  const text = typeof record.text === 'string' ? record.text.trim() : ''
  if (!text) return { error: 'Say what to change.' }
  if (text.length > MAX_MADE_ASK_LENGTH) return { error: `The change is over ${MAX_MADE_ASK_LENGTH.toString()} characters. Shorten it and send it again.` }
  return { scope: todoId ? { todoId } : { channelId }, itemId, text }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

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

/** What a scope's list draws on; null for an unknown task or channel. A chat's own list is its files alone. */
async function planOf(scope: Scope, options: MadeRouteOptions): Promise<MadePlan | null> {
  if ('threadId' in scope) return { chats: [{ threadId: scope.threadId, folders: [] }], declared: [] }
  if ('todoId' in scope) return options.todoPlan(scope.todoId)
  return options.channelPlan(scope.channelId)
}

/**
 * GET /codex-api/made?todo=<id> (or ?channel=<id>, or ?thread=<id> for one chat, whose replies
 * show the files it made) answers `{ data: MadeList }`;
 * GET /codex-api/made/preview?todo=<id>&item=<id> answers the file;
 * POST /codex-api/made/ask (MadeAskRequest) asks for a change to an item, answering
 * `{ data: MadeAskResult }`. Each takes ids only: the list is built again, the item found in it,
 * and its file checked (openMadePreview) or its chat sent the change. Resolves false for any other
 * request.
 */
export function createMadeRoutes(options: MadeRouteOptions) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === ASK_PATH) {
      await askForChange(req, res, options)
      return true
    }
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
    const plan = await planOf(scope, options)
    if (!plan) {
      sendJson(res, 404, { error: 'todoId' in scope ? 'There is no such task.' : 'There is no such channel.' })
      return true
    }
    const entries = await options.reader.entries(plan)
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

/**
 * Ask for a change: Jo's words go to the chat that made the item, as his own message, which starts
 * its reply (or steers one that is running), headed with the item's name and where it is. A task
 * that was done opens again, since its work is not over. The server changes no file itself.
 */
async function askForChange(req: IncomingMessage, res: ServerResponse, options: MadeRouteOptions): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Use POST.' })
    return
  }
  const body = await readJsonBody(req, MAX_ASK_BODY_BYTES)
  if (body === null) {
    sendJson(res, 413, { error: `The change is over ${MAX_MADE_ASK_LENGTH.toString()} characters. Shorten it and send it again.` })
    return
  }
  const ask = readAsk(body)
  if ('error' in ask) {
    sendJson(res, 400, { error: ask.error })
    return
  }
  const plan = await planOf(ask.scope, options)
  if (!plan) {
    sendJson(res, 404, { error: 'todoId' in ask.scope ? 'There is no such task.' : 'There is no such channel.' })
    return
  }
  const item = (await options.reader.entries(plan)).find((entry) => entry.item.id === ask.itemId)?.item
  if (!item) {
    sendJson(res, 404, { error: 'That file is not in the list.' })
    return
  }
  if (!item.threadId) {
    sendJson(res, 409, { error: 'No chat has worked on this task yet, so there is no one to ask. Start the task first.' })
    return
  }
  const wasDone = item.todoId ? await options.ask.isDone(item.todoId) : false
  try {
    await options.ask.send(item.threadId, madeAskMessage(item, ask.text))
  } catch (error) {
    sendJson(res, 502, { error: `Couldn’t send your change to its chat: ${errorText(error)}` })
    return
  }
  if (wasDone && item.todoId) {
    await options.ask.reopen(item.todoId).catch((error: unknown) => console.warn('[made] Could not reopen the task:', errorText(error)))
  }
  const result: MadeAskResult = {
    threadId: item.threadId,
    chatTitle: await options.ask.chatTitle(item.threadId).catch(() => ''),
    todoId: item.todoId,
    reopened: wasDone,
  }
  sendJson(res, 200, { data: result })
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
