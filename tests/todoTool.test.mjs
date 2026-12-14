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
const { createTodoTool, TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS, ACTION_FIELDS } = await loadModule('../src/server/todoTool.ts')
const { createClaudeTodoTool } = await loadModule('../src/server/claudeTodoTool.ts')
const { withCodexChatTools } = await loadModule('../src/server/codexChatTools.ts')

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
  assert.equal(reply, `Added "Sign in on the Mac mini" (due Sun 13 Dec, 9:00 AM) as an idea for the user to start. To-do id: ${todo.id}. `
    + 'It has no steps and nothing known yet: add 2 to 5 steps and what you already know, each a dated fact with its source, with update, so its page reads as a brief and its chat builds on it. '
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Sign in on the Mac mini](#/?todo=${todo.id})`, 'an idea with only a note gets a nudge to fill in its brief, never a refusal')
  assert.deepEqual({ text: todo.text, note: todo.note, cwd: todo.cwd, dueAtIso: todo.dueAtIso, threadId: todo.threadId, suggestedByThreadId: todo.suggestedByThreadId }, {
    text: 'Sign in on the Mac mini', note: 'Claude is signed out there.', cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z', threadId: null, suggestedByThreadId: 'chat-1',
  })
  assert.deepEqual(cwdLookups, ['chat-1'])
  assert.deepEqual(published, [await store.list()])

  assert.match(await call({ action: 'add', text: 'Back up the photos', cwd: '/work/photos', dueAtIso: '2026-12-14T00:00:00+08:00' }), /^Added "Back up the photos" \(due Mon 14 Dec\) as an idea for the user to start\. To-do id: /u)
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

  assert.equal(await call({ action: 'complete', todoId: id }), 'Finished "Renew the domain". Now reply with the result itself in plain words.', 'a chat not working on it closes it')
  assert.notEqual((await store.list())[0].completedAtIso, null)
  assert.equal(await call({ action: 'reopen', todoId: ` ${id} ` }), 'Reopened: "Renew the domain".')
  assert.equal((await store.list())[0].completedAtIso, null)
  assert.equal(await call({ action: 'update', todoId: id, text: 'Renew both domains', note: 'They expire together.' }), 'Updated: "Renew both domains" (due Sun 20 Dec, 10:30 AM).')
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

  assert.match(await call({ action: 'add', text: 'From no chat' }, ''), /^Added "From no chat" as an idea for the user to start\./u)
  assert.equal((await store.list())[0].suggestedByThreadId, null, 'a call from no chat suggests nothing')
})

test('update adds updates and resources, replaces steps, and finds the to-do its chat was started from', async (t) => {
  const { store, call } = await setUp(t)
  await call({ action: 'add', text: 'Book the rental car', steps: ['Compare cars'], updates: [{ text: 'Stay booked (mail, 2 Dec)' }], resources: [{ link: 'https://example.com/a' }] })
  const [{ id }] = await store.list()
  await store.update(id, { threadId: 'chat-work' })

  assert.equal(await call({ action: 'update', updates: [{ text: 'Tabirai has a 4WD with snow tyres (14 Dec)', source: 'Tabirai', link: 'https://example.com/car' }], resources: [{ link: 'https://example.com/a' }, { link: '/work/trip/cars.md', label: 'Car comparison' }], steps: ['Pick the pickup point', 'Book it'] }, 'chat-work'), 'Updated: "Book the rental car".')
  const [todo] = await store.list()
  assert.deepEqual(todo.steps, [{ text: 'Pick the pickup point', status: 'todo' }, { text: 'Book it', status: 'todo' }])
  assert.deepEqual(todo.updates.map((update) => update.text), ['Stay booked (mail, 2 Dec)', 'Tabirai has a 4WD with snow tyres (14 Dec)'])
  assert.deepEqual(todo.resources.map((resource) => resource.link.target), ['https://example.com/a', '/work/trip/cars.md'], 'a resource already listed is not added twice')

  const listed = JSON.parse(await call({ action: 'list' }))
  assert.deepEqual(listed.todos.map(({ state, chatId, steps, updates }) => ({ state, chatId, steps, updates })), [{ state: 'idle', chatId: 'chat-work', steps: 2, updates: 2 }], "a started task whose chat nobody has heard from reads as the app's row does")
  assert.equal(listed.states.idle, 'started; its chat finished a reply with nothing new for the user', 'what the word means, said once')
})

test("a task's chat ticks its steps with update: one alone, with a short result the user reads as written", async (t) => {
  const { store, call } = await setUp(t)
  await call({ action: 'add', text: 'Book the rental car', steps: ['Compare winter cars for 23 to 30 Jan', 'Pick the pickup point', 'Book the car once you choose one'] })
  const [{ id }] = await store.list()
  await store.update(id, { threadId: 'chat-work' })

  assert.equal(await call({ action: 'update', steps: [{ text: 'Compare winter cars for 23 to 30 Jan', status: 'done', result: 'The JR Fit is cheapest, S$419' }, { text: 'Pick the pickup point', status: 'doing' }] }, 'chat-work'), 'Updated: "Book the rental car".')
  assert.deepEqual((await store.list())[0].steps, [
    { text: 'Compare winter cars for 23 to 30 Jan', status: 'done', result: 'The JR Fit is cheapest, S$419', doneAtIso: '2026-12-12T09:00:00.000Z' },
    { text: 'Pick the pickup point', status: 'doing' },
    { text: 'Book the car once you choose one', status: 'todo' },
  ], 'the steps it gave changed, the one done landed now; the one it left out stays')
  assert.deepEqual(JSON.parse(await call({ action: 'list' })).todos.map(({ steps, stepsDone }) => [steps, stepsDone]), [[3, 1]])

  const refusal = await createTodoTool({ store, publish() {}, readThreadCwd: async () => '/work/app' }).run('chat-work', { action: 'update', steps: [{ text: 'Pick the pickup point', status: 'done', result: 'Listed it with todo_update made' }] }).catch((error) => error.message)
  assert.match(refusal, /step 1 names todo_update/u, 'a result is read as written, so it names no tool either')
  await assert.rejects(call({ action: 'update', todoId: id, steps: [{ text: 'Pick the pickup point', status: 'finished' }] }), /steps\[0\]\.status must be one of todo, doing, done, skipped/u)
  assert.equal(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties.steps.description.includes('never tool calls'), true, 'steps are what the user would see happen')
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
    { text: 'Newer and done', due: null, state: 'done', when: 'Sat 12 Dec, 5:00 PM', cwd: '/work/app' },
  ])
})

