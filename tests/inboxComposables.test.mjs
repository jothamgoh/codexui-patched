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
