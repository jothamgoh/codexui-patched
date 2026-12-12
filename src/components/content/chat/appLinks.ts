import type MarkdownIt from 'markdown-it'
import { classifyTodoLink, parseAppHref, type AppLink } from '../../../utils/taskLinks'
import type { TodoLinkState } from '../../../utils/inboxTasks'

/**
 * A link to a file on the host, as a reply writes it: an absolute path, `~/…`, or a path relative
 * to the chat's folder. Null for web pages, mail, in-app links and anchors.
 */
export function fileHref(href: string): string | null {
  const value = href.trim()
  let path = classifyTodoLink(value)?.kind === 'file' ? value : ''
  if (!path && value && !/^[a-z][a-z\d+.-]*:/iu.test(value) && !/^(?:#|\?|\/\/|\/#)/u.test(value)) path = value
  if (!path) return null
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

/**
 * In-app links in rendered replies: `#/?todo=<id>` becomes a task link, as in Duet's chat (a
 * small glyph for the task's state, then its title, underlined in the link colour), and
 * `#/thread/<id>` a chat link. Both open in place instead of a new tab. A file on the host gets
 * Duet's doc link, a page glyph before its name, and opens a preview (fileLinkFromClick); every
 * other link renders as before. The glyph's state is added after rendering, since the cached
 * HTML outlives it; appLinks.css styles them all, loaded with the renderer.
 */
export function installAppLinks(md: MarkdownIt): void {
  const next = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!
    const href = token.attrGet('href') ?? ''
    const link = parseAppHref(href)
    const file = link ? null : fileHref(href)
    if (file) {
      token.attrSet('class', 'md-file-link')
      token.attrSet('data-file-path', file)
      // Where nothing opens its preview (an inbox card), the link still opens in a new tab as before.
      return `${next(tokens, idx, options, env, self)}<span class="md-file-glyph" aria-hidden="true"></span>`
    }
    if (!link) return next(tokens, idx, options, env, self)
    if (link.kind === 'thread') {
      token.attrSet('class', 'md-chat-link')
      token.attrSet('data-thread-link', link.threadId)
      return self.renderToken(tokens, idx, options)
    }
    token.attrSet('class', 'md-task-link')
    token.attrSet('data-todo-link', link.todoId)
    return `${self.renderToken(tokens, idx, options)}<span class="md-task-glyph" aria-hidden="true"></span>`
  }
}

const TODO_LINK_ATTRIBUTE = /data-todo-link="([^"]+)"/gu

/** Each task link with its to-do's state, for the glyph: open, started, done. HTML without one is returned as it is. */
export function withTaskLinkStates(html: string, stateOf: (todoId: string) => TodoLinkState): string {
  if (!html.includes('data-todo-link="')) return html
  return html.replace(TODO_LINK_ATTRIBUTE, (attribute, todoId: string) => `${attribute} data-todo-state="${stateOf(todoId)}"`)
}

/**
 * The in-app link a click landed on, when it should open in place: a plain click, not one that
 * asks for a new tab or window. Null for any other click, which keeps its usual effect.
 */
export function appLinkFromClick(event: MouseEvent): AppLink | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null
  const target = event.target instanceof Element ? event.target : null
  const anchor = target?.closest<HTMLAnchorElement>('a[data-todo-link], a[data-thread-link]')
  if (!anchor) return null
  // Text being selected across the link is for quoting, not for following it.
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.containsNode(anchor, true)) return null
  const todoId = anchor.dataset.todoLink
  if (todoId) return { kind: 'todo', todoId }
  const threadId = anchor.dataset.threadLink
  return threadId ? { kind: 'thread', threadId } : null
}

/** The file a plain click on a file link names, to preview in place; null for any other click. */
export function fileLinkFromClick(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null
  const target = event.target instanceof Element ? event.target : null
  const anchor = target?.closest<HTMLAnchorElement>('a[data-file-path]')
  if (!anchor) return null
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.containsNode(anchor, true)) return null
  return anchor.dataset.filePath || null
}
