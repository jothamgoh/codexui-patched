import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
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
  createTaskMoves, TaskMoveRefusal, TodoStore, TaskFollower, TaskNoteStore, TaskLifecycle, ChatMailbox, createChatTaskRoutes,
  archiveChatsOfDeletedTasks, madePlanOfTodo, historyOfTurns, taskOfEarlierChat, chatBeforeInTask, taskChatIds, todoChatMessage,
  continueNote, TASK_HANDED_OVER_NOTE, HANDED_OVER_NOTE, taskBriefMessage, TASK_NOTE_REMINDER,
} = await loadModules(
  '../src/server/taskMoves.ts',
  '../src/server/todoStore.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskNoteStore.ts',
  '../src/server/taskLifecycle.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/chatTaskRoutes.ts',
  '../src/server/taskChatArchive.ts',
  '../src/server/madeFiles.ts',
  '../src/server/channelHandover.ts',
  '../src/utils/inboxTasks.ts',
  '../src/utils/continueNotes.ts',
  '../src/components/content/chat/taskBrief.ts',
  '../src/utils/taskNotes.ts',
)

const NOW = '2026-12-22T09:00:00.000Z'
const OLD = 'opencode-ses_old'
const NEW = 'opencode-ses_new'
const FOLLOWER = 'claude-11111111-1111-4111-8111-111111111111'
const FLASH = 'opencode:deepseek/deepseek-flash'
const PRO = 'opencode:deepseek/deepseek-v4-pro'
const START_S = Date.parse('2026-12-22T08:00:00.000Z') / 1000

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

/** The old chat's turns as thread/read gives them: the brief, a reply, a tool call, a condensed version, then more. */
const OLD_TURNS = [
  { startedAt: START_S, completedAt: START_S + 30, status: 'completed', items: [
    { type: 'userMessage', content: [{ type: 'text', text: 'Plan the beach day\n\nA short packing list.' }] },
    { type: 'agentMessage', text: 'Here is a first list: towel, sunscreen, water.' },
  ] },
  { startedAt: START_S + 40, completedAt: START_S + 45, status: 'completed', items: [
    { type: 'contextCompaction', summary: 'The user wants a short packing list for Saturday at the beach.' },
  ] },
  { startedAt: START_S + 60, completedAt: START_S + 90, status: 'completed', items: [
    { type: 'userMessage', content: [{ type: 'text', text: 'Add snacks, and keep it under ten items.' }] },
    { type: 'dynamicToolCall', tool: 'todo_update', arguments: { action: 'update', text: 'Plan the beach day' } },
    { type: 'agentMessage', text: 'Added crackers and fruit: eight items now.' },
  ] },
]

/**
 * Task moves over a real to-do store, with everything else faked: chats start and are recorded,
 * history reads the old chat's turns, and `control` says which chats are busy or wait on Jo and
 * which models can run.
 */
async function setUp(t, { turns = OLD_TURNS } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-task-moves-'))
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const files = { todos: join(directory, 'todos.json'), notes: join(directory, 'notes.json') }
  const store = new TodoStore({ stateFilePath: files.todos, now: () => new Date(NOW) })
  const control = { busy: new Set(), waiting: new Set(), listed: new Set([FLASH, PRO, 'claude-sonnet']), unavailable: {}, startFailure: '' }
  const started = []
  const deleted = []
  const released = []
  const handedOver = []
  const moved = []
  const moves = createTaskMoves({
    todos: store,
    startChat: async (input) => {
      if (control.startFailure) throw new Error(control.startFailure)
      started.push(input)
      return { threadId: started.length === 1 ? NEW : `${NEW}${String(started.length)}`, model: input.model, turnId: 'turn-handover' }
    },
    deleteChat: async (threadId) => { deleted.push(threadId) },
    modelListed: async (model) => control.listed.has(model),
    unavailable: async (model) => control.unavailable[model] ?? null,
    history: { readChats: async (ids) => { control.onRead?.(); return ids.map((id) => (id === OLD ? historyOfTurns(id, turns) : [])) } },
    busy: (threadId) => control.busy.has(threadId),
    waitingOnUser: async (threadId) => control.waiting.has(threadId),
    readThreadCwd: async () => '/work/beach',
    contextWindowOf: async () => 128_000,
    chatTitle: async (threadId) => (threadId === FOLLOWER ? 'Everything' : ''),
    release: async (threadId) => { released.push(threadId) },
    handingOver: (move) => handedOver.push(move),
    moved: (move) => moved.push(move),
    timeZone: () => 'Asia/Singapore',
  })
  const task = (await store.create({ text: 'Plan the beach day', note: 'A short packing list.', cwd: '/work/beach', dueAtIso: null, suggestedByThreadId: FOLLOWER })).todo
  await store.update(task.id, { threadId: OLD, headline: 'Your eight-item list is ready', ready: true })
  return { store, moves, control, started, deleted, released, handedOver, moved, task: (await store.list())[0], files, cleanups }
}

