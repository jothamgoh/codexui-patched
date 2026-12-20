import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const {
  ChatMailbox,
  InboxService,
  InboxStore,
  TaskFollower,
  TaskLifecycle,
  TaskNoteStore,
  TodoStore,
  parseChatMail,
} = await loadModules(
  '../src/server/chatMailbox.ts',
  '../src/server/inboxService.ts',
  '../src/server/inboxStore.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskLifecycle.ts',
  '../src/server/taskNoteStore.ts',
  '../src/server/todoStore.ts',
  '../src/utils/chatMail.ts',
)

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function eventually(check, timeoutMs = 2_000) {
  const started = Date.now()
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error
    }
    await delay(5)
  }
}

/**
 * The lifecycle as the server wires it: the inbox tells it each answer, the mailbox each message
 * the user writes. Chats are a fake rpc that records what each was sent, and how its task stood then.
 */
async function setUp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-lifecycle-'))
  // One cleanup stops everything first, then removes the folder the state files live in.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    mailbox.stop()
    await Promise.all([todos.list(), inboxStore.read()])
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const todos = new TodoStore({ stateFilePath: join(directory, 'todos.json') })
  const published = []
  const lifecycle = new TaskLifecycle({ todos, publishTodos: (list) => published.push(list) })
  const sent = []
  const replying = new Set()
  const rpc = async (method, params) => {
    if (method === 'thread/read') return { thread: { id: params.threadId, name: 'A chat', cwd: '/work' } }
    if (method === 'turn/start') {
      const task = (await todos.list()).find((todo) => todo.threadId === params.threadId)
      sent.push({ threadId: params.threadId, text: params.input[0].text, taskDone: Boolean(task?.completedAtIso) })
      return { turn: { id: `turn-${String(sent.length)}` } }
    }
    return {}
  }
  const mailbox = new ChatMailbox({
    rpc,
    isReplying: (threadId) => replying.has(threadId),
    settleDelayMs: 0,
    retryIntervalMs: 60_000,
    onUserWrote: (threadId) => void lifecycle.userWrote(threadId),
  })
  const inboxStore = new InboxStore({ stateFilePath: join(directory, 'inbox.json') })
  const inbox = new InboxService({ store: inboxStore, rpc, publish() {}, mailbox, answered: (item) => lifecycle.cardAnswered(item) })
  /** A task chat-c suggested, started as `chatId`; `own` makes it one of Jo's to-dos instead. */
  const task = async (text, chatId, { own = false, done = '' } = {}) => {
    const { todo } = await todos.create({ text, note: null, cwd: null, dueAtIso: null, suggestedByThreadId: own ? null : 'chat-c' })
    await todos.update(todo.id, { threadId: chatId })
    if (done) await todos.update(todo.id, { completed: true }, done === 'user' ? null : done)
    return todo.id
  }
  const find = async (id) => (await todos.list()).find((todo) => todo.id === id)
  const card = (threadId, kind = 'review', title = 'The draft is ready') => inbox.post(threadId, {
    kind, priority: 'normal', title, summary: 'Read it.', recommendation: '', options: kind === 'decision' ? ['Yes', 'No'] : [], evidence: [], replacesItemId: '',
  }).then(({ item }) => item.id)
  return { todos, lifecycle, published, sent, replying, mailbox, inbox, task, find, card, cleanups, directory }
}

test("approving a review its task's chat posted marks the task done by the user before the chat hears; changes and reject keep it open", async (t) => {
  const { task, find, card, inbox, sent, published } = await setUp(t)
  const approved = await task('Draft the newsletter', 'chat-a')
  const changed = await task('Draft the invite', 'chat-b')
  const rejected = await task('Draft the menu', 'chat-r')

  await inbox.answer(await card('chat-a'), { verdict: 'approve' })
  const done = await find(approved)
  assert.deepEqual([Boolean(done.completedAtIso), done.completedBy], [true, { kind: 'user' }])
  assert.deepEqual(published.at(-1).find((todo) => todo.id === approved).completedBy, { kind: 'user' }, 'open pages hear it')
  await eventually(() => assert.deepEqual(sent.filter((entry) => entry.threadId === 'chat-a').map((entry) => [entry.text.split('\n')[0].replace(/\(card \S+\)/u, '(card)'), entry.taskDone]), [
    ['[Inbox] Approved your review “The draft is ready” (card).', true],
  ]), 'the chat still gets the approval, after its task is done')

  await inbox.answer(await card('chat-b'), { verdict: 'changes', comment: 'Shorter, please.' })
  await inbox.answer(await card('chat-r'), { verdict: 'reject', comment: 'Not this one.' })
  assert.equal((await find(changed)).completedAtIso, null, 'asking for changes keeps it open: the chat works on')
  assert.equal((await find(rejected)).completedAtIso, null, 'rejecting keeps it open: the chat decides what is next')
  await eventually(() => assert.deepEqual(sent.map((entry) => entry.threadId).sort(), ['chat-a', 'chat-b', 'chat-r']), 'each chat gets its answer')
})

