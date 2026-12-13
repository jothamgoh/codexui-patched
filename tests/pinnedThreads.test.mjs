import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const sourceUrl = new URL('../src/utils/pinnedThreads.ts', import.meta.url)
const source = await readFile(sourceUrl, 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText
const moduleUrl = `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
const {
  applyPinnedThreadIntent,
  hasSamePinnedThreadMembership,
  normalizePinnedThreadIds,
  togglePinIntent,
} = await import(moduleUrl)

test('normalizes persisted pin IDs without duplicates or blanks', () => {
  assert.deepEqual(
    normalizePinnedThreadIds([' first ', '', 'second', 'first', null]),
    ['first', 'second'],
  )
})

test('pins a thread before the requested existing pin', () => {
  assert.deepEqual(
    applyPinnedThreadIntent(['first', 'second'], {
      threadId: 'new',
      pinned: true,
      beforeThreadId: 'second',
    }),
    ['first', 'new', 'second'],
  )
})

test("a chat's row and its ⋯ toggle a pin alike: a chat newly pinned goes first, a pinned one comes off", () => {
  const pinned = ['first', 'second']
  assert.deepEqual(applyPinnedThreadIntent(pinned, togglePinIntent('new', pinned)), ['new', 'first', 'second'])
  assert.deepEqual(applyPinnedThreadIntent(pinned, togglePinIntent('second', pinned)), ['first'])
  assert.deepEqual(applyPinnedThreadIntent([], togglePinIntent('only', [])), ['only'])
})

test('unpins only the requested thread', () => {
  assert.deepEqual(
    applyPinnedThreadIntent(['first', 'second', 'third'], {
      threadId: 'second',
      pinned: false,
    }),
    ['first', 'third'],
  )
})

test('rapid pin changes preserve their final optimistic order', () => {
  const afterPin = applyPinnedThreadIntent(['first'], {
    threadId: 'second',
    pinned: true,
    beforeThreadId: 'first',
  })
  const afterUnpin = applyPinnedThreadIntent(afterPin, {
    threadId: 'first',
    pinned: false,
  })
  assert.deepEqual(afterUnpin, ['second'])
})

test('reordering accepts only the existing pinned membership', () => {
  assert.equal(
    hasSamePinnedThreadMembership(['first', 'second'], ['second', 'first']),
    true,
  )
  assert.equal(
    hasSamePinnedThreadMembership(['first', 'second'], ['old', 'first']),
    false,
  )
  assert.equal(
    hasSamePinnedThreadMembership(['first', 'second'], ['first']),
    false,
  )
})

// Pinned chats missing from the loaded list are looked up by the sidebar and the inbox. Each used to
// ask again on every list update, which queued dozens of slow reads in front of the chat being opened.
async function loadThreadSummaryCache() {
  const { build } = await import('esbuild')
  const { fileURLToPath } = await import('node:url')
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/api/threadSummaryCache.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

test('a pinned chat is read once at a time, however many callers ask', async () => {
  const { createThreadSummaryCache } = await loadThreadSummaryCache()
  let reads = 0
  let finish
  const read = (threadId) => {
    reads += 1
    return new Promise((resolve) => { finish = () => resolve({ id: threadId }) })
  }
  const readOnce = createThreadSummaryCache(read)
  const callers = [readOnce('a'), readOnce('a'), readOnce('a')]
  assert.equal(reads, 1, 'concurrent callers share one read')
  finish()
  const results = await Promise.all(callers)
  assert.deepEqual(results.map((thread) => thread.id), ['a', 'a', 'a'])
  readOnce('a')
  assert.equal(reads, 2, 'a finished read is not kept: callers keep their own copies')
})

test('a chat that cannot be read is left alone for a few minutes', async () => {
  const { createThreadSummaryCache } = await loadThreadSummaryCache()
  let reads = 0
  let clock = 0
  const readOnce = createThreadSummaryCache(() => { reads += 1; return Promise.reject(new Error('gone')) }, () => clock)
  assert.equal(await readOnce('gone'), null)
  assert.equal(await readOnce('gone'), null)
  assert.equal(reads, 1, 'a failure is not retried at once')
  clock += 5 * 60_000
  assert.equal(await readOnce('gone'), null)
  assert.equal(reads, 2, 'it is tried again after five minutes')
})
