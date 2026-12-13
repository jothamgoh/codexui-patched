import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Each test gets its own copy of the composable: their state is shared by the whole page.
let copies = 0
async function loadFresh(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    banner: { js: `// copy ${String(++copies)}` },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

/** A fetch whose answers the test hands out one at a time, so it can look while a change is in flight. */
function serverStub() {
  const calls = []
  globalThis.fetch = (url, init = {}) => new Promise((resolve) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, answer: (status, data) => resolve(new Response(JSON.stringify(status < 400 ? { data } : { error: 'no' }), { status })) })
  })
  return { calls, next: async () => { for (let tries = 0; tries < 50 && calls.length === 0; tries++) await new Promise((r) => setTimeout(r, 2)); return calls.shift() } }
}

function todo(id, overrides = {}) {
  return { id, text: `To-do ${id}`, note: null, createdAtIso: '2026-12-12T01:00:00.000Z', updatedAtIso: '2026-12-12T01:00:00.000Z', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, ...overrides }
}

async function seededTodos(list) {
  const server = serverStub()
  const { useTodos } = await loadFresh('../src/composables/useTodos.ts')
  const todos = useTodos()
  const refreshed = todos.refresh()
  ;(await server.next()).answer(200, { todos: list })
  await refreshed
  return { server, todos }
}

const ids = (todos) => todos.todos.value.map((item) => item.id)

test('a new to-do shows at once, then as saved; a refused one is taken back', async () => {
  const { server, todos } = await seededTodos([todo('a')])
  const adding = todos.addTodo({ text: '  Call the bank ', dueAtIso: '2026-12-13T04:00:00.000Z' })
  const request = await server.next()
  assert.deepEqual(request.body, { text: 'Call the bank', note: null, cwd: null, dueAtIso: '2026-12-13T04:00:00.000Z' })
  assert.equal(todos.todos.value[0].text, 'Call the bank', 'it shows before the server answers')
  assert.equal(todos.isSaving(todos.todos.value[0].id), true)
  const saved = todo('b', { text: 'Call the bank' })
  request.answer(200, { todo: saved, todos: [saved, todo('a')] })
  assert.equal((await adding).id, 'b', 'adding answers with the saved to-do')
  assert.deepEqual(ids(todos), ['b', 'a'])

  const refused = todos.addTodo({ text: 'Will fail' })
  ;(await server.next()).answer(500)
  await assert.rejects(refused)
  assert.deepEqual(ids(todos), ['b', 'a'], 'the refused to-do is gone again')
})

test('a refused change puts back only the to-do it touched', async () => {
  const { server, todos } = await seededTodos([todo('a'), todo('b')])
  const ticking = todos.updateTodo('a', { completed: true })
  const tick = await server.next()
  assert.ok(todos.todos.value.find((item) => item.id === 'a').completedAtIso, 'ticked at once')
  const renaming = todos.updateTodo('b', { text: 'Renamed' })
  const rename = await server.next()
  tick.answer(500)
  await assert.rejects(ticking)
  assert.equal(todos.todos.value.find((item) => item.id === 'a').completedAtIso, null, 'the tick is undone')
  assert.equal(todos.todos.value.find((item) => item.id === 'b').text, 'Renamed', 'the rename made meanwhile stays')
  rename.answer(200, { todo: todo('b', { text: 'Renamed' }), todos: [todo('a'), todo('b', { text: 'Renamed' })] })
  await renaming
  assert.equal(todos.todos.value.find((item) => item.id === 'b').text, 'Renamed')
})

test('a refused delete puts the to-do back where it was', async () => {
  const { server, todos } = await seededTodos([todo('a'), todo('b'), todo('c')])
  const deleting = todos.removeTodo('b')
  assert.deepEqual(ids(todos), ['a', 'c'], 'gone at once')
  ;(await server.next()).answer(500)
  await assert.rejects(deleting)
  assert.deepEqual(ids(todos), ['a', 'b', 'c'])
})