test('only an approved review from the chat of one open task a chat runs closes it', async (t) => {
  const { task, find, card, inbox, sent } = await setUp(t)
  const decided = await task('Pick the venue', 'chat-d')
  const told = await task('Watch the weather', 'chat-f')
  const own = await task('Renew the passport', 'chat-own', { own: true })
  const first = await task('First of two', 'chat-two')
  const second = await task('Second of two', 'chat-two')

  await inbox.answer(await card('chat-d', 'decision', 'Which venue?'), { verdict: 'choose', choice: 'Yes' })
  await inbox.answer(await card('chat-f', 'fyi', 'Rain on Saturday'), { verdict: 'ack', comment: 'Thanks' })
  await inbox.answer(await card('chat-own'), { verdict: 'approve' })
  await inbox.answer(await card('chat-two'), { verdict: 'approve' })
  await inbox.answer(await card('chat-none'), { verdict: 'approve' })
  for (const id of [decided, told, own, first, second]) assert.equal((await find(id)).completedAtIso, null, `${(await find(id)).text} stays open`)
  await eventually(() => assert.equal(sent.length, 5))
})

test("the user writing into a done task's chat opens it again; the chat's own task stays as it is otherwise", async (t) => {
  const { task, find, mailbox, published, sent } = await setUp(t)
  const byChat = await task('Book the car', 'chat-t', { done: 'chat-t' })
  const byUser = await task('Book the lodge', 'chat-l', { done: 'user' })
  const own = await task('Renew the passport', 'chat-own', { own: true, done: 'user' })
  const open = await task('Plan the route', 'chat-o')

  mailbox.userWrote('chat-t')
  mailbox.userWrote('chat-l')
  mailbox.userWrote('chat-own')
  mailbox.userWrote('chat-o')
  mailbox.userWrote('chat-elsewhere')
  await eventually(async () => assert.equal((await find(byChat)).completedAtIso, null))
  await eventually(async () => assert.equal((await find(byUser)).completedAtIso, null), 'whoever marked it done')
  const reopened = await find(byChat)
  assert.deepEqual([reopened.completedBy, reopened.follow, reopened.threadId], [undefined, true, 'chat-t'], 'open, still followed, the same chat')
  assert.notEqual((await find(own)).completedAtIso, null, "Jo's own to-dos are only ticked by hand")
  assert.equal((await find(open)).completedAtIso, null)
  assert.equal(published.length, 2, 'only the two reopened tasks were news')
  assert.deepEqual(sent, [], 'writing is not mail: the composer sends it')
})

test('notes, [From …] messages and scheduled runs reaching a done task’s chat open nothing', async (t) => {
  const { task, find, mailbox, sent } = await setUp(t)
  const done = await task('Book the car', 'chat-t', { done: 'chat-t' })
  const parts = [
    { id: 'n1', threadId: 'chat-t', text: '[Task] “Plan the route” finished a reply (task x, chat y):\nDone.', atIso: '2026-12-12T09:00:00.000Z' },
    { id: 'm1', threadId: 'chat-t', text: '[From channel “Travel”] Also a ski rack.', atIso: '2026-12-12T09:00:01.000Z' },
    { id: 'r1', threadId: 'chat-t', text: '[Repeat] Check the prices again.', atIso: '2026-12-12T09:00:02.000Z' },
  ]
  const recorded = []
  mailbox.addSource({ waiting: async () => parts.filter((part) => !recorded.includes(part.id)), record: async (sending) => { recorded.push(...sending.map((part) => part.id)) } })
  mailbox.wake('chat-t')
  await eventually(() => assert.equal(sent.length, 1))
  await delay(20)
  assert.notEqual((await find(done)).completedAtIso, null)
})

