import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { compileStyle } from 'vue/compiler-sfc'
import { globalSelectorProblems, partialGlobalSelectors } from '../scripts/check-global-selectors.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

/** The rule as Vue's scoped styles compile it, on one line. */
const scoped = (source) => compileStyle({ source, filename: 'Card.vue', id: 'data-v-card', scoped: true }).code.replace(/\s+/g, ' ').trim()

test('no component style uses :global() for only part of a selector', () => {
  assert.deepEqual(globalSelectorProblems(root), [])
})

test('Vue drops what sits outside :global(), and scopes the selector written without it', () => {
  assert.equal(scoped(":global(html[data-theme='dark']) .work-log { --work-tint-bg: #242424; }"), "html[data-theme='dark'] { --work-tint-bg: #242424; }")
  assert.equal(scoped("@media (min-width: 768px) { :global(html[data-theme='dark']) .inbox-screen { color: red; } }"), "@media (min-width: 768px) { html[data-theme='dark'] { color: red; } }")
  assert.equal(scoped("html[data-theme='dark'] .work-log { --work-tint-bg: #242424; }"), "html[data-theme='dark'] .work-log[data-v-card] { --work-tint-bg: #242424; }")
})

/** A repo with one component, src/components/Card.vue, whose scoped style is `css`. */
function repoWith(t, css) {
  const repo = mkdtempSync(join(tmpdir(), 'codexui-global-selectors-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  mkdirSync(join(repo, 'src/components'), { recursive: true })
  writeFileSync(join(repo, 'src/components/Card.vue'), `<template>\n  <div class="work-log" />\n</template>\n\n<style scoped>\n${css}\n</style>\n`)
  return repo
}

// The work log's dark tint as it was: it set the tint on <html>, where the log's own value hid it.
const WORK_LOG_TINT = `.work-log {
  --work-tint-bg: var(--surface-muted);
}

:global(html[data-theme='dark']) .work-log {
  --work-tint-bg: var(--bubble-assistant-bg);
}`

test('a dark-mode rule written as :global(html[data-theme=dark]) .x fails, naming the fix', (t) => {
  const problems = globalSelectorProblems(repoWith(t, WORK_LOG_TINT))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /^src\/components\/Card\.vue:10: ":global\(html\[data-theme='dark'\]\) \.work-log" compiles to just "html\[data-theme='dark'\]"/u)
  assert.match(problems[0], /write html\[data-theme='dark'\] \.work-log \(Vue scopes its last part to the component\) or use a theme token from src\/style\.css/u)
})

test('a whole :global() selector, a scoped theme rule and comments pass; any other partial :global() fails', () => {
  assert.deepEqual(partialGlobalSelectors(`
/* Not :global(html) .x here: comments are skipped. */
:global(.workspace-summary-popover) { z-index: 50; }
:global(.a),
:global(.b .c) { color: red; }
html[data-theme='dark'] .work-log { --work-tint-bg: #242424; }
@media (min-width: 768px) {
  :global(.desktop-layout.is-keyboard-open) { padding: 0; }
}`), [])
  const found = (css) => partialGlobalSelectors(css).map(({ selector, kept, fixed }) => [selector, kept, fixed])
  assert.deepEqual(found(':global(.a), .b :global(.c) { color: red; }'), [['.b :global(.c)', '.c', '.b .c']])
  assert.deepEqual(found('.card { :global(html.dark) & { color: red; } }'), [[':global(html.dark) &', 'html.dark', 'html.dark &']])
  assert.deepEqual(found("@media (min-width: 768px) {\n  ::v-global(html[data-theme='dark']) .panel { color: red; }\n}"), [["::v-global(html[data-theme='dark']) .panel", "html[data-theme='dark']", "html[data-theme='dark'] .panel"]])
  assert.deepEqual(found(':global(.popover):hover { color: red; }'), [[':global(.popover):hover', '.popover', '.popover:hover']])
})
