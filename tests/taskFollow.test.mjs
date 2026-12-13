import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
  MAX_DELIVERY_ATTEMPTS,
  TaskFollower,
  TaskNoteStore,
  TodoStore,
  createTodoTool,
  parseChatMail,
} = await loadModules(
  '../src/server/chatMailbox.ts',
  '../src/server/inboxService.ts',
  '../src/server/inboxStore.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskNoteStore.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/utils/chatMail.ts',
)

const SETTLE_MS = 40

/** Chats behind a fake rpc: turn/start takes messages until told to fail. */
function fakeChats() {
  const calls = []
  const failures = []
  return {
    calls,
    failures,
    rpc: async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/read') return { thread: { id: params.threadId, name: 'A chat', cwd: '/work' } }
      if (method === 'turn/start' && failures.length > 0) throw new Error(failures.shift())
      return { turn: { id: `turn-${String(calls.length)}` } }
    },
    sent: (threadId) => calls
      .filter((call) => call.method === 'turn/start' && (!threadId || call.params.threadId === threadId))
      .map((call) => call.params.input[0].text),
    /** The reply the latest message to this chat started, as turn/start answered. */
    lastTurn: (threadId) => `turn-${String(calls.findLastIndex((call) => call.method === 'turn/start' && call.params.threadId === threadId) + 1)}`,
  }
}

/**
 * The follower as the server wires it: a to-do store, a note store, a mailbox with the inbox and the
 * follower as sources, and chats that reply when the test says so.
 */
