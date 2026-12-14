import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { parse } from 'vue/compiler-sfc'

const root = fileURLToPath(new URL('..', import.meta.url))

// Each test gets its own copy of the composables, whose state is shared by the whole page, with Vue in the same bundle.
let copies = 0
async function loadKit() {
  const { outputFiles } = await build({
    stdin: {
      contents: [
        "export { useTasksUndo } from './src/components/content/tasks/useTasksUndo.ts'",
        "export { useTodos } from './src/composables/useTodos.ts'",
        "export { UNDO_NOTE_MS } from './src/utils/inboxCards.ts'",
        "export { createRenderer, defineComponent } from 'vue'",
      ].join('\n'),
      resolveDir: root,
      sourcefile: 'tasks-undo-kit.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    banner: { js: `// copy ${String(++copies)}` },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

function todo(id, overrides = {}) {
  return { id, text: `Task ${id}`, note: null, createdAtIso: '2026-12-14T01:00:00.000Z', updatedAtIso: '2026-12-14T01:00:00.000Z', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, suggestedByThreadId: null, follow: false, steps: [], updates: [], resources: [] }
}

/** The server: Tasks' to-dos and an empty inbox. Answers at once, and keeps every change asked of it. */
function server(list) {
  const changes = []
  let inboxVersion = 1
  const inbox = () => ({ schemaVersion: 1, version: inboxVersion++, updatedAtIso: '2026-12-14T01:00:00.000Z', items: [] })
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const path = String(url)
    const reply = (data) => new Response(JSON.stringify({ data }), { status: 200 })
    if (method === 'GET') return reply(path === '/codex-api/inbox' ? inbox() : { todos: list })
    changes.push(`${method} ${path}${init.body ? ` ${init.body}` : ''}`)
    const id = decodeURIComponent(path.split('/').at(-1))
    if (method === 'DELETE') {
      list = list.filter((item) => item.id !== id)
      return reply({ todos: list })
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(init.body)
      list = list.map((item) => item.id === id ? { ...item, completedAtIso: patch.dismissed ? '2026-12-14T02:00:00.000Z' : null } : item)
      return reply({ todo: list.find((item) => item.id === id), todos: list })
    }
    return reply(inbox())
  }
  return changes
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

/** A page with Tasks on it, as the app runs it: the composables listen for the page going away. */
async function tasksScreen(t, list) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.window = new EventTarget()
  // Vue's DOM runtime makes a <template> as it loads.
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible', createElement: () => ({}) })
  t.after(() => { delete globalThis.window; delete globalThis.document })
  const changes = server(list)
  const kit = await loadKit()
  const errors = []
  const renderer = kit.createRenderer({
    createElement: (tag) => ({ tag, children: [] }),
    createText: (text) => ({ text }),
    createComment: (text) => ({ comment: text }),
    setText: () => {},
    setElementText: () => {},
    insert: (child, parent) => { parent.children.push(child) },
    remove: () => {},
    parentNode: () => null,
    nextSibling: () => null,
    patchProp: () => {},
  })
  /** Tasks on screen: its note, and leaving it. */
  const open = () => {
    let tasks
    const app = renderer.createApp(kit.defineComponent({
      setup() {
        tasks = kit.useTasksUndo((cause, fallback) => errors.push(cause instanceof Error ? cause.message : fallback))
        return () => null
      },
    }))
    app.mount({ tag: 'root', children: [] })
    return { tasks, leave: () => app.unmount() }
  }
  await kit.useTodos().refresh()
  await settle()
  return { kit, changes, errors, open, todos: () => kit.useTodos().todos.value.map((item) => item.id) }
}

test('Delete on a row takes the task off the list at once, says “Deleted …” with Undo, and Undo sends nothing', async (t) => {
  const page = await tasksScreen(t, [todo('a'), todo('b')])
  const { tasks } = page.open()
  tasks.deleteLater('a', 'Call the bank')
  assert.equal(tasks.deletingId.value, 'a', 'the list leaves the row out at once')
  assert.equal(tasks.offer.value.message, 'Deleted “Call the bank”')
  t.mock.timers.tick(3000)
  await settle()
  assert.deepEqual(page.changes, [], 'the server hears nothing yet, so the task’s chat runs on')

  tasks.undo()
  assert.equal(tasks.deletingId.value, null, 'Undo brings the row back')
  assert.equal(tasks.offer.value, null)
  t.mock.timers.tick(60_000)
  tasks.expire()
  await settle()
  assert.deepEqual(page.changes, [], 'and the server never hears of it')
  assert.deepEqual(page.todos(), ['a', 'b'])
})

test('the delete reaches the server once the note’s time is up, once', async (t) => {
  const page = await tasksScreen(t, [todo('a'), todo('b'), todo('c')])
  const { tasks } = page.open()
  tasks.deleteLater('a', 'Call the bank')
  t.mock.timers.tick(page.kit.UNDO_NOTE_MS - 1)
  await settle()
  assert.deepEqual(page.changes, [], 'not while Undo is on offer')
  t.mock.timers.tick(1)
  await settle()
  assert.deepEqual(page.changes, ['DELETE /codex-api/todos/a'])
  assert.deepEqual([tasks.offer.value, tasks.deletingId.value], [null, null], 'the note goes with it')
  tasks.expire()
  t.mock.timers.tick(60_000)
  await settle()
  assert.deepEqual(page.changes, ['DELETE /codex-api/todos/a'], 'once, though the note’s own time runs out too')
  assert.deepEqual(page.todos(), ['b', 'c'])

  tasks.deleteLater('b', 'Pay the bill')
  tasks.expire()
  await settle()
  assert.deepEqual(page.changes, ['DELETE /codex-api/todos/a', 'DELETE /codex-api/todos/b'], 'the note running out sends it too')
  assert.deepEqual(page.errors, [])
})

test('a second delete sends the first at once; a dismiss or a decision answered on its row takes the note the same way', async (t) => {
  const page = await tasksScreen(t, [todo('a'), todo('b'), todo('c'), todo('idea')])
  const { tasks } = page.open()
  tasks.deleteLater('a', 'Call the bank')
  tasks.deleteLater('b', 'Pay the bill')
  await settle()
  assert.deepEqual(page.changes, ['DELETE /codex-api/todos/a'], 'the first is finished, not lost')
  assert.deepEqual([tasks.deletingId.value, tasks.offer.value.message], ['b', 'Deleted “Pay the bill”'])

  await tasks.dismiss('idea', 'Compare winter cars')
  assert.deepEqual(page.changes.slice(1), ['DELETE /codex-api/todos/b', 'PATCH /codex-api/todos/idea {"dismissed":true}'], 'the waiting delete goes first')
  assert.equal(tasks.offer.value.message, 'Dismissed “Compare winter cars”')

  tasks.deleteLater('c', 'Renew the passport')
  assert.equal(tasks.offer.value.message, 'Deleted “Renew the passport”', 'the dismissed idea stays dismissed')
  tasks.choose({ id: 'ibx_a', title: 'Which database?' }, 'Postgres')
  await settle()
  assert.deepEqual(page.changes.slice(3), ['DELETE /codex-api/todos/c'], 'an answer chosen on a row sends the delete waiting')
  assert.equal(tasks.offer.value.message, 'Chose “Postgres”')
  assert.equal(tasks.deletingId.value, null)
  t.mock.timers.tick(5000)
  await settle()
  assert.deepEqual(page.changes.slice(4), ['POST /codex-api/inbox/ibx_a/answer {"verdict":"choose","choice":"Postgres"}'])
  assert.deepEqual(page.todos(), ['idea'])
})

test('leaving Tasks sends a delete still waiting, and so does the page going away', async (t) => {
  const page = await tasksScreen(t, [todo('a'), todo('b'), todo('c')])
  const first = page.open()
  first.tasks.deleteLater('a', 'Call the bank')
  first.leave()
  await settle()
  assert.deepEqual(page.changes, ['DELETE /codex-api/todos/a'], 'Tasks closing sends it')

  const second = page.open()
  second.tasks.deleteLater('b', 'Pay the bill')
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  assert.deepEqual(page.changes.slice(1), ['DELETE /codex-api/todos/b'], 'the page going away sends it')

  second.tasks.deleteLater('c', 'Renew the passport')
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.deepEqual(page.changes.slice(2), ['DELETE /codex-api/todos/c'], 'and so does the app going to the background')
  second.leave()
  await settle()
  assert.equal(page.changes.length, 3, 'nothing twice')
})

test('Tasks deletes from a row only through the note: it leaves the task waiting out of its list, and never deletes at once', () => {
  const source = readFileSync(`${root}src/components/content/tasks/TasksScreen.vue`, 'utf8')
  const template = parse(source).descriptor.template.content
  assert.doesNotMatch(source, /removeTodo/u, 'a row never deletes at once')
  assert.match(source, /todos: deletingId\.value \? todos\.value\.filter\(\(todo\) => todo\.id !== deletingId\.value\) : todos\.value,/u, 'the row leaves the list while Undo lasts')
  assert.match(template, /<TodoRow[\s\S]*?@delete="deleteTodo\(entry\.row\)"[\s\S]*?\/>/u)
  assert.match(source, /function deleteTodo\(row: TaskRow\): void \{[^}]*deleteLater\(todo\.id, row\.title\)/u)
  assert.match(template, /<InboxUndoToast class="tasks-bottom-undo" :offer="undoOffer" @undo="undo" @expire="onUndoExpired" \/>/u, 'its note is the foot’s Undo strip')
})
