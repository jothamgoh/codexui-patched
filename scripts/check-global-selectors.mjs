// A component's style reaches past it only through :global(), and only when :global() holds the
// whole selector. Vue keeps just what is inside it and drops the rest, so
// `:global(html[data-theme='dark']) .card` compiles to a bare `html[data-theme='dark']` rule: it
// styles the page, never the card. Write `html[data-theme='dark'] .card` instead; Vue scopes its
// last part to the component.
// Usage: node scripts/check-global-selectors.mjs [repo-dir]   (exit 1 when a selector would lose parts)
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const GLOBAL_CALL = /(?:::v-global|:global)\(/g

/** CSS with its comments blanked out; offsets and lines stay where they were. */
function withoutComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
}

/** The index just past the parenthesis that closes the one opened before `from`. */
function closingParen(text, from) {
  let depth = 1
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')' && --depth === 0) return index + 1
  }
  return text.length
}

/** Each selector in a rule's prelude, split at its top-level commas: { text, start }. */
function selectorsOf(prelude, offset) {
  const selectors = []
  let depth = 0
  let start = 0
  for (let index = 0; index <= prelude.length; index += 1) {
    const char = prelude[index]
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if ((char === ',' && depth === 0) || index === prelude.length) {
      selectors.push({ text: prelude.slice(start, index), start: offset + start })
      start = index + 1
    }
  }
  return selectors
}

/** The rule preludes in a block of CSS (at-rules left out): { text, start }. */
function preludesOf(css) {
  const preludes = []
  let start = 0
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index]
    if (char === '{') {
      const text = css.slice(start, index)
      if (!text.trim().startsWith('@')) preludes.push({ text, start })
    }
    if (char === '{' || char === '}' || char === ';') start = index + 1
  }
  return preludes
}

/** Selectors where :global() is only part of the selector: { selector, kept, fixed, offset }. */
export function partialGlobalSelectors(css) {
  const found = []
  const text = withoutComments(css)
  for (const prelude of preludesOf(text)) {
    for (const selector of selectorsOf(prelude.text, prelude.start)) {
      const trimmed = selector.text.trim()
      const calls = [...trimmed.matchAll(GLOBAL_CALL)].map((match) => ({ start: match.index, open: match.index + match[0].length }))
      if (calls.length === 0) continue
      const whole = calls.length === 1 && calls[0].start === 0 && closingParen(trimmed, calls[0].open) === trimmed.length
      if (whole) continue
      const first = calls[0]
      const fixed = trimmed.replace(/(?:::v-global|:global)\(([^()]*)\)/g, '$1').replace(/\s+/g, ' ')
      found.push({
        selector: trimmed.replace(/\s+/g, ' '),
        kept: trimmed.slice(first.open, closingParen(trimmed, first.open) - 1).trim(),
        fixed,
        offset: selector.start + selector.text.indexOf(trimmed) + first.start,
      })
    }
  }
  return found
}

function vueFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : vueFiles(path)
    return entry.name.endsWith('.vue') ? [path] : []
  })
}

/** One line per selector that would lose parts; [] when all is well. */
export function globalSelectorProblems(root) {
  const problems = []
  for (const path of vueFiles(join(root, 'src')).sort()) {
    const file = relative(root, path).split('\\').join('/')
    const source = readFileSync(path, 'utf8')
    for (const block of source.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/g)) {
      const blockStart = block.index + block[1].length
      for (const found of partialGlobalSelectors(block[2])) {
        const line = source.slice(0, blockStart + found.offset).split('\n').length
        problems.push(`${file}:${String(line)}: "${found.selector}" compiles to just "${found.kept}", so it styles that, not this component: write ${found.fixed} (Vue scopes its last part to the component) or use a theme token from src/style.css; :global() must hold the whole selector.`)
      }
    }
  }
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))
  const problems = globalSelectorProblems(root)
  for (const problem of problems) console.log(problem)
  process.exit(problems.length > 0 ? 1 : 0)
}