async function setUp(t, { directory: given, settleMs = SETTLE_MS } = {}) {
  const directory = given ?? await mkdtemp(join(tmpdir(), 'codexui-follow-'))
  const chats = fakeChats()
  const replying = new Set()
  const background = new Set()
  const waitingOnUser = new Set()
  /** Last replies read from transcripts, for chats not seen finishing. */
  const outcomes = {}
  const published = []
  const todos = new TodoStore({ stateFilePath: join(directory, 'todos.json') })
  const notes = new TaskNoteStore({ stateFilePath: join(directory, 'notes.json') })
  const mailbox = new ChatMailbox({ rpc: chats.rpc, isReplying: (threadId) => replying.has(threadId), settleDelayMs: 0, retryIntervalMs: 60_000 })
  const inbox = new InboxService({ store: new InboxStore({ stateFilePath: join(directory, 'inbox.json') }), rpc: chats.rpc, publish() {}, mailbox })
  const follower = new TaskFollower({
    todos,
    notes,
    mailbox,
    isWorking: (threadId) => replying.has(threadId) || background.has(threadId),
    chatsWaitingOnUser: async () => new Set(waitingOnUser),
    readOutcomes: async (threadIds) => Object.fromEntries(threadIds.filter((threadId) => outcomes[threadId]).map((threadId) => [threadId, outcomes[threadId]])),
    publishTodos: (list) => published.push(list),
    settleMs,
    continuationSettleMs: settleMs * 4,
  })
  t.after(async () => {
    follower.stop()
    mailbox.stop()
    // Let writes already under way land before the folder goes.
    await delay(SETTLE_MS)
    await Promise.all([todos.list(), notes.ready()])
    if (!given) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  await follower.start()
  /** Hands a notification to the mailbox, then the follower, as the bridge does. */
  const emit = (method, params) => {
    if (method === 'turn/started') replying.add(params.threadId)
    if (method === 'turn/completed') replying.delete(params.threadId)
    mailbox.handleNotification({ method, params })
    follower.handleNotification({ method, params })
  }
  let turns = 0
  /** One reply of a chat, from start to end. */
  const reply = (threadId, text, { status = 'completed', error = null, extra = {} } = {}) => {
    const turn = { id: `t-${String(++turns)}` }
    emit('turn/started', { threadId, turn })
    if (text) emit('item/completed', { threadId, turnId: turn.id, item: { type: 'agentMessage', id: `m-${String(turns)}`, text } })
    emit('turn/completed', { threadId, turn: { ...turn, status, items: [], error: error ? { message: error } : null }, ...extra })
    return turn.id
  }
  /** A task chat-c suggested, started as chat-t. */
  const startTask = async (text = 'Book the Nagano rental car', fields = {}) => {
    const { todo } = await todos.create({ text, note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c', ...fields })
    return (await todos.update(todo.id, { threadId: fields.threadId ?? 'chat-t' })).todo
  }
  /** Every stored note, as the file has them. */
  const storedNotes = async () => {
    await notes.ready()
    return JSON.parse(await readFile(join(directory, 'notes.json'), 'utf8')).notes
  }
  return { directory, chats, replying, background, waitingOnUser, outcomes, published, todos, notes, storedNotes, mailbox, inbox, follower, emit, reply, startTask }
}

async function eventually(check, timeoutMs = 2_000) {
  const started = Date.now()
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test("a started task's chat finishing a reply sends the suggesting chat one note once it stays idle", async (t) => {
  const { chats, reply, startTask } = await setUp(t)
  const todo = await startTask()
  reply('chat-t', 'Booked a 4WD at Iiyama station.\n\nPickup 23 Jan, 10:00.')
  await delay(SETTLE_MS / 2)
  assert.deepEqual(chats.sent(), [], 'nothing before the chat has stayed idle')
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.deepEqual(chats.sent('chat-c'), [
    `[Task] “Book the Nagano rental car” finished a reply (task ${todo.id}, chat chat-t):\nBooked a 4WD at Iiyama station.\nPickup 23 Jan, 10:00.`,
  ])
  await delay(SETTLE_MS * 2)
  assert.equal(chats.sent().length, 1, 'one note per finished reply')
})

test('replies in a row make one note, carrying the last one, even when together they outlast the settle time', async (t) => {
  const settleMs = 200
  const { chats, reply, startTask } = await setUp(t, { settleMs })
  await startTask()
  reply('chat-t', 'Comparing cars now.')
  await delay(settleMs * 0.6)
  reply('chat-t', 'Tabirai has the best 4WD.')
  await delay(settleMs * 0.6)
  reply('chat-t', 'Booked the Tabirai 4WD.')
  await eventually(() => assert.equal(chats.sent().length, 1))
  await delay(settleMs * 2)
  assert.equal(chats.sent().length, 1)
  assert.match(chats.sent()[0], /finished a reply \(task [^)]+, chat chat-t\):\nBooked the Tabirai 4WD\.$/u)
})

test('a failed reply says it stopped with an error', async (t) => {
  const { chats, reply, startTask } = await setUp(t)
  const todo = await startTask()
  reply('chat-t', 'Half way.', { status: 'failed', error: 'Claude hit its usage limit.' })
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.equal(chats.sent()[0], `[Task] “Book the Nagano rental car” stopped with an error (task ${todo.id}, chat chat-t):\nClaude hit its usage limit.`)
})

test('no note while the chat waits on the user or still works, nor for a reply the user stopped', async (t) => {
  const { chats, reply, startTask, waitingOnUser, background, emit } = await setUp(t)
  await startTask()

  waitingOnUser.add('chat-t')
  reply('chat-t', 'I posted a decision card: which car?')
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'the user is asked directly')

  background.add('chat-t')
  waitingOnUser.delete('chat-t')
  reply('chat-t', 'Started the price check in the background.')
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'background work still runs')
  background.delete('chat-t')
  emit('thread/backgroundTasks/updated', { threadId: 'chat-t', tasks: [] })
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.match(chats.sent()[0], /\nStarted the price check in the background\.$/u)

  reply('chat-t', 'Stopped half way', { status: 'interrupted' })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1, 'an interrupted reply is not news')
})

test('a chat is never told about itself, nor about tasks it does not follow or the user added', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const own = await startTask('Fix the build in this chat', { threadId: 'chat-c' })
  const quiet = await startTask('Water the plants', { follow: false, threadId: 'chat-q' })
  const jos = (await todos.create({ text: 'Call the bank', note: null, cwd: null, dueAtIso: null })).todo
  await todos.update(jos.id, { threadId: 'chat-j' })

  reply('chat-c', 'Fixed it.')
  reply('chat-q', 'Watered.')
  reply('chat-j', 'Called.')
  await todos.update(own.id, { completed: true })
  await todos.update(quiet.id, { completed: true })
  await todos.delete(jos.id)
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [])
})

