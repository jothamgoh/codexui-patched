import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../src/utils/appVersion.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
const { appScriptIn, hasUnsentDrafts, shouldReload } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)

const emptyDraft = { text: '', selectedImages: [], selectedSkills: [], selectedPlugins: [], selectedThreads: [], fileAttachments: [], mentionedFilePaths: [], responseTextAnnotations: [] }

test('the app script is read from a built page, and dev pages have none', () => {
  assert.equal(appScriptIn('<head><script type="module" crossorigin src="/assets/index-D7uKJm-v.js"></script></head>'), '/assets/index-D7uKJm-v.js')
  assert.equal(appScriptIn('<script type="module" src="/src/main.ts"></script>'), null)
})

test('an open app reloads only for a new build with nothing unsent', () => {
  const base = { loaded: '/assets/index-old.js', live: '/assets/index-new.js', unsent: false, editing: false }
  assert.equal(shouldReload(base), true)
  assert.equal(shouldReload({ ...base, live: base.loaded }), false, 'same build')
  assert.equal(shouldReload({ ...base, live: null }), false, 'server page unreadable')
  assert.equal(shouldReload({ ...base, unsent: true }), false, 'a draft would be lost')
  assert.equal(shouldReload({ ...base, editing: true }), false, 'a box is being typed in')
})

test('a draft counts as unsent when it holds words, photos, files, chats or notes', () => {
  assert.equal(hasUnsentDrafts({ a: emptyDraft, b: { ...emptyDraft, text: '  ' } }), false)
  assert.equal(hasUnsentDrafts({ a: { ...emptyDraft, text: 'hi' } }), true)
  assert.equal(hasUnsentDrafts({ a: { ...emptyDraft, selectedImages: [{}] } }), true)
  assert.equal(hasUnsentDrafts({ a: { ...emptyDraft, responseTextAnnotations: [{}] } }), true)
})