test("list tells each task's state in the words the app's rows use, when and how its chat's last reply ended, its chat and page, and which the caller follows", async (t) => {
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
        'Book the car': { state: 'idle', atIso: '2026-12-12T06:05:00.000Z', outcome: 'Booked a 4WD at Iiyama station.' },
        'Fix the build': { state: 'failed', atIso: '2026-12-12T06:10:00.000Z', outcome: 'Usage limit reached.' },
        'Plan the route': { state: 'needs_input', atIso: null, outcome: '' },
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
      'Book the car': { state: 'idle', when: 'Sat 12 Dec, 2:05 PM', outcome: 'Booked a 4WD at Iiyama station.', youFollow: false },
      'Fix the build': { state: 'failed', when: 'Sat 12 Dec, 2:10 PM', outcome: 'Usage limit reached.', youFollow: true },
      'Plan the route': { state: 'needs input', when: undefined, outcome: undefined, youFollow: true },
    }[todo.text],
    chatId: `chat-${String(index)}`,
    link: `#/?todo=${todo.id}`,
  })))
  assert.deepEqual(Object.keys(listed.states).sort(), ['failed', 'idle', 'needs input', 'working'], 'the meaning of each word listed, once')
})

test('a call with text past its limits is kept, cut at a word, and its answer says what was shortened', async (t) => {
  const { store, call } = await setUp(t)
  const longStep = 'Split our Stripe sales by product and channel for the last twelve months, including the Telegram bot, the website checkout and the school bulk licences, so we can see which of them grew, which fell, and why'
  assert.ok(longStep.length > 200)

  const reply = await call({ action: 'add', text: 'Test a sharper positioning', steps: [longStep, 'Fill in the five positioning parts'] })
  const [todo] = await store.list()
  assert.equal(reply, `Added "Test a sharper positioning" as an idea for the user to start. To-do id: ${todo.id}. `
    + 'Shortened to fit: steps[0] to 200 characters, cut at a word and ending in "…". '
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Test a sharper positioning](#/?todo=${todo.id})`)
  assert.equal(todo.steps[0].text, 'Split our Stripe sales by product and channel for the last twelve months, including the Telegram bot, the website checkout and the school bulk licences, so we can see which of them grew, which fell…')
  assert.equal(todo.steps[1].text, 'Fill in the five positioning parts')

  const tooMany = Array.from({ length: 31 }, (_, index) => `Step ${String(index + 1)}`)
  assert.equal(await call({ action: 'update', todoId: todo.id, note: 'n'.repeat(1001), steps: tooMany }),
    'Updated: "Test a sharper positioning". Shortened to fit: note to 1000 characters, cut at a word and ending in "…"; kept only the first 30 steps.')
  const [updated] = await store.list()
  assert.equal(updated.note.length, 1000)
  assert.deepEqual(updated.steps.map((step) => step.text), tooMany.slice(0, 30))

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
  await assert.rejects(run({ action: 'update', todoId: kept.id }), /Give text, note, instructions, headline, dueAtIso, cwd, steps, updates, resources, made, follow, queue or notYet to update/u)
  await assert.rejects(run({ action: 'update', todoId: kept.id, headline: 7 }), /headline must be a string/u)
  await assert.rejects(run({ action: 'update', todoId: kept.id, userDoes: 'yes' }), /userDoes must be true or false/u)
  await assert.rejects(run({ action: 'complete', todoId: kept.id, review: 'no' }), /review must be true or false/u)
  await assert.rejects(run({ action: 'add', text: 'x', userDoes: 1 }), /userDoes must be true or false/u)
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
  assert.match(claudeTool.description, /Every task is the user's: work they asked for \(one task per piece of work\), something only they can do, or an idea they'd want for their own life or work\./u)
  assert.match(claudeTool.description, /Never add one for your own steps, fixes, tests, checks or follow-ups/u)
  assert.match(claudeTool.description, /tell the user which date you chose/u)
  assert.match(claudeTool.description, /add puts an idea on their list for them to start, or with userDoes: true their own to-do/u)
  assert.match(claudeTool.description, /You follow the tasks you suggest or start: this chat gets a \[Task\] note when the task's chat finishes a reply that changed the task, answered your follow-up or stopped with an error, and when another chat marks it done or deletes it/u)
  assert.match(claudeTool.description, /Run work the user asked for yourself, don't suggest it: start it in a chat of its own \(at most 3 in one reply\), work on it here with start and here: true, or queue it with add, queue: true and a queueReason, and start it once it can go\./u)
  assert.match(claudeTool.description, /When something needs the user's explicit permission \(spending money, sending messages for them, anything that can't be undone\), suggest it and say why in its note, or post a decision card/u)
  assert.match(claudeTool.description, /The note already shows in this chat as a card with the task's reply, so never restate it\./u, 'the card already carries the result, so a reply restating it only doubles it')
  assert.match(claudeTool.description, /record a decision or update with update, post a review card with inbox_post when the user should sign off, or write a line with a next step or question the card doesn't give/u)
  assert.match(claudeTool.description, /Otherwise, such as for a result the card already shows, thanks passed on or a done task, reply with only NO_REPLY, which the user never sees\./u, 'a note with nothing for the user gets the reply no screen shows')
  assert.doesNotMatch(claudeTool.description, /end your turn without writing anything/u, 'models almost never end a turn in silence; they do reply with only NO_REPLY')
  assert.doesNotMatch(claudeTool.description, /one line that leads with the outcome/u, 'no reply that restates the outcome under its own card')
  assert.match(claudeTool.description, /Write to the user in plain words, with the real numbers and dates: they read text, note and steps as written\./u, 'it asks for the plain voice')
  assert.match(claudeTool.description, /How the task's chat should do the work, such as files to write or how to finish, goes in instructions, which only that chat reads\./u)
  assert.equal(claudeTool.shape.instructions.safeParse('Write it to heat-pump.md.').success, true)
  assert.match(claudeTool.description, /keep its headline current/u)
  assert.match(claudeTool.description, /Finish with complete and a headline saying what's ready when the work leaves the user something to look at/u)
  assert.match(claudeTool.description, /a chore with nothing for them to see, such as a restart or a clean-up, completes with review: false\./u)
  assert.match(claudeTool.description, /Your replies give the result itself, never the bookkeeping: don't describe the Tasks list, task states or clearing a task\./u)
  assert.match(claudeTool.description, /Reply with the result itself in plain words, never with the task's state on their list or how to clear it\./u, 'and so do its instructions')
  assert.match(claudeTool.description, /follow: false stops the notes/u)
  assert.deepEqual(Object.keys(claudeTool.shape), ['action', 'todoId', 'text', 'note', 'instructions', 'headline', 'review', 'userDoes', 'separate', 'dueAtIso', 'cwd', 'steps', 'updates', 'resources', 'made', 'queue', 'queueReason', 'reason', 'here', 'follow', 'message', 'channel', 'repeat'])
  assert.match(claudeTool.description, /List what the work made with made when your file edits don't show it, such as renders, screenshots and pages you put online\./u)
  assert.match(claudeTool.description, /When you work on a task here, or in a chat that also holds other work, always list its result with made, since its page shows only what you list\./u, 'a shared chat\'s task page shows only what it lists')
  assert.match(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties.made.description, /For a task you work on here, or in a chat that also holds other work, always list its result, since its page shows only what you list\./u)
  for (const field of ['review', 'userDoes', 'separate']) {
    assert.equal(claudeTool.shape[field].safeParse(true).success, true, field)
    assert.equal(claudeTool.shape[field].safeParse('yes').success, false, field)
  }
  assert.equal(claudeTool.shape.headline.safeParse('Your list for today is ready').success, true)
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
  assert.match(reply, /^Added "Reply to the landlord" as an idea for the user to start\. To-do id: ([0-9a-f-]{36})\. Its task page is #\/\?todo=\1; link it in your reply as \[Reply to the landlord\]\(#\/\?todo=\1\)$/u)
  assert.deepEqual(cwdLookups, ['chat-1'])
  const [added] = await store.list()
  assert.deepEqual([added.cwd, added.suggestedByThreadId, added.steps], ['/work/app', 'chat-1', [{ text: 'Draft the reply', status: 'todo' }]])
})

test('every Codex chat CodexUI starts gets the tool and its instructions', () => {
  const params = withCodexChatTools({
    cwd: '/work/app',
    dynamicTools: [{ name: 'other_tool' }, { name: 'todo_update', description: 'stale copy' }],
    developerInstructions: 'Be brief.',
  }, [{ spec: TODO_DYNAMIC_TOOL_SPEC, instructions: TODO_TOOL_INSTRUCTIONS }])
  assert.deepEqual(params.dynamicTools.map((spec) => spec.name), ['other_tool', 'todo_update'])
  assert.equal(params.dynamicTools[1], TODO_DYNAMIC_TOOL_SPEC)
  assert.equal(params.developerInstructions, `Be brief.\n\n${TODO_TOOL_INSTRUCTIONS}`)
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

test("a task's own chat finishes it as Ready for review without a todoId, reopens it, and either can repeat", async (t) => {
  const { store, tool, published } = await setUp(t)
  await tool.run('chat-c', { action: 'add', text: 'Book the rental car' })
  const [task] = await store.list()
  await store.update(task.id, { threadId: 'chat-t' })

  assert.equal(await tool.run('chat-t', { action: 'complete', headline: 'Your car shortlist is ready: the JR Fit leads at S$419' }),
    'Finished "Book the rental car" for the user to look over. If the user writes to you about it, finish it again once that\'s handled. Now reply with the result itself in plain words.')
  const ready = (await store.list())[0]
  assert.deepEqual([ready.completedAtIso, ready.readyAtIso, ready.headline], [null, '2026-12-12T09:00:00.000Z', { text: 'Your car shortlist is ready: the JR Fit leads at S$419', atIso: '2026-12-12T09:00:00.000Z' }],
    'work with a result waits for the user, open, with its line')
  assert.deepEqual(published.at(-1), await store.list(), 'open pages hear it')
  assert.match(await tool.run('chat-t', { action: 'complete' }), /^Finished "Book the rental car" for the user to look over\. If the user/u, 'completing again keeps its line')
  assert.equal(await tool.run('chat-t', { action: 'reopen' }), 'Reopened: "Book the rental car".')
  const reopened = (await store.list())[0]
  assert.deepEqual([reopened.readyAtIso, reopened.headline], [undefined, undefined], 'back at work: no wait for review, no line')
  assert.equal(await tool.run('chat-t', { action: 'reopen' }), '"Book the rental car" is open already.')
  assert.equal(await tool.run('chat-t', { action: 'update', note: 'Prefers an automatic.' }), 'Updated: "Book the rental car".')
  assert.equal((await store.list())[0].note, 'Prefers an automatic.')

  assert.equal(await tool.run('chat-t', { action: 'complete', review: false, headline: 'Cancelled the old booking' }), 'Finished "Book the rental car". Now reply with the result itself in plain words.', 'a chore closes at once')
  const done = (await store.list())[0]
  assert.deepEqual([done.completedAtIso, done.completedBy, done.readyAtIso, done.headline?.text], ['2026-12-12T09:00:00.000Z', { kind: 'chat', threadId: 'chat-t' }, undefined, 'Cancelled the old booking'])
  assert.equal(await tool.run('chat-t', { action: 'complete' }), '"Book the rental car" was finished already.', 'its done task is still its own')
  assert.equal(await tool.run('chat-t', { action: 'reopen' }), 'Reopened: "Book the rental car".')

  await assert.rejects(tool.run('chat-c', { action: 'complete' }), { message: 'todoId is required to complete a to-do that this chat was not started from.' })
  await assert.rejects(tool.run('chat-c', { action: 'reopen' }), { message: 'todoId is required to reopen a to-do that this chat was not started from.' })
  assert.equal(await tool.run('chat-c', { action: 'complete', todoId: task.id }), 'Finished "Book the rental car". Now reply with the result itself in plain words.', 'another chat names it, and closes it')
  await tool.run('chat-c', { action: 'reopen', todoId: task.id })
  assert.match(await tool.run('chat-c', { action: 'complete', todoId: task.id, review: true }), /^Finished "Book the rental car" for the user to look over\./u, 'another chat may ask for a review')

  // Jo's own to-do started as a chat: its chat finishes it as any task's chat does.
  const own = (await store.create({ text: 'Renew the passport', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(own.id, { threadId: 'chat-own' })
  assert.match(await tool.run('chat-own', { action: 'complete' }), /^Finished "Renew the passport" for the user to look over\. Lead your reply with what's ready: its first plain sentence becomes the task's line\./u)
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
  assert.equal(reply, `"Book the rental car" is open already (to-do id ${todo.id}), so nothing was added: change that one with update instead of adding another. `
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Book the rental car](#/?todo=${todo.id})`)
  assert.deepEqual(await store.list(), [todo], 'nothing added or changed')
  assert.equal(published.length, 1, 'nothing to tell open pages')
  await call({ action: 'complete', todoId: todo.id })
  assert.equal((await store.list())[0].completedAtIso, '2026-12-12T09:00:00.000Z')
  assert.match(await call({ action: 'add', text: 'Book the rental car' }), /^Added "Book the rental car"/u, 'a done one is no duplicate')
})

test("the tool tells chats to list before adding, that tasks are the user's, and how a task's own chat finishes it", () => {
  for (const text of [TODO_TOOL_INSTRUCTIONS, createClaudeTodoTool({ run: async () => '' }).description]) {
    assert.match(text, /Before add or start, list the tasks: when an open task already covers the work, update it or message its chat instead of adding a near-duplicate/u)
    assert.match(text, /Tasks are the user's, not yours/u)
    assert.match(text, /todo_update refuses a new task then unless you pass separate: true/u)
    assert.match(text, /finish it yourself with complete, which needs no todoId for your own task: give a headline saying what's ready, or review: false for a chore with nothing to see/u)
    assert.match(text, /If the user writes to you after it is ready or done, it opens again: complete it again once that is handled/u)
  }
  assert.match(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties.todoId.description, /complete, reopen, update and repeat can leave it out to act on the task this chat was started as/u)
  assert.match(TODO_DYNAMIC_TOOL_SPEC.description, /message sends a follow-up to a started task's chat once it is not replying/u)
})

test("every chat, Claude or Codex, reads the milestone rule: one task per piece of work it does here, whose steps are milestones the user would recognise, within the rules that tasks are the user's", async () => {
  const claudeTool = createClaudeTodoTool({ run: async () => '', description: async () => TODO_DYNAMIC_TOOL_SPEC.description })
  const read = [
    ['the instructions', TODO_TOOL_INSTRUCTIONS],
    ['a Claude chat', claudeTool.description],
    ['a Claude chat, each reply', await claudeTool.describe()],
    ['a Codex chat', withCodexChatTools({}).developerInstructions],
  ]
  for (const [who, text] of read) {
    assert.match(text, /When the user asks for a piece of work you'll do in this chat over more than a reply or two, such as a feature, a round of fixes or research, track it as one task: start it with here: true, named for their outcome in plain words\./u, `${who}: the work is one task, in the chat that does it`)
    assert.match(text, /Its steps are milestones they'd recognise, such as built, checked and live, not your working steps: tick each done with a plain result as it lands, add milestones as the work grows, and keep the headline on the latest\./u, `${who}: milestones, not working steps`)
    assert.match(text, /A later ask toward the same outcome is a new milestone on that task, reopened first if it was ready or done; a different outcome is its own task, with separate: true\./u, `${who}: a later ask`)
    assert.match(text, /Mark it ready with complete only when there's something to try or sign off\. Never add a task per message, step or quick question\./u, `${who}: ready only with something to see; never a task per message`)
    // It refines the rules that tasks are the user's and a chat's own steps go in its task; it replaces neither.
    assert.match(text, /Tasks are the user's, not yours/u, who)
    assert.match(text, /While this chat works on a task, its steps, checks and follow-ups go in that task's steps and updates/u, who)
  }
  assert.match(TODO_DYNAMIC_TOOL_SPEC.description, /work they asked for \(one task per piece of work\)/u, 'a later ask toward the same outcome is no new task')
  assert.match(TODO_DYNAMIC_TOOL_SPEC.description, /Never add one for your own steps, fixes, tests, checks or follow-ups/u)
})

test("a chat working on a task can't add or start another unless it says the new one is separate, so its own steps stay in its task", async (t) => {
  const { store, tool } = await setUp(t)
  const { todo: task } = await store.create({ text: 'Book the rental car', note: null, cwd: '/work/app', dueAtIso: null, suggestedByThreadId: 'chat-c' })
  await store.update(task.id, { threadId: 'chat-t' })

  for (const args of [
    { action: 'add', text: 'Run the e2e tests' },
    { action: 'add', text: 'Check the booking page', queue: true, queueReason: 'after the search' },
    { action: 'add', text: 'Sign in to Tabirai', userDoes: true },
    { action: 'add', text: 'Fix the date picker', separate: false },
    { action: 'start', text: 'Compare pickup points', cwd: '/work/app' },
    { action: 'start', here: true, text: 'Retry the search' },
  ]) {
    await assert.rejects(tool.run('chat-t', args, 'turn-1'), (error) => {
      assert.match(error.message, /^No task was added or started: this chat is working on "Book the rental car" \(to-do id [\w-]+\), and tasks are the user's\. /u)
      assert.match(error.message, /todo_update update with steps \(which replace its list\) or updates \(which add to it\), and keep its headline current\./u)
      assert.match(error.message, /If the user must do something for it, ask them in your reply or post a decision card/u)
      assert.match(error.message, /pass separate: true\.$/u)
      return true
    }, JSON.stringify(args))
  }
  await assert.rejects(tool.run('chat-t', { action: 'add', text: 'x', separate: 'yes' }), /separate must be true or false/u)
  assert.deepEqual((await store.list()).map((todo) => todo.text), ['Book the rental car'], 'nothing was added')

  // Its own work goes in its task.
  assert.equal(await tool.run('chat-t', { action: 'update', steps: ['Compare pickup points', 'Retry the search'], updates: [{ text: 'Iiyama has the most 4WDs (Tabirai, 13 Dec)' }] }), 'Updated: "Book the rental car".')
  assert.deepEqual((await store.list())[0].steps.map((step) => step.text), ['Compare pickup points', 'Retry the search'])

  // Something of the user's beyond this task goes on their list once the chat says so.
  assert.match(await tool.run('chat-t', { action: 'add', text: 'Renew your passport before 20 Jan', userDoes: true, separate: true }), /^Added "Renew your passport before 20 Jan" as the user's own to-do\./u)
  await assert.rejects(tool.run('chat-t', { action: 'start', text: 'Book the hotel', separate: true }, 'turn-1'), /Starting tasks is not available here/u, 'past the guard, start goes on as before')

  // Starting a task that exists adds nothing.
  const { todo: queued } = await store.create({ text: 'Buy travel insurance', note: null, cwd: '/work/app', dueAtIso: null, suggestedByThreadId: 'chat-t' })
  assert.match(await tool.run('chat-t', { action: 'start', here: true, todoId: queued.id }), /^You work on "Buy travel insurance" here now/u)

  // A chat that took a task on here is working on it too: a further one needs separate.
  await assert.rejects(tool.run('chat-t', { action: 'add', text: 'Compare insurers' }), /^Error: No task was added or started: this chat is working on "/u)

  // Once its tasks are done, the chat is an ordinary chat again.
  for (const todo of await store.list()) if (todo.threadId === 'chat-t') await store.update(todo.id, { completed: true })
  assert.match(await tool.run('chat-t', { action: 'add', text: 'Book the ski lessons' }), /^Added "Book the ski lessons" as an idea for the user to start/u)

  // A chat that only follows tasks, such as the one that suggested them, adds as before.
  assert.match(await tool.run('chat-c', { action: 'add', text: 'Pick a ski school' }), /^Added/u)
})

test('a check-in may suggest tasks whatever its chat works on', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-todo-tool-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json') })
  let checkIn = false
  const tool = createTodoTool({ store, publish: () => undefined, readThreadCwd: async () => '/work/app', isCheckInTurn: () => checkIn })
  const { todo } = await store.create({ text: 'Tidy the Downloads folder', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-ch' })
  await store.update(todo.id, { threadId: 'chat-ch', runHere: true })
  await assert.rejects(tool.run('chat-ch', { action: 'add', text: 'Pay the phone bill by 17 Dec' }), /No task was added or started/u)
  checkIn = true
  assert.match(await tool.run('chat-ch', { action: 'add', text: 'Pay the phone bill by 17 Dec' }), /^Added/u)
})

test("update writes the task's line for the user on one line, cut at a word, and an empty one clears it; list shows it", async (t) => {
  const { store, tool } = await setUp(t)
  const { todo } = await store.create({ text: 'Find newsletters you no longer read', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })
  await store.update(todo.id, { threadId: 'chat-t' })

  assert.equal(await tool.run('chat-t', { action: 'update', headline: '  Checking which\n newsletters you opened this year ' }), 'Updated: "Find newsletters you no longer read".')
  assert.deepEqual((await store.list())[0].headline, { text: 'Checking which newsletters you opened this year', atIso: '2026-12-12T09:00:00.000Z' })
  const long = `Your unsubscribe replies are ready to send: ${'Citibank, OCBC, '.repeat(16)}and DBS`
  assert.match(await tool.run('chat-t', { action: 'update', headline: long }), /Shortened to fit: headline to 200 characters, cut at a word and ending in "…"\./u)
  assert.ok((await store.list())[0].headline.text.length <= 200)
  const listed = JSON.parse(await tool.run('chat-c', { action: 'list' })).todos[0]
  assert.equal(listed.line, (await store.list())[0].headline.text)

  await tool.run('chat-t', { action: 'update', headline: '' })
  assert.equal((await store.list())[0].headline, undefined)
  assert.equal('line' in JSON.parse(await tool.run('chat-c', { action: 'list' })).todos[0], false)
})

test("add with userDoes puts the user's own to-do on their list, and list tells it from an idea and a task ready for review", async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run('chat-1', { action: 'add', text: 'Pay the MyRepublic bill', note: 'S$7.90, asked for by 17 Dec.', userDoes: true })
  await tool.run('chat-1', { action: 'add', text: 'Buy travel insurance for the Japan ski trip' })
  const { todo: ready } = await store.create({ text: 'Daily todo', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-1' })
  await store.update(ready.id, { threadId: 'chat-t' })
  await tool.run('chat-t', { action: 'complete', headline: 'Your six-item list for Saturday is ready' })

  const todos = await store.list()
  const own = todos.find((todo) => todo.text === 'Pay the MyRepublic bill')
  assert.deepEqual([own.userDoes, own.suggestedByThreadId], [true, 'chat-1'], 'the chat that wrote it down stays linked')
  const listed = new Map(JSON.parse(await tool.run('chat-1', { action: 'list' })).todos.map((todo) => [todo.text, todo]))
  assert.deepEqual([listed.get('Pay the MyRepublic bill').state, listed.get('Pay the MyRepublic bill').userDoes], ['to do', true])
  assert.deepEqual([listed.get('Buy travel insurance for the Japan ski trip').state, listed.get('Buy travel insurance for the Japan ski trip').userDoes], ['suggested', undefined])
  assert.deepEqual([listed.get('Daily todo').state, listed.get('Daily todo').outcome, listed.get('Daily todo').line], ['ready for review', 'Your six-item list for Saturday is ready', 'Your six-item list for Saturday is ready'])

  await tool.run('chat-1', { action: 'update', todoId: own.id, userDoes: false })
  assert.equal((await store.list()).find((todo) => todo.id === own.id).userDoes, undefined, 'a chat can take it back as an idea')
})

test('add may give an idea its line for the row, why it matters now, apart from its note', async (t) => {
  const { store, call } = await setUp(t)
  await call({ action: 'add', text: 'Get checkout tracking live in gp-ai', note: 'Friday’s review found gp-ai doesn’t record when someone starts paying. Once you start, I’ll set up the fix and follow it to release.', headline: 'Moves The Wise Otter’s revenue work; the review session waits on your go' })
  const [todo] = await store.list()
  assert.deepEqual(todo.headline, { text: 'Moves The Wise Otter’s revenue work; the review session waits on your go', atIso: '2026-12-12T09:00:00.000Z' })
  await call({ action: 'add', text: 'Settle two personal year-end items' })
  assert.equal((await store.list())[0].headline, undefined, 'none unless given')
})

test('complete saves every field it takes in the same change: the steps ticked off, updates, what it made and the line', async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run('chat-c', { action: 'add', text: 'Make a beach day packing list' })
  const [task] = await store.list()
  await store.update(task.id, { threadId: 'chat-t' })

  // The call a live task chat made on 13 Dec, whose steps were dropped.
  await tool.run('chat-t', {
    action: 'complete',
    headline: 'Your three-item beach list is ready',
    steps: [{ text: 'Pick the three things you need most', status: 'done', result: 'Sunscreen, water, towel' }],
    updates: [{ text: 'You asked for three items (chat, 13 Dec)' }],
    made: [{ link: '/work/app/beach-list.md', label: 'Beach day list' }],
  })
  const ready = (await store.list())[0]
  assert.deepEqual(ready.steps, [{ text: 'Pick the three things you need most', status: 'done', result: 'Sunscreen, water, towel', doneAtIso: '2026-12-12T09:00:00.000Z' }])
  assert.deepEqual(ready.updates.map((update) => update.text), ['You asked for three items (chat, 13 Dec)'])
  assert.deepEqual(ready.made.map((entry) => [entry.label, entry.link.target]), [['Beach day list', '/work/app/beach-list.md']])
  assert.equal(ready.headline.text, 'Your three-item beach list is ready')
  assert.equal(ready.readyAtIso, '2026-12-12T09:00:00.000Z', 'and it waits for review')

  // Once done, complete still saves what it gives.
  await tool.run('chat-t', { action: 'complete', review: false })
  assert.equal(await tool.run('chat-t', { action: 'complete', steps: [{ text: 'Pick the three things you need most', status: 'done', result: 'Sunscreen, water, hat' }] }),
    '"Make a beach day packing list" was finished already. What you gave is saved on it.')
  assert.equal((await store.list())[0].steps[0].result, 'Sunscreen, water, hat')
  await assert.rejects(tool.run('chat-t', { action: 'complete', note: 'The user wants it short.' }), /Nothing was saved: the user reads/u, 'its words are checked as update checks them')
})

test('a field an action does not take is refused before anything is saved, saying which actions take it', async (t) => {
  const { store, tool, published } = await setUp(t)
  await tool.run('chat-1', { action: 'add', text: 'Renew the domain' })
  const [kept] = await store.list()
  const before = published.length

  await assert.rejects(tool.run('chat-1', { action: 'update', todoId: kept.id, note: 'Due Friday.', review: false }), {
    message: "Nothing was saved: update doesn't take review. It takes todoId, text, note, instructions, headline, userDoes, dueAtIso, cwd, steps, updates, resources, made, follow, queue, queueReason, reason and notYet. review goes with complete.",
  })
  await assert.rejects(tool.run('chat-1', { action: 'reopen', todoId: kept.id, headline: 'Back on it' }), /^Error: Nothing was saved: reopen doesn't take headline\. It takes todoId\. headline goes with add, complete or update\.$/u)
  await assert.rejects(tool.run('chat-1', { action: 'complete', todoId: kept.id, queue: true }), /complete doesn't take queue\. .+ queue goes with add or update\./u)
  await assert.rejects(tool.run('chat-1', { action: 'list', todoId: kept.id }), /^Error: Nothing was saved: list doesn't take todoId\. It takes channel\./u)
  await assert.rejects(tool.run('chat-1', { action: 'add', text: 'Plan the trip', here: true }), /add doesn't take here\. .+ here goes with start\./u)
  await assert.rejects(tool.run('chat-1', { action: 'start', todoId: kept.id, note: 'Use the cheaper registrar.' }), {
    message: "Nothing was saved: start with a todoId doesn't take note. It takes todoId, here, instructions, follow, separate and channel. To change the task, update it first, then start it.",
  })
  await assert.rejects(tool.run('chat-1', { action: 'update', todoId: kept.id, title: 'Renew it' }), /update doesn't take title\./u, 'a field no action takes is refused too')
  assert.deepEqual(await store.list(), [kept], 'nothing changed')
  assert.equal(published.length, before)
  assert.match(await tool.run('chat-1', { action: 'update', todoId: kept.id, note: 'Due Friday.', review: undefined }), /^Updated/u, 'a field left undefined is no field')
  assert.match(await tool.run('chat-1', { action: 'list', todoId: null, message: null }), /"open":1/u, 'nor is one left null, as some models send every field')
})

test('start by id keeps the follow and instructions it is given, here or in a chat of its own', async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run('chat-1', { action: 'add', text: 'Sort the photo library' })
  const [task] = await store.list()
  assert.match(await tool.run('chat-1', { action: 'start', todoId: task.id, here: true, instructions: 'Keep the originals.', follow: false }), /^You work on "Sort the photo library" here now/u)
  const started = (await store.list())[0]
  assert.deepEqual([started.instructions, started.follow, started.runHere], ['Keep the originals.', false, true])
})

test('every field an action takes is one the tool describes, and every field it describes some action takes', () => {
  const described = Object.keys(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties).filter((field) => field !== 'action')
  const taken = [...new Set(Object.values(ACTION_FIELDS).flat())]
  assert.deepEqual([...taken].sort(), [...described].sort())
})

test("a chat adds the user's checklist with dated items, list shows each item, and the chat ticks one it confirms by its words", async (t) => {
  const { store, call } = await setUp(t)
  const reply = await call({
    action: 'add',
    text: 'Get ready for Japan',
    userDoes: true,
    steps: [{ text: 'Book the Nagano rental car', dueAtIso: '2026-12-20T20:00:00+08:00' }, { text: 'Pay JPY 17,500 at Madarao check-in', dueAtIso: '2027-01-23T14:00:00+08:00' }, 'Pack'],
  })
  const [todo] = await store.list()
  assert.match(reply, /^Added "Get ready for Japan" as the user's own to-do, with a checklist of 3 items\. To-do id: /u)
  assert.deepEqual(todo.steps.map((step) => step.dueAtIso ?? null), ['2026-12-20T12:00:00.000Z', '2027-01-23T06:00:00.000Z', null])

  const listed = JSON.parse(await call({ action: 'list' })).todos[0]
  assert.deepEqual(listed.checklist, [
    { text: 'Book the Nagano rental car', done: false, due: 'Sun 20 Dec, 8:00 PM' },
    { text: 'Pay JPY 17,500 at Madarao check-in', done: false, due: 'Sat 23 Jan, 2:00 PM' },
    { text: 'Pack', done: false },
  ])

  await call({ action: 'update', todoId: todo.id, steps: [{ text: 'book the nagano rental car', status: 'done' }] })
  const [ticked] = await store.list()
  assert.deepEqual(ticked.steps.map((step) => [step.status, step.dueAtIso ?? null]), [['done', '2026-12-20T12:00:00.000Z'], ['todo', '2027-01-23T06:00:00.000Z'], ['todo', null]], 'one item ticked by its words, every date kept')
  assert.equal(ticked.completedAtIso, null)

  const idea = await call({ action: 'add', text: 'Compare travel insurance', steps: ['Compare Income and AIG'] })
  assert.doesNotMatch(idea, /checklist/u, "an idea's steps are what its chat would do, no checklist")
})

test('update takes notYet when the user asks to put a task off: a time to come, or an empty string to bring it back; nothing else takes it', async (t) => {
  const { store, call, tool } = await setUp(t)
  const added = await call({ action: 'add', text: 'Find newsletters you no longer read' })
  const todoId = /To-do id: ([^.\s]+)/u.exec(added)[1]
  const answer = await call({ action: 'update', todoId, notYet: '2027-01-04T09:00:00+08:00' })
  assert.match(answer, /waits in Later until Mon 4 Jan, 9:00 AM and comes back by itself then/u)
  assert.equal((await store.list())[0].snoozedUntilIso, '2027-01-04T01:00:00.000Z')
  assert.match(await call({ action: 'update', todoId, notYet: '' }), /back on their list now/u)
  assert.equal((await store.list())[0].snoozedUntilIso, undefined)
  const refused = (args) => tool.run('chat-1', args).then(() => 'saved', (error) => error.message)
  assert.match(await refused({ action: 'update', todoId, notYet: '2020-01-01T09:00:00+08:00' }), /notYet must be a time to come/u)
  assert.match(await refused({ action: 'update', todoId, notYet: 'after Christmas' }), /ISO 8601/u)
  assert.match(await refused({ action: 'add', text: 'Something else', notYet: '2027-01-04T09:00:00+08:00' }), /notYet goes with update/u, 'a chat puts off only what the user asks to, on a task that exists')
  assert.match(await refused({ action: 'complete', todoId, notYet: '2027-01-04T09:00:00+08:00' }), /doesn't take notYet/u)
  assert.match(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties.notYet.description, /only when the user asks/u)
})

test("list gives the user's newest 3 comments on a task, with when each was written; no chat writes one", async (t) => {
  const { store, call } = await setUp(t)
  const added = await call({ action: 'add', text: 'Compare ski passes' })
  const todoId = /To-do id: ([^.\s]+)/u.exec(added)[1]
  for (const words of ['Only Madarao', 'Weekdays only', 'Budget S$300', 'Check the night skiing']) await store.addComment(todoId, words)
  const [listed] = JSON.parse(await call({ action: 'list' })).todos
  assert.deepEqual(listed.comments.map((comment) => comment.text), ['Weekdays only', 'Budget S$300', 'Check the night skiing'])
  assert.match(listed.comments[0].when, /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [AP]M$/u)
  assert.equal(Object.keys(TODO_DYNAMIC_TOOL_SPEC.inputSchema.properties).includes('comments'), false, 'only the user writes comments, on the page')
})

test("a suggestion made as Everything made the Japan to-dos carries its brief: steps, dated facts with their sources and the mail it came from, all in the brief its chat starts with", async (t) => {
  const { store, call } = await setUp(t)
  const suggestion = {
    action: 'add',
    text: 'Compare ski passes for Madarao and Nozawa',
    note: "Madarao's 3-day pass is S$40 cheaper if you buy it before 20 Dec. Once you start, I'll compare the passes for your 23 to 30 Jan stay and leave buying to you.",
    steps: ['Compare 3-day and 5-day passes for each resort', 'Check the early-bird deadline'],
    updates: [{ text: 'Early-bird price ends 20 Dec (mail, 12 Dec)', source: 'Gmail', link: 'https://mail.google.com/mail/u/0/#inbox/18c9a2f1e3' }],
    resources: [{ link: 'https://mail.google.com/mail/u/0/#inbox/18c9a2f1e3', label: 'Madarao early-bird mail from 12 Dec' }],
  }
  const added = await call(suggestion)
  assert.doesNotMatch(added, /no steps and nothing known/u, 'a full brief gets no nudge')
  const [todo] = await store.list()
  const { todoChatMessage, KNOWN_HEAD } = await import(`data:text/javascript;base64,${Buffer.from((await (await import('esbuild')).build({ entryPoints: [fileURLToPath(new URL('../src/utils/inboxTasks.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' })).outputFiles[0].contents).toString('base64')}`)
  const brief = todoChatMessage(todo)
  const blocks = brief.split('\n\n')
  const at = (head) => blocks.findIndex((block) => block.startsWith(head))
  assert.equal(KNOWN_HEAD, "What's known so far:")
  assert.match(blocks[at(KNOWN_HEAD)], /- Early-bird price ends 20 Dec \(mail, 12 Dec\) · Gmail \(https:\/\/mail\.google\.com\//u, 'each fact with its source and link')
  assert.ok(at(KNOWN_HEAD) < at('Suggested steps:'), "what's known comes before the steps")
  assert.match(brief, /Suggested steps:\n1\. Compare 3-day and 5-day passes for each resort\n2\. Check the early-bird deadline/u)
  assert.match(brief, /Resources:\n(?:.*\n)*- Madarao early-bird mail from 12 Dec: https:\/\/mail\.google\.com\//u, 'the mail it came from, by a plain label')
  assert.match(brief, /Build on what's known so far rather than redoing it/u)
  assert.match(TODO_DYNAMIC_TOOL_SPEC.description, /fill it as a brief: the note \(why now, with the real facts; what you'll do once it starts; what stays theirs or needs their yes\), 2 to 5 steps, updates with what you already know, each a dated fact with its source/u)
  assert.match(TODO_DYNAMIC_TOOL_SPEC.description, /resources for the mail \(its Gmail link\)/u)
  const own = await call({ action: 'add', text: 'Pay the MyRepublic bill', userDoes: true })
  assert.doesNotMatch(own, /no steps/u, "the user's own quick to-do needs no brief")
})