test('follow: false stops the notes, and true starts them again', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  await todos.update(todo.id, { follow: false })
  reply('chat-t', 'Booked.')
  await delay(SETTLE_MS * 3)
  await todos.update(todo.id, { completed: true })
  await delay(SETTLE_MS)
  assert.deepEqual(chats.sent(), [])

  await todos.update(todo.id, { completed: false, follow: true })
  reply('chat-t', 'Changed the booking.')
  await eventually(() => assert.equal(chats.sent().length, 1))
})

test('done by anyone sends the done note at once while the chat is idle, and ends the following', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  await todos.update(todo.id, { completed: true })
  await eventually(() => assert.deepEqual(chats.sent('chat-c'), [`[Task] “Book the Nagano rental car” was marked done (task ${todo.id}).`]))
  reply('chat-t', 'One more thing about the car.')
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1, 'no notes once done')
  await todos.delete(todo.id)
  await delay(SETTLE_MS * 2)
  assert.equal(chats.sent().length, 1, 'deleting a done task sends nothing more')
})

test("its own chat marking the task done mid-reply holds the note for that reply's: both go out as one quiet message", async (t) => {
  const { chats, emit, startTask, todos } = await setUp(t)
  const todo = await startTask()
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'last' } })
  await todos.update(todo.id, { completed: true }, 'chat-t')
  await delay(SETTLE_MS * 2)
  assert.deepEqual(chats.sent(), [], 'the done note waits for the reply')
  emit('item/completed', { threadId: 'chat-t', item: { type: 'agentMessage', text: 'Booked, and marked the task done.' } })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'last', status: 'completed' } })
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.deepEqual(parseChatMail(chats.sent()[0]).map((part) => [part.note.event, part.note.excerpt]), [
    ['finished', 'Booked, and marked the task done.'],
    ['done', ''],
  ])
  // chat-c answers in the reply the message started: the mailbox marks it quiet, as follow-ups are.
  const answer = { threadId: 'chat-c', turn: { id: chats.lastTurn('chat-c'), status: 'completed' } }
  emit('turn/completed', answer)
  assert.equal(answer.codexuiFollowUp, true)
})

test('the user marking it done while its chat replies tells the following chat at once; that reply and later ones send nothing and reopen nothing', async (t) => {
  const { chats, emit, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'working' } })
  await todos.update(todo.id, { completed: true })
  await eventually(() => assert.deepEqual(chats.sent('chat-c'), [`[Task] “Book the Nagano rental car” was marked done (task ${todo.id}).`]))
  emit('item/completed', { threadId: 'chat-t', item: { type: 'agentMessage', text: 'Booked the JR Fit.' } })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'working', status: 'completed' } })
  reply('chat-t', 'Anything else?')
  reply('chat-t', '', { status: 'failed', error: 'Claude is overloaded.' })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1, 'following stopped with the done note')
  const [after] = await todos.list()
  assert.deepEqual([Boolean(after.completedAtIso), after.completedBy, after.follow], [true, { kind: 'user' }, true], 'still done, by the user; following comes back if it reopens')
})

test("a reply that fails after its chat marked the task done opens the task again: the following chat hears only of the failure", async (t) => {
  const { chats, emit, startTask, todos, published, storedNotes } = await setUp(t)
  const todo = await startTask()
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'f' } })
  await todos.update(todo.id, { completed: true }, 'chat-t')
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'f', status: 'failed', error: { message: 'Claude is overloaded.' } } })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  assert.deepEqual(parseChatMail(chats.sent('chat-c')[0]).map((part) => [part.note.event, part.note.excerpt]), [['failed', 'Claude is overloaded.']])
  const [reopened] = await todos.list()
  assert.deepEqual([reopened.completedAtIso, reopened.completedBy], [null, undefined], 'open again, to show as failed')
  assert.equal(published.at(-1).find((entry) => entry.id === todo.id).completedAtIso, null, 'open pages hear it')
  assert.deepEqual((await storedNotes()).map((note) => note.event), ['failed'], 'the done note was taken back')
})

