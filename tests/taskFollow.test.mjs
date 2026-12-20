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
  TaskMessageStore,
  TaskNoteStore,
  TASK_NOTE_REMINDER,
  TodoStore,
  createTodoTool,
  parseChatMail,
  taskMessageMail,
  withoutTaskNoteReminders,
} = await loadModules(
  '../src/server/chatMailbox.ts',
  '../src/server/inboxService.ts',
  '../src/server/inboxStore.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskMessageStore.ts',
  '../src/server/taskNoteStore.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/utils/chatMail.ts',
  '../src/utils/taskNotes.ts',
)

const SETTLE_MS = 40

/** A message as the chat that follows the task shows it: without the reminder each note carries for that chat. */
const shown = (text) => withoutTaskNoteReminders(text).replace(/\n+$/u, '')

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
  /**
   * One reply of a chat, from start to end. Like a task's chat keeping its line current with
   * todo_update, it writes its first line as the line of each open task it runs, unless `news`
   * is false: a reply that changes nothing on its task, such as one answering the user's thanks.
   */
  const reply = async (threadId, text, { status = 'completed', error = null, extra = {}, news = true } = {}) => {
    const turn = { id: `t-${String(++turns)}` }
    emit('turn/started', { threadId, turn })
    if (news && text) {
      for (const todo of await todos.list()) {
        if (todo.threadId === threadId && !todo.completedAtIso) await todos.update(todo.id, { headline: text.split('\n')[0] }, threadId)
      }
    }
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
  await reply('chat-t', 'Booked a 4WD at Iiyama station.\n\nPickup 23 Jan, 10:00.')
  await delay(SETTLE_MS / 2)
  assert.deepEqual(chats.sent(), [], 'nothing before the chat has stayed idle')
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.deepEqual(chats.sent('chat-c'), [
    `[Task] “Book the Nagano rental car” finished a reply (task ${todo.id}, chat chat-t):\nBooked a 4WD at Iiyama station.\nPickup 23 Jan, 10:00.\n${TASK_NOTE_REMINDER}`,
  ])
  await delay(SETTLE_MS * 2)
  assert.equal(chats.sent().length, 1, 'one note per finished reply')
})

test('replies in a row make one note, carrying the last one, even when together they outlast the settle time', async (t) => {
  const settleMs = 200
  const { chats, reply, startTask } = await setUp(t, { settleMs })
  await startTask()
  await reply('chat-t', 'Comparing cars now.')
  await delay(settleMs * 0.6)
  await reply('chat-t', 'Tabirai has the best 4WD.')
  await delay(settleMs * 0.6)
  await reply('chat-t', 'Booked the Tabirai 4WD.')
  await eventually(() => assert.equal(chats.sent().length, 1))
  await delay(settleMs * 2)
  assert.equal(chats.sent().length, 1)
  assert.match(shown(chats.sent()[0]), /finished a reply \(task [^)]+, chat chat-t\):\nBooked the Tabirai 4WD\.$/u)
})

test("a task chat's reply that said only NO_REPLY sends no note, even with news, and its last reply stays the one before", async (t) => {
  const { chats, emit, follower, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  await reply('chat-t', 'Booked a 4WD at Iiyama station.')
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'quiet' } })
  await todos.update(todo.id, { steps: [{ text: 'Book the car', status: 'done', result: 'Booked the 4WD' }] }, 'chat-t')
  emit('item/completed', { threadId: 'chat-t', turnId: 'quiet', item: { type: 'agentMessage', id: 'm-quiet', text: '`NO_REPLY`' } })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'quiet', status: 'completed', items: [], error: null } })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent('chat-c').length, 1, 'NO_REPLY told nobody anything')
  const [progress] = (await follower.progress([(await todos.list()).find((entry) => entry.id === todo.id)])).values()
  assert.deepEqual([progress.state, progress.outcome], ['idle', 'Booked a 4WD at Iiyama station.'])
})

test('a failed reply says it stopped with an error', async (t) => {
  const { chats, reply, startTask } = await setUp(t)
  const todo = await startTask()
  await reply('chat-t', 'Half way.', { status: 'failed', error: 'Claude hit its usage limit.' })
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.equal(shown(chats.sent()[0]), `[Task] “Book the Nagano rental car” stopped with an error (task ${todo.id}, chat chat-t):\nClaude hit its usage limit.`)
})

