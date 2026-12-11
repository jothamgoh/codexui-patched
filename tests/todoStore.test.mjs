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

const {
  MAX_TODOS,
  MAX_TODO_NOTE_LENGTH,
  MAX_TODO_TEXT_LENGTH,
  TodoInputError,
  TodoStore,
  parseNewTodo,
  parseTodoPatch,
} = await loadModule('../src/server/todoStore.ts')

/** A clock that moves one second per reading, from a fixed start. */
function tickingClock(startIso = '2026-12-12T09:00:00.000Z') {
  let next = Date.parse(startIso)
  return () => {
    const now = new Date(next)
    next += 1000
    return now
  }
}

const at = (seconds) => new Date(Date.parse('2026-12-12T09:00:00.000Z') + seconds * 1000).toISOString()
const draft = (text, fields = {}) => ({ text, note: null, cwd: null, dueAtIso: null, ...fields })

async function scratchFile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-todos-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, stateFilePath: join(directory, 'codexui-todos.json') }
}

/** A stored to-do as the store writes it. */
function storedTodo(id, fields = {}) {
  return {
    id, text: `To-do ${id}`, note: null, createdAtIso: at(0), updatedAtIso: at(0),
    completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, ...fields,
  }
}

test('adds, edits, completes and deletes to-dos, and keeps them across a reload', async (t) => {
  const { directory, stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })

  const first = await store.create(draft('Sign in at the Mac', { note: 'Claude is signed out.', cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z' }))
  assert.match(first.todo.id, /^[0-9a-f-]{36}$/u)
  assert.deepEqual(first.todo, {
    id: first.todo.id, text: 'Sign in at the Mac', note: 'Claude is signed out.', createdAtIso: at(0), updatedAtIso: at(0),
    completedAtIso: null, threadId: null, cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z',
  })
  const second = await store.create(draft('Renew the domain'))
  assert.deepEqual(second.todos.map((todo) => todo.text), ['Renew the domain', 'Sign in at the Mac'], 'newest first')

  const edited = await store.update(first.todo.id, { text: 'Sign in on the Mac mini', note: null, dueAtIso: null, threadId: 'chat-1' })
  assert.equal(edited.todo.text, 'Sign in on the Mac mini')
  assert.equal(edited.todo.note, null)
  assert.equal(edited.todo.dueAtIso, null)
  assert.equal(edited.todo.threadId, 'chat-1')
  assert.equal(edited.todo.cwd, '/work/app', 'fields the patch leaves out stay')
  assert.equal(edited.todo.updatedAtIso, at(2))

  const completed = await store.update(first.todo.id, { completed: true })
  assert.equal(completed.todo.completedAtIso, at(3))
  const completedAgain = await store.update(first.todo.id, { completed: true })
  assert.equal(completedAgain.todo.completedAtIso, at(3), 'completing again keeps the first completion time')
  assert.equal(completedAgain.todo.updatedAtIso, at(3), 'and saves nothing')
  assert.equal((await store.update(first.todo.id, { completed: false })).todo.completedAtIso, null)

  const removed = await store.delete(second.todo.id)
  assert.equal(removed.todo.text, 'Renew the domain')
  assert.deepEqual(removed.todos.map((todo) => todo.id), [first.todo.id])

  const reloaded = await new TodoStore({ stateFilePath }).list()
  assert.deepEqual(reloaded, removed.todos)
  assert.equal((await stat(stateFilePath)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(directory), ['codexui-todos.json'], 'no temporary files are left behind')
})

test('unknown ids change nothing, and reading creates no file', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath })

  assert.deepEqual(await store.list(), [])
  assert.equal(await store.update('missing', { completed: true }), null)
  assert.equal(await store.delete('missing'), null)
  await assert.rejects(access(stateFilePath), { code: 'ENOENT' })
})