test('a move starts a new chat on the model picked, in the task folder, opened with a handover: the brief as it stands, the condensed version and the latest messages, naming no provider', async (t) => {
  const { moves, started, store, task, handedOver, released, moved } = await setUp(t)
  const result = await moves.move(task.id, PRO)

  assert.equal(started.length, 1)
  const [{ cwd, name, model, message }] = started
  assert.deepEqual([cwd, name, model], ['/work/beach', 'Plan the beach day', PRO])
  assert.match(message, /^\[Handover\] You're picking up an ongoing conversation\. Here's what it's for, a condensed version of earlier messages, and the latest messages\./u)
  assert.ok(message.includes(`What it's for: the user's task “Plan the beach day”. Its brief, as it stands now:\n${todoChatMessage(task, (id) => (id === FOLLOWER ? 'Everything' : ''))}`), 'the brief, with how its chat runs it to the end')
  assert.ok(message.includes('A condensed version of earlier messages:\nThe user wants a short packing list for Saturday at the beach.'))
  assert.match(message, /The latest messages, oldest first:\n\[[^\]]+\] User: Add snacks, and keep it under ten items\.\n\[used todo_update: updated "Plan the beach day"\]\n\[[^\]]+\] Assistant: Added crackers and fruit: eight items now\./u)
  assert.equal(message.includes('towel, sunscreen'), false, 'what the condensed version covers is left to it')
  assert.match(message, /If nothing waits for an answer, reply with only NO_REPLY/u, 'a chat that stopped mid-task is answered by the new one')
  for (const word of ['OpenCode', 'DeepSeek', 'deepseek', 'Claude', 'Codex', 'channel_history']) assert.equal(new RegExp(`\\b${word}\\b`, 'u').test(message), false, `no "${word}"`)

  const [moved1] = await store.list()
  assert.deepEqual(result, { todo: moved1, todos: [moved1], threadId: NEW })
  assert.equal(moved1.threadId, NEW)
  assert.deepEqual(moved1.earlierChats, [{ threadId: OLD, movedAtIso: NOW }], 'the chat before stays the task’s, as its earlier chat')
  assert.deepEqual([moved1.headline?.text, moved1.readyAtIso, moved1.suggestedByThreadId, moved1.follow], ['Your eight-item list is ready', NOW, FOLLOWER, true], 'the task stays as it was: its line, its wait for review and who follows it')
  assert.deepEqual(handedOver, [{ todoId: task.id, from: OLD, to: NEW, turnId: 'turn-handover' }])
  assert.deepEqual(released, [OLD], 'a chat paused at a limit stops going on by itself')
  assert.deepEqual(moved.map((entry) => [entry.from, entry.to]), [[OLD, NEW]])

  await store.update(task.id, { completed: false })
  const again = await moves.move(task.id, FLASH)
  assert.deepEqual(again.todo.earlierChats.map((chat) => chat.threadId), [OLD, NEW], 'a second move keeps both earlier chats, oldest first')
})

