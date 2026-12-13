import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, so they share one copy of each class, as they do in the server. */
async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { createMadeReader, createMadeRoutes, madeAskMessage, madePlanOfChannel, madePlanOfTodo, repeatRunChats, TodoStore } = await loadModules(
  '../src/server/madeFiles.ts',
  '../src/server/madeRoutes.ts',
  '../src/server/todoStore.ts',
)

const SECONDS = Date.parse('2026-12-12T09:00:00.000Z') / 1000
const add = (path) => ({ path, kind: { type: 'add' }, diff: '' })
const turn = (index, paths) => ({
  id: `turn-${String(index)}`,
  status: 'completed',
  startedAt: SECONDS + index * 60 - 30,
  completedAt: SECONDS + index * 60,
  items: [{ type: 'fileChange', id: `item-${String(index)}`, status: 'completed', changes: paths.map(add) }],
})
const chat = (id, cwd, index, paths) => ({ id, cwd, updatedAt: index, status: { type: 'idle' }, turns: [turn(index, paths)] })

/** Waits for a check that a background write makes true, rather than racing it. */
async function eventually(check) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await check()
    } catch (error) {
      if (attempt >= 50) throw error
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}

/**
 * The Made routes as the bridge mounts them, over a project two tasks and a channel worked in: the
 * daily task's chat now (run-2) and its earlier run (run-1), the trip task worked on in the channel's
 * chat, and the channel's own files. Sends go to `sent`; a chat in `failing` refuses them.
 */