test('deleting sends a deleted note and ends the following', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  reply('chat-t', 'Comparing cars.')
  await todos.delete(todo.id)
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.deepEqual(parseChatMail(chats.sent()[0]).map((part) => part.note.event), ['finished', 'deleted'], 'the reply it was settling on goes first')
  reply('chat-t', 'Still here.')
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1)
})

test('a note waits while the following chat replies, then goes out with its inbox answers in one message, in time order', async (t) => {
  const { chats, reply, startTask, replying, inbox, emit } = await setUp(t)
  const todo = await startTask()
  const { item } = await inbox.post('chat-c', { kind: 'review', priority: 'normal', title: 'Approve the budget', summary: 'Up to 200 a day.', recommendation: '', options: [], evidence: [], replacesItemId: '' })
  replying.add('chat-c')
  reply('chat-t', 'Booked the car.')
  await inbox.answer(item.id, { verdict: 'approve' })
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'nothing goes to a chat mid-reply')

  emit('turn/completed', { threadId: 'chat-c', turn: { id: 'c-1', status: 'completed' } })
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.deepEqual(parseChatMail(chats.sent()[0]).map((part) => part.kind === 'task' ? `task ${part.note.todoId}` : `inbox ${part.reply.cardId}`), [
    `inbox ${item.id}`,
    `task ${todo.id}`,
  ], 'the answer came first; the note once the task chat had stayed idle')
})

test('notes survive a restart: waiting ones go out, held ones are let go', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-follow-'))
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const first = await setUp(t, { directory })
  const todo = await first.startTask()
  const other = await first.startTask('Renew the passport', { threadId: 'chat-p' })
  first.replying.add('chat-c')
  first.reply('chat-t', 'Booked.')
  first.emit('turn/started', { threadId: 'chat-p', turn: { id: 'p-1' } })
  await first.todos.update(other.id, { completed: true }, 'chat-p')
  await eventually(async () => assert.equal((await first.notes.ready()).length, 1))
  assert.equal((await first.notes.heldFor('chat-p')).length, 1)
  first.follower.stop()
  first.mailbox.stop()

  const second = await setUp(t, { directory: first.directory })
  await second.mailbox.start()
  await eventually(() => assert.equal(second.chats.sent('chat-c').length, 1))
  assert.deepEqual(parseChatMail(second.chats.sent('chat-c')[0]).map((part) => [part.note.event, part.note.todoId]), [
    ['finished', todo.id],
    ['done', other.id],
  ])
})

test("a note its chat never takes stops the following after the last try", async (t) => {
  const { chats, reply, startTask, mailbox, todos, published, storedNotes } = await setUp(t)
  const todo = await startTask()
  chats.failures.push(...Array.from({ length: MAX_DELIVERY_ATTEMPTS }, () => 'thread not found'))
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  t.after(() => { console.warn = warn })
  reply('chat-t', 'Booked.')
  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    if (attempt > 1) mailbox.wake('chat-c')
    await eventually(async () => assert.equal((await storedNotes())[0]?.delivery.attempts, attempt))
  }
  assert.equal(chats.sent().length, MAX_DELIVERY_ATTEMPTS)
  assert.equal((await storedNotes())[0].delivery.state, 'failed')
  await eventually(async () => assert.equal((await todos.list())[0].follow, false))
  assert.equal(published.at(-1)[0].follow, false, 'open pages hear it')
  assert.ok(warnings.some((line) => line.includes(`Stopped following "Book the Nagano rental car" (task ${todo.id})`) && line.includes('thread not found')), warnings.join('\n'))
  mailbox.wake('chat-c')
  reply('chat-t', 'Anything else?')
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, MAX_DELIVERY_ATTEMPTS, 'nothing more')
})

