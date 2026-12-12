import type MarkdownIt from 'markdown-it'
import { copyText } from './clipboard'
import './markdownBlocks.css'

/**
 * Blocks in rendered markdown, as in Claude Duet: code blocks get a header with
 * the language, Copy and Expand, and tables become bordered cards that scroll
 * sideways only when their columns cannot fit. Replies and work-log narration
 * share the renderer, so the styles in markdownBlocks.css are global.
 */

const LANGUAGE_NAMES: Record<string, string> = {
  '': 'Plain text', text: 'Plain text', txt: 'Plain text', plaintext: 'Plain text',
  sh: 'Shell', bash: 'Bash', zsh: 'Zsh', shell: 'Shell', console: 'Shell',
  js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX',
  py: 'Python', python: 'Python', rb: 'Ruby', rs: 'Rust', go: 'Go', swift: 'Swift', kt: 'Kotlin', java: 'Java',
  json: 'JSON', yaml: 'YAML', yml: 'YAML', toml: 'TOML', xml: 'XML', html: 'HTML', css: 'CSS', scss: 'SCSS',
  vue: 'Vue', md: 'Markdown', markdown: 'Markdown', sql: 'SQL', diff: 'Diff', dockerfile: 'Dockerfile',
}

const ICON = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
const COPY_ICON = ICON('<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>')
const COPIED_ICON = ICON('<path d="M20 6 9 17l-5-5"/>')
const EXPAND_ICON = ICON('<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>')

export function codeLanguageName(info: string): string {
  const language = info.trim().split(/\s+/u)[0]?.toLowerCase() ?? ''
  return LANGUAGE_NAMES[language] ?? `${language.charAt(0).toUpperCase()}${language.slice(1)}`
}

export function installCodeBlockHeaders(md: MarkdownIt): void {
  const withHeader = (info: string, pre: string) => `<div class="md-code-block"><div class="md-code-header">`
    + `<span class="md-code-lang">${md.utils.escapeHtml(codeLanguageName(info))}</span><span class="md-code-actions">`
    + `<button type="button" class="md-code-action" data-code-action="copy" aria-label="Copy code">${COPY_ICON}</button>`
    + `<button type="button" class="md-code-action" data-code-action="expand" aria-label="Expand code">${EXPAND_ICON}</button>`
    + `</span></div>${pre}</div>`
  const fence = md.renderer.rules.fence!
  const codeBlock = md.renderer.rules.code_block!
  md.renderer.rules.fence = (tokens, idx, options, env, self) => withHeader(tokens[idx]!.info, fence(tokens, idx, options, env, self))
  md.renderer.rules.code_block = (tokens, idx, options, env, self) => withHeader('', codeBlock(tokens, idx, options, env, self))
}

/**
 * Wraps each table in a card that scrolls sideways when the table is too wide for the column. A
 * comparison, whose top-left cell is empty ("| | Honda Fit | Toyota Yaris |"), marks its first
 * column as the row labels.
 */
export function installTableCards(md: MarkdownIt): void {
  md.renderer.rules.table_open = (tokens, idx, options, _env, self) => {
    const firstHeader = tokens.slice(idx).findIndex((token) => token.type === 'th_open')
    const labelled = firstHeader >= 0 && tokens[idx + firstHeader + 1]?.type === 'inline' && !tokens[idx + firstHeader + 1]!.content.trim()
    return `<div class="md-table${labelled ? ' md-table--labelled' : ''}">${self.renderToken(tokens, idx, options)}`
  }
  md.renderer.rules.table_close = (tokens, idx, options, _env, self) => `${self.renderToken(tokens, idx, options)}</div>`
}

export type CodeBlockContent = { language: string; code: string }

/**
 * Handles a click on a code block header button: Copy copies and briefly shows
 * a tick; Expand returns the block for a full-screen view. Other clicks return null.
 */
export function handleCodeBlockClick(event: MouseEvent): CodeBlockContent | null {
  const target = event.target
  const button = target instanceof Element ? target.closest<HTMLElement>('[data-code-action]') : null
  const block = button?.closest('.md-code-block')
  if (!button || !block) return null
  const code = block.querySelector('pre')?.textContent ?? ''
  if (button.dataset.codeAction === 'expand') return { language: block.querySelector('.md-code-lang')?.textContent ?? '', code }
  void copyText(code).then(() => {
    button.innerHTML = COPIED_ICON
    button.setAttribute('aria-label', 'Copied')
    window.setTimeout(() => {
      button.innerHTML = COPY_ICON
      button.setAttribute('aria-label', 'Copy code')
    }, 1500)
  })
  return null
}