async function setUp(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codexui-made-ask-')))
  // node:test runs after-hooks in the order they were added: the server closes before the folder goes.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(base, { recursive: true, force: true })
  })
  const project = join(base, 'project')
  for (const name of ['monday.md', 'tuesday.md', 'plan.md', 'trip.html', 'renders/cars.png']) {
    await mkdir(dirname(join(project, name)), { recursive: true })
    await writeFile(join(project, name), `# ${name}\n`)
  }
  const threads = {
    'run-1': chat('run-1', project, 1, [join(project, 'monday.md')]),
    'run-2': chat('run-2', project, 2, [join(project, 'tuesday.md')]),
    'channel-chat': chat('channel-chat', project, 3, [join(project, 'plan.md'), join(project, 'trip.html')]),
  }
  const store = new TodoStore({ stateFilePath: join(base, 'codexui-todos.json'), now: () => new Date('2026-12-12T10:00:00.000Z') })
  const { todo: daily } = await store.create({ text: 'Write the daily list', note: null, cwd: project, dueAtIso: null, suggestedByThreadId: 'channel-chat', channelId: 'ch_trip' })
  await store.update(daily.id, { threadId: 'run-2', made: [{ label: 'Car chart', detail: 'Rendered', link: { kind: 'file', target: join(project, 'renders', 'cars.png') }, atIso: null, byThreadId: 'run-1' }] })
  const { todo: trip } = await store.create({ text: 'Plan the trip', note: null, cwd: project, dueAtIso: null, channelId: 'ch_trip' })
  // Worked on in the channel's chat, which listed the task's result: the chat's other files are not the task's.
  await store.update(trip.id, { threadId: 'channel-chat', runHere: true, completed: true, made: [{ label: 'Trip plan', detail: null, link: { kind: 'file', target: join(project, 'plan.md') }, atIso: null, byThreadId: 'channel-chat' }] })
  const { todo: unstarted } = await store.create({ text: 'Not started', note: null, cwd: project, dueAtIso: null, made: [{ label: null, detail: null, link: { kind: 'url', target: 'https://example.com/' }, atIso: null, byThreadId: null }] })
  const snapshot = { schedules: [{ id: 's-daily', owner: { kind: 'task', todoId: daily.id } }], runs: [{ scheduleId: 's-daily', threadId: 'run-1' }, { scheduleId: 's-daily', threadId: 'run-2' }] }
  const channel = { id: 'ch_trip', threadId: 'channel-chat', cwd: project }

  const sent = []
  const failing = new Set()
  const reopened = []
  const routes = createMadeRoutes({
    reader: createMadeReader({
      readThread: async (threadId, includeTurns) => {
        const thread = threads[threadId]
        if (!thread) throw new Error(`thread ${threadId} not found`)
        return { thread: includeTurns ? thread : { ...thread, turns: [] } }
      },
      worktreesRoot: join(base, 'worktrees'),
    }),
    todoPlan: async (todoId) => {
      const todo = (await store.list()).find((entry) => entry.id === todoId)
      return todo ? madePlanOfTodo(todo, repeatRunChats(snapshot).get(todo.id)) : null
    },
    channelPlan: async (channelId) => (channelId === channel.id ? madePlanOfChannel(channel, await store.list(), repeatRunChats(snapshot)) : null),
    // As the bridge wires it: the store says whether a task is done and opens it again.
    ask: {
      send: async (threadId, text) => {
        if (failing.has(threadId)) throw new Error('Claude was too busy to answer (error 529).')
        sent.push({ threadId, text })
      },
      isDone: async (todoId) => Boolean((await store.list()).find((todo) => todo.id === todoId)?.completedAtIso),
      reopen: async (todoId) => {
        reopened.push(todoId)
        await store.update(todoId, { completed: false })
      },
      chatTitle: async (threadId) => ({ 'run-1': 'Daily list, Mon', 'run-2': 'Daily list, Tue', 'channel-chat': 'Trip' })[threadId] ?? '',
    },
  })
  const server = createServer((req, res) => {
    routes(req, res, new URL(req.url, 'http://localhost')).then((handled) => {
      if (!handled) res.writeHead(404).end('not a made route')
    }, (error) => res.writeHead(500).end(String(error)))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise((resolve) => server.close(resolve)))
  const origin = `http://127.0.0.1:${String(server.address().port)}`

  const list = async (query) => (await (await fetch(`${origin}/codex-api/made?${query}`)).json()).data.items
  const ask = async (body, init = {}) => {
    const response = await fetch(`${origin}/codex-api/made/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      ...init,
    })
    return [response.status, await response.json()]
  }
  return { store, project, daily, trip, unstarted, sent, failing, reopened, list, ask }
}

test("asking for a change sends Jo's words to the chat that made the file, as his own message headed with its name and place", async (t) => {
  const { daily, project, sent, reopened, list, ask, store } = await setUp(t)
  const items = await list(`todo=${daily.id}`)
  const monday = items.find((item) => item.label === 'monday.md')

  assert.deepEqual(await ask({ todoId: daily.id, itemId: monday.id, text: '  Put the urgent ones first.  ' }), [200, {
    data: { threadId: 'run-1', chatTitle: 'Daily list, Mon', todoId: daily.id, reopened: false },
  }])
  assert.deepEqual(sent, [{ threadId: 'run-1', text: `Change “monday.md” (${join(project, 'monday.md')}): Put the urgent ones first.` }], "to the earlier run's chat that made it, not the task's chat now")
  assert.deepEqual(reopened, [], 'an open task stays as it is')
  assert.equal((await store.list()).find((todo) => todo.id === daily.id).completedAtIso, null)

  const chart = items.find((item) => item.label === 'Car chart')
  await ask({ todoId: daily.id, itemId: chart.id, text: 'Make the bars blue.' })
  assert.deepEqual(sent.at(-1), { threadId: 'run-1', text: `Change “Car chart” (${join(project, 'renders', 'cars.png')}): Make the bars blue.` }, 'a listed file goes to the chat that listed it')
  assert.equal(madeAskMessage({ label: 'Trip page', path: '', url: 'https://trip.example.com/' }, 'Add the dates.'), 'Change “Trip page” (https://trip.example.com/): Add the dates.')
})

test('asking about a done task opens it again; one from a channel goes to the chat that made it', async (t) => {
  const { trip, project, sent, reopened, list, ask, store } = await setUp(t)
  const items = await list('channel=ch_trip')
  const page = items.find((item) => item.label === 'trip.html')
  assert.equal(page.todoId, null, "in the channel's list, its chat's files are its own")

  assert.deepEqual(await ask({ channelId: 'ch_trip', itemId: page.id, text: 'Add the ski days.' }), [200, { data: { threadId: 'channel-chat', chatTitle: 'Trip', todoId: null, reopened: false } }])
  assert.deepEqual(sent, [{ threadId: 'channel-chat', text: `Change “trip.html” (${join(project, 'trip.html')}): Add the ski days.` }])
  assert.deepEqual(reopened, [], 'a channel chat\'s own file belongs to no task')

  const tripItems = await list(`todo=${trip.id}`)
  assert.deepEqual(tripItems.map((item) => item.label), ['Trip plan'], "a task worked on in the channel's chat lists only what it listed")
  const plan = tripItems[0]
  assert.deepEqual(await ask({ todoId: trip.id, itemId: plan.id, text: 'Use 24-hour times.' }), [200, { data: { threadId: 'channel-chat', chatTitle: 'Trip', todoId: trip.id, reopened: true } }])
  assert.deepEqual(reopened, [trip.id])
  await eventually(async () => assert.equal((await store.list()).find((todo) => todo.id === trip.id).completedAtIso, null))
})

test('an ask takes ids only: unknown ids and other lists are refused, a path means nothing, and nothing is sent', async (t) => {
  const { daily, trip, unstarted, sent, failing, reopened, list, ask, store } = await setUp(t)
  const items = await list(`todo=${daily.id}`)
  const tuesday = items.find((item) => item.label === 'tuesday.md')
  const tripFile = (await list(`todo=${trip.id}`))[0]

  const refused = {
    'unknown item': await ask({ todoId: daily.id, itemId: 'not-an-id', text: 'x' }),
    "another task's item": await ask({ todoId: daily.id, itemId: tripFile.id, text: 'x' }),
    'a path for the item': await ask({ todoId: daily.id, itemId: '/etc/hosts', path: '/etc/hosts', text: 'x' }),
    'unknown task': await ask({ todoId: 'gone', itemId: tuesday.id, text: 'x' }),
    'unknown channel': await ask({ channelId: 'ch_gone', itemId: tuesday.id, text: 'x' }),
    'a chat for the list': await ask({ threadId: 'run-2', itemId: tuesday.id, text: 'x' }),
    'task and channel': await ask({ todoId: daily.id, channelId: 'ch_trip', itemId: tuesday.id, text: 'x' }),
    'no words': await ask({ todoId: daily.id, itemId: tuesday.id, text: '   ' }),
    'too many words': await ask({ todoId: daily.id, itemId: tuesday.id, text: 'x'.repeat(8001) }),
    'far too many bytes': await ask({ todoId: daily.id, itemId: tuesday.id, text: 'é'.repeat(40_000) }),
    'not JSON': await ask('{"todoId":'),
  }
  assert.deepEqual(Object.fromEntries(Object.entries(refused).map(([name, [status]]) => [name, status])), {
    'unknown item': 404,
    "another task's item": 404,
    'a path for the item': 404,
    'unknown task': 404,
    'unknown channel': 404,
    'a chat for the list': 400,
    'task and channel': 400,
    'no words': 400,
    'too many words': 400,
    'far too many bytes': 413,
    'not JSON': 400,
  })
  assert.deepEqual(refused['unknown item'][1], { error: 'That file is not in the list.' })
  assert.deepEqual(refused['no words'][1], { error: 'Say what to change.' })

  const page = (await list(`todo=${unstarted.id}`))[0]
  assert.deepEqual(await ask({ todoId: unstarted.id, itemId: page.id, text: 'Change the title.' }), [409, { error: 'No chat has worked on this task yet, so there is no one to ask. Start the task first.' }])

  failing.add('run-2')
  await store.update(daily.id, { completed: true })
  assert.deepEqual(await ask({ todoId: daily.id, itemId: tuesday.id, text: 'Shorter, please.' }), [502, { error: 'Couldn’t send your change to its chat: Claude was too busy to answer (error 529).' }])
  assert.notEqual((await store.list()).find((todo) => todo.id === daily.id).completedAtIso, null, 'a change that did not go out opens nothing')
  assert.deepEqual([sent, reopened], [[], []])
})

test('the ask route answers POST only', async (t) => {
  const { daily, list, ask } = await setUp(t)
  const [item] = await list(`todo=${daily.id}`)
  assert.deepEqual(await ask(undefined, { method: 'GET', body: undefined, headers: {} }), [405, { error: 'Use POST.' }])
  assert.equal((await ask({ todoId: daily.id, itemId: item.id, text: 'Fine.' }))[0], 200)
})