test("a reply that changes nothing on its task sends no note, even one whose start put the task's line and review aside and whose end gave the line back", async (t) => {
  const { chats, emit, reply, startTask, todos, storedNotes } = await setUp(t)
  const todo = await startTask('Write a two-line haiku about tea')
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'haiku' } })
  await todos.update(todo.id, { headline: 'Your tea haiku is ready', ready: true }, 'chat-t')
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'haiku', status: 'completed', items: [{ type: 'agentMessage', text: "Here's your tea haiku." }] } })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))

  // The user thanks the task's chat there. As taskLifecycle.ts does, the new reply puts the line
  // and the wait for review aside, and its end gives the line back: the task gained nothing.
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'thanks' } })
  await todos.update(todo.id, { headline: null, ready: false })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'thanks', status: 'completed', items: [{ type: 'agentMessage', text: 'Glad you like it.' }] } })
  await todos.update(todo.id, { headline: 'Your tea haiku is ready' })
  await reply('chat-t', 'Enjoy your tea.', { news: false })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent('chat-c').length, 1, 'neither reply wakes the chat that follows the task')
  assert.equal((await storedNotes()).length, 1)
})

test('each reply that changes its task tells: a new line, a step, something made, a decision or update, a result newly ready; the replies between send nothing', async (t) => {
  const { chats, emit, startTask, todos } = await setUp(t)
  const todo = await startTask('Book the Nagano rental car', { steps: [{ text: 'Compare winter cars' }, { text: 'Book the best one' }] })
  let turns = 0
  const replyChanging = async (text, change) => {
    const turn = { id: `c-${String(++turns)}` }
    emit('turn/started', { threadId: 'chat-t', turn })
    if (change) await todos.update(todo.id, change, 'chat-t')
    emit('turn/completed', { threadId: 'chat-t', turn: { ...turn, status: 'completed', items: [{ type: 'agentMessage', text }] } })
    await delay(SETTLE_MS * 3)
  }
  const changes = [
    ['Comparing winter cars now.', { headline: 'Comparing winter cars for 23 to 30 Jan' }],
    ['The JR Fit is cheapest.', { steps: [{ text: 'Compare winter cars', status: 'done', result: 'The JR Fit is cheapest, S$419' }, { text: 'Book the best one' }] }],
    ['Here is the comparison.', { made: [{ label: 'Car comparison', detail: null, link: { kind: 'url', target: 'https://example.com/cars' }, atIso: null, byThreadId: 'chat-t' }] }],
    ['Noted your pick.', { updates: [{ text: 'You chose the JR Fit (chat, 12 Dec)', source: null, link: null, atIso: null }] }],
    ['The booking waits for your OK.', { ready: true }],
  ]
  for (const [text, change] of changes) {
    await replyChanging('Still on it.', null)
    await replyChanging(text, change)
  }
  // Delivery reads the channel's on-duty chat first; a slow machine needs longer than the settle delay.
  for (let waited = 0; chats.sent('chat-c').length < changes.length && waited < 3_000; waited += SETTLE_MS) await delay(SETTLE_MS)
  assert.deepEqual(chats.sent('chat-c').map((sent) => shown(sent).split('\n').at(-1)), changes.map(([text]) => text))
})

test("a follow-up's answer comes back to the chat that sent it even when it changes nothing", async (t) => {
  const { chats, directory, mailbox, follower, reply, startTask } = await setUp(t)
  const todo = await startTask()
  await reply('chat-t', 'Sounds good.', { news: false })
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'small talk sends nothing')
  // todo_update message hands the task's chat chat-c's follow-up; the mailbox tells the follower once it's taken.
  const messages = new TaskMessageStore({ stateFilePath: join(directory, 'messages.json') })
  mailbox.addSource(taskMessageMail(messages, (message) => follower.answerAwaited(message.threadId, message.todoId)))
  await messages.add({ threadId: 'chat-t', todoId: todo.id, fromThreadId: 'chat-c', text: '[From chat “Trip”]\nDoes the JR Fit have snow tyres?' })
  mailbox.wake('chat-t')
  await eventually(() => assert.equal(chats.sent('chat-t').length, 1))
  await eventually(async () => assert.equal((await messages.waiting()).length, 0))
  await reply('chat-t', 'Yes, the JR Fit comes with snow tyres.', { news: false })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  assert.match(shown(chats.sent('chat-c')[0]), /finished a reply \(task [^)]+, chat chat-t\):\nYes, the JR Fit comes with snow tyres\.$/u)
  await reply('chat-t', 'Anything else?', { news: false })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent('chat-c').length, 1, 'only the reply that answered it')
})

