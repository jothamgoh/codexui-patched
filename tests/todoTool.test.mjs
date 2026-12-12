import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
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

const { TodoStore } = await loadModule('../src/server/todoStore.ts')
const { createTodoTool, TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS } = await loadModule('../src/server/todoTool.ts')
const { createClaudeTodoTool } = await loadModule('../src/server/claudeTodoTool.ts')
const { AutomationService, AUTOMATION_DYNAMIC_TOOL_SPEC } = await loadModule('../src/server/automationService.ts')

/** A to-do tool over a store in a temporary folder; chat-1 is a chat in /work/app. */
async function setUp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-todo-tool-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json'), now: () => new Date('2026-12-12T09:00:00.000Z') })
  const published = []
  const cwdLookups = []
  const tool = createTodoTool({
    store,
    publish: (todos) => published.push(todos),
    readThreadCwd: async (threadId) => {
      cwdLookups.push(threadId)
      if (threadId === 'chat-1') return '/work/app'
      throw new Error('thread not found')
    },
  })
  const call = async (args, threadId = 'chat-1') => {
    const result = await tool.handleDynamicToolCall({ threadId, turnId: 'turn-1', callId: 'call-1', tool: 'todo_update', arguments: args })
    assert.equal(result.success, true)
    assert.equal(result.contentItems.length, 1)
    return result.contentItems[0].text
  }
  return { store, tool, call, published, cwdLookups }
}

