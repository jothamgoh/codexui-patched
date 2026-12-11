import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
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

const { createChatTaskRoutes } = await loadModule('../src/server/chatTaskRoutes.ts')
const { ThreadDoneStore } = await loadModule('../src/server/threadDoneStore.ts')

const NOW = '2026-12-12T09:00:00.000Z'

/**
 * Serves the chat-task routes from stores in a temporary folder on a loopback port. Requests the
 * routes leave alone answer 404 `{ unhandled: true }`; thrown errors answer 500, as the bridge's
 * catch-all does with its own status.
 */
async function startServer(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-chat-tasks-'))
  const files = { threadDone: join(directory, 'codexui-thread-done.json') }
  const events = []
  const route = createChatTaskRoutes({
    threadDone: new ThreadDoneStore({ stateFilePath: files.threadDone, now: () => new Date(NOW) }),
    emitLocalNotification: (method, params) => events.push({ method, params }),
  })
  const server = createServer((req, res) => {
    route(req, res, new URL(req.url, 'http://localhost')).then(
      (handled) => {
        if (handled) return
        res.statusCode = 404
        res.end(JSON.stringify({ unhandled: true }))
      },
      (error) => {
        res.statusCode = 500
        res.end(JSON.stringify({ error: error.message }))
      },
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  async function call(method, path, body) {
    const response = await fetch(`${origin}${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    })
    return { status: response.status, body: await response.json() }
  }
  return { call, events, files }
}

test('GET and PATCH /codex-api/thread-done answer and broadcast the whole state', async (t) => {
  const { call, events } = await startServer(t)

  assert.deepEqual(await call('GET', '/codex-api/thread-done'), { status: 200, body: { data: { doneAtByThreadId: {} } } })

  const marked = await call('PATCH', '/codex-api/thread-done', { threadId: ' chat-a ', done: true })
  assert.deepEqual(marked, { status: 200, body: { data: { doneAtByThreadId: { 'chat-a': NOW } } } })
  await call('PATCH', '/codex-api/thread-done', { threadId: 'chat-b', done: true })
  const cleared = await call('PATCH', '/codex-api/thread-done', { threadId: 'chat-a', done: false })
  assert.deepEqual(cleared.body.data, { doneAtByThreadId: { 'chat-b': NOW } })

  assert.deepEqual(events, [
    { method: 'codexui/threadDone/updated', params: { doneAtByThreadId: { 'chat-a': NOW } } },
    { method: 'codexui/threadDone/updated', params: { doneAtByThreadId: { 'chat-a': NOW, 'chat-b': NOW } } },
    { method: 'codexui/threadDone/updated', params: { doneAtByThreadId: { 'chat-b': NOW } } },
  ])
  assert.deepEqual(await call('GET', '/codex-api/thread-done'), cleared)
})

test('PATCH /codex-api/thread-done rejects a bad body without saving or broadcasting', async (t) => {
  const { call, events, files } = await startServer(t)

  for (const body of [{}, { threadId: 'chat-a' }, { done: true }, { threadId: '  ', done: true }, { threadId: 7, done: true }, { threadId: 'chat-a', done: 'true' }, '[]', 'not json', '']) {
    const response = await call('PATCH', '/codex-api/thread-done', body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.match(response.body.error, /threadId and done/u)
  }
  assert.deepEqual(events, [])
  await assert.rejects(access(files.threadDone), { code: 'ENOENT' })
})

test('a corrupt done-chat file fails the request and stays as it was', async (t) => {
  const { call, events, files } = await startServer(t)
  await writeFile(files.threadDone, 'not json')

  assert.equal((await call('GET', '/codex-api/thread-done')).status, 500)
  const response = await call('PATCH', '/codex-api/thread-done', { threadId: 'chat-a', done: true })
  assert.equal(response.status, 500)
  assert.match(response.body.error, /codexui-thread-done\.json is not valid/u)
  assert.equal(await readFile(files.threadDone, 'utf8'), 'not json')
  assert.deepEqual(events, [])
})

test('leaves every other request to the rest of the bridge', async (t) => {
  const { call } = await startServer(t)

  for (const [method, path] of [['DELETE', '/codex-api/thread-done'], ['POST', '/codex-api/thread-done'], ['GET', '/codex-api/thread-done/chat-a'], ['GET', '/codex-api/pinned-threads']]) {
    assert.deepEqual(await call(method, path), { status: 404, body: { unhandled: true } }, `${method} ${path}`)
  }
})
