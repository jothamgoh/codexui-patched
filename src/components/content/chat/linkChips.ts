import type MarkdownIt from 'markdown-it'

type Token = ReturnType<MarkdownIt['parse']>[number]

/**
 * Web links a reply spells out as a bare address become chips that say the site, as Duet shows a
 * link: "booking.com · nagano.html" instead of the whole address. The address stays the link's
 * target and its tooltip. Links with words of their own keep them. linkChips.css styles the chip.
 */

export type LinkSite = {
  /** The host without "www.", with its port when it has one: "trip.com", "127.0.0.1:5202". */
  site: string
  /** The end of the path, when there is one: "nagano.html", "pull/482". */
  page: string
}

const MAX_PAGE_CHARS = 32

function lastSegments(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment)
    } catch {
      return segment
    }
  })
  const last = segments.at(-1) ?? ''
  // A bare number says little alone: "pull/482", "issues/12".
  const page = /^\d+$/u.test(last) && segments.length > 1 ? `${segments.at(-2)}/${last}` : last
  return page.length > MAX_PAGE_CHARS ? `${page.slice(0, MAX_PAGE_CHARS - 1)}…` : page
}

/** The site and page an http(s) address names, or null for any other link. */
export function linkSite(href: string): LinkSite | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.replace(/^www\./iu, '')
  if (!host) return null
  return { site: url.port ? `${host}:${url.port}` : host, page: lastSegments(url.pathname) }
}

/** An address written out as the link's text, with or without its scheme or a closing slash. */
function spellsOutAddress(text: string, href: string): boolean {
  const bare = (value: string) => value.trim().replace(/^https?:\/\//iu, '').replace(/^www\./iu, '').replace(/\/+$/u, '').toLowerCase()
  return bare(text) !== '' && bare(text) === bare(href)
}

function linkText(children: Token[], from: number, to: number): string {
  let text = ''
  for (let index = from; index < to; index += 1) {
    const child = children[index]!
    if (child.type !== 'text' && child.type !== 'code_inline') return ''
    text += child.content
  }
  return text
}

export function installLinkChips(md: MarkdownIt): void {
  md.core.ruler.push('link_chips', (state) => {
    for (const block of state.tokens) {
      const children = block.type === 'inline' ? block.children : null
      if (!children) continue
      for (let open = 0; open < children.length; open += 1) {
        if (children[open]!.type !== 'link_open') continue
        const close = children.findIndex((token, index) => index > open && token.type === 'link_close')
        if (close < 0) break
        const href = children[open]!.attrGet('href') ?? ''
        const site = linkSite(href)
        if (!site || !spellsOutAddress(linkText(children, open + 1, close), href)) continue
        children[open]!.attrJoin('class', 'md-link-chip')
        children[open]!.attrSet('title', href)
        const label = new state.Token('link_chip_label', '', 0)
        label.meta = site
        children.splice(open + 1, close - open - 1, label)
      }
    }
  })
  md.renderer.rules.link_chip_label = (tokens, idx) => {
    const { site, page } = tokens[idx]!.meta as LinkSite
    return `<span class="md-link-chip-mark" aria-hidden="true"></span><span class="md-link-chip-site">${md.utils.escapeHtml(site)}</span>`
      + (page ? `<span class="md-link-chip-page">${md.utils.escapeHtml(page)}</span>` : '')
  }
}