test("a reply that opens a done task again, as the user writing to its chat does, is weighed against the task as it was when done", async (t) => {
  const { chats, emit, startTask, todos } = await setUp(t)
  const todo = await startTask()
  await todos.update(todo.id, { headline: 'Booked the JR Fit for 23 Jan' }, 'chat-t')
  await todos.update(todo.id, { completed: true })
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'after' } })
  await todos.update(todo.id, { completed: false })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'after', status: 'completed', items: [{ type: 'agentMessage', text: 'You are welcome.' }] } })
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'the task gained nothing from that reply')

  emit('turn/started', { threadId: 'chat-t', turn: { id: 'change' } })
  await todos.update(todo.id, { headline: 'Moved the pickup to 10:00' }, 'chat-t')
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'change', status: 'completed', items: [{ type: 'agentMessage', text: 'Moved the pickup to 10:00.' }] } })
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
})

test('no note while the chat waits on the user or still works, nor for a reply the user stopped', async (t) => {
  const { chats, reply, startTask, waitingOnUser, background, emit } = await setUp(t)
  await startTask()

  waitingOnUser.add('chat-t')
  await reply('chat-t', 'I posted a decision card: which car?')
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'the user is asked directly')

  background.add('chat-t')
  waitingOnUser.delete('chat-t')
  await reply('chat-t', 'Started the price check in the background.')
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'background work still runs')
  background.delete('chat-t')
  emit('thread/backgroundTasks/updated', { threadId: 'chat-t', tasks: [] })
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.match(shown(chats.sent()[0]), /\nStarted the price check in the background\.$/u)

  await reply('chat-t', 'Stopped half way', { status: 'interrupted' })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1, 'an interrupted reply is not news')
})

test('a chat is never told about itself, nor about tasks it does not follow or the user added', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const own = await startTask('Fix the build in this chat', { threadId: 'chat-c' })
  const quiet = await startTask('Water the plants', { follow: false, threadId: 'chat-q' })
  const jos = (await todos.create({ text: 'Call the bank', note: null, cwd: null, dueAtIso: null })).todo
  await todos.update(jos.id, { threadId: 'chat-j' })

  await reply('chat-c', 'Fixed it.')
  await reply('chat-q', 'Watered.')
  await reply('chat-j', 'Called.')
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
  await reply('chat-t', 'Booked.')
  await delay(SETTLE_MS * 3)
  await todos.update(todo.id, { completed: true })
  await delay(SETTLE_MS)
  assert.deepEqual(chats.sent(), [])

  await todos.update(todo.id, { completed: false, follow: true })
  await reply('chat-t', 'Changed the booking.')
  await eventually(() => assert.equal(chats.sent().length, 1))
})