test('marking a chat done shows at once and keeps the server’s time; a refusal restores the old mark', async () => {
  const server = serverStub()
  const { useThreadDone } = await loadFresh('../src/composables/useThreadDone.ts')
  const done = useThreadDone()
  const marking = done.setDone('chat-1', true)
  const request = await server.next()
  assert.deepEqual([request.method, request.body], ['PATCH', { threadId: 'chat-1', done: true }])
  assert.ok(done.doneAtByThreadId.value['chat-1'], 'done at once')
  request.answer(200, { doneAtByThreadId: { 'chat-1': '2026-12-12T02:00:00.000Z' } })
  await marking
  assert.equal(done.doneAtByThreadId.value['chat-1'], '2026-12-12T02:00:00.000Z')
  assert.equal(done.isDone('chat-1', '2026-12-12T01:59:00.000Z'), true)
  assert.equal(done.isDone('chat-1', '2026-12-12T02:05:00.000Z'), false, 'a newer reply makes it live again')

  const reopening = done.setDone('chat-1', false)
  assert.equal(done.doneAtByThreadId.value['chat-1'], undefined)
  ;(await server.next()).answer(500)
  await assert.rejects(reopening)
  assert.equal(done.doneAtByThreadId.value['chat-1'], '2026-12-12T02:00:00.000Z', 'the refused change is undone')
})

test('marking many chats done sends one list, shows them at once and keeps the server’s state', async () => {
  const server = serverStub()
  const { useThreadDone } = await loadFresh('../src/composables/useThreadDone.ts')
  const done = useThreadDone()
  await done.setManyDone(['  ', ''], true)
  assert.equal(server.calls.length, 0, 'an empty list asks nothing')

  const marking = done.setManyDone([' chat-a ', 'chat-b', 'chat-a'], true)
  const request = await server.next()
  assert.deepEqual([request.method, request.url, request.body], ['PATCH', '/codex-api/thread-done', { threadIds: ['chat-a', 'chat-b'], done: true }])
  const shown = done.doneAtByThreadId.value
  assert.ok(shown['chat-a'] && shown['chat-a'] === shown['chat-b'], 'both done at once, at one time')
  request.answer(200, { doneAtByThreadId: { 'chat-a': '2026-12-12T02:00:00.000Z', 'chat-b': '2026-12-12T02:00:00.000Z', 'chat-z': '2026-12-11T02:00:00.000Z' } })
  await marking
  assert.deepEqual(Object.keys(done.doneAtByThreadId.value).sort(), ['chat-a', 'chat-b', 'chat-z'], 'the server’s whole state, another device’s mark too')

  const undoing = done.setManyDone(['chat-a', 'chat-b'], false)
  assert.deepEqual(Object.keys(done.doneAtByThreadId.value), ['chat-z'], 'the undo shows at once, for exactly those chats')
  const undo = await server.next()
  assert.deepEqual(undo.body, { threadIds: ['chat-a', 'chat-b'], done: false })
  undo.answer(200, { doneAtByThreadId: { 'chat-z': '2026-12-11T02:00:00.000Z' } })
  await undoing
  assert.deepEqual(Object.keys(done.doneAtByThreadId.value), ['chat-z'])
})

test('a refused list puts back only its own chats, old marks included, and keeps a change made meanwhile', async () => {
  const server = serverStub()
  const { useThreadDone } = await loadFresh('../src/composables/useThreadDone.ts')
  const done = useThreadDone()
  const seeding = done.setDone('chat-a', true)
  ;(await server.next()).answer(200, { doneAtByThreadId: { 'chat-a': '2026-12-12T01:00:00.000Z' } })
  await seeding

  const marking = done.setManyDone(['chat-a', 'chat-b'], true)
  const batch = await server.next()
  const single = done.setDone('chat-c', true)
  const meanwhile = await server.next()
  batch.answer(500)
  await assert.rejects(marking)
  assert.equal(done.doneAtByThreadId.value['chat-a'], '2026-12-12T01:00:00.000Z', 'the earlier mark comes back')
  assert.equal(done.doneAtByThreadId.value['chat-b'], undefined, 'a chat that had none has none again')
  assert.ok(done.doneAtByThreadId.value['chat-c'], 'the change made meanwhile stays')
  meanwhile.answer(200, { doneAtByThreadId: { 'chat-a': '2026-12-12T01:00:00.000Z', 'chat-c': '2026-12-12T03:00:00.000Z' } })
  await single
  assert.equal(done.doneAtByThreadId.value['chat-c'], '2026-12-12T03:00:00.000Z')
})