test("add puts a to-do in the chat's folder and broadcasts the whole list", async (t) => {
  const { store, call, published, cwdLookups } = await setUp(t)

  const reply = await call({ action: 'add', text: ' Sign in on the Mac mini ', note: 'Claude is signed out there.', dueAtIso: '2026-12-13T09:00:00+08:00' })
  const [todo] = await store.list()
  assert.equal(reply, `Added to the user's Tasks list: "Sign in on the Mac mini" (due Sun 13 Dec, 09:00). To-do id: ${todo.id}. `
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Sign in on the Mac mini](#/?todo=${todo.id})`)
  assert.deepEqual({ text: todo.text, note: todo.note, cwd: todo.cwd, dueAtIso: todo.dueAtIso, threadId: todo.threadId, suggestedByThreadId: todo.suggestedByThreadId }, {
    text: 'Sign in on the Mac mini', note: 'Claude is signed out there.', cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z', threadId: null, suggestedByThreadId: 'chat-1',
  })
  assert.deepEqual(cwdLookups, ['chat-1'])
  assert.deepEqual(published, [await store.list()])

  assert.match(await call({ action: 'add', text: 'Back up the photos', cwd: '/work/photos', dueAtIso: '2026-12-14T00:00:00+08:00' }), /^Added to the user's Tasks list: "Back up the photos" \(due Mon 14 Dec\)\. To-do id: /u)
  assert.deepEqual(cwdLookups, ['chat-1'], 'a given folder needs no lookup')
  assert.match(await call({ action: 'add', text: 'From a chat that cannot be read' }, 'gone'), /^Added/u)
  assert.equal((await store.list())[0].cwd, null)
  assert.equal(published.length, 3)
  assert.deepEqual(published.at(-1), await store.list())
})

test('complete, reopen, update and delete find the to-do by id and say what changed', async (t) => {
  const { store, call, published } = await setUp(t)
  await call({ action: 'add', text: 'Renew the domain', dueAtIso: '2026-12-20T10:30:00+08:00' })
  const { id } = (await store.list())[0]

  assert.equal(await call({ action: 'complete', todoId: id }), 'Marked done: "Renew the domain".')
  assert.notEqual((await store.list())[0].completedAtIso, null)
  assert.equal(await call({ action: 'reopen', todoId: ` ${id} ` }), 'Reopened: "Renew the domain".')
  assert.equal((await store.list())[0].completedAtIso, null)
  assert.equal(await call({ action: 'update', todoId: id, text: 'Renew both domains', note: 'They expire together.' }), 'Updated: "Renew both domains" (due Sun 20 Dec, 10:30).')
  assert.equal(await call({ action: 'update', todoId: id, dueAtIso: '' }), 'Updated: "Renew both domains".')
  assert.equal((await store.list())[0].note, 'They expire together.')
  assert.equal(await call({ action: 'delete', todoId: id }), 'Deleted: "Renew both domains".')
  assert.deepEqual(await store.list(), [])
  assert.equal(published.length, 6)
  assert.deepEqual(published.at(-1), [])
})

test("add suggests a task with its whole brief, and the reply's link names it", async (t) => {
  const { store, call } = await setUp(t)

  const reply = await call({
    action: 'add',
    text: 'Book the [Nagano] rental car',
    note: 'Your Madarao stay runs 23 to 30 Jan. Once you start, I will compare winter cars and pickup points, and leave the booking to you.',
    steps: ['Compare winter cars with snow tyres for 23 to 30 Jan', 'Pick the best pickup point', 'Book the car once you choose one'],
    updates: [
      { text: 'Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)', source: 'Finance Tracker', link: 'https://example.com/booking' },
      { text: 'Mac Mini review listed the car as unbooked (11 Dec)', source: 'Mac Mini session' },
    ],
    resources: [{ label: 'Mac Mini workspace review', detail: 'Claude Code, 11 Dec', link: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' }],
  })
  const [todo] = await store.list()
  assert.ok(reply.endsWith(`link it in your reply as [Book the \\[Nagano\\] rental car](#/?todo=${todo.id})`), reply)
  assert.equal(todo.suggestedByThreadId, 'chat-1')
  assert.equal(todo.steps.length, 3)
  assert.deepEqual(todo.updates.map((update) => [update.source, update.atIso, update.link?.kind ?? null]), [
    ['Finance Tracker', '2026-12-12T09:00:00.000Z', 'url'],
    ['Mac Mini session', '2026-12-12T09:00:00.000Z', null],
  ])
  assert.deepEqual(todo.resources[0].link, { kind: 'chat', target: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' })

  assert.match(await call({ action: 'add', text: 'From no chat' }, ''), /^Added to the user's Tasks list: "From no chat"\./u)
  assert.equal((await store.list())[0].suggestedByThreadId, null, 'a call from no chat suggests nothing')
})

test('update adds updates and resources, replaces steps, and finds the to-do its chat was started from', async (t) => {
  const { store, call } = await setUp(t)
  await call({ action: 'add', text: 'Book the rental car', steps: ['Compare cars'], updates: [{ text: 'Stay booked (mail, 2 Dec)' }], resources: [{ link: 'https://example.com/a' }] })
  const [{ id }] = await store.list()
  await store.update(id, { threadId: 'chat-work' })

  assert.equal(await call({ action: 'update', updates: [{ text: 'Tabirai has a 4WD with snow tyres (14 Dec)', source: 'Tabirai', link: 'https://example.com/car' }], resources: [{ link: 'https://example.com/a' }, { link: '/work/trip/cars.md', label: 'Car comparison' }], steps: ['Pick the pickup point', 'Book it'] }, 'chat-work'), 'Updated: "Book the rental car".')
  const [todo] = await store.list()
  assert.deepEqual(todo.steps, ['Pick the pickup point', 'Book it'])
  assert.deepEqual(todo.updates.map((update) => update.text), ['Stay booked (mail, 2 Dec)', 'Tabirai has a 4WD with snow tyres (14 Dec)'])
  assert.deepEqual(todo.resources.map((resource) => resource.link.target), ['https://example.com/a', '/work/trip/cars.md'], 'a resource already listed is not added twice')

  const listed = JSON.parse(await call({ action: 'list' }))
  assert.deepEqual(listed.todos.map(({ state, chatId, steps, updates }) => ({ state, chatId, steps, updates })), [{ state: 'started', chatId: 'chat-work', steps: 2, updates: 2 }])
})

test("made lists what a task's work made: add and update take it, an item listed again moves to the end, and list counts it", async (t) => {
  const { store, call } = await setUp(t)
  await call({ action: 'add', text: 'Compare the Nagano cars', made: [{ link: '/work/trip/cars.pdf', label: 'Car comparison', detail: 'PDF, 3 pages' }] })
  const [{ id }] = await store.list()
  await store.update(id, { threadId: 'chat-work' })

  assert.equal(await call({ action: 'update', made: [{ link: 'https://cars.example.com', label: 'Comparison page', detail: 'Live on Vercel' }, { link: '/work/trip/cars.pdf', label: 'Car comparison, v2' }] }, 'chat-work'), 'Updated: "Compare the Nagano cars".')
  const [todo] = await store.list()
  assert.deepEqual(todo.made.map((entry) => [entry.label, entry.link, entry.byThreadId, entry.atIso]), [
    ['Comparison page', { kind: 'url', target: 'https://cars.example.com/' }, 'chat-work', '2026-12-12T09:00:00.000Z'],
    ['Car comparison, v2', { kind: 'file', target: '/work/trip/cars.pdf' }, 'chat-work', '2026-12-12T09:00:00.000Z'],
  ], 'listed again, the file replaces the one before and moves to the end')

  const listed = JSON.parse(await call({ action: 'list' }))
  assert.equal(listed.todos[0].made, 2)
  await call({ action: 'add', text: 'Nothing made yet' })
  assert.equal('made' in JSON.parse(await call({ action: 'list' })).todos.find((entry) => entry.text === 'Nothing made yet'), false)
})

test('list shows open to-dos first, with dates in Singapore time', async (t) => {
  const { call, store } = await setUp(t)
  assert.equal(await call({ action: 'list' }), 'The user has no tasks.')
  await call({ action: 'add', text: 'Older and open', dueAtIso: '2026-12-13T16:00:00Z' })
  await call({ action: 'add', text: 'Newer and done' })
  const [done] = await store.list()
  await call({ action: 'complete', todoId: done.id })

  const listed = JSON.parse(await call({ action: 'list' }))
  assert.deepEqual({ open: listed.open, done: listed.done }, { open: 1, done: 1 })
  assert.deepEqual(listed.todos.map(({ text, due, state, when, cwd }) => ({ text, due, state, when, cwd })), [
    { text: 'Older and open', due: 'Mon 14 Dec', state: 'suggested', when: undefined, cwd: '/work/app' },
    { text: 'Newer and done', due: null, state: 'done', when: 'Sat 12 Dec, 17:00', cwd: '/work/app' },
  ])
})

test("list tells each task's state, when and how its chat's last reply ended, its chat and page, and which the caller follows", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-todo-tool-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json'), now: () => new Date('2026-12-12T09:00:00.000Z') })
  const asked = []
  const tool = createTodoTool({
    store,
    publish() {},
    readThreadCwd: async () => '/work/app',
    readProgress: async (todos) => {
      asked.push(todos.map((todo) => todo.text))
      return new Map(todos.map((todo) => [todo.id, {
        'Book the car': { state: 'finished', atIso: '2026-12-12T06:05:00.000Z', outcome: 'Booked a 4WD at Iiyama station.' },
        'Fix the build': { state: 'failed', atIso: '2026-12-12T06:10:00.000Z', outcome: 'Usage limit reached.' },
        'Plan the route': { state: 'waiting on the user', atIso: null, outcome: '' },
      }[todo.text] ?? { state: 'working', atIso: null, outcome: '' }]))
    },
  })
  for (const text of ['Plan the route', 'Fix the build', 'Book the car']) await tool.run('chat-c', { action: 'add', text })
  await tool.run('chat-other', { action: 'add', text: 'Renew the passport' })
  for (const [index, todo] of (await store.list()).entries()) await store.update(todo.id, { threadId: `chat-${String(index)}` })
  const [, car] = await store.list()
  await store.update(car.id, { follow: false })

  const listed = JSON.parse(await tool.run('chat-c', { action: 'list' }))
  const todos = await store.list()
  assert.deepEqual(asked, [todos.map((todo) => todo.text)])
  assert.deepEqual(listed.todos.map(({ id, text, state, when, outcome, chatId, link, youFollow }) => ({ id, text, state, when, outcome, chatId, link, youFollow })), todos.map((todo, index) => ({
    id: todo.id,
    text: todo.text,
    ...{
      'Renew the passport': { state: 'working', when: undefined, outcome: undefined, youFollow: false },
      'Book the car': { state: 'finished', when: 'Sat 12 Dec, 14:05', outcome: 'Booked a 4WD at Iiyama station.', youFollow: false },
      'Fix the build': { state: 'failed', when: 'Sat 12 Dec, 14:10', outcome: 'Usage limit reached.', youFollow: true },
      'Plan the route': { state: 'waiting on the user', when: undefined, outcome: undefined, youFollow: true },
    }[todo.text],
    chatId: `chat-${String(index)}`,
    link: `#/?todo=${todo.id}`,
  })))
})

test('a call with text past its limits is kept, cut at a word, and its answer says what was shortened', async (t) => {
  const { store, call } = await setUp(t)
  const longStep = 'Split our Stripe sales by product and channel for the last twelve months, including the Telegram bot, the website checkout and the school bulk licences, so we can see which of them grew, which fell, and why'
  assert.ok(longStep.length > 200)

  const reply = await call({ action: 'add', text: 'Test a sharper positioning', steps: [longStep, 'Fill in the five positioning parts'] })
  const [todo] = await store.list()
  assert.equal(reply, `Added to the user's Tasks list: "Test a sharper positioning". To-do id: ${todo.id}. `
    + 'Shortened to fit: steps[0] to 200 characters, cut at a word and ending in "…". '
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Test a sharper positioning](#/?todo=${todo.id})`)
  assert.equal(todo.steps[0], 'Split our Stripe sales by product and channel for the last twelve months, including the Telegram bot, the website checkout and the school bulk licences, so we can see which of them grew, which fell…')
  assert.equal(todo.steps[1], 'Fill in the five positioning parts')

  const nine = Array.from({ length: 9 }, (_, index) => `Step ${String(index + 1)}`)
  assert.equal(await call({ action: 'update', todoId: todo.id, note: 'n'.repeat(1001), steps: nine }),
    'Updated: "Test a sharper positioning". Shortened to fit: note to 1000 characters, cut at a word and ending in "…"; kept only the first 8 steps.')
  const [updated] = await store.list()
  assert.equal(updated.note.length, 1000)
  assert.deepEqual(updated.steps, nine.slice(0, 8))

  assert.equal(await call({ action: 'update', todoId: todo.id, updates: [{ text: 'Sales fell in November (Stripe, 12 Dec)' }] }), 'Updated: "Test a sharper positioning".', 'nothing shortened, nothing said')
})

test('a bad call fails with a message the model can act on and changes nothing', async (t) => {
  const { tool, store, published } = await setUp(t)
  const run = (args) => tool.handleDynamicToolCall({ threadId: 'chat-1', arguments: args })

  await assert.rejects(run({ action: 'add', text: '   ' }), /text is empty/u)
  await assert.rejects(run({ action: 'add', text: 'x', dueAtIso: 'next Sunday' }), /ISO 8601 date-time with an offset/u)
  await assert.rejects(run({ action: 'add', text: 'x', steps: 'Compare cars' }), /steps must be a list/u)
  await assert.rejects(run({ action: 'add', text: 'x', updates: [{ text: 'Booked', link: 'the booking email' }] }), /updates\[0\]\.link must be an http\(s\) URL, an absolute file path or a chat id/u)
  await assert.rejects(run({ action: 'add', text: 'x', resources: [{ label: 'Trip plan' }] }), /resources\[0\]\.link is required/u)
  await assert.rejects(run({ action: 'explode' }), /Unsupported to-do action: explode/u)
  await assert.rejects(run({}), /Unsupported to-do action: \(missing\)/u)
  await assert.rejects(run({ action: 'complete' }), /todoId is required to complete/u)
  await assert.rejects(run({ action: 'delete', todoId: 'missing' }), /No to-do has the id missing/u)
  await tool.run('chat-1', { action: 'add', text: 'Keep me' })
  const [kept] = await store.list()
  await assert.rejects(run({ action: 'update', todoId: kept.id }), /Give text, note, dueAtIso, cwd, steps, updates, resources, made, follow or queue to update/u)
  await assert.rejects(run({ action: 'update', todoId: kept.id, made: [{ link: 'renders/out.png' }] }), /made\[0\]\.link must be an absolute file path or an http\(s\) URL/u)
  await assert.rejects(run({ action: 'update', todoId: kept.id, follow: 'no' }), /follow must be true or false/u)
  await assert.rejects(run({ action: 'update', text: 'Which one?' }), /todoId is required to update a to-do that this chat was not started from/u)
  await assert.rejects(run({ action: 'update', todoId: kept.id, text: '' }), /text is empty/u)
  assert.deepEqual(await store.list(), [kept])
  assert.equal(published.length, 1)
})

test('Claude chats get the same tool, with the instructions in its description', async (t) => {
  const { tool, store, cwdLookups } = await setUp(t)
  const claudeTool = createClaudeTodoTool(tool)

  assert.equal(claudeTool.name, 'todo_update')
  assert.match(claudeTool.description, /only the user can do/u)
  assert.match(claudeTool.description, /tell the user which date you chose/u)
  assert.match(claudeTool.description, /add is how you propose work nobody asked for: a suggested task, not work done unasked and not an inbox card/u)
  assert.match(claudeTool.description, /You follow the tasks you suggest or start: this chat gets a \[Task\] note each time the task's chat finishes a reply/u)
  assert.match(claudeTool.description, /Run work the user asked for yourself, don't suggest it: start it in a chat of its own \(at most 3 in one reply\), work on it here with start and here: true, or queue it with add, queue: true and a queueReason, and start it once it can go\./u)
  assert.match(claudeTool.description, /When something needs the user's explicit permission \(spending money, sending messages for them, anything that can't be undone\), suggest it and say why in its note, or post a decision card/u)
  assert.match(claudeTool.description, /record a decision or update with update, post a review card with inbox_post when the user should sign off, or end your turn with one line that leads with the outcome/u)
  assert.match(claudeTool.description, /Don't repeat the outcome at length/u)
  assert.match(claudeTool.description, /in plain words with the real numbers, dates and deadlines/u, 'it asks for the plain voice')
  assert.match(claudeTool.description, /follow: false stops the notes/u)
  assert.deepEqual(Object.keys(claudeTool.shape), ['action', 'todoId', 'text', 'note', 'dueAtIso', 'cwd', 'steps', 'updates', 'resources', 'made', 'queue', 'queueReason', 'reason', 'here', 'follow', 'message', 'repeat'])
  assert.match(claudeTool.description, /List what a task's work made with made when your file edits don't show it, such as renders, screenshots and pages you put online: its task page shows them with previews\./u)
  assert.equal(claudeTool.shape.made.safeParse([{ link: '/work/trip/cars.pdf', label: 'Car comparison', detail: 'PDF, 3 pages' }, { link: 'https://trip.example.com' }]).success, true)
  assert.equal(claudeTool.shape.made.safeParse([{ label: 'No link' }]).success, false)
  for (const repeat of [{ every: 'day', at: '08:45', chat: 'fresh' }, 'FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0', null, undefined]) {
    assert.equal(claudeTool.shape.repeat.safeParse(repeat).success, true, JSON.stringify(repeat))
  }
  assert.equal(claudeTool.shape.repeat.safeParse({ every: 'monthly' }).success, false)
  assert.deepEqual(claudeTool.shape.repeat.safeParse({ every: 'day', time: '9' }).data, { every: 'day', time: '9' }, 'a field it does not know reaches the tool, which names the fields it takes')
  assert.equal(claudeTool.shape.here.safeParse(true).success, true)
  assert.equal(claudeTool.shape.queue.safeParse('later').success, false)
  assert.equal(claudeTool.shape.follow.safeParse(false).success, true)
  assert.equal(claudeTool.shape.follow.safeParse('no').success, false)
  assert.equal(claudeTool.shape.action.safeParse('reopen').success, true)
  assert.equal(claudeTool.shape.action.safeParse('explode').success, false)
  assert.equal(claudeTool.shape.note.safeParse(undefined).success, true)
  assert.equal(claudeTool.shape.steps.safeParse(['Compare cars', 'Book one']).success, true)
  assert.equal(claudeTool.shape.updates.safeParse([{ text: 'Booked (mail, 2 Dec)', source: 'Finance Tracker' }]).success, true)
  assert.equal(claudeTool.shape.updates.safeParse([{ source: 'mail' }]).success, false, 'an update needs its text')
  assert.equal(claudeTool.shape.resources.safeParse([{ link: 'https://example.com', label: 'Example' }]).success, true)
  assert.equal(claudeTool.shape.resources.safeParse([{ label: 'No link' }]).success, false)

  const reply = await claudeTool.handler({ threadId: 'chat-1', turnId: 'turn-1', model: 'claude-opus-5-5' }, { action: 'add', text: 'Reply to the landlord', steps: ['Draft the reply'] })
  assert.match(reply, /^Added to the user's Tasks list: "Reply to the landlord"\. To-do id: ([0-9a-f-]{36})\. Its task page is #\/\?todo=\1; link it in your reply as \[Reply to the landlord\]\(#\/\?todo=\1\)$/u)
  assert.deepEqual(cwdLookups, ['chat-1'])
  const [added] = await store.list()
  assert.deepEqual([added.cwd, added.suggestedByThreadId, added.steps], ['/work/app', 'chat-1', ['Draft the reply']])
})

test('every Codex chat CodexUI starts gets the tool and its instructions', () => {
  const service = new AutomationService({
    store: {},
    appServer: { rpc: async () => ({}), publishLocalNotification() {} },
    createWorktree: async (cwd) => cwd,
    dynamicToolSpec: AUTOMATION_DYNAMIC_TOOL_SPEC,
    extraDynamicTools: [{ spec: TODO_DYNAMIC_TOOL_SPEC, instructions: TODO_TOOL_INSTRUCTIONS }],
  })

  const params = service.augmentThreadStartParams({
    cwd: '/work/app',
    dynamicTools: [{ name: 'other_tool' }, { name: 'todo_update', description: 'stale copy' }],
    developerInstructions: 'Be brief.',
  })
  assert.deepEqual(params.dynamicTools.map((spec) => spec.name), ['other_tool', 'automation_update', 'todo_update'])
  assert.equal(params.dynamicTools[2], TODO_DYNAMIC_TOOL_SPEC)
  assert.match(params.developerInstructions, /^Be brief\.\n\nYou can manage scheduled tasks/u)
  assert.ok(params.developerInstructions.endsWith(TODO_TOOL_INSTRUCTIONS))
  assert.equal(params.cwd, '/work/app')
})

test('a task a chat suggests is followed unless it says not to, and can stop or start following', async (t) => {
  const { store, call } = await setUp(t)
  await call({ action: 'add', text: 'Book the rental car' })
  await call({ action: 'add', text: 'Water the plants', follow: false })
  const [plain, suggested] = await store.list()
  assert.deepEqual([suggested.follow, plain.follow], [true, false])

  assert.equal(await call({ action: 'update', todoId: suggested.id, follow: false }), 'Updated: "Book the rental car".')
  assert.equal((await store.list())[1].follow, false)
  await call({ action: 'update', todoId: suggested.id, follow: true })
  assert.equal((await store.list())[1].follow, true)
})

test("a task's own chat completes and reopens it without a todoId, and either can repeat", async (t) => {
  const { store, tool, published } = await setUp(t)
  await tool.run('chat-c', { action: 'add', text: 'Book the rental car' })
  const [task] = await store.list()
  await store.update(task.id, { threadId: 'chat-t' })

  assert.equal(await tool.run('chat-t', { action: 'complete' }), 'Marked done: "Book the rental car". It moved to Resolved on the user\'s Tasks list. If the user writes to you here again, it opens again: mark it done again once that is handled.')
  const done = (await store.list())[0]
  assert.deepEqual([done.completedAtIso, done.completedBy], ['2026-12-12T09:00:00.000Z', { kind: 'chat', threadId: 'chat-t' }], "done by the task's own chat")
  assert.deepEqual(published.at(-1), await store.list(), 'open pages hear it')
  assert.equal(await tool.run('chat-t', { action: 'complete' }), '"Book the rental car" is done already.', 'its done task is still its own')
  assert.equal(await tool.run('chat-t', { action: 'reopen' }), 'Reopened: "Book the rental car".')
  assert.equal(await tool.run('chat-t', { action: 'reopen' }), '"Book the rental car" is open already.')
  assert.equal(await tool.run('chat-t', { action: 'update', note: 'Prefers an automatic.' }), 'Updated: "Book the rental car".')
  assert.equal((await store.list())[0].note, 'Prefers an automatic.')

  await assert.rejects(tool.run('chat-c', { action: 'complete' }), { message: 'todoId is required to complete a to-do that this chat was not started from.' })
  await assert.rejects(tool.run('chat-c', { action: 'reopen' }), { message: 'todoId is required to reopen a to-do that this chat was not started from.' })
  assert.equal(await tool.run('chat-c', { action: 'complete', todoId: task.id }), 'Marked done: "Book the rental car".', 'another chat names it')

  // Jo's own to-do started as a chat: its chat may tick it off when asked, and hears nothing of reopening.
  const own = (await store.create({ text: 'Renew the passport', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(own.id, { threadId: 'chat-own' })
  assert.equal(await tool.run('chat-own', { action: 'complete' }), 'Marked done: "Renew the passport".')
})

test('a chat running several open tasks names the one to complete', async (t) => {
  const { store, tool } = await setUp(t)
  for (const text of ['First task', 'Second task']) {
    const { todo } = await store.create({ text, note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })
    await store.update(todo.id, { threadId: 'chat-t' })
  }
  await assert.rejects(tool.run('chat-t', { action: 'complete' }), /^Error: This chat runs 2 open tasks: give the todoId of the one to complete: .+ \("Second task"\), .+ \("First task"\)\.$/u)
  assert.equal((await store.list()).every((todo) => !todo.completedAtIso), true)
})

test('add returns an open to-do with the same text in the same channel instead of adding it again, and says so', async (t) => {
  const { store, call, published } = await setUp(t)
  await call({ action: 'add', text: 'Book the rental car' })
  const [todo] = await store.list()
  const reply = await call({ action: 'add', text: '  book the  RENTAL car', note: 'Another try.' })
  assert.equal(reply, `"Book the rental car" is on the user's Tasks list already (to-do id ${todo.id}), so nothing was added: change that one with update instead of adding another. `
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Book the rental car](#/?todo=${todo.id})`)
  assert.deepEqual(await store.list(), [todo], 'nothing added or changed')
  assert.equal(published.length, 1, 'nothing to tell open pages')
  await call({ action: 'complete', todoId: todo.id })
  assert.match(await call({ action: 'add', text: 'Book the rental car' }), /^Added to the user's Tasks list/u, 'a done one is no duplicate')
})

test("the tool tells chats to list before adding, and how a task's own chat finishes it", () => {
  for (const text of [TODO_TOOL_INSTRUCTIONS, createClaudeTodoTool({ run: async () => '' }).description]) {
    assert.match(text, /Before add or start, list the tasks: when an open task already covers the work, update it or message its chat instead of adding a near-duplicate/u)
    assert.match(text, /once its work is complete and nothing needs the user, mark it done with complete, which needs no todoId for your own task/u)
    assert.match(text, /post a review card with inbox_post and leave the task open: approving the card marks the task done/u)
    assert.match(text, /If the user writes to you after the task is done, it opens again: mark it done again once that is handled/u)
  }
  assert.match(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties.todoId.description, /complete, reopen, update and repeat can leave it out to act on the task this chat was started as/u)
  assert.match(TODO_DYNAMIC_TOOL_SPEC.description, /reopening the task first if it was done/u)
})
