import { todoPageHref, type TodoLink } from '../api/chatTasks'

/**
 * The in-app links a reply can carry: `#/?todo=<id>` opens a to-do's task page and
 * `#/thread/<id>` opens a chat, in place, without leaving CodexUI. Also how a task's updates
 * and resources name what they point to: a web page, a file on the host, or a chat.
 */

export type AppLink = { kind: 'todo'; todoId: string } | { kind: 'thread'; threadId: string }

/** Codex chat ids are UUIDs; Claude chats add a `claude-` prefix. A bare word is not a chat. */
const BARE_CHAT_ID = /^(?:claude-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
/** An id inside an explicit `#/thread/<id>` link, which needs no guessing. */
const LINKED_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u
const TODO_HREF = /^\/?#\/\?(?:[^#]*&)?todo=([^&#]+)/u
const THREAD_HREF = /^\/?#\/thread\/([^/?#]+)\/?(?:\?[^#]*)?$/u

function decoded(value: string): string {
  try {
    return decodeURIComponent(value).trim()
  } catch {
    return ''
  }
}

/** The in-app link an href names, or null for any other link (web pages, files, mail). */
export function parseAppHref(href: string): AppLink | null {
  const value = href.trim()
  const todoId = decoded(TODO_HREF.exec(value)?.[1] ?? '')
  if (todoId && LINKED_ID.test(todoId)) return { kind: 'todo', todoId }
  const threadId = decoded(THREAD_HREF.exec(value)?.[1] ?? '')
  if (threadId && LINKED_ID.test(threadId)) return { kind: 'thread', threadId }
  return null
}

/** `[Book the Nagano rental car](#/?todo=…)`: the form a chat puts in its reply. */
export function todoMarkdownLink(text: string, todoId: string): string {
  const label = text.replace(/\s+/gu, ' ').trim().replace(/([\\[\]])/gu, '\\$1')
  return `[${label}](${todoPageHref(todoId)})`
}

export function chatPageHref(threadId: string): string {
  return `#/thread/${encodeURIComponent(threadId)}`
}

/**
 * What a link a chat gave points to: an http(s) URL, an absolute file path (or `~/…`, or a
 * file:// URL), or a chat as its id or `#/thread/<id>`. Null for anything else.
 */
export function classifyTodoLink(value: string): TodoLink | null {
  const text = value.trim()
  if (!text) return null
  if (/^https?:\/\//iu.test(text)) {
    try {
      const url = new URL(text)
      return url.protocol === 'http:' || url.protocol === 'https:' ? { kind: 'url', target: url.href } : null
    } catch {
      return null
    }
  }
  if (/^file:\/\//iu.test(text)) {
    try {
      const path = decodeURIComponent(new URL(text).pathname)
      return path.startsWith('/') ? { kind: 'file', target: path } : null
    } catch {
      return null
    }
  }
  if (text.startsWith('/') && !text.startsWith('/#') && !text.startsWith('//')) return { kind: 'file', target: text }
  if (text.startsWith('~/')) return { kind: 'file', target: text }
  const app = parseAppHref(text)
  if (app?.kind === 'thread') return { kind: 'chat', target: app.threadId }
  if (BARE_CHAT_ID.test(text)) return { kind: 'chat', target: text }
  return null
}

/** The name a link goes by when it has no label: the site, or the file's name. A chat's title is the caller's to find. */
export function linkFallbackLabel(link: TodoLink): string {
  if (link.kind === 'url') {
    try {
      return new URL(link.target).hostname.replace(/^www\./u, '')
    } catch {
      return link.target
    }
  }
  if (link.kind === 'file') return link.target.replace(/\/+$/u, '').split('/').at(-1) || link.target
  return 'Chat'
}