// --- Last replies looked up for the inbox --------------------------------------------

/** The next request within a second (the lookup waits for rows to settle first), or undefined. */
async function nextRequest(server) {
  for (let tries = 0; tries < 40 && server.calls.length === 0; tries++) await new Promise((resolve) => setTimeout(resolve, 10))
  return server.calls.shift()
}

const askedIds = (request) => new URL(request.url, 'http://localhost').searchParams.get('ids').split(',')
const rows = (...ids) => ids.map((id) => { const [threadId, activityAt = 't1'] = id.split('@'); return { threadId, activityAt } })

test('the inbox asks about its rows once they settle, in one request, then only about new or changed rows', async () => {
  const server = serverStub()
  const { useThreadOutcomes } = await loadFresh('../src/composables/useThreadOutcomes.ts')
  const lookup = useThreadOutcomes()
  lookup.want(rows('a', 'b'))
  lookup.want(rows('a', 'b', 'c'))
  const first = await nextRequest(server)
  assert.deepEqual([first.method, new URL(first.url, 'http://localhost').pathname, askedIds(first)], ['GET', '/codex-api/thread-outcomes', ['a', 'b', 'c']], 'rows arriving in a burst share one request')
  first.answer(200, { outcomes: { a: { body: 'Fixed it.', completedAt: '2026-12-12T08:00:00.000Z' }, b: { body: '', completedAt: '' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(lookup.outcomes.value, { a: { body: 'Fixed it.', completedAt: '2026-12-12T08:00:00.000Z' } }, 'an empty reply is no outcome')

  lookup.want(rows('a', 'b', 'c'))
  lookup.want([])
  lookup.want(rows('a', 'b', 'c'))
  assert.equal(await nextRequest(server), undefined, 'the same rows again, as when the inbox reopens, ask nothing')

  lookup.want(rows('a', 'b', 'c', 'd', 'e'))
  const more = await nextRequest(server)
  assert.deepEqual(askedIds(more), ['d', 'e'], '"Show more" asks only about the new rows')
  more.answer(200, { outcomes: { d: { body: 'Done.', completedAt: '' } } })

  lookup.want(rows('a@t2', 'b', 'c', 'd', 'e'))
  const changed = await nextRequest(server)
  assert.deepEqual(askedIds(changed), ['a'], 'a chat with new activity is asked again')
  changed.answer(200, { outcomes: { a: { body: 'Fixed it again.', completedAt: '' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(Object.fromEntries(Object.entries(lookup.outcomes.value).map(([id, outcome]) => [id, outcome.body])), { a: 'Fixed it again.', d: 'Done.' })
})

test('more than 40 rows ask in batches of 40', async () => {
  const server = serverStub()
  const { useThreadOutcomes } = await loadFresh('../src/composables/useThreadOutcomes.ts')
  const lookup = useThreadOutcomes()
  lookup.want(rows(...Array.from({ length: 45 }, (_, index) => `chat-${String(index)}`)))
  const first = await nextRequest(server)
  assert.equal(askedIds(first).length, 40)
  first.answer(200, { outcomes: {} })
  const second = await nextRequest(server)
  assert.deepEqual(askedIds(second), ['chat-40', 'chat-41', 'chat-42', 'chat-43', 'chat-44'])
  second.answer(200, { outcomes: {} })
})

test('a failed lookup leaves the rows alone and waits a minute before asking again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 12, 9) })
  const server = serverStub()
  const { useThreadOutcomes, OUTCOME_RETRY_MS } = await loadFresh('../src/composables/useThreadOutcomes.ts')
  const lookup = useThreadOutcomes()
  lookup.want(rows('a'))
  ;(await nextRequest(server)).answer(404)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(lookup.outcomes.value, {}, 'a server without the lookup changes nothing')

  lookup.want(rows('a', 'b'))
  assert.equal(await nextRequest(server), undefined, 'no request while the wait lasts')
  t.mock.timers.tick(OUTCOME_RETRY_MS)
  lookup.want(rows('a', 'b', 'c'))
  const retry = await nextRequest(server)
  assert.deepEqual(askedIds(retry), ['a', 'b', 'c'], 'after the wait the chats are asked about again')
  retry.answer(200, { outcomes: {} })
})

test("the page keeps who ticked a task off, a chat's queue and work here, and shows a tick or a start as the server makes it", async () => {
  const queued = { byThreadId: 'chat-c', reason: 'after the builders finish' }
  const { server, todos } = await seededTodos([
    todo('done', { completedAtIso: '2026-12-12T02:00:00.000Z', completedBy: { kind: 'chat', threadId: 'chat-t' } }),
    todo('queued', { queued }),
    todo('here', { threadId: 'chat-c', runHere: true }),
    todo('old', { completedAtIso: '2026-12-12T02:00:00.000Z' }),
  ])
  const find = (id) => todos.todos.value.find((item) => item.id === id)
  assert.deepEqual([find('done').completedBy, find('queued').queued, find('here').runHere], [{ kind: 'chat', threadId: 'chat-t' }, queued, true])
  assert.deepEqual(['completedBy' in find('old'), 'queued' in find('old'), 'runHere' in find('old')], [false, false, false], 'an older server sends none, and none is made up')

  const ticking = todos.updateTodo('queued', { completed: true })
  const tick = await server.next()
  assert.deepEqual([find('queued').completedBy, 'queued' in find('queued')], [{ kind: 'user' }, false], 'ticked here: done by Jo, off the queue, at once')
  const ticked = todo('queued', { completedAtIso: '2026-12-12T03:00:00.000Z', completedBy: { kind: 'user' } })
  tick.answer(200, { todo: ticked, todos: [ticked, todo('here', { threadId: 'chat-c', runHere: true })] })
  await ticking
  const starting = todos.updateTodo('here', { threadId: 'chat-new' })
  const start = await server.next()
  assert.equal('runHere' in find('here'), false, 'a chat of its own ends work here')
  start.answer(200, { todo: todo('here', { threadId: 'chat-new' }), todos: [todo('here', { threadId: 'chat-new' })] })
  await starting
})

test("the page keeps a task's line, its wait for review and whether it is the user's own, and clearing it ends the wait at once", async () => {
  const line = { text: 'Your unsubscribe reply to Citibank is ready to send', atIso: '2026-12-12T02:00:00.000Z' }
  const { server, todos } = await seededTodos([
    todo('ready', { threadId: 'chat-1', suggestedByThreadId: 'chat-c', readyAtIso: '2026-12-12T02:00:00.000Z', headline: line }),
    todo('bill', { suggestedByThreadId: 'chat-c', userDoes: true }),
    todo('odd', { headline: { text: 'No time' }, readyAtIso: '2026-12-12T02:00:00.000Z', completedAtIso: '2026-12-12T03:00:00.000Z', userDoes: 'yes' }),
  ])
  const byId = (id) => todos.todos.value.find((item) => item.id === id)
  assert.deepEqual([byId('ready').headline, byId('ready').readyAtIso, byId('bill').userDoes], [line, '2026-12-12T02:00:00.000Z', true])
  assert.deepEqual([byId('odd').headline, byId('odd').readyAtIso, byId('odd').userDoes], [undefined, undefined, undefined], 'a line with no time, a done task waiting, and a userDoes that is not true are left out')

  const clearing = todos.updateTodo('ready', { completed: true })
  const request = await server.next()
  assert.deepEqual([Boolean(byId('ready').completedAtIso), byId('ready').readyAtIso, byId('ready').headline], [true, undefined, line], 'cleared at once, keeping its line')
  request.answer(200, { todo: byId('ready'), todos: todos.todos.value })
  await clearing
})