test('done by another chat sends the done note at once while the task chat is idle, and ends the following', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  await todos.update(todo.id, { completed: true }, 'chat-x')
  await eventually(() => assert.deepEqual(chats.sent('chat-c').map(shown), [`[Task] “Book the Nagano rental car” was marked done (task ${todo.id}).`]))
  await reply('chat-t', 'One more thing about the car.')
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

test('another chat marking it done while its chat replies tells the following chat at once; that reply and later ones send nothing and reopen nothing', async (t) => {
  const { chats, emit, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  emit('turn/started', { threadId: 'chat-t', turn: { id: 'working' } })
  await todos.update(todo.id, { completed: true }, 'chat-x')
  await eventually(() => assert.deepEqual(chats.sent('chat-c').map(shown), [`[Task] “Book the Nagano rental car” was marked done (task ${todo.id}).`]))
  emit('item/completed', { threadId: 'chat-t', item: { type: 'agentMessage', text: 'Booked the JR Fit.' } })
  emit('turn/completed', { threadId: 'chat-t', turn: { id: 'working', status: 'completed' } })
  await reply('chat-t', 'Anything else?')
  await reply('chat-t', '', { status: 'failed', error: 'Claude is overloaded.' })
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1, 'following stopped with the done note')
  const [after] = await todos.list()
  assert.deepEqual([Boolean(after.completedAtIso), after.completedBy, after.follow], [true, { kind: 'chat', threadId: 'chat-x' }, true], 'still done; following comes back if it reopens')
})

test('the user ending a task themselves, ticking it done or deleting it, sends nothing and wakes nobody, mid-reply or not', async (t) => {
  const { chats, emit, reply, startTask, todos, storedNotes } = await setUp(t)
  const ticked = await startTask('Book the Nagano rental car', { threadId: 'chat-t' })
  const deleted = await startTask('Renew the passport', { threadId: 'chat-p' })
  const mid = await startTask('Pick a ski school', { threadId: 'chat-s' })
  await todos.update(ticked.id, { completed: true })
  await todos.delete(deleted.id)
  emit('turn/started', { threadId: 'chat-s', turn: { id: 'working' } })
  await todos.update(mid.id, { completed: true })
  emit('turn/completed', { threadId: 'chat-s', turn: { id: 'working', status: 'completed', items: [{ type: 'agentMessage', text: 'Booked the Saturday class.' }] } })
  await reply('chat-t', 'Anything else?')
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent(), [], 'the user knows: nothing goes to the chat that follows the tasks')
  assert.deepEqual(await storedNotes(), [], 'nor waits for its next reply')
  assert.deepEqual((await todos.list()).filter((todo) => todo.completedAtIso).map((todo) => todo.completedBy), [{ kind: 'user' }, { kind: 'user' }])
})