test("a done note its chat held is taken back when the user writes to that chat and the task opens again", async (t) => {
  const { todos, task, find, mailbox, replying, sent, cleanups, directory } = await setUp(t)
  const notes = new TaskNoteStore({ stateFilePath: join(directory, 'notes.json') })
  const follower = new TaskFollower({
    todos, notes, mailbox, isWorking: (threadId) => replying.has(threadId), chatsWaitingOnUser: async () => new Set(), publishTodos() {}, settleMs: 10,
  })
  await follower.start()
  cleanups.push(async () => {
    follower.stop()
    await notes.ready()
  })
  const id = await task('Book the car', 'chat-t')
  const emit = (method, params) => {
    if (method === 'turn/completed') replying.delete(params.threadId)
    mailbox.handleNotification({ method, params })
    follower.handleNotification({ method, params })
  }
  replying.add('chat-t')
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'a' } })
  await todos.update(id, { completed: true }, 'chat-t')
  mailbox.userWrote('chat-t')
  await eventually(async () => assert.equal((await find(id)).completedAtIso, null))
  // The reply keeps the task's line current, so it is news for the chat that follows the task.
  await todos.update(id, { headline: 'Adding the ski rack you asked for' }, 'chat-t')
  emit('item/completed', { threadId: 'chat-t', item: { type: 'agentMessage', text: 'Booked. Adding the ski rack you asked for.' } })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'a', status: 'completed' } })
  await eventually(() => assert.equal(sent.filter((entry) => entry.threadId === 'chat-c').length, 1))
  assert.deepEqual(parseChatMail(sent.find((entry) => entry.threadId === 'chat-c').text).map((part) => part.note.event), ['finished'], 'no done note for a task open again')
  await eventually(async () => assert.equal((await notes.ready()).length, 0))
})

test('the lifecycle never fails what the user did when the to-dos cannot be read', async () => {
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const broken = new TaskLifecycle({ todos: { list: async () => { throw new Error('codexui-todos.json is not valid to-do state') }, update: async () => null }, publishTodos() {} })
    await broken.userWrote('chat-t')
    await broken.cardAnswered({ kind: 'review', threadId: 'chat-t', resolution: { verdict: 'approve' } })
  } finally {
    console.warn = warn
  }
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /^\[task-lifecycle\] codexui-todos\.json is not valid to-do state$/u)
})

