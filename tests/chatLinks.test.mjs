import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles a module for Node; the renderer's stylesheets load as nothing. */
async function loadModule(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    loader: { '.css': 'empty' },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { renderChatMarkdown } = await loadModule('../src/components/content/chat/chatMarkdown.ts')
const { appLinkFromClick, fileHref, fileLinkFromClick, withTaskLinkStates } = await loadModule('../src/components/content/chat/appLinks.ts')

const TODO = 'a1f0c9d2-1111-4c55-9a0e-000000000001'
const CHAT = 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'

test('a reply links a task as Duet does and opens it in place, leaving other links as they were', () => {
  const html = renderChatMarkdown([
    `- [Book the Nagano rental car](#/?todo=${TODO})`,
    `- See [the review](#/thread/${CHAT}).`,
    '- [Docs](https://example.com/docs), [the plan](/work/plan.md) and https://example.com/auto',
  ].join('\n'))

  assert.match(html, new RegExp(`<a href="#/\\?todo=${TODO}" class="md-task-link" data-todo-link="${TODO}"><span class="md-task-glyph" aria-hidden="true"></span>Book the Nagano rental car</a>`, 'u'))
  assert.match(html, new RegExp(`<a href="#/thread/${CHAT}" class="md-chat-link" data-thread-link="${CHAT}">the review</a>`, 'u'))
  assert.doesNotMatch(html, /data-todo-link="[^"]*"[^>]*target=/u, 'an in-app link does not open a new tab')
  assert.match(html, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noreferrer noopener">Docs<\/a>/u)
  assert.match(html, /<a href="\/work\/plan\.md" class="md-file-link" data-file-path="\/work\/plan\.md" target="_blank" rel="noreferrer noopener"><span class="md-file-glyph" aria-hidden="true"><\/span>the plan<\/a>/u, 'a file link is a doc link, with a new tab where nothing previews it')
  assert.match(html, /<a href="https:\/\/example\.com\/auto" class="md-link-chip" title="https:\/\/example\.com\/auto" target="_blank" rel="noreferrer noopener">/u, 'a bare address opens in a new tab as a site chip')
})

test('a bare web address becomes a chip that says its site and page, and a worded link keeps its words', () => {
  const html = renderChatMarkdown('The change is in https://github.com/example/web-app/pull/482 and the cars are on <https://www.booking.com/cars/city/jp/nagano.html>. See [the docs](https://example.com/docs).')
  const pr = 'https://github.com/example/web-app/pull/482'
  assert.match(html, new RegExp(`<a href="${pr}" class="md-link-chip" title="${pr}" target="_blank" rel="noreferrer noopener"><span class="md-link-chip-mark" aria-hidden="true"></span><span class="md-link-chip-site">github.com</span><span class="md-link-chip-page">pull/482</span></a>`, 'u'))
  assert.match(html, /<span class="md-link-chip-site">booking\.com<\/span><span class="md-link-chip-page">nagano\.html<\/span>/u, 'www. drops from the site')
  assert.match(html, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noreferrer noopener">the docs<\/a>/u)
  assert.match(renderChatMarkdown('[https://trip.com/](https://trip.com) and http://127.0.0.1:5202/'), /md-link-chip-site">trip\.com<\/span><\/a> and <a[^>]+><span class="md-link-chip-mark" aria-hidden="true"><\/span><span class="md-link-chip-site">127\.0\.0\.1:5202<\/span><\/a>/u)
})

test('a file name or a site named in a sentence stays text instead of linking to a made-up host', () => {
  const html = renderChatMarkdown('Updated README.md, deploy.sh and main.py; rated 9.9 on Trip.com.')
  assert.doesNotMatch(html, /<a /u)
  assert.match(renderChatMarkdown('mail jo@example.com'), /<a href="mailto:jo@example\.com"/u, 'e-mail addresses still link')
})

test('a link to a file on the host, absolute, from home or relative, is a doc link; web, mail, in-app and anchor links are not', () => {
  assert.equal(fileHref('/tmp/trip/nagano-cars.html'), '/tmp/trip/nagano-cars.html')
  assert.equal(fileHref('~/notes/plan.md'), '~/notes/plan.md')
  assert.equal(fileHref('docs/my%20plan.md'), 'docs/my plan.md', 'markdown-it encodes spaces; the path is the file')
  assert.equal(fileHref('./report.md'), './report.md')
  for (const href of ['https://example.com/a.md', 'mailto:a@b.co', '#/?todo=x', '/#/thread/claude-1', '#section', '//cdn.example.com/x.js', '?q=1', '']) {
    assert.equal(fileHref(href), null, href)
  }
  assert.match(renderChatMarkdown('[report](~/report.md)'), /class="md-file-link" data-file-path="~\/report\.md"/u)
})

test('a plain click on a file link names the file to preview; a click for a new tab or on selected text does not', () => {
  globalThis.Element = class {}
  const asElement = (event) => { Object.setPrototypeOf(event.target, Element.prototype); return event }
  const anchor = { dataset: { filePath: '/tmp/trip/nagano-cars.html' } }
  assert.equal(fileLinkFromClick(asElement(clickOn(anchor))), '/tmp/trip/nagano-cars.html')
  assert.equal(fileLinkFromClick(asElement(clickOn(anchor, { metaKey: true }))), null)
  assert.equal(fileLinkFromClick(asElement(clickOn(anchor, { selection: { isCollapsed: false, containsNode: () => true } }))), null)
  assert.equal(fileLinkFromClick(asElement(clickOn(null))), null)
})

test("each task link carries its to-do's state for the glyph, and other HTML is untouched", () => {
  const html = renderChatMarkdown(`[One](#/?todo=${TODO}) and [Two](#/?todo=other-id)`)
  const states = { [TODO]: 'started' }
  const marked = withTaskLinkStates(html, (todoId) => states[todoId] ?? 'missing')
  assert.match(marked, new RegExp(`data-todo-link="${TODO}" data-todo-state="started"`, 'u'))
  assert.match(marked, /data-todo-link="other-id" data-todo-state="missing"/u)
  const plain = renderChatMarkdown('No links here, only [a site](https://example.com).')
  assert.equal(withTaskLinkStates(plain, () => { throw new Error('not asked') }), plain)
})

/** A click as the page would see it, on an element with these ancestors. */
function clickOn(anchor, init = {}) {
  globalThis.window = { getSelection: () => init.selection ?? { isCollapsed: true, containsNode: () => false } }
  const element = { closest: () => anchor }
  return { defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: element, ...init }
}

test('a plain click on an in-app link opens it here; a click for a new tab or on selected text does not', () => {
  globalThis.Element = class {}
  const anchorFor = (dataset) => ({ dataset })
  const asElement = (event) => { Object.setPrototypeOf(event.target, Element.prototype); return event }

  assert.deepEqual(appLinkFromClick(asElement(clickOn(anchorFor({ todoLink: TODO })))), { kind: 'todo', todoId: TODO })
  assert.deepEqual(appLinkFromClick(asElement(clickOn(anchorFor({ threadLink: CHAT })))), { kind: 'thread', threadId: CHAT })
  assert.equal(appLinkFromClick(asElement(clickOn(null))), null, 'not on a link')
  for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }, { defaultPrevented: true }]) {
    assert.equal(appLinkFromClick(asElement(clickOn(anchorFor({ todoLink: TODO }), init))), null, JSON.stringify(init))
  }
  const selecting = { selection: { isCollapsed: false, containsNode: () => true } }
  assert.equal(appLinkFromClick(asElement(clickOn(anchorFor({ todoLink: TODO }), selecting))), null, 'selecting text in a reply keeps the selection')
})
