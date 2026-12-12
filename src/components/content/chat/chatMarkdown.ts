import markdownit from 'markdown-it'
import { installAppLinks } from './appLinks'
import './appLinks.css'
import { installCodeBlockHeaders, installTableCards } from './markdownBlocks'
import { installLinkChips } from './linkChips'
import './linkChips.css'

/**
 * The chat's markdown renderer, shared by replies, work-log narration and inbox cards: raw HTML
 * is escaped, links open in a new tab (in-app task and chat links open in place, see
 * appLinks.ts), local image paths load through the bridge, code blocks and tables get Duet's
 * headers and cards, and a bare web address becomes a chip that says its site (linkChips.ts).
 * Rendered text is cached, since a long chat renders the same replies again and again.
 */

const md = markdownit({
  html: false,
  linkify: true,
  typographer: true,
  breaks: true,
})
// Only addresses with a scheme become links: a file name such as README.md or deploy.sh, or a
// site named in a sentence ("rated 9.9 on Trip.com"), stays text instead of linking to a host.
md.linkify.set({ fuzzyLink: false })

/** A picture's address as the page can load it: absolute paths and file:// go through /codex-local-image. */
export function toRenderableImageUrl(value: string): string {
  const normalized = value.trim()
  if (!normalized) return ''
  if (
    normalized.startsWith('data:') ||
    normalized.startsWith('blob:') ||
    normalized.startsWith('http://') ||
    normalized.startsWith('https://') ||
    normalized.startsWith('/codex-local-image?')
  ) {
    return normalized
  }

  if (normalized.startsWith('file://')) {
    return `/codex-local-image?path=${encodeURIComponent(normalized)}`
  }

  const looksLikeUnixAbsolute = normalized.startsWith('/')
  const looksLikeWindowsAbsolute = /^[A-Za-z]:[\\/]/u.test(normalized)
  if (looksLikeUnixAbsolute || looksLikeWindowsAbsolute) {
    return `/codex-local-image?path=${encodeURIComponent(normalized)}`
  }

  return normalized
}

const defaultImageRenderer = md.renderer.rules.image ?? ((tokens, idx, options, _env, self) =>
  self.renderToken(tokens, idx, options))
const defaultLinkOpenRenderer = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) =>
  self.renderToken(tokens, idx, options))

md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const srcIndex = token.attrIndex('src')
  if (srcIndex >= 0) {
    token.attrs![srcIndex]![1] = toRenderableImageUrl(token.attrs![srcIndex]![1] ?? '')
  }
  token.attrSet('loading', 'lazy')
  return defaultImageRenderer(tokens, idx, options, env, self)
}

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  token.attrSet('target', '_blank')
  token.attrSet('rel', 'noreferrer noopener')
  return defaultLinkOpenRenderer(tokens, idx, options, env, self)
}

installCodeBlockHeaders(md)
installTableCards(md)
installAppLinks(md)
installLinkChips(md)

const markdownCache = new Map<string, string>()
let markdownCacheSize = 0

function normalizeMarkdownText(text: string): string {
  return text.replace(/\\(`+)([^`\n]*?)\\\1/gu, '$1$2$1')
}

export function renderChatMarkdown(text: string): string {
  if (!text) return ''
  const cached = markdownCache.get(text)
  if (cached !== undefined) return cached
  const rendered = md.render(normalizeMarkdownText(text))
  const size = text.length + rendered.length
  if (size <= 500_000) {
    while (markdownCache.size >= 100 || markdownCacheSize + size > 2_000_000) {
      const oldest = markdownCache.keys().next().value
      if (oldest === undefined) break
      markdownCacheSize -= oldest.length + markdownCache.get(oldest)!.length
      markdownCache.delete(oldest)
    }
    markdownCache.set(text, rendered)
    markdownCacheSize += size
  }
  return rendered
}

/** Frees the cache, as a chat switch does. */
export function clearChatMarkdownCache(): void {
  markdownCache.clear()
  markdownCacheSize = 0
}