test("a task a chat works on here is that chat's to close: the user's messages and approvals there change nothing", async (t) => {
  const { todos, find, card, inbox, mailbox, sent } = await setUp(t)
  const take = async (text, done) => {
    const { todo } = await todos.create({ text, note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-main' })
    await todos.update(todo.id, { threadId: 'chat-main', runHere: true }, 'chat-main')
    if (done) await todos.update(todo.id, { completed: true }, 'chat-main')
    return todo.id
  }
  const finished = await take('Compared the passes here', true)
  const ongoing = await take('Drafting the itinerary here', false)

  mailbox.userWrote('chat-main')
  await inbox.answer(await card('chat-main'), { verdict: 'approve' })
  await eventually(() => assert.equal(sent.length, 1))
  await delay(20)
  assert.notEqual((await find(finished)).completedAtIso, null, 'writing to the main chat does not reopen what it finished')
  assert.equal((await find(ongoing)).completedAtIso, null, 'approving its card does not close what it works on')
})

/** A lifecycle on its own store, started, with turn events to feed it. */
async function lineSetUp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-lines-'))
  const todos = new TodoStore({ stateFilePath: join(directory, 'todos.json') })
  const lifecycle = new TaskLifecycle({ todos, publishTodos: () => undefined })
  t.after(async () => {
    lifecycle.stop()
    await todos.list()
    await rm(directory, { recursive: true, force: true })
  })
  const task = async (text, fields = {}) => {
    const { todo } = await todos.create({ text, note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })
    return (await todos.update(todo.id, { threadId: 'chat-t', ...fields })).todo
  }
  const find = async (id) => (await todos.list()).find((todo) => todo.id === id)
  const started = (threadId = 'chat-t') => lifecycle.handleNotification({ method: 'turn/started', params: { threadId, turn: { id: 'turn-2' } } })
  const replied = (text, threadId = 'chat-t') => lifecycle.handleNotification({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', text } } })
  const completed = (extra = {}, threadId = 'chat-t', status = 'completed') => {
    const params = { threadId, turn: { id: 'turn-2', status }, ...extra }
    lifecycle.handleNotification({ method: 'turn/completed', params })
    return params
  }
  return { todos, lifecycle, task, find, started, replied, completed }
}

test("a new reply in a task's chat puts it back to work: its line and its wait for review give way", async (t) => {
  const { todos, lifecycle, task, find, started } = await lineSetUp(t)
  const job = await task('Job radar daily summary')
  await todos.update(job.id, { ready: true, headline: 'Your job list for Sat 12 Dec: 6 new roles' })
  const here = await task('Tidy the Downloads folder', { runHere: true })
  await todos.update(here.id, { headline: 'Sorting 212 files by type' })
  await lifecycle.start()

  started()
  await eventually(async () => assert.deepEqual([(await find(job.id)).readyAtIso, (await find(job.id)).headline], [undefined, undefined]))
  assert.equal((await find(here.id)).headline.text, 'Sorting 212 files by type', "a task worked on here is its chat's business among others")

  // A line the reply writes stays.
  await todos.update(job.id, { headline: 'Reading new postings' })
  started('another-chat')
  await delay(20)
  assert.equal((await find(job.id)).headline.text, 'Reading new postings')
})

test("the quiet reply that condensed a task's chat leaves the task's line and its wait for review as they were", async (t) => {
  const { todos, lifecycle, task, find } = await lineSetUp(t)
  const job = await task('Job radar daily summary')
  await todos.update(job.id, { ready: true, headline: 'Your job list for Sat 12 Dec: 6 new roles' })
  await lifecycle.start()

  lifecycle.handleNotification({ method: 'turn/started', params: { threadId: 'chat-t', turn: { id: 'condense-1' }, codexuiCondense: true } })
  lifecycle.handleNotification({ method: 'turn/completed', params: { threadId: 'chat-t', turn: { id: 'condense-1', status: 'completed', items: [] }, codexuiCondense: true } })
  await delay(20)
  const after = await find(job.id)
  assert.equal(after.headline.text, 'Your job list for Sat 12 Dec: 6 new roles')
  assert.ok(after.readyAtIso, 'it still waits for review')
})

test('a reply that wrote the line alerts with it; a task with no line gets its first plain sentence, skipping headings and list markers', async (t) => {
  const { todos, lifecycle, task, find, started, replied, completed } = await lineSetUp(t)
  const job = await task('Job radar daily summary')
  await lifecycle.start()

  started()
  await todos.update(job.id, { ready: true, headline: 'Your job list for Sun 13 Dec: 2 roles worth applying to' })
  const tagged = completed()
  assert.equal(tagged.codexuiTaskLine, 'Your job list for Sun 13 Dec: 2 roles worth applying to', 'the alert says the line the chat wrote')

  const fresh = await task('Job radar weekly summary', { threadId: 'chat-f' })
  started('chat-f')
  replied('## Job radar, Mon 14 Dec\n\n**New today**\n\n- Six new roles came in overnight. Two fit your brief.\n- One closes on Friday.', 'chat-f')
  const untagged = completed({}, 'chat-f')
  assert.equal(untagged.codexuiTaskLine, undefined, 'a line taken from the reply is no news for the alert')
  await eventually(async () => assert.equal((await find(fresh.id)).headline?.text, 'Six new roles came in overnight.'))

  // A chat with no open task of its own is left alone.
  replied('Hello there. All good.', 'chat-x')
  assert.equal(completed({}, 'chat-x').codexuiTaskLine, undefined)

  // NO_REPLY said nothing: it never becomes a task's line.
  const quiet = await task('Write a birthday toast', { threadId: 'chat-q' })
  started('chat-q')
  replied('`NO_REPLY`.', 'chat-q')
  completed({}, 'chat-q')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal((await find(quiet.id)).headline, undefined)
})

test("a reply that flags nothing new keeps the task's line from before it, as Duet's Idle rows keep their last result", async (t) => {
  const { todos, lifecycle, task, find, started, replied, completed } = await lineSetUp(t)
  const beach = await task('Make a beach day packing list')
  await todos.update(beach.id, { ready: true, headline: 'Your six-item list for Saturday is ready.' })
  await lifecycle.start()

  // The user thanks the chat of a task ready for review; it answers with small talk and flags nothing.
  started()
  await eventually(async () => assert.deepEqual([(await find(beach.id)).headline, (await find(beach.id)).readyAtIso], [undefined, undefined]), 'back at work meanwhile')
  replied('Have a good day at the beach.')
  completed()
  await eventually(async () => assert.equal((await find(beach.id)).headline?.text, 'Your six-item list for Saturday is ready.'))
  assert.equal((await find(beach.id)).readyAtIso, undefined, 'Idle: nothing new for the user')

  // A reply that marks it ready again without a line leads with what's ready.
  started()
  await eventually(async () => assert.equal((await find(beach.id)).headline, undefined))
  await todos.update(beach.id, { ready: true })
  replied('Your seven-item list now has a hat. Here it is.')
  completed()
  await eventually(async () => assert.equal((await find(beach.id)).headline?.text, 'Your seven-item list now has a hat.'))

  // A failed or interrupted reply, or one that only answered [Task] notes, keeps the line too.
  for (const [extra, status] of [[{}, 'failed'], [{}, 'interrupted'], [{ codexuiFollowUp: true }, 'completed']]) {
    started()
    await eventually(async () => assert.equal((await find(beach.id)).headline, undefined))
    replied('Something else happened.')
    completed(extra, 'chat-t', status)
    await eventually(async () => assert.equal((await find(beach.id)).headline?.text, 'Your seven-item list now has a hat.', JSON.stringify([extra, status])))
  }

  // Opening a done task again by writing to its chat keeps its last line for an answer that adds nothing.
  await todos.update(beach.id, { completed: true }, 'chat-t')
  await lifecycle.userWrote('chat-t')
  await eventually(async () => assert.deepEqual([(await find(beach.id)).completedAtIso, (await find(beach.id)).headline], [null, undefined]))
  started()
  replied('Glad it helped.')
  completed()
  await eventually(async () => assert.equal((await find(beach.id)).headline?.text, 'Your seven-item list now has a hat.'))
})

test("a started task's new title renames its own chat, as starting it named it; a chat that works on it here keeps its name", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-titles-'))
  const todos = new TodoStore({ stateFilePath: join(directory, 'todos.json') })
  const renamed = []
  const lifecycle = new TaskLifecycle({ todos, publishTodos: () => undefined, renameChat: async (threadId, name) => { renamed.push([threadId, name]) } })
  t.after(async () => {
    lifecycle.stop()
    await todos.list()
    await rm(directory, { recursive: true, force: true })
  })
  await lifecycle.start()
  const typed = (await todos.create({ text: 'Make me a three-item packing list for a beach day', note: null, cwd: null, dueAtIso: null })).todo
  await todos.update(typed.id, { threadId: 'chat-t' })
  const here = (await todos.create({ text: 'Tidy the Downloads folder', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-main' })).todo
  await todos.update(here.id, { threadId: 'chat-main', runHere: true })
  assert.deepEqual(renamed, [], 'starting a task names its chat itself')

  await todos.update(typed.id, { text: 'Make a beach day packing list' }, 'chat-t')
  await todos.update(typed.id, { note: 'Three things for Saturday.' }, 'chat-t')
  await todos.update(here.id, { text: 'Clear out the Downloads folder' }, 'chat-main')
  await eventually(() => assert.deepEqual(renamed, [['chat-t', 'Make a beach day packing list']]))
})

test("a new reply in a task's chat ends Not yet: its chat is at work, so the task waits on nobody", async (t) => {
  const { todos, lifecycle, task, find, started } = await lineSetUp(t)
  const job = await task('Find newsletters you no longer read')
  await todos.update(job.id, { snoozedUntilIso: '2027-01-04T01:00:00.000Z' })
  const other = await task('Compare ski passes', { threadId: 'chat-other' })
  await todos.update(other.id, { snoozedUntilIso: '2027-01-04T01:00:00.000Z' })
  await lifecycle.start()
  started()
  await eventually(async () => assert.equal((await find(job.id)).snoozedUntilIso, undefined))
  assert.equal((await find(other.id)).snoozedUntilIso, '2027-01-04T01:00:00.000Z', "another chat's reply leaves it put off")
})