test("a chat's reply to [Task] notes is not news to the chat that follows it, so two chats never trade notes forever", async (t) => {
  const { chats, reply, emit, todos } = await setUp(t)
  // chat-c follows a task worked in chat-t, and chat-t follows one worked in chat-c.
  const forT = (await todos.create({ text: 'Book the car', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })).todo
  await todos.update(forT.id, { threadId: 'chat-t' })
  const forC = (await todos.create({ text: 'Plan the route', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-t' })).todo
  await todos.update(forC.id, { threadId: 'chat-c' })

  reply('chat-t', 'Booked the car.')
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  // chat-c answers the note in the reply the mailbox started, which it marks quiet.
  const turnId = (await chats.lastTurn('chat-c'))
  emit('turn/started', { threadId: 'chat-c', turn: { id: turnId } })
  emit('item/completed', { threadId: 'chat-c', item: { type: 'agentMessage', text: 'Noted: the car is booked.' } })
  emit('turn/completed', { threadId: 'chat-c', turn: { id: turnId, status: 'completed' } })
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent('chat-t'), [], 'no note back to chat-t')

  reply('chat-c', 'Planned the route over the pass.')
  await eventually(() => assert.equal(chats.sent('chat-t').length, 1), 1_000)
  assert.match(chats.sent('chat-t')[0], /Planned the route over the pass\.$/u, 'its own work still is')
})

test('progress tells how each task is going, from its chat when the follower saw it, else from its transcript', async (t) => {
  const { follower, todos, reply, replying, waitingOnUser, outcomes, startTask } = await setUp(t)
  const suggested = (await todos.create({ text: 'Suggested', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })).todo
  const own = (await todos.create({ text: 'Own', note: null, cwd: null, dueAtIso: null })).todo
  const working = await startTask('Working', { threadId: 'chat-working' })
  const waiting = await startTask('Waiting', { threadId: 'chat-waiting' })
  const finished = await startTask('Finished', { threadId: 'chat-finished' })
  const failed = await startTask('Failed', { threadId: 'chat-failed' })
  const done = await startTask('Done', { threadId: 'chat-done' })
  const earlier = await startTask('Finished before a restart', { threadId: 'chat-earlier' })
  const unknown = await startTask('Never seen', { threadId: 'chat-unknown' })

  reply('chat-finished', 'Booked a 4WD at Iiyama station. Pickup is at 10:00 on 23 Jan. The deposit is paid.')
  reply('chat-failed', '', { status: 'failed', error: 'Claude hit its usage limit.\nTry again at 18:00.' })
  reply('chat-waiting', 'Which car do you want?')
  waitingOnUser.add('chat-waiting')
  replying.add('chat-working')
  await todos.update(done.id, { completed: true })
  outcomes['chat-earlier'] = { body: 'Compared three cars.', completedAt: '2026-12-11T01:00:00.000Z' }

  const progress = await follower.progress(await todos.list())
  const view = (todo) => {
    const { state, atIso, outcome } = progress.get(todo.id)
    return { state, at: Boolean(atIso), outcome }
  }
  assert.deepEqual(view(suggested), { state: 'suggested', at: false, outcome: '' })
  assert.deepEqual(view(own), { state: 'not started', at: false, outcome: '' })
  assert.deepEqual(view(working), { state: 'working', at: false, outcome: '' })
  assert.deepEqual(view(waiting), { state: 'waiting on the user', at: false, outcome: '' })
  assert.deepEqual(view(finished), { state: 'finished', at: true, outcome: 'Booked a 4WD at Iiyama station. Pickup is at 10:00 on 23 Jan.' })
  assert.deepEqual(view(failed), { state: 'failed', at: true, outcome: 'Claude hit its usage limit. Try again at 18:00.' })
  assert.deepEqual(view(done), { state: 'done', at: true, outcome: '' })
  assert.deepEqual(progress.get(earlier.id), { state: 'finished', atIso: '2026-12-11T01:00:00.000Z', outcome: 'Compared three cars.' })
  assert.deepEqual(view(unknown), { state: 'started', at: false, outcome: '' })
})

test('a done note its chat holds waits while that chat runs background work, and goes out when the work ends', async (t) => {
  const { chats, startTask, todos, background, emit } = await setUp(t)
  const todo = await startTask()
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'bg' } })
  await todos.update(todo.id, { completed: true }, 'chat-t')
  background.add('chat-t')
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'bg', status: 'completed', items: [{ type: 'agentMessage', text: 'Booked; tidying up.' }] } })
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'held while the work runs')
  background.delete('chat-t')
  emit('thread/backgroundTasks/updated', { threadId: 'chat-t', tasks: [] })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  assert.deepEqual(parseChatMail(chats.sent('chat-c')[0]).map((part) => [part.note.event, part.note.todoId]), [['finished', todo.id], ['done', todo.id]])
})