test('parses new to-dos and patches strictly', () => {
  assert.deepEqual(parseNewTodo({ text: '  Pay the bill  ', note: '  ', cwd: ' /work/app ', dueAtIso: '2026-12-14T09:00:00+08:00', extra: 1 }), {
    text: 'Pay the bill', note: null, cwd: '/work/app', dueAtIso: '2026-12-14T01:00:00.000Z',
  })
  assert.deepEqual(parseNewTodo({ text: 'Pay', note: null, cwd: null, dueAtIso: null }), draft('Pay'))
  assert.equal(parseNewTodo({ text: 'x'.repeat(MAX_TODO_TEXT_LENGTH) }).text.length, MAX_TODO_TEXT_LENGTH)
  assert.equal(parseNewTodo({ text: 'x', note: 'n'.repeat(MAX_TODO_NOTE_LENGTH) }).note.length, MAX_TODO_NOTE_LENGTH)
  assert.equal(parseNewTodo({ text: 'x', dueAtIso: '2026-12-14T09:00Z' }).dueAtIso, '2026-12-14T09:00:00.000Z')

  for (const bad of [
    null, [], 'text', {}, { text: '   ' }, { text: 7 }, { text: 'x'.repeat(MAX_TODO_TEXT_LENGTH + 1) },
    { text: 'x', note: 'n'.repeat(MAX_TODO_NOTE_LENGTH + 1) }, { text: 'x', note: 5 }, { text: 'x', cwd: ['/work'] },
    { text: 'x', dueAtIso: 'tomorrow' }, { text: 'x', dueAtIso: '2026-12-14' }, { text: 'x', dueAtIso: '2026-12-14T09:00:00' },
    { text: 'x', dueAtIso: '2026-02-31T09:00:00Z' }, { text: 'x', dueAtIso: '2026-12-14T24:00:00Z' }, { text: 'x', dueAtIso: 1797123600000 },
  ]) {
    assert.throws(() => parseNewTodo(bad), TodoInputError, JSON.stringify(bad))
  }

  assert.deepEqual(parseTodoPatch({}), {})
  assert.deepEqual(parseTodoPatch({ id: 'ignored', completed: false, threadId: ' chat-1 ', cwd: '', dueAtIso: '' }), {
    completed: false, threadId: 'chat-1', cwd: null, dueAtIso: null,
  })
  assert.deepEqual(parseTodoPatch({ text: ' New ', note: ' Why ' }), { text: 'New', note: 'Why' })
  for (const bad of [null, [], { completed: 'yes' }, { text: '' }, { text: null }, { note: 'n'.repeat(MAX_TODO_NOTE_LENGTH + 1) }, { threadId: 3 }, { dueAtIso: 'soon' }]) {
    assert.throws(() => parseTodoPatch(bad), TodoInputError, JSON.stringify(bad))
  }
})

test('serializes concurrent adds and edits without losing any', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const { todo: target } = await store.create(draft('Target'))

  await Promise.all([
    ...Array.from({ length: 30 }, (_, index) => store.create(draft(`Task ${index}`))),
    store.update(target.id, { note: 'Edited while others were added' }),
    store.update(target.id, { completed: true }),
  ])

  const todos = await new TodoStore({ stateFilePath }).list()
  assert.equal(todos.length, 31)
  assert.equal(new Set(todos.map((todo) => todo.id)).size, 31)
  const saved = todos.find((todo) => todo.id === target.id)
  assert.equal(saved.note, 'Edited while others were added')
  assert.notEqual(saved.completedAtIso, null)
})

test('refuses a corrupt file instead of overwriting it', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath })

  for (const corrupt of ['{"todos": [', '[]', '{}', '{"todos": {}}']) {
    await writeFile(stateFilePath, corrupt)
    await assert.rejects(store.list(), /codexui-todos\.json is not valid to-do state/u)
    await assert.rejects(store.create(draft('Lost?')), /not valid to-do state/u)
    assert.equal(await readFile(stateFilePath, 'utf8'), corrupt)
  }
})

test('loads valid entries newest first, each id once, and drops the rest', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({
    todos: [
      storedTodo('older', { createdAtIso: at(1), note: 7, cwd: '  ' }),
      null,
      { ...storedTodo('no-text'), text: '   ' },
      { ...storedTodo('no-created'), createdAtIso: undefined },
      storedTodo('older', { text: 'Duplicate id' }),
      { ...storedTodo('newer', { createdAtIso: at(5), dueAtIso: at(99) }), updatedAtIso: undefined },
    ],
  }))

  assert.deepEqual(await new TodoStore({ stateFilePath }).list(), [
    storedTodo('newer', { createdAtIso: at(5), updatedAtIso: at(5), dueAtIso: at(99) }),
    storedTodo('older', { createdAtIso: at(1) }),
  ])
})

test(`past ${MAX_TODOS}, drops the to-dos completed longest ago first, then the oldest open ones`, async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const seeded = Array.from({ length: MAX_TODOS }, (_, index) => storedTodo(`todo-${index}`, { createdAtIso: at(-10_000 + index) }))
  seeded[10].completedAtIso = at(-50)
  seeded[20].completedAtIso = at(-90)
  seeded[30].completedAtIso = at(-70)
  await writeFile(stateFilePath, JSON.stringify({ todos: seeded }))
  const store = new TodoStore({ stateFilePath, now: tickingClock() })

  const ids = (todos) => new Set(todos.map((todo) => todo.id))
  let todos = (await store.create(draft('One more'))).todos
  assert.equal(todos.length, MAX_TODOS)
  assert.equal(ids(todos).has('todo-20'), false, 'the to-do completed longest ago goes first')
  todos = (await store.create(draft('And another'))).todos
  assert.equal(ids(todos).has('todo-30'), false)
  assert.equal(ids(todos).has('todo-10'), true)
  assert.equal(ids(todos).has('todo-0'), true, 'open to-dos stay while completed ones remain')

  await store.update('todo-10', { completed: false })
  todos = (await store.create(draft('Third'))).todos
  assert.equal(todos.length, MAX_TODOS)
  assert.equal(ids(todos).has('todo-0'), false, 'with none completed, the oldest open to-do goes')
  assert.equal(todos[0].text, 'Third')

  await writeFile(stateFilePath, JSON.stringify({ todos: [...seeded, storedTodo('extra', { createdAtIso: at(1) })] }))
  assert.equal((await store.list()).length, MAX_TODOS, 'an oversized file loads capped')
})