test('a move is refused mid-reply, with a question waiting, on a model that cannot run or is not listed, and for a task without its own chat; nothing changes', async (t) => {
  const { moves, store, control, started, task } = await setUp(t)
  const refused = async (todoId, model, status, message) => {
    await assert.rejects(moves.move(todoId, model), (error) => {
      assert.ok(error instanceof TaskMoveRefusal)
      assert.deepEqual([error.status, error.message], [status, message])
      return true
    })
  }
  control.busy.add(OLD)
  await refused(task.id, PRO, 409, 'Its chat is replying now. Try again once the reply has finished.')
  control.busy.clear()
  control.waiting.add(OLD)
  await refused(task.id, PRO, 409, 'Its chat is waiting for your answer. Answer it first, then try again.')
  control.waiting.clear()
  await refused(task.id, 'made-up-model', 400, 'That model isn’t in the model list now. Pick another.')
  control.unavailable[PRO] = { why: 'deepseek-v4-pro ran out of credit or hit a limit in the last 30 minutes.', backup: FLASH }
  await assert.rejects(moves.move(task.id, PRO), (error) => {
    assert.deepEqual([error.status, error.message, error.unavailable], [503, 'deepseek-v4-pro ran out of credit or hit a limit in the last 30 minutes. Pick another model, or move it to your backup.', { model: PRO, backup: FLASH }])
    return true
  })
  control.unavailable = {}
  await refused('nope', PRO, 404, 'No to-do has this id.')
  const twice = [moves.move(task.id, PRO), moves.move(task.id, PRO)]
  await assert.rejects(twice[1], { status: 409, message: '“Plan the beach day” is moving already.' })
  await twice[0]
  assert.equal(started.length, 1, 'a second move of the same task, while the first checks, starts nothing')
  started.length = 0
  await store.update(task.id, { threadId: OLD })

  const idea = (await store.create({ text: 'Unsubscribe from newsletters', note: null, cwd: null, dueAtIso: null })).todo
  await refused(idea.id, PRO, 409, '“Unsubscribe from newsletters” hasn’t started yet. Pick its model as you start it.')
  const here = (await store.create({ text: 'Show more chats', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(here.id, { threadId: 'claude-jo', runHere: true })
  await refused(here.id, PRO, 409, '“Show more chats” is worked on in another chat, which keeps its own model.')
  await store.update(task.id, { completed: true })
  await refused(task.id, PRO, 409, '“Plan the beach day” is done. Bring it back before moving it.')

  assert.deepEqual(started, [], 'no chat started')
  assert.equal((await store.list()).find((entry) => entry.id === task.id).threadId, OLD)
})

test('a reply that starts while the history is read, or a task that changed meanwhile, stops the move; a new chat that started is deleted again', async (t) => {
  const { moves, store, control, started, deleted, task } = await setUp(t)
  control.onRead = () => control.busy.add(OLD)
  await assert.rejects(moves.move(task.id, PRO), { status: 409, message: 'Its chat is replying now. Try again once the reply has finished.' })
  assert.deepEqual(started, [], 'Jo wrote to it while its history was read: no chat starts')
  control.onRead = null
  control.busy.clear()
  control.startFailure = 'OpenCode answered 500.'
  await assert.rejects(moves.move(task.id, PRO), { status: 503, message: 'Couldn’t move it: OpenCode answered 500.' })
  control.startFailure = ''
  assert.equal(moves.isMoving(OLD), false, 'mail flows again')

  // The task is ended while the new chat starts.
  const racing = createTaskMovesRacing(moves, store, task)
  await assert.rejects(racing, { status: 409, message: '“Plan the beach day” changed while it moved. Try again.' })
  assert.deepEqual(deleted, [NEW])
  assert.equal((await store.list())[0].threadId, OLD)
  assert.equal(started.length, 1)
})

/** Starts a move, and marks the task done once its new chat is asked for. */
async function createTaskMovesRacing(moves, store, task) {
  const moving = moves.move(task.id, PRO)
  await store.update(task.id, { completed: true })
  return moving
}

test("after a move the earlier chat stops acting for the task: its replies send no [Task] notes, mail for it goes to the task's chat now, and the handover reply keeps the task's line", async (t) => {
  const { moves, store, task, files, cleanups } = await setUp(t)
  const sent = []
  const rpc = async (method, params) => {
    if (method === 'turn/start') sent.push({ threadId: params.threadId, text: params.input[0].text })
    return { turn: { id: `turn-${String(sent.length)}` } }
  }
  const mailbox = new ChatMailbox({
    rpc,
    isReplying: (threadId) => moves.isMoving(threadId),
    settleDelayMs: 0,
    retryIntervalMs: 60_000,
    // As the bridge wires it: mail for a task's earlier chat goes to the task's chat now.
    onDuty: async (threadId) => taskOfEarlierChat(threadId, await store.list())?.threadId ?? threadId,
  })
  const notes = new TaskNoteStore({ stateFilePath: files.notes })
  const follower = new TaskFollower({ todos: store, notes, mailbox, isWorking: () => false, chatsWaitingOnUser: async () => new Set(), publishTodos() {}, settleMs: 0 })
  const lifecycle = new TaskLifecycle({ todos: store, publishTodos() {} })
  await follower.start()
  await lifecycle.start()
  cleanups.push(() => { follower.stop(); lifecycle.stop(); mailbox.stop() })

  await moves.move(task.id, PRO)
  // The handover reply's start may be heard after the task points at its new chat.
  lifecycle.handover(NEW, 'turn-handover')
  lifecycle.handleNotification({ method: 'turn/started', params: { threadId: NEW, turn: { id: 'turn-handover' } } })
  lifecycle.handleNotification({ method: 'turn/completed', params: { threadId: NEW, turn: { id: 'turn-handover', status: 'completed', items: [{ type: 'agentMessage', text: 'NO_REPLY' }] } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  const kept = (await store.list())[0]
  assert.deepEqual([kept.headline?.text, Boolean(kept.readyAtIso)], ['Your eight-item list is ready', true], 'still Ready for review, with its line')

  for (const [chatId, text] of [[OLD, 'Something from the old chat.'], [NEW, 'Swapped the crackers for rice cakes.']]) {
    follower.handleNotification({ method: 'turn/started', params: { threadId: chatId, turn: { id: `t-${chatId}` } } })
    if (chatId === NEW) await store.update(task.id, { headline: 'Rice cakes in place of crackers' })
    follower.handleNotification({ method: 'turn/completed', params: { threadId: chatId, turn: { id: `t-${chatId}`, status: 'completed', items: [{ type: 'agentMessage', text }] } } })
  }
  await eventually(() => assert.deepEqual(sent, [{
    threadId: FOLLOWER,
    text: `[Task] “Plan the beach day” finished a reply (task ${task.id}, chat ${NEW}):\nSwapped the crackers for rice cakes.\n${TASK_NOTE_REMINDER}`,
  }]))
  await eventually(async () => assert.equal((await notes.ready()).every((note) => note.delivery.state !== 'waiting'), true))

  // A card's answer or a message for the earlier chat reaches the task's chat now.
  mailbox.addSource({
    waiting: async () => [{ id: 'part-1', threadId: OLD, text: '[Inbox] You answered: keep it under ten items.', atIso: NOW }],
    record: async () => undefined,
  })
  mailbox.wake(OLD)
  await eventually(() => assert.deepEqual(sent.at(-1), { threadId: NEW, text: '[Inbox] You answered: keep it under ten items.' }))
  assert.equal(sent.some((entry) => entry.threadId === OLD), false, 'nothing reaches the earlier chat')
})

test('POST /codex-api/todos/:id/move moves the task, or answers why not in words the page shows', async (t) => {
  const { moves, control, task } = await setUp(t)
  const route = createChatTaskRoutes({ todos: new TodoStore({ stateFilePath: '/dev/null/never' }), emitLocalNotification() {}, moves })
  const server = createServer((req, res) => {
    route(req, res, new URL(req.url, 'http://localhost')).then((handled) => {
      if (!handled) { res.statusCode = 404; res.end('{}') }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  const call = async (id, body) => {
    const response = await fetch(`http://127.0.0.1:${String(server.address().port)}/codex-api/todos/${id}/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  assert.deepEqual(await call(task.id, {}), { status: 400, body: { error: 'Pick the model to move it to.' } })
  control.unavailable[PRO] = { why: 'deepseek-v4-pro ran out of credit or hit a limit in the last 30 minutes.', backup: null }
  assert.deepEqual(await call(task.id, { model: PRO }), { status: 503, body: { error: 'deepseek-v4-pro ran out of credit or hit a limit in the last 30 minutes. Pick another model.', unavailable: { model: PRO, backup: null } } })
  control.unavailable = {}
  const moved = await call(task.id, { model: PRO })
  assert.equal(moved.status, 200)
  assert.deepEqual([moved.body.data.threadId, moved.body.data.todo.threadId, moved.body.data.todo.earlierChats.length], [NEW, NEW, 1])
  const none = createChatTaskRoutes({ todos: new TodoStore({ stateFilePath: '/dev/null/never' }), emitLocalNotification() {} })
  assert.equal(typeof none, 'function')
})

test("a moved task's earlier chats live in the task: out of Chats, archived with it, their files in its Made list, and each says the task's chat came after it", async (t) => {
  const { moves, store, task, cleanups } = await setUp(t)
  const archived = []
  cleanups.push(archiveChatsOfDeletedTasks({ todos: store, archive: async (threadId) => { archived.push(threadId) } }))
  await moves.move(task.id, PRO)
  const [moved] = await store.list()

  assert.deepEqual([...taskChatIds([moved])], [NEW, OLD], 'neither is listed in Chats')
  assert.equal(taskOfEarlierChat(OLD, [moved])?.id, task.id)
  assert.equal(taskOfEarlierChat(NEW, [moved]), null, 'the chat it runs in now is no earlier chat')
  assert.deepEqual([chatBeforeInTask(moved, NEW), chatBeforeInTask(moved, OLD)], [OLD, null], 'its "Earlier chat" line leads back, once')
  assert.deepEqual(madePlanOfTodo(moved).chats.map((chat) => chat.threadId), [NEW, OLD], "the earlier chat's files too, after the chat it runs in now")

  await store.delete(task.id)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(archived.sort(), [NEW, OLD].sort(), 'deleting the task sends both chats to Archive')
})

test("a task's new chat shows its handover as one quiet line, not as its brief, and says it came from the task's earlier chat", () => {
  const handover = "[Handover] You're picking up an ongoing conversation. Here's what it's for, and the latest messages. Carry on.\n\nWhat it's for: the user's task “Plan the beach day”. Its brief, as it stands now:\nPlan the beach day"
  assert.equal(continueNote(handover), TASK_HANDED_OVER_NOTE)
  assert.equal(TASK_HANDED_OVER_NOTE, 'Picked up from this task’s earlier chat')
  assert.equal(continueNote("[Handover] You're picking up an ongoing conversation.\n\nWhat it's for: the user's channel “Japan trip”."), HANDED_OVER_NOTE, "a channel's stays as it was")
  const messages = [{ id: 'm1', role: 'user', text: handover, turnIndex: 0 }]
  assert.equal(taskBriefMessage(messages, true), null, 'no brief: the line shows in its place')
  assert.equal(taskBriefMessage([{ id: 'm1', role: 'user', text: 'Plan the beach day', turnIndex: 0 }], true)?.id, 'm1')
})
