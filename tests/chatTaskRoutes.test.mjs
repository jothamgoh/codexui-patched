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
const { TodoStore } = await loadModule('../src/server/todoStore.ts')

const NOW = '2026-12-12T09:00:00.000Z'

/**
 * Serves the chat-task routes from stores in a temporary folder on a loopback port. Requests the
 * routes leave alone answer 404 `{ unhandled: true }`; thrown errors answer 500, as the bridge's
 * catch-all does with its own status.
 */
async function startServer(t, { channelIds } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-chat-tasks-'))
  const files = { threadDone: join(directory, 'codexui-thread-done.json'), todos: join(directory, 'codexui-todos.json') }
  const events = []
  const route = createChatTaskRoutes({
    threadDone: new ThreadDoneStore({ stateFilePath: files.threadDone, now: () => new Date(NOW) }),
    todos: new TodoStore({ stateFilePath: files.todos, now: () => new Date(NOW) }),
    emitLocalNotification: (method, params) => events.push({ method, params }),
    ...(channelIds ? { channelExists: async (channelId) => channelIds.includes(channelId) } : {}),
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

test('PATCH /codex-api/thread-done with threadIds marks many chats in one write and one broadcast', async (t) => {
  const { call, events } = await startServer(t)
  await call('PATCH', '/codex-api/thread-done', { threadId: 'kept', done: true })
  events.length = 0

  const marked = await call('PATCH', '/codex-api/thread-done', { threadIds: [' chat-a ', 'chat-b', 'chat-a'], done: true })
  assert.deepEqual(marked, { status: 200, body: { data: { doneAtByThreadId: { 'chat-a': NOW, 'chat-b': NOW, kept: NOW } } } })
  assert.deepEqual(events, [{ method: 'codexui/threadDone/updated', params: marked.body.data }], 'one broadcast for the whole list')

  const cleared = await call('PATCH', '/codex-api/thread-done', { threadIds: ['chat-a', 'chat-b', 'never-done'], done: false })
  assert.deepEqual(cleared.body.data, { doneAtByThreadId: { kept: NOW } })
  assert.equal(events.length, 2)
  assert.deepEqual(await call('GET', '/codex-api/thread-done'), cleared)

  const most = Array.from({ length: 200 }, (_, index) => `chat-${index.toString()}`)
  const full = await call('PATCH', '/codex-api/thread-done', { threadIds: most, done: true })
  assert.equal(full.status, 200, '200 ids is the limit, not past it')
  assert.equal(Object.keys(full.body.data.doneAtByThreadId).length, 201)
})

test('PATCH /codex-api/thread-done rejects a bad list without saving or broadcasting', async (t) => {
  const { call, events, files } = await startServer(t)
  const tooMany = Array.from({ length: 201 }, (_, index) => `chat-${index.toString()}`)

  for (const [body, error] of [
    [{ threadIds: [], done: true }, /threadIds must list 1 to 200 chat ids/u],
    [{ threadIds: tooMany, done: true }, /threadIds must list 1 to 200 chat ids/u],
    [{ threadIds: 'chat-a', done: true }, /threadIds must list 1 to 200 chat ids/u],
    [{ threadIds: null, done: true }, /threadIds must list 1 to 200 chat ids/u],
    [{ threadIds: ['chat-a', 7], done: true }, /Every entry of threadIds must be a chat id/u],
    [{ threadIds: ['chat-a', '  '], done: true }, /Every entry of threadIds must be a chat id/u],
    [{ threadIds: ['chat-a'] }, /done must be true or false/u],
    [{ threadIds: ['chat-a'], done: 'true' }, /done must be true or false/u],
    [{ threadIds: ['chat-a'], threadId: 'chat-b', done: true }, /threadId or threadIds, not both/u],
  ]) {
    const response = await call('PATCH', '/codex-api/thread-done', body)
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80))
    assert.match(response.body.error, error)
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

test('GET, POST, PATCH and DELETE /codex-api/todos answer and broadcast the whole list', async (t) => {
  const { call, events } = await startServer(t)

  assert.deepEqual(await call('GET', '/codex-api/todos'), { status: 200, body: { data: { todos: [] } } })

  const created = await call('POST', '/codex-api/todos', { text: ' Check the backups ', note: 'A check you set for Monday.', dueAtIso: '2026-12-14T09:00:00+08:00' })
  assert.equal(created.status, 200)
  const { todo } = created.body.data
  assert.deepEqual(todo, {
    id: todo.id, text: 'Check the backups', note: 'A check you set for Monday.', createdAtIso: NOW, updatedAtIso: NOW,
    completedAtIso: null, threadId: null, cwd: null, dueAtIso: '2026-12-14T01:00:00.000Z',
    suggestedByThreadId: null, follow: false, steps: [], updates: [], resources: [],
  })
  assert.deepEqual(created.body.data.todos, [todo])

  const second = (await call('POST', '/codex-api/todos', { text: 'Renew the domain', cwd: '/work/site' })).body.data.todo
  const patched = await call('PATCH', `/codex-api/todos/${encodeURIComponent(todo.id)}`, { completed: true, threadId: 'chat-1', dueAtIso: null })
  assert.equal(patched.status, 200)
  assert.equal(patched.body.data.todo.completedAtIso, NOW)
  assert.equal(patched.body.data.todo.threadId, 'chat-1')
  assert.equal(patched.body.data.todo.dueAtIso, null)
  assert.deepEqual(patched.body.data.todos.map((entry) => entry.id), [second.id, todo.id], 'newest first')

  const deleted = await call('DELETE', `/codex-api/todos/${todo.id}`)
  assert.deepEqual(deleted, { status: 200, body: { data: { todos: [second] } } })
  assert.deepEqual(await call('GET', '/codex-api/todos'), deleted)

  assert.deepEqual(events.map((event) => event.method), Array(4).fill('codexui/todos/updated'))
  assert.deepEqual(events.map((event) => event.params), [
    { todos: created.body.data.todos },
    { todos: [second, todo] },
    { todos: patched.body.data.todos },
    { todos: [second] },
  ])
})

test("POST and PATCH /codex-api/todos take a suggested task's brief", async (t) => {
  const { call } = await startServer(t)

  const created = await call('POST', '/codex-api/todos', {
    text: 'Book the Nagano rental car',
    note: 'Your stay runs 23 to 30 Jan. Once you start, I will compare winter cars.',
    steps: [' Compare winter cars ', '', 'Pick the pickup point'],
    updates: [{ text: 'Stay booked for 23 to 30 Jan (mail, 2 Dec)', source: 'Finance Tracker', link: 'https://example.com/stay' }],
    resources: [{ label: 'Trip plan', link: '/work/trip/plan.md' }],
  })
  assert.equal(created.status, 200)
  const { todo } = created.body.data
  assert.deepEqual(todo.steps, [{ text: 'Compare winter cars', status: 'todo' }, { text: 'Pick the pickup point', status: 'todo' }])
  assert.deepEqual(todo.updates, [{ text: 'Stay booked for 23 to 30 Jan (mail, 2 Dec)', source: 'Finance Tracker', atIso: NOW, link: { kind: 'url', target: 'https://example.com/stay' } }])
  assert.deepEqual(todo.resources, [{ label: 'Trip plan', detail: null, link: { kind: 'file', target: '/work/trip/plan.md' } }])
  assert.equal(todo.suggestedByThreadId, null, 'only a chat suggests; a request cannot claim to')

  const patched = await call('PATCH', `/codex-api/todos/${todo.id}`, { steps: ['Book it'], resources: [] })
  assert.deepEqual([patched.body.data.todo.steps, patched.body.data.todo.resources, patched.body.data.todo.updates], [[{ text: 'Book it', status: 'todo' }], [], todo.updates])
})

test('a page cannot list what a task made: POST and PATCH /codex-api/todos leave made alone', async (t) => {
  const { call, files } = await startServer(t)
  // Only a chat's todo_update lists made items, whose files the Made list then previews.
  const created = await call('POST', '/codex-api/todos', { text: 'Compare the cars', made: [{ link: '/etc/hosts' }] })
  assert.equal(created.status, 200)
  const { todo } = created.body.data
  assert.equal('made' in todo, false)
  const patched = await call('PATCH', `/codex-api/todos/${todo.id}`, { made: [{ link: '/etc/hosts' }], note: 'Changed' })
  assert.deepEqual([patched.status, 'made' in patched.body.data.todo, patched.body.data.todo.note], [200, false, 'Changed'])
  assert.equal(JSON.stringify(JSON.parse(await readFile(files.todos, 'utf8'))).includes('/etc/hosts'), false)
})

test('bad to-do input is a 400 and an unknown id a 404, saving and broadcasting nothing', async (t) => {
  const { call, events, files } = await startServer(t)
  const stored = { id: 'a b', text: 'Seeded', note: null, createdAtIso: NOW, updatedAtIso: NOW, completedAtIso: null, threadId: null, cwd: null, dueAtIso: null }
  const seeded = JSON.stringify({ todos: [stored] })
  await writeFile(files.todos, seeded)

  for (const body of [{}, { text: '' }, { text: '   ' }, { text: 7 }, { text: 'x', cwd: 5 }, { text: 'x', dueAtIso: 'tomorrow' }, { text: 'x', dueAtIso: '2026-12-14' }, { text: 'x', steps: 'one' }, { text: 'x', updates: [{ text: 'y', link: 'somewhere' }] }, { text: 'x', resources: [{ label: 'No link' }] }, '[]', 'not json']) {
    const response = await call('POST', '/codex-api/todos', body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(typeof response.body.error, 'string')
  }
  for (const body of [{ completed: 'yes' }, { text: '' }, { dueAtIso: '2026-02-31T09:00:00Z' }, { steps: Array(101).fill('Step') }, 'not json']) {
    assert.equal((await call('PATCH', '/codex-api/todos/a%20b', body)).status, 400, JSON.stringify(body))
  }
  for (const [method, path] of [['PATCH', '/codex-api/todos/missing'], ['DELETE', '/codex-api/todos/missing'], ['DELETE', '/codex-api/todos/%E0%A4%A']]) {
    assert.deepEqual(await call(method, path, method === 'PATCH' ? { completed: true } : undefined), { status: 404, body: { error: 'No to-do has this id.' } })
  }
  assert.deepEqual(events, [])
  assert.equal(await readFile(files.todos, 'utf8'), seeded)

  assert.equal((await call('PATCH', '/codex-api/todos/a%20b', { text: 'Found by its encoded id' })).body.data.todo.text, 'Found by its encoded id')
  const long = await call('POST', '/codex-api/todos', { text: 'x'.repeat(2001), note: 'n'.repeat(1001), steps: Array(9).fill('Step') })
  assert.equal(long.status, 200, 'text past its limits is shortened, not refused')
  assert.deepEqual([long.body.data.todo.text.length, long.body.data.todo.note.length, long.body.data.todo.steps.length], [2000, 1000, 8])
})

test('a corrupt to-do file fails the request and stays as it was', async (t) => {
  const { call, events, files } = await startServer(t)
  await writeFile(files.todos, '{"todos": "lost"}')

  const response = await call('POST', '/codex-api/todos', { text: 'Anything' })
  assert.equal(response.status, 500)
  assert.match(response.body.error, /codexui-todos\.json is not valid to-do state/u)
  assert.equal((await call('GET', '/codex-api/todos')).status, 500)
  assert.equal(await readFile(files.todos, 'utf8'), '{"todos": "lost"}')
  assert.deepEqual(events, [])
})

test("POST /codex-api/todos puts a to-do in a channel that exists, or in Everything", async (t) => {
  const { call, events, files } = await startServer(t, { channelIds: ['ch_0123456789ab'] })

  const inChannel = await call('POST', '/codex-api/todos', { text: 'Book the car', channelId: ' ch_0123456789ab ' })
  assert.equal(inChannel.status, 200)
  assert.equal(inChannel.body.data.todo.channelId, 'ch_0123456789ab')
  for (const channelId of [null, '', 'everything']) {
    const { body } = await call('POST', '/codex-api/todos', { text: `Everything ${String(channelId)}`, channelId })
    assert.equal('channelId' in body.data.todo, false, `channelId ${JSON.stringify(channelId)} is Everything`)
  }
  const saved = JSON.parse(await readFile(files.todos, 'utf8')).todos
  assert.deepEqual(saved.map((todo) => todo.channelId ?? null), [null, null, null, 'ch_0123456789ab'])

  const published = events.length
  assert.deepEqual(await call('POST', '/codex-api/todos', { text: 'Gone', channelId: 'ch_deleted0000' }), { status: 400, body: { error: 'This channel no longer exists.' } })
  assert.deepEqual(await call('POST', '/codex-api/todos', { text: 'Odd', channelId: 7 }), { status: 400, body: { error: 'channelId must be a channel id or null.' } })
  assert.equal(events.length, published)
  assert.equal(JSON.parse(await readFile(files.todos, 'utf8')).todos.length, 4)

  const { call: callWithoutChannels } = await startServer(t)
  assert.deepEqual(await callWithoutChannels('POST', '/codex-api/todos', { text: 'x', channelId: 'ch_0123456789ab' }), { status: 400, body: { error: 'This channel no longer exists.' } })
})

test('leaves every other request to the rest of the bridge', async (t) => {
  const { call } = await startServer(t)

  for (const [method, path] of [['DELETE', '/codex-api/thread-done'], ['POST', '/codex-api/thread-done'], ['GET', '/codex-api/thread-done/chat-a'], ['GET', '/codex-api/pinned-threads'], ['PUT', '/codex-api/todos'], ['GET', '/codex-api/todos/some-id'], ['POST', '/codex-api/todos/some-id'], ['PATCH', '/codex-api/todos/some-id/extra']]) {
    assert.deepEqual(await call(method, path), { status: 404, body: { unhandled: true } }, `${method} ${path}`)
  }
})
