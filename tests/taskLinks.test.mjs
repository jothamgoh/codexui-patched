import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModule(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { chatPageHref, classifyTodoLink, linkFallbackLabel, parseAppHref, todoMarkdownLink } = await loadModule('../src/utils/taskLinks.ts')
const { todoPageHref } = await loadModule('../src/api/chatTasks.ts')

const TODO = 'a1f0c9d2-1111-4c55-9a0e-000000000001'
const CLAUDE_CHAT = 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'
const CODEX_CHAT = '019b0d3e-4c2a-7c51-9d3e-0123456789ab'

test('reply links to a task page or a chat are in-app links; every other link is not', () => {
  for (const href of [`#/?todo=${TODO}`, `/#/?todo=${TODO}`, `#/?activity=todos&todo=${TODO}`, `#/?todo=${encodeURIComponent(TODO)}&x=1`]) {
    assert.deepEqual(parseAppHref(href), { kind: 'todo', todoId: TODO }, href)
  }
  for (const href of [`#/thread/${CLAUDE_CHAT}`, `/#/thread/${CODEX_CHAT}`, `#/thread/${CODEX_CHAT}?voice=abc`]) {
    assert.equal(parseAppHref(href)?.kind, 'thread', href)
  }
  assert.deepEqual(parseAppHref(`#/thread/${CLAUDE_CHAT}`), { kind: 'thread', threadId: CLAUDE_CHAT })
  for (const href of ['https://example.com/#/?todo=x', 'https://example.com', '/Users/someone/notes.md', 'mailto:a@example.com', '#/', '#/?todo=', '#/?todo=%E0%A4%A', '#/?todo=has spaces', '#/thread/', 'javascript:alert(1)', '#/settings']) {
    assert.equal(parseAppHref(href), null, href)
  }
})

test("the add result's markdown link names the task and escapes its brackets", () => {
  assert.equal(todoPageHref(TODO), `#/?todo=${TODO}`)
  assert.equal(todoMarkdownLink('Book the Nagano rental car', TODO), `[Book the Nagano rental car](#/?todo=${TODO})`)
  assert.equal(todoMarkdownLink(' Fix [prod]\n  deploy ', TODO), `[Fix \\[prod\\] deploy](#/?todo=${TODO})`)
  assert.deepEqual(parseAppHref(todoPageHref(TODO)), { kind: 'todo', todoId: TODO }, 'the link it gives parses back')
  assert.deepEqual(parseAppHref(chatPageHref(CLAUDE_CHAT)), { kind: 'thread', threadId: CLAUDE_CHAT })
})

test('a link a chat gives is a web page, a file, or a chat, and nothing else', () => {
  assert.deepEqual(classifyTodoLink(' https://example.com/a b '), { kind: 'url', target: 'https://example.com/a%20b' })
  assert.deepEqual(classifyTodoLink('HTTP://Example.com'), { kind: 'url', target: 'http://example.com/' })
  assert.deepEqual(classifyTodoLink('/work/trip/plan.md'), { kind: 'file', target: '/work/trip/plan.md' })
  assert.deepEqual(classifyTodoLink('~/notes/plan.md'), { kind: 'file', target: '~/notes/plan.md' })
  assert.deepEqual(classifyTodoLink('file:///work/My%20Plan.md'), { kind: 'file', target: '/work/My Plan.md' })
  assert.deepEqual(classifyTodoLink(CLAUDE_CHAT), { kind: 'chat', target: CLAUDE_CHAT })
  assert.deepEqual(classifyTodoLink(CODEX_CHAT.toUpperCase()), { kind: 'chat', target: CODEX_CHAT.toUpperCase() })
  assert.deepEqual(classifyTodoLink(`#/thread/${CODEX_CHAT}`), { kind: 'chat', target: CODEX_CHAT })
  for (const value of ['', 'notes.md', 'docs/plan.md', 'the booking email', 'ftp://example.com', 'javascript:alert(1)', '//example.com', `/#/?todo=${TODO}`, 'https://', 'chat-1']) {
    assert.equal(classifyTodoLink(value), null, value)
  }
})

test('a resource without a label goes by its site or file name', () => {
  assert.equal(linkFallbackLabel({ kind: 'url', target: 'https://www.example.com/cars' }), 'example.com')
  assert.equal(linkFallbackLabel({ kind: 'file', target: '/work/trip/plan.md' }), 'plan.md')
  assert.equal(linkFallbackLabel({ kind: 'chat', target: CLAUDE_CHAT }), 'Chat')
})
