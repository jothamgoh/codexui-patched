import assert from 'node:assert/strict'
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const { ThreadDoneStore, MAX_DONE_THREADS } = await loadModule('../src/server/threadDoneStore.ts')

/** A clock that moves one second per reading, from a fixed start. */
function tickingClock(startIso = '2026-12-12T09:00:00.000Z') {
  let next = Date.parse(startIso)
  return () => {
    const now = new Date(next)
    next += 1000
    return now
  }
}

async function scratchFile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-thread-done-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, stateFilePath: join(directory, 'codexui-thread-done.json') }
}

test('marks chats done, clears them, and keeps the marks across a reload', async (t) => {
  const { directory, stateFilePath } = await scratchFile(t)
  const store = new ThreadDoneStore({ stateFilePath, now: tickingClock() })

  assert.deepEqual(await store.setDone(['chat-a'], true), { doneAtByThreadId: { 'chat-a': '2026-12-12T09:00:00.000Z' } })
  await store.setDone(['chat-b'], true)
  assert.deepEqual(await store.setDone(['chat-a'], true), {
    doneAtByThreadId: { 'chat-a': '2026-12-12T09:00:02.000Z', 'chat-b': '2026-12-12T09:00:01.000Z' },
  }, 'marking a done chat again moves its time forward')
  await store.setDone(['chat-b'], false)

  const reopened = new ThreadDoneStore({ stateFilePath })
  assert.deepEqual(await reopened.read(), { doneAtByThreadId: { 'chat-a': '2026-12-12T09:00:02.000Z' } })
  assert.equal((await stat(stateFilePath)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(directory), ['codexui-thread-done.json'], 'no temporary files are left behind')
})

test('reading or clearing with no file changes nothing on disk', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new ThreadDoneStore({ stateFilePath })

  assert.deepEqual(await store.read(), { doneAtByThreadId: {} })
  assert.deepEqual(await store.setDone(['never-done'], false), { doneAtByThreadId: {} })
  assert.deepEqual(await store.setDone(['never-a', 'never-b'], false), { doneAtByThreadId: {} })
  assert.deepEqual(await store.setDone([], true), { doneAtByThreadId: {} }, 'an empty list marks nothing')
  await assert.rejects(access(stateFilePath), { code: 'ENOENT' })
})

test('marks many chats done at one time, and clears only the ones named', async (t) => {
  const { directory, stateFilePath } = await scratchFile(t)
  const store = new ThreadDoneStore({ stateFilePath, now: tickingClock() })
  await store.setDone(['earlier'], true)

  // The clock moves on every reading, so one shared time means one change, not one per chat.
  assert.deepEqual(await store.setDone(['chat-a', 'chat-b', 'chat-a', 'chat-c'], true), {
    doneAtByThreadId: {
      'chat-a': '2026-12-12T09:00:01.000Z',
      'chat-b': '2026-12-12T09:00:01.000Z',
      'chat-c': '2026-12-12T09:00:01.000Z',
      earlier: '2026-12-12T09:00:00.000Z',
    },
  })
  assert.deepEqual(Object.keys((await store.read()).doneAtByThreadId), ['chat-a', 'chat-b', 'chat-c', 'earlier'], 'newest first, the batch in its own order')

  assert.deepEqual(await store.setDone(['chat-a', 'chat-c', 'never-done'], false), {
    doneAtByThreadId: { 'chat-b': '2026-12-12T09:00:01.000Z', earlier: '2026-12-12T09:00:00.000Z' },
  })
  assert.deepEqual(await new ThreadDoneStore({ stateFilePath }).read(), {
    doneAtByThreadId: { 'chat-b': '2026-12-12T09:00:01.000Z', earlier: '2026-12-12T09:00:00.000Z' },
  }, 'the batch is on disk')
  assert.deepEqual(await readdir(directory), ['codexui-thread-done.json'])
})

test('serializes concurrent changes without losing any', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new ThreadDoneStore({ stateFilePath, now: tickingClock() })
  const threadIds = Array.from({ length: 40 }, (_, index) => `chat-${index}`)

  await Promise.all([
    ...threadIds.map((threadId) => store.setDone([threadId], true)),
    store.setDone(['chat-0'], false),
    store.setDone(['late', 'later'], true),
    store.setDone(['chat-1', 'chat-2'], false),
  ])

  const { doneAtByThreadId } = await new ThreadDoneStore({ stateFilePath }).read()
  assert.deepEqual(Object.keys(doneAtByThreadId).sort(), [...threadIds.slice(3), 'late', 'later'].sort())
})

test('refuses a corrupt file instead of overwriting it', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new ThreadDoneStore({ stateFilePath })

  for (const corrupt of ['{"doneAtByThreadId": {', '[]', '{"doneAtByThreadId": ["chat-a"]}', '{}']) {
    await writeFile(stateFilePath, corrupt)
    await assert.rejects(store.read(), /codexui-thread-done\.json is not valid done-chat state/u)
    await assert.rejects(store.setDone(['chat-a'], true), /not valid done-chat state/u)
    assert.equal(await readFile(stateFilePath, 'utf8'), corrupt)
  }
})

test('drops malformed entries and keeps the rest', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({
    doneAtByThreadId: { good: '2026-12-01T00:00:00.000Z', number: 42, words: 'yesterday', '': '2026-12-01T00:00:00.000Z' },
  }))

  assert.deepEqual(await new ThreadDoneStore({ stateFilePath }).read(), {
    doneAtByThreadId: { good: '2026-12-01T00:00:00.000Z' },
  })
})

test(`keeps the ${MAX_DONE_THREADS} newest marks, dropping the oldest`, async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const old = (index) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString()
  const seeded = Object.fromEntries(Array.from({ length: MAX_DONE_THREADS + 5 }, (_, index) => [`chat-${index}`, old(index)]))
  await writeFile(stateFilePath, JSON.stringify({ doneAtByThreadId: seeded }))
  const store = new ThreadDoneStore({ stateFilePath, now: tickingClock() })

  const loaded = (await store.read()).doneAtByThreadId
  assert.equal(Object.keys(loaded).length, MAX_DONE_THREADS)
  assert.equal('chat-4' in loaded, false, 'an oversized file loads its newest marks')
  assert.equal(loaded['chat-5'], old(5))

  const { doneAtByThreadId } = await store.setDone(['fresh'], true)
  assert.equal(Object.keys(doneAtByThreadId).length, MAX_DONE_THREADS)
  assert.equal(doneAtByThreadId.fresh, '2026-12-12T09:00:00.000Z')
  assert.equal('chat-5' in doneAtByThreadId, false, 'the oldest mark makes room')
  assert.equal(Object.keys(doneAtByThreadId)[0], 'fresh', 'newest first')
})
