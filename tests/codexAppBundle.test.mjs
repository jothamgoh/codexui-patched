import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { extract, openAsar, search } from '../scripts/codex-app-bundle.mjs'

/** Writes an app.asar in Electron's format: a pickled JSON header, then the file bytes. */
function writeAsar(path, entries) {
  const files = {}
  const chunks = []
  let offset = 0
  for (const [file, content] of Object.entries(entries)) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content)
    const parts = file.split('/')
    let node = files
    for (const dir of parts.slice(0, -1)) node = (node[dir] ??= { files: {} }).files
    node[parts.at(-1)] = { size: bytes.length, offset: String(offset) }
    chunks.push(bytes)
    offset += bytes.length
  }
  const json = Buffer.from(JSON.stringify({ files }))
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4)])
  const headerPickle = Buffer.alloc(8 + padded.length)
  headerPickle.writeUInt32LE(4 + padded.length, 0)
  headerPickle.writeUInt32LE(json.length, 4)
  padded.copy(headerPickle, 8)
  const sizePickle = Buffer.alloc(8)
  sizePickle.writeUInt32LE(4, 0)
  sizePickle.writeUInt32LE(headerPickle.length, 4)
  writeFileSync(path, Buffer.concat([sizePickle, headerPickle, ...chunks]))
}

test('lists, searches, and extracts the files inside an app.asar', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-app-bundle-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const asar = join(dir, 'Test.app/Contents/Resources/app.asar')
  mkdirSync(join(dir, 'Test.app/Contents/Resources'), { recursive: true })
  writeAsar(asar, {
    'package.json': JSON.stringify({ version: '1.2.3' }),
    'webview/assets/index-abc.js': 'function X4n({a:t}){return t("composer.dictation.tooltip")}',
    'webview/assets/en-US.js': 'export default {"composer.dictation.tooltip":"Dictate"}',
    'webview/assets/logo.png': 'composer.dictation.tooltip',
    'webview/assets/locales/de-DE.json.codex-gzip': gzipSync('{"composer.dictation.tooltip":"Diktieren"}'),
    '.vite/build/main.js': 'const prodApiBaseUrl="https://example.invalid"',
  })
  const bundle = openAsar(asar)
  t.after(() => bundle.close())
  assert.equal(bundle.version(), '1.2.3')
  assert.equal(bundle.files.length, 6)

  const hits = [...search(bundle, 'composer.dictation.tooltip', { context: 10 })]
  assert.deepEqual(hits.map((hit) => hit.file), ['webview/assets/index-abc.js', 'webview/assets/en-US.js', 'webview/assets/locales/de-DE.json.codex-gzip'])
  assert.equal(hits[2].after, '":"Diktier')
  assert.equal(hits[0].before, 'return t("')
  assert.equal(hits[0].after, '")}')
  assert.equal([...search(bundle, 'composer.dictation.tooltip', { limit: 1 })].length, 1)
  assert.deepEqual([...search(bundle, 'prodApiBaseUrl', { prefixes: ['webview/assets'] })], [])

  const target = extract(bundle, ['webview/assets', 'package.json'], join(dir, 'cache'))
  assert.equal(target, join(dir, 'cache/Test-1.2.3'))
  assert.match(readFileSync(join(target, 'webview/assets/index-abc.js'), 'utf8'), /X4n/)
  assert.throws(() => readFileSync(join(target, '.vite/build/main.js')))
})