test('complete and reopen can repeat without a word; following survives both, and notes start again once a done task is open', async (t) => {
  const { chats, emit, reply, startTask, todos, storedNotes } = await setUp(t)
  const todo = await startTask()
  await todos.update(todo.id, { completed: true })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  const doneAt = (await todos.list())[0].completedAtIso
  await todos.update(todo.id, { completed: true }, 'chat-t')
  assert.deepEqual([(await todos.list())[0].completedAtIso, (await todos.list())[0].completedBy], [doneAt, { kind: 'user' }], 'done again keeps when and by whom')
  await todos.update(todo.id, { completed: false })
  await todos.update(todo.id, { completed: false })
  await delay(SETTLE_MS * 2)
  assert.equal((await storedNotes()).length, 1, 'repeats and reopening send no note')
  assert.equal((await todos.list())[0].follow, true)

  // A scheduled run's chat works on it again, and marks it done at the end.
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'run-2' } })
  await todos.update(todo.id, { completed: true }, 'chat-t')
  emit('item/completed', { threadId: 'chat-t', item: { type: 'agentMessage', text: 'Two new roles today.' } })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'run-2', status: 'completed' } })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 2))
  assert.deepEqual(parseChatMail(chats.sent('chat-c')[1]).map((part) => [part.note.event, part.note.excerpt]), [['finished', 'Two new roles today.'], ['done', '']])
  reply('chat-t', 'Unrelated afterthought.')
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent('chat-c').length, 2)
})

test("a chat ending its own followed task through todo_update hears nothing about it; the task's chat or the user ending one still notes", async (t) => {
  const { chats, startTask, todos, storedNotes } = await setUp(t)
  const tool = createTodoTool({ store: todos, publish() {}, readThreadCwd: async () => null })
  const doneByC = await startTask('Done by the chat that suggested it', { threadId: 'chat-1' })
  const deletedByC = await startTask('Deleted by the chat that suggested it', { threadId: 'chat-2' })
  const unfollowedByC = await startTask('Unfollowed by the chat that suggested it', { threadId: 'chat-3' })
  const doneByT = await startTask('Done by its own chat', { threadId: 'chat-4' })
  const doneByUser = await startTask('Done by the user', { threadId: 'chat-5' })
  const readyByT = await startTask('Ready from its own chat', { threadId: 'chat-6' })

  await tool.run('chat-c', { action: 'complete', todoId: doneByC.id })
  await tool.run('chat-c', { action: 'delete', todoId: deletedByC.id })
  await tool.run('chat-c', { action: 'update', todoId: unfollowedByC.id, follow: false })
  await delay(SETTLE_MS * 2)
  assert.deepEqual(await storedNotes(), [], 'no note about what chat-c did itself')
  assert.deepEqual(chats.sent(), [])

  // A chore its own chat closes is done; work it finished with a result waits for the user, not done.
  await tool.run('chat-4', { action: 'complete', todoId: doneByT.id, review: false })
  await tool.run('chat-6', { action: 'complete', todoId: readyByT.id, headline: 'Your draft is ready' })
  await todos.update(doneByUser.id, { completed: true })
  await eventually(async () => assert.deepEqual(
    (await storedNotes()).map((note) => [note.title, note.event, note.threadId]),
    [['Done by its own chat', 'done', 'chat-c'], ['Done by the user', 'done', 'chat-c']],
  ))
  await eventually(() => assert.match(chats.sent('chat-c')[0] ?? '', /^\[Task\] “Done by its own chat” was marked done/u))
})

test('a task a chat works on here sends no notes, even to another chat that follows it', async (t) => {
  const { chats, reply, todos, storedNotes } = await setUp(t)
  const { todo } = await todos.create({ text: 'Draft the itinerary', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })
  await todos.update(todo.id, { threadId: 'chat-main', runHere: true }, 'chat-main')
  reply('chat-main', 'Drafted day one.')
  await delay(SETTLE_MS * 3)
  await todos.update(todo.id, { completed: true })
  await delay(SETTLE_MS * 2)
  assert.deepEqual(await storedNotes(), [], "the chat's replies are about everything it does, not this task")
  assert.deepEqual(chats.sent(), [])
})