test("the user's own tick tells the following chat only while it has queued work, which may wait on it; a reply with news before the tick goes with it", async (t) => {
  // Long enough that the tick lands while the reply's note still waits for the chat to stay idle.
  const { chats, reply, startTask, todos } = await setUp(t, { settleMs: 400 })
  const skis = await startTask('Rent the skis', { threadId: 'chat-s' })
  await todos.update(skis.id, { completed: true })
  await delay(100)
  assert.deepEqual(chats.sent(), [], 'nothing queued: nothing to tell')

  const car = await startTask('Book the Nagano rental car', { threadId: 'chat-t' })
  await todos.create({ text: 'Plan the drive to Madarao', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c', queued: { byThreadId: 'chat-c', reason: 'once the car is booked' } })
  await todos.update(car.id, { completed: true })
  await eventually(() => assert.deepEqual(chats.sent('chat-c').map(shown), [`[Task] “Book the Nagano rental car” was marked done (task ${car.id}).`]))

  const passport = await startTask('Renew the passport', { threadId: 'chat-p', suggestedByThreadId: 'chat-e' })
  await reply('chat-p', 'Your appointment is booked for Mon 14 Dec at 9:30 AM.')
  await todos.update(passport.id, { completed: true })
  await eventually(() => assert.equal(chats.sent('chat-e').length, 1))
  assert.deepEqual(parseChatMail(chats.sent('chat-e')[0]).map((part) => [part.note.event, part.note.excerpt]), [
    ['finished', 'Your appointment is booked for Mon 14 Dec at 9:30 AM.'],
    ['done', ''],
  ], 'the reply it was settling on brought news, so the chat hears it, and that the task is done')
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

test('another chat deleting it sends a deleted note and ends the following', async (t) => {
  const { chats, reply, startTask, todos } = await setUp(t)
  const todo = await startTask()
  await reply('chat-t', 'Comparing cars.')
  await todos.delete(todo.id, 'chat-x')
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.deepEqual(parseChatMail(chats.sent()[0]).map((part) => part.note.event), ['finished', 'deleted'], 'the reply it was settling on goes first')
  await reply('chat-t', 'Still here.')
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent().length, 1)
})

test('a note waits while the following chat replies, then goes out with its inbox answers in one message, in time order', async (t) => {
  const { chats, reply, startTask, replying, inbox, emit } = await setUp(t)
  const todo = await startTask()
  const { item } = await inbox.post('chat-c', { kind: 'review', priority: 'normal', title: 'Approve the budget', summary: 'Up to 200 a day.', recommendation: '', options: [], evidence: [], replacesItemId: '' })
  replying.add('chat-c')
  await reply('chat-t', 'Booked the car.')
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
  await first.reply('chat-t', 'Booked.')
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
  await reply('chat-t', 'Booked.')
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
  await reply('chat-t', 'Anything else?')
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

  await reply('chat-t', 'Booked the car.')
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  // chat-c answers the note in the reply the mailbox started, which it marks quiet.
  const turnId = (await chats.lastTurn('chat-c'))
  emit('turn/started', { threadId: 'chat-c', turn: { id: turnId } })
  emit('item/completed', { threadId: 'chat-c', item: { type: 'agentMessage', text: 'Noted: the car is booked.' } })
  emit('turn/completed', { threadId: 'chat-c', turn: { id: turnId, status: 'completed' } })
  await delay(SETTLE_MS * 3)
  assert.deepEqual(chats.sent('chat-t'), [], 'no note back to chat-t')

  await reply('chat-c', 'Planned the route over the pass.')
  await eventually(() => assert.equal(chats.sent('chat-t').length, 1), 1_000)
  assert.match(shown(chats.sent('chat-t')[0]), /Planned the route over the pass\.$/u, 'its own work still is')
})

test("progress tells how each task is going in its one state, the app's, from its chat when the follower saw it, else from its transcript", async (t) => {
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

  await reply('chat-finished', 'Booked a 4WD at Iiyama station. Pickup is at 10:00 on 23 Jan. The deposit is paid.')
  await reply('chat-failed', '', { status: 'failed', error: 'Claude hit its usage limit.\nTry again at 18:00.' })
  await reply('chat-waiting', 'Which car do you want?')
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
  assert.deepEqual(view(own), { state: 'todo', at: false, outcome: '' })
  assert.deepEqual(view(working), { state: 'working', at: false, outcome: '' })
  assert.deepEqual(view(waiting), { state: 'needs_input', at: false, outcome: '' })
  assert.deepEqual(view(finished), { state: 'idle', at: true, outcome: 'Booked a 4WD at Iiyama station. Pickup is at 10:00 on 23 Jan.' })
  assert.deepEqual(view(failed), { state: 'failed', at: true, outcome: 'Claude hit its usage limit. Try again at 18:00.' })
  assert.deepEqual(view(done), { state: 'done', at: true, outcome: '' })
  assert.deepEqual(progress.get(earlier.id), { state: 'idle', atIso: '2026-12-11T01:00:00.000Z', outcome: 'Compared three cars.' })
  assert.deepEqual(view(unknown), { state: 'working', at: false, outcome: '' }, 'started a moment ago, its chat not heard from yet: "Working · Just started", as its row says')
})

test('progress reads a chat stopped at a usage limit as Paused, an open decision card as Needs input, a review card as no question, and a task put off as Not yet', async (t) => {
  const { todos, startTask } = await setUp(t)
  const paused = await startTask('Paused', { threadId: 'chat-limit' })
  const asked = await startTask('Asked', { threadId: 'chat-decision' })
  const reviewed = await startTask('Reviewed', { threadId: 'chat-review' })
  const later = (await todos.create({ text: 'Later', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })).todo
  await todos.update(later.id, { snoozedUntilIso: '2099-01-04T01:00:00.000Z' })
  const list = await todos.list()
  for (const todo of list) await todos.update(todo.id, { headline: 'A line from before' })
  const follower = new TaskFollower({
    todos,
    notes: new TaskNoteStore({ stateFilePath: join(await mkdtemp(join(tmpdir(), 'codexui-follow-')), 'notes.json') }),
    mailbox: { addSource() {}, wake() {} },
    isWorking: () => false,
    chatsWaitingOnUser: async () => new Set(['chat-decision', 'chat-review']),
    chatsAsking: async () => ({ requests: new Set(), questions: new Set(['chat-decision']) }),
    isPaused: (threadId) => threadId === 'chat-limit',
    publishTodos() {},
  })
  const progress = await follower.progress(await todos.list())
  assert.deepEqual([paused, asked, reviewed, later].map((todo) => progress.get(todo.id).state), ['paused', 'needs_input', 'idle', 'not_yet'])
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
  await todos.update(todo.id, { completed: true }, 'chat-x')
  await eventually(() => assert.equal(chats.sent('chat-c').length, 1))
  const doneAt = (await todos.list())[0].completedAtIso
  await todos.update(todo.id, { completed: true }, 'chat-t')
  assert.deepEqual([(await todos.list())[0].completedAtIso, (await todos.list())[0].completedBy], [doneAt, { kind: 'chat', threadId: 'chat-x' }], 'done again keeps when and by whom')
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
  assert.deepEqual(parseChatMail(chats.sent('chat-c')[1]).map((part) => [part.note.event, part.note.excerpt]), [['finished', 'Two new roles today.'], ['done', '']], 'a task that finished by itself always tells, whatever the reply changed')
  await reply('chat-t', 'Unrelated afterthought.')
  await delay(SETTLE_MS * 3)
  assert.equal(chats.sent('chat-c').length, 2)
})

test("a chat ending its own followed task through todo_update hears nothing about it, nor about the user's own tick; the task's chat ending one still notes", async (t) => {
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
  await eventually(() => assert.match(chats.sent('chat-c')[0] ?? '', /^\[Task\] “Done by its own chat” was marked done/u))
  await delay(SETTLE_MS * 2)
  assert.deepEqual(
    (await storedNotes()).map((note) => [note.title, note.event, note.threadId]),
    [['Done by its own chat', 'done', 'chat-c']],
  )
})

test('a task a chat works on here sends no notes, even to another chat that follows it', async (t) => {
  const { chats, reply, todos, storedNotes } = await setUp(t)
  const { todo } = await todos.create({ text: 'Draft the itinerary', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-c' })
  await todos.update(todo.id, { threadId: 'chat-main', runHere: true }, 'chat-main')
  await reply('chat-main', 'Drafted day one.')
  await delay(SETTLE_MS * 3)
  await todos.update(todo.id, { completed: true })
  await delay(SETTLE_MS * 2)
  assert.deepEqual(await storedNotes(), [], "the chat's replies are about everything it does, not this task")
  assert.deepEqual(chats.sent(), [])
})

test("progress reads a task worked on here from the chat that works on it: at work, waiting on the user, paused, failed with its error, else Idle with nothing of that chat's last reply; still no notes", async (t) => {
  const { follower, todos, reply, replying, waitingOnUser, storedNotes, chats, directory } = await setUp(t)
  const { todo } = await todos.create({ text: 'Add a dark mode', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-main' })
  await todos.update(todo.id, { threadId: 'chat-main', runHere: true }, 'chat-main')
  const progressOf = async (reader = follower) => (await reader.progress(await todos.list())).get(todo.id)

  replying.add('chat-main')
  assert.deepEqual(await progressOf(), { state: 'working', atIso: null, outcome: '' }, 'at work while that chat replies')
  replying.delete('chat-main')
  await reply('chat-main', 'Saturday looks dry in Madarao.', { news: false })
  assert.deepEqual(await progressOf(), { state: 'idle', atIso: null, outcome: '' }, "at rest: Idle, and that chat's last reply, about anything it does, isn't this task's")
  waitingOnUser.add('chat-main')
  assert.equal((await progressOf()).state, 'needs_input', 'that chat waits on the user')
  waitingOnUser.delete('chat-main')
  await reply('chat-main', '', { status: 'failed', error: 'Claude is overloaded.' })
  const failed = await progressOf()
  assert.deepEqual([failed.state, Boolean(failed.atIso), failed.outcome], ['failed', true, 'Claude is overloaded.'], 'its last reply failed: what went wrong, and when')
  await reply('chat-main', 'Fixed the code blocks.', { news: false })
  assert.deepEqual(await progressOf(), { state: 'idle', atIso: null, outcome: '' }, 'a reply that ends well after it: Idle again')
  const limited = new TaskFollower({
    todos,
    notes: new TaskNoteStore({ stateFilePath: join(directory, 'paused-notes.json') }),
    mailbox: { addSource() {}, wake() {} },
    isWorking: () => false,
    chatsWaitingOnUser: async () => new Set(),
    isPaused: (threadId) => threadId === 'chat-main',
    publishTodos() {},
  })
  assert.equal((await progressOf(limited)).state, 'paused', 'that chat stopped at a usage limit')
  await delay(SETTLE_MS * 3)
  assert.deepEqual([await storedNotes(), chats.sent()], [[], []], 'none of it sends a note')
})
