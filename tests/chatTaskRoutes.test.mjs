import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

/** The routes and the server modules they meet, from one bundle, so a ChatUnavailableError is the class the routes know. */
async function loadKit() {
  const { outputFiles } = await build({
    stdin: {
      contents: [
        "export { createChatTaskRoutes } from './src/server/chatTaskRoutes.ts'",
        "export { ChatUnavailableError } from './src/server/proactiveChats.ts'",
        "export { createTodoTool } from './src/server/todoTool.ts'",
        "export { TodoStore } from './src/server/todoStore.ts'",
        "export { TASK_BRIEF_LIFECYCLE, TASK_BRIEF_RETITLE } from './src/utils/inboxTasks.ts'",
        "export { titleFromWords } from './src/server/chatTaskRoutes.ts'",
      ].join('\n'),
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      sourcefile: 'chat-task-routes-kit.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { createChatTaskRoutes, ChatUnavailableError, createTodoTool, TodoStore, TASK_BRIEF_LIFECYCLE, TASK_BRIEF_RETITLE, titleFromWords } = await loadKit()

const NOW = '2026-12-12T09:00:00.000Z'

/**
 * Serves the chat-task routes from stores in a temporary folder on a loopback port. Requests the
 * routes leave alone answer 404 `{ unhandled: true }`; thrown errors answer 500, as the bridge's
 * catch-all does with its own status.
 */
async function startServer(t, { channelIds, starts, replyToWorkingChat } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-chat-tasks-'))
  const files = { todos: join(directory, 'codexui-todos.json') }
  const events = []
  const todos = new TodoStore({ stateFilePath: files.todos, now: () => new Date(NOW) })
  const route = createChatTaskRoutes({
    todos,
    emitLocalNotification: (method, params) => events.push({ method, params }),
    ...(channelIds ? { channelExists: async (channelId) => channelIds.includes(channelId) } : {}),
    ...(starts ? { starts: starts(todos) } : {}),
    ...(replyToWorkingChat ? { replyToWorkingChat } : {}),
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
  return { call, events, files, todos }
}

/**
 * Starting tasks from a page through the to-do tool's own start, with Claude chats faked: each start
 * is recorded and answers a new chat id, unless `claudeDown` says why Claude can't run.
 */
function pageStarts(started, { claudeDown = '', folders = { everything: '/work/home', ch_trip: '/work/trip' }, models = {}, readied = [] } = {}) {
  return (store) => {
    const tool = createTodoTool({
      store,
      publish() {},
      readThreadCwd: async () => null,
      taskChats: {
        ready: async () => { if (claudeDown) throw new ChatUnavailableError(claudeDown) },
        checkFolder: async (cwd) => cwd,
        start: async (input) => { started.push(input); return { threadId: `claude-task-${String(started.length)}`, turnId: 'turn-1' } },
        send: async () => undefined,
        chatTitle: async () => '',
      },
    })
    return {
      ready: async () => {
        readied.push('ready')
        if (claudeDown) throw new Error(claudeDown)
      },
      start: (input) => tool.startTask(input),
      // `models`: each model the agents list, with why it can't run now (null when it can).
      modelListed: async (model) => model in models,
      unavailable: async (model) => models[model] ?? null,
      checkFolder: async (cwd) => {
        if (cwd.includes('gone')) throw new Error('No such folder.')
        return cwd
      },
      channelFolder: async (channelId) => folders[channelId ?? 'everything'] ?? null,
    }
  }
}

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
  const long = await call('POST', '/codex-api/todos', { text: 'x'.repeat(2001), note: 'n'.repeat(1001), steps: Array.from({ length: 31 }, (_, index) => `Step ${String(index)}`) })
  assert.equal(long.status, 200, 'text past its limits is shortened, not refused')
  assert.deepEqual([long.body.data.todo.text.length, long.body.data.todo.note.length, long.body.data.todo.steps.length], [2000, 1000, 30])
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

test('PATCH /codex-api/todos moves a task to a channel that exists, or back to Everything', async (t) => {
  const { call, events, files } = await startServer(t, { channelIds: ['ch_0123456789ab'] })
  const { body } = await call('POST', '/codex-api/todos', { text: 'Book the car' })
  const path = `/codex-api/todos/${body.data.todo.id}`

  const moved = await call('PATCH', path, { channelId: 'ch_0123456789ab' })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.data.todo.channelId, 'ch_0123456789ab')
  assert.equal(JSON.parse(await readFile(files.todos, 'utf8')).todos[0].channelId, 'ch_0123456789ab', 'saved')
  assert.deepEqual(events.at(-1).params.todos.map((todo) => todo.channelId ?? null), ['ch_0123456789ab'], 'open pages hear of it')

  const back = await call('PATCH', path, { channelId: null, text: 'Book the Nagano car' })
  assert.deepEqual([back.body.data.todo.text, 'channelId' in back.body.data.todo], ['Book the Nagano car', false], 'null is Everything, with the other changes')
  const renamed = await call('PATCH', path, { text: 'Book the Nagano rental car' })
  assert.equal('channelId' in renamed.body.data.todo, false, 'a patch without channelId leaves the channel alone')

  const published = events.length
  assert.deepEqual(await call('PATCH', path, { channelId: 'ch_deleted0000' }), { status: 400, body: { error: 'This channel no longer exists.' } })
  assert.equal(events.length, published, 'a refused move changes nothing')
})

test('leaves every other request to the rest of the bridge, the retired done-chat list included', async (t) => {
  const { call } = await startServer(t)

  for (const [method, path] of [['GET', '/codex-api/thread-done'], ['PATCH', '/codex-api/thread-done'], ['POST', '/codex-api/thread-done'], ['GET', '/codex-api/pinned-threads'], ['PUT', '/codex-api/todos'], ['GET', '/codex-api/todos/some-id'], ['POST', '/codex-api/todos/some-id'], ['PATCH', '/codex-api/todos/some-id/extra']]) {
    assert.deepEqual(await call(method, path), { status: 404, body: { unhandled: true } }, `${method} ${path}`)
  }
})

test("POST /codex-api/todos/start adds a task in Jo's words and starts it at once in a new Claude chat, in its channel's folder", async (t) => {
  const started = []
  const { call, events, todos } = await startServer(t, { channelIds: ['ch_trip'], starts: pageStarts(started) })

  const answer = await call('POST', '/codex-api/todos/start', { text: ' research nagano ', channelId: 'ch_trip', dueAtIso: '2026-12-14T09:00:00+08:00' })
  assert.equal(answer.status, 200)
  const [todo] = await todos.list()
  assert.deepEqual(answer.body.data.todo, todo)
  assert.equal(answer.body.data.threadId, 'claude-task-1')
  assert.deepEqual(
    { text: todo.text, channelId: todo.channelId, cwd: todo.cwd, threadId: todo.threadId, suggestedByThreadId: todo.suggestedByThreadId, follow: todo.follow, dueAtIso: todo.dueAtIso },
    { text: 'Research nagano', channelId: 'ch_trip', cwd: '/work/trip', threadId: 'claude-task-1', suggestedByThreadId: null, follow: false, dueAtIso: '2026-12-14T01:00:00.000Z' },
    "the channel's task, in its folder, its first letter a capital; no chat follows it, since Jo started it",
  )
  assert.deepEqual(started, [{ cwd: '/work/trip', name: 'Research nagano', message: `Research nagano\n\n${TASK_BRIEF_RETITLE}\n\n${TASK_BRIEF_LIFECYCLE}`, task: true }],
    'its chat is told to give it a short title first, and how to run it to the end, so its result waits as Ready for review')
  assert.deepEqual(events.at(-1), { method: 'codexui/todos/updated', params: { todos: [todo] } })

  const everything = await call('POST', '/codex-api/todos/start', { text: 'Find my passport renewal form' })
  assert.deepEqual([everything.status, everything.body.data.todo.channelId ?? null, started.at(-1).cwd], [200, null, '/work/home'], "outside a channel, Everything's folder")

  const again = await call('POST', '/codex-api/todos/start', { text: 'Research  Nagano', channelId: 'ch_trip' })
  assert.deepEqual([again.status, again.body.error], [409, '“Research nagano” is on your list already, and Claude is on it.'])
  assert.equal(started.length, 2, 'nothing started twice')

  // A task that runs on another agent says which.
  await todos.update(todo.id, { threadId: 'opencode-ses_research' })
  const onOpenCode = await call('POST', '/codex-api/todos/start', { text: 'research nagano', channelId: 'ch_trip' })
  assert.deepEqual([onOpenCode.status, onOpenCode.body.error], [409, '“Research nagano” is on your list already, and OpenCode is on it.'])
})

test("POST /codex-api/todos/start starts a task Jo has, and says why it can't in words the page shows", async (t) => {
  const started = []
  const { call, todos } = await startServer(t, { starts: pageStarts(started) })
  const idea = (await todos.create({ text: 'Pay the mobile bill by 17 Dec', note: 'Your provider asks by 17 Dec.', cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-mail', steps: [{ text: 'Check for an automatic charge' }] })).todo
  const elsewhere = (await todos.create({ text: 'Clean the old backups', note: null, cwd: '/work/gone', dueAtIso: null })).todo

  const answer = await call('POST', '/codex-api/todos/start', { todoId: idea.id })
  assert.equal(answer.status, 200)
  assert.deepEqual([answer.body.data.todo.threadId, answer.body.data.todo.cwd, answer.body.data.todo.suggestedByThreadId], ['claude-task-1', '/work/home', 'chat-mail'], 'the chat that suggested it still follows it')
  assert.match(started[0].message, /^Pay the mobile bill by 17 Dec\n\nYour provider asks by 17 Dec\.\n\nSuggested steps:\n1\. Check for an automatic charge\n\n/u)
  assert.equal(started[0].message.includes(TASK_BRIEF_RETITLE), false, 'a task it has keeps its title')

  assert.deepEqual(await call('POST', '/codex-api/todos/start', { todoId: idea.id }), { status: 409, body: { error: '“Pay the mobile bill by 17 Dec” has started already.' } })
  assert.equal((await call('POST', '/codex-api/todos/start', { todoId: 'nope' })).status, 404)
  assert.deepEqual(await call('POST', '/codex-api/todos/start', { todoId: elsewhere.id }), { status: 400, body: { error: 'Couldn’t start it: its folder, /work/gone, can’t be used. No such folder.' } })
  await todos.update(elsewhere.id, { completed: true })
  assert.equal((await call('POST', '/codex-api/todos/start', { todoId: elsewhere.id })).body.error, '“Clean the old backups” is done. Bring it back before starting it again.')
  assert.equal((await call('POST', '/codex-api/todos/start', { text: '' })).status, 400)

  const down = await startServer(t, { starts: pageStarts([], { claudeDown: "Claude isn't signed in on this computer." }) })
  assert.deepEqual(await down.call('POST', '/codex-api/todos/start', { text: 'research nagano' }), { status: 503, body: { error: "Claude isn't signed in on this computer." } })
  assert.deepEqual(await down.todos.list(), [], 'nothing is added when Claude cannot start it, so the words stay in the composer')
  assert.deepEqual((await (await startServer(t)).call('POST', '/codex-api/todos/start', { text: 'x' })).status, 501)
})

test('the Start sheet starts a task on the model Jo picked, with his first message and folder; a model that cannot run says why, offers his backup, and starts nothing', async (t) => {
  const started = []
  const readied = []
  const flash = 'opencode:deepseek/deepseek-flash'
  const pro = 'opencode:deepseek/deepseek-v4-pro'
  const models = {
    [flash]: null,
    [pro]: { why: 'deepseek-v4-pro ran out of credit or hit a limit in the last 30 minutes.', backup: 'claude-sonnet' },
    'gpt-6.1-sol': { why: "Codex isn't signed in on this computer. Sign in under Accounts, then try again.", backup: null },
  }
  const { call, todos } = await startServer(t, { starts: pageStarts(started, { models, readied }) })
  const idea = (await todos.create({ text: 'Plan the beach day', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-home' })).todo

  const unlisted = await call('POST', '/codex-api/todos/start', { todoId: idea.id, model: 'made-up-model' })
  assert.deepEqual(unlisted, { status: 400, body: { error: 'That model isn’t in the model list now. Pick another.' } })
  assert.deepEqual((await call('POST', '/codex-api/todos/start', { todoId: idea.id, model: 7 })).body, { error: 'model must be a model’s name.' })

  const out = await call('POST', '/codex-api/todos/start', { todoId: idea.id, model: pro })
  assert.deepEqual(out, { status: 503, body: {
    error: 'deepseek-v4-pro ran out of credit or hit a limit in the last 30 minutes. Pick another model, or start it on your backup.',
    unavailable: { model: pro, backup: 'claude-sonnet' },
  } }, 'never switched for a backup: Jo picks it')
  const signedOut = await call('POST', '/codex-api/todos/start', { todoId: idea.id, model: 'gpt-6.1-sol' })
  assert.deepEqual([signedOut.status, signedOut.body.error, signedOut.body.unavailable], [503, "Codex isn't signed in on this computer. Sign in under Accounts, then try again. Pick another model.", { model: 'gpt-6.1-sol', backup: null }])
  assert.deepEqual([started, (await todos.list())[0].threadId], [[], null], 'nothing started')

  const answer = await call('POST', '/codex-api/todos/start', { todoId: idea.id, model: flash, message: ' Plan the beach day\n\nJust a short packing list. ', cwd: '/work/beach' })
  assert.equal(answer.status, 200)
  assert.deepEqual(started, [{ cwd: '/work/beach', name: 'Plan the beach day', message: 'Plan the beach day\n\nJust a short packing list.', task: true, model: flash }])
  assert.deepEqual([answer.body.data.todo.threadId, answer.body.data.todo.cwd], ['claude-task-1', '/work/beach'], "linked to its chat in the folder Jo picked, in the start's own save")
  assert.deepEqual(readied, [], 'a picked model is checked itself, not the one tasks start on')

  const nap = (await call('POST', '/codex-api/todos', { text: 'Plan the rest day' })).body.data.todo
  assert.equal((await call('POST', '/codex-api/todos/start', { todoId: nap.id, effort: 'enormous' })).status, 400)
  assert.equal((await call('POST', '/codex-api/todos/start', { todoId: nap.id, model: flash, effort: 'low' })).status, 200)
  assert.equal(started.pop().effort, 'low', 'the effort Jo picked for this task')

  const plain = (await todos.create({ text: 'Water the plants', note: null, cwd: null, dueAtIso: null })).todo
  await call('POST', '/codex-api/todos/start', { todoId: plain.id })
  assert.deepEqual([readied, 'model' in started[1]], [['ready'], false], 'no model picked: the one tasks start on, backups after it')
})

test("words typed in Tasks become a title with a capital first letter; a word that isn't all lower case stays as typed", async (t) => {
  assert.equal(titleFromWords('make me a three-item packing list for a beach day'), 'Make me a three-item packing list for a beach day')
  assert.equal(titleFromWords("don't forget the towels"), "Don't forget the towels")
  assert.equal(titleFromWords('iPhone screen repair quote'), 'iPhone screen repair quote')
  assert.equal(titleFromWords('eBay listing for the old bike'), 'eBay listing for the old bike')
  assert.equal(titleFromWords('2 tickets for Saturday'), '2 tickets for Saturday')
  assert.equal(titleFromWords('Already a title'), 'Already a title')

  const { call } = await startServer(t)
  assert.equal((await call('POST', '/codex-api/todos', { text: 'buy sunscreen' })).body.data.todo.text, 'Buy sunscreen', 'Add to my list too')
})

test("PATCH /codex-api/todos/:id/steps/:index ticks one item of a checklist, or unticks it, and tells open pages; the last one leaves the to-do open", async (t) => {
  const { call, events } = await startServer(t)
  const created = await call('POST', '/codex-api/todos', {
    text: 'Get ready for Japan',
    userDoes: true,
    steps: [{ text: 'Book the car', dueAtIso: '2026-12-20T20:00:00+08:00' }, 'Milk', 'Milk'],
  })
  const id = created.body.data.todo.id
  events.length = 0
  const ticked = await call('PATCH', `/codex-api/todos/${id}/steps/2`, { done: true, text: 'Milk' })
  assert.equal(ticked.status, 200)
  assert.deepEqual(ticked.body.data.todo.steps, [
    { text: 'Book the car', status: 'todo', dueAtIso: '2026-12-20T12:00:00.000Z' },
    { text: 'Milk', status: 'todo' },
    { text: 'Milk', status: 'done', doneAtIso: ticked.body.data.todo.updatedAtIso },
  ], 'only the item ticked, landed as it was ticked; its date and the rest as they were')
  assert.deepEqual(events.map((event) => event.method), ['codexui/todos/updated'], 'every open page follows')
  assert.equal(events[0].params.todos[0].steps[2].status, 'done')

  const unticked = await call('PATCH', `/codex-api/todos/${id}/steps/2`, { done: false })
  assert.deepEqual(unticked.body.data.todo.steps[2], { text: 'Milk', status: 'todo' }, 'unticked, it is still to do, and no longer landed')

  for (const index of [0, 1, 2]) await call('PATCH', `/codex-api/todos/${id}/steps/${String(index)}`, { done: true })
  const list = await call('GET', '/codex-api/todos')
  assert.equal(list.body.data.todos[0].completedAtIso, null, 'every item ticked: the user closes the to-do')

  const moved = await call('PATCH', `/codex-api/todos/${id}/steps/0`, { done: false, text: 'Milk' })
  assert.equal(moved.status, 400, 'the item there has other words: the list changed while it showed')
  assert.match(moved.body.error, /changed/u)
  assert.equal((await call('PATCH', `/codex-api/todos/${id}/steps/9`, { done: true })).status, 400, 'no such item')
  assert.equal((await call('PATCH', `/codex-api/todos/${id}/steps/0`, { done: 'yes' })).status, 400, 'done is true or false')
  assert.equal((await call('PATCH', '/codex-api/todos/nope/steps/0', { done: true })).status, 404)
})

test("PATCH { userDoes: true } makes a chat's idea the user's own to-do, its steps their checklist; a page can't turn one back", async (t) => {
  const { call, todos } = await startServer(t)
  const { todo } = await todos.create({ text: 'Compare travel insurance', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything', steps: [{ text: 'Compare Income and AIG' }] })
  const added = await call('PATCH', `/codex-api/todos/${todo.id}`, { userDoes: true })
  assert.equal(added.status, 200)
  assert.deepEqual([added.body.data.todo.userDoes, added.body.data.todo.threadId, added.body.data.todo.suggestedByThreadId], [true, null, 'claude-everything'], 'his to do, with no chat started; where it came from stays')
  assert.equal((await call('PATCH', `/codex-api/todos/${todo.id}/steps/0`, { done: true })).body.data.todo.steps[0].status, 'done', 'he ticks its steps as his checklist')
  for (const userDoes of [false, 'yes']) {
    const refused = await call('PATCH', `/codex-api/todos/${todo.id}`, { userDoes })
    assert.equal(refused.status, 400, JSON.stringify(userDoes))
    assert.match(refused.body.error, /userDoes can only be true/u)
  }
})

test("POST /codex-api/todos makes the user's checklist from steps with dates, and the composer's start route takes them too", async (t) => {
  const started = []
  const { call } = await startServer(t, { starts: pageStarts(started) })
  const created = await call('POST', '/codex-api/todos', {
    text: 'Get ready for Japan (22–31 Jan)',
    note: 'Trip.com booking 1578949614130394.',
    userDoes: true,
    steps: [
      { text: 'Book the Nagano rental car', dueAtIso: '2026-12-20T20:00:00+08:00' },
      { text: 'Keep or cancel DDD Hotel Tokyo (Agoda 2037092840)', dueAtIso: '2027-01-27T20:00:00+08:00' },
      'Pack the ski gear',
    ],
  })
  assert.equal(created.status, 200)
  const { todo } = created.body.data
  assert.deepEqual([todo.userDoes, todo.suggestedByThreadId, todo.dueAtIso, todo.completedAtIso], [true, null, null, null], "the user's own, with no date of its own")
  assert.deepEqual(todo.steps, [
    { text: 'Book the Nagano rental car', status: 'todo', dueAtIso: '2026-12-20T12:00:00.000Z' },
    { text: 'Keep or cancel DDD Hotel Tokyo (Agoda 2037092840)', status: 'todo', dueAtIso: '2027-01-27T12:00:00.000Z' },
    { text: 'Pack the ski gear', status: 'todo' },
  ])
  const refused = await call('POST', '/codex-api/todos', { text: 'Trip', steps: [{ text: 'Book', dueAtIso: '20 Dec' }] })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /^steps\[0\]\.dueAtIso must be an ISO 8601 date-time with an offset/u)

  const sent = await call('POST', '/codex-api/todos/start', { text: 'plan the ski days', steps: [{ text: 'Check the snow report', dueAtIso: '2027-01-20T09:00:00+08:00' }] })
  assert.equal(sent.status, 200)
  assert.deepEqual(sent.body.data.todo.steps, [{ text: 'Check the snow report', status: 'todo', dueAtIso: '2027-01-20T01:00:00.000Z' }])
  assert.match(started[0].message, /\nSuggested steps:\n1\. Check the snow report \(due Wed 20 Jan( 2027)?\)\n/u, 'its chat is told the date')
})

test("POST /codex-api/todos/:id/comments adds Jo's comment and DELETE …/comments/:index deletes one by its words; both tell open pages", async (t) => {
  const { call, events } = await startServer(t)
  const id = (await call('POST', '/codex-api/todos', { text: 'Compare ski passes' })).body.data.todo.id
  events.length = 0
  const added = await call('POST', `/codex-api/todos/${id}/comments`, { text: "Only Madarao, I'm not going to Nozawa" })
  assert.equal(added.status, 200)
  assert.deepEqual(added.body.data.todo.comments, [{ text: "Only Madarao, I'm not going to Nozawa", atIso: NOW }])
  assert.deepEqual(events.map((event) => event.method), ['codexui/todos/updated'])
  assert.equal((await call('POST', `/codex-api/todos/${id}/comments`, { text: '  ' })).status, 400, 'an empty comment')
  assert.equal((await call('POST', `/codex-api/todos/${id}/comments`, {})).status, 400, 'no words at all')
  assert.equal((await call('POST', '/codex-api/todos/nope/comments', { text: 'Hello' })).status, 404)
  const moved = await call('DELETE', `/codex-api/todos/${id}/comments/0`, { text: 'Something else' })
  assert.equal(moved.status, 400, 'the comment there has other words')
  assert.match(moved.body.error, /changed/u)
  assert.equal((await call('DELETE', `/codex-api/todos/${id}/comments/0`, {})).status, 400, 'its words are required')
  const deleted = await call('DELETE', `/codex-api/todos/${id}/comments/0`, { text: "Only Madarao, I'm not going to Nozawa" })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.body.data.todo.comments, undefined, 'none left')
})

test('PATCH /codex-api/todos takes Not yet (null brings it back) and dismisses an idea, refusing in words the page shows', async (t) => {
  const { call, todos } = await startServer(t)
  const { todo } = await todos.create({ text: 'Compare ski passes', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything' })
  const off = await call('PATCH', `/codex-api/todos/${todo.id}`, { snoozedUntilIso: '2026-12-21T09:00:00+08:00' })
  assert.equal(off.status, 200)
  assert.equal(off.body.data.todo.snoozedUntilIso, '2026-12-21T01:00:00.000Z')
  assert.equal((await call('PATCH', `/codex-api/todos/${todo.id}`, { snoozedUntilIso: null })).body.data.todo.snoozedUntilIso, undefined)
  const dismissed = await call('PATCH', `/codex-api/todos/${todo.id}`, { dismissed: true })
  assert.deepEqual([dismissed.body.data.todo.dismissed, Boolean(dismissed.body.data.todo.completedAtIso)], [true, true])
  const refused = await call('PATCH', `/codex-api/todos/${todo.id}`, { snoozedUntilIso: '2026-12-21T09:00:00+08:00' })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /is done, so it can’t be put off/u)
})

test("a comment on a task worked on in another chat also goes to that chat, naming the task; on any other task it stays on the task", async (t) => {
  const replies = []
  const { call, todos } = await startServer(t, { replyToWorkingChat: async (todo, comment) => { replies.push([todo.id, todo.threadId, comment.text]) } })
  const here = (await todos.create({ text: 'Show more chats under Recent', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-jos-chat' })).todo
  await todos.update(here.id, { threadId: 'claude-jos-chat', runHere: true })
  const idea = (await todos.create({ text: 'Compare ski passes', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything' })).todo
  assert.equal((await call('POST', `/codex-api/todos/${here.id}/comments`, { text: 'Make it 12 a tap' })).status, 200)
  assert.equal((await call('POST', `/codex-api/todos/${idea.id}/comments`, { text: 'Only Madarao' })).status, 200)
  assert.deepEqual(replies, [[here.id, 'claude-jos-chat', 'Make it 12 a tap']])
})
