import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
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
  TodoStore, createTodoTool, MAX_STARTS_PER_TURN, TaskMessageStore, taskMessageMail, ChatMailbox, TaskFollower, TaskNoteStore,
  checkHostFolder, todoChatMessage, isFollowedTodo, parseChatMail, TASK_NOTE_REMINDER,
} = await loadModules(
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/taskMessageStore.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskNoteStore.ts',
  '../src/server/hostFolders.ts',
  '../src/utils/inboxTasks.ts',
  '../src/api/chatTasks.ts',
  '../src/utils/chatMail.ts',
  '../src/utils/taskNotes.ts',
)

const NOW = '2026-12-12T09:00:00.000Z'
const TRAVEL = 'ch_0123456789ab'
const MAIN_CHAT = 'claude-11111111-1111-4111-8111-111111111111'
const TRAVEL_CHAT = 'claude-22222222-2222-4222-8222-222222222222'
/** A Codex chat: tasks it starts still run as Claude chats. */
const CODEX_CHAT = '019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8'

async function eventually(check) {
  let lastError
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      return await check()
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw lastError
}

/**
 * The to-do tool with what start and message need: "Everything" (renamed "Main") and "Travel"
 * channels with chats, task chats behind a fake, and a real mailbox sending task messages to a
 * fake rpc that records what each chat was sent.
 */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-task-chats-')))
  // node:test runs after-hooks in the order they were added, so one hook stops everything a test
  // started, newest first, before the folder its state files live in is removed.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    mailbox.stop()
    await rm(directory, { recursive: true, force: true })
  })
  const folders = { main: join(directory, 'main'), travel: join(directory, 'travel'), project: join(directory, 'project') }
  for (const folder of Object.values(folders)) await mkdir(folder)
  const files = { todos: join(directory, 'codexui-todos.json'), messages: join(directory, 'codexui-task-messages.json'), notes: join(directory, 'codexui-task-notes.json') }
  const store = new TodoStore({ stateFilePath: files.todos, now: () => new Date(NOW) })
  const messages = new TaskMessageStore({ stateFilePath: files.messages, now: () => new Date(NOW) })
  const chats = { sent: [], replying: new Set(), failures: [] }
  const rpc = async (method, params) => {
    if (method === 'turn/start') {
      if (chats.failures.length > 0) throw new Error(chats.failures.shift())
      chats.sent.push({ threadId: params.threadId, text: params.input[0].text })
    }
    return { turn: { id: `turn-${String(chats.sent.length)}` } }
  }
  const mailbox = new ChatMailbox({ rpc, isReplying: (threadId) => chats.replying.has(threadId), settleDelayMs: 0, retryIntervalMs: 60_000 })
  mailbox.addSource(taskMessageMail(messages))
  const channels = [
    { id: 'everything', name: 'Main', icon: 'layers', color: 'orange', purpose: '', cwd: folders.main, threadId: MAIN_CHAT, createdAtIso: NOW, updatedAtIso: NOW },
    { id: TRAVEL, name: 'Travel', icon: 'plane', color: 'blue', purpose: 'Trips.', cwd: folders.travel, threadId: TRAVEL_CHAT, createdAtIso: NOW, updatedAtIso: NOW },
  ]
  const titles = { [MAIN_CHAT]: 'Main', [TRAVEL_CHAT]: 'Travel', [CODEX_CHAT]: 'Fix the build', 'chat-old': 'Trip research' }
  const started = []
  // checkIns: the chats a check-in reply is running in.
  // agent: the prefix of the chats start makes, as the agent new work runs on names them.
  const control = { notReady: '', startFailure: '', checkIns: new Set(), agent: 'claude-task', runsOn: {} }
  const published = []
  const tool = createTodoTool({
    store,
    publish: (todos) => published.push(todos),
    readThreadCwd: async (threadId) => (threadId === CODEX_CHAT ? folders.project : null),
    readChannels: async () => channels,
    isCheckInTurn: (threadId) => control.checkIns.has(threadId),
    taskChats: {
      ready: async (like) => {
        control.readyFor = like
        if (control.notReady) throw new Error(control.notReady)
      },
      runsOn: async (threadId) => {
        const chat = control.runsOn[threadId] ?? null
        if (chat instanceof Error) throw chat
        return chat
      },
      checkFolder: (cwd) => checkHostFolder(cwd),
      start: async (input) => {
        if (control.startFailure) throw new Error(control.startFailure)
        started.push(input)
        return { threadId: `${control.agent}-${String(started.length)}`, turnId: `turn-task-${String(started.length)}` }
      },
      send: async (message) => {
        await messages.add(message)
        mailbox.wake(message.threadId)
      },
      chatTitle: async (threadId) => titles[threadId] ?? '',
    },
    // A channel without a chat gets one as a task is handed to it, as ChannelService.ensureChat makes it.
    channelChat: async (channelId) => {
      const channel = channels.find((entry) => entry.id === channelId)
      if (!channel) throw new Error('This channel no longer exists.')
      if (control.channelChatDown) throw new Error(control.channelChatDown)
      channel.threadId ??= `claude-made-${channel.id}`
      return channel.threadId
    },
  })
  return { store, messages, mailbox, chats, channels, titles, started, control, published, tool, folders, files, directory, cleanups }
}

test("a channel's chat adds tasks to its channel; Everything's chat and every other chat add them to Everything", async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run(TRAVEL_CHAT, { action: 'add', text: 'Book the rental car' })
  await tool.run(MAIN_CHAT, { action: 'add', text: 'Water the plants' })
  await tool.run(CODEX_CHAT, { action: 'add', text: 'Fix the flaky test' })
  const byText = new Map((await store.list()).map((todo) => [todo.text, todo]))
  assert.equal(byText.get('Book the rental car').channelId, TRAVEL)
  assert.equal('channelId' in byText.get('Water the plants'), false)
  assert.equal('channelId' in byText.get('Fix the flaky test'), false)

  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-task-chats-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const plain = new TodoStore({ stateFilePath: join(directory, 'todos.json') })
  const broken = createTodoTool({ store: plain, publish() {}, readThreadCwd: async () => null, readChannels: async () => { throw new Error('codexui-channels.json is not valid channel state') } })
  assert.match(await broken.run(TRAVEL_CHAT, { action: 'add', text: 'Still added' }), /^Added/u)
  assert.equal('channelId' in (await plain.list())[0], false, 'unreadable channels leave the task in Everything')
})

test('start names the agent its new chat runs on, as the model new work starts on chose it', async (t) => {
  const { tool, control } = await setUp(t)
  control.agent = 'opencode-ses_task'
  assert.match(await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Compare ski passes' }, 'turn-1'), /^Started "Compare ski passes" in a new OpenCode chat, opencode-ses_task-1, /u)
  control.agent = '019b0000-0000-7000-8000-codextask'
  assert.match(await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the ski school' }, 'turn-2'), /^Started "Book the ski school" in a new Codex chat, /u)
})

test("a task started by a chat in no channel runs on that chat's model and effort; a channel's, the user's own, and one with a model picked don't", async (t) => {
  const { store, tool, started, control, folders } = await setUp(t)
  const opus = { model: 'claude-opus', effort: 'max' }
  control.runsOn = { [CODEX_CHAT]: opus, [TRAVEL_CHAT]: { model: 'claude-sonnet', effort: 'low' }, [MAIN_CHAT]: { model: 'claude-sonnet', effort: 'low' } }

  await tool.run(CODEX_CHAT, { action: 'start', text: 'Rewrite the scheduler' }, 'turn-1')
  assert.deepEqual(started.at(-1).like, opus)
  assert.deepEqual(control.readyFor, opus, 'whether it can start is asked of the model it starts on')

  const { todo: suggested } = await store.create({ text: 'Tidy the logs', note: null, cwd: folders.project, dueAtIso: null, suggestedByThreadId: CODEX_CHAT })
  await tool.run(CODEX_CHAT, { action: 'start', todoId: suggested.id }, 'turn-2')
  assert.deepEqual(started.at(-1).like, opus, 'also a task it suggested or queued before')

  for (const channelChat of [TRAVEL_CHAT, MAIN_CHAT]) {
    await tool.run(channelChat, { action: 'start', text: `Compare ski passes for ${channelChat}` }, 'turn-3')
    assert.equal('like' in started.at(-1), false, "a channel's task starts on the model in Settings")
    assert.equal(control.readyFor, undefined)
  }

  const { todo: later } = await store.create({ text: 'Check the backups', note: null, cwd: folders.project, dueAtIso: null, suggestedByThreadId: CODEX_CHAT })
  await tool.startTask({ threadId: null, todoId: later.id })
  assert.equal('like' in started.at(-1), false, 'the user or a repeat starts it, not the chat that suggested it')

  await tool.startTask({ threadId: CODEX_CHAT, create: { text: 'Name the release', note: null, cwd: folders.project, dueAtIso: null }, model: 'claude-haiku' })
  assert.deepEqual([started.at(-1).model, 'like' in started.at(-1)], ['claude-haiku', false], 'a model picked for the task wins')
})

test("a task still starts, on the model in Settings, when what its chat runs on can't be read", async (t) => {
  const { tool, started, control } = await setUp(t)
  t.mock.method(console, 'warn', () => {})
  control.runsOn = { [CODEX_CHAT]: new Error('Codex is not running.') }
  assert.match(await tool.run(CODEX_CHAT, { action: 'start', text: 'Rewrite the scheduler' }, 'turn-1'), /^Started /u)
  assert.equal('like' in started.at(-1), false)
})

test("list names each task's channel; a task whose channel is gone is in Everything", async (t) => {
  const { store, tool } = await setUp(t)
  await store.create({ text: 'In Travel', note: null, cwd: null, dueAtIso: null, channelId: TRAVEL })
  await store.create({ text: 'In Everything', note: null, cwd: null, dueAtIso: null })
  await store.create({ text: 'Channel deleted', note: null, cwd: null, dueAtIso: null, channelId: 'ch_gone00000000' })
  const listed = JSON.parse(await tool.run(MAIN_CHAT, { action: 'list' }))
  assert.deepEqual(listed.todos.map(({ text, channel }) => ({ text, channel })), [
    { text: 'Channel deleted', channel: 'Main' },
    { text: 'In Everything', channel: 'Main' },
    { text: 'In Travel', channel: 'Travel' },
  ])
})

test('start runs a new task now as a Claude chat with its brief; the chat that started it follows it and hears back', async (t) => {
  const { store, tool, started, published, folders, chats, mailbox, files, cleanups } = await setUp(t)

  const reply = await tool.run(TRAVEL_CHAT, {
    action: 'start',
    text: 'Book the Nagano rental car',
    note: 'Your Madarao stay runs 23 to 30 Jan.',
    steps: ['Compare winter cars', 'Book the best one'],
  }, 'turn-1')
  const [todo] = await store.list()
  assert.equal(reply, `Started "Book the Nagano rental car" in a new Claude chat, claude-task-1, with its brief as the first message. You follow it: a [Task] note comes each time its chat finishes a reply that changes it. Send it follow-ups with message. `
    + `Its task page is #/?todo=${todo.id}; link it in your reply as [Book the Nagano rental car](#/?todo=${todo.id})`)
  assert.deepEqual(started, [{
    cwd: folders.travel,
    name: 'Book the Nagano rental car',
    message: todoChatMessage(todo, (threadId) => (threadId === TRAVEL_CHAT ? 'Travel' : '')),
    task: true,
  }], "a task's chat: it starts on the model tasks start on")
  assert.match(started[0].message, /^Book the Nagano rental car\n\nYour Madarao stay runs 23 to 30 Jan\.\n\nSuggested steps:\n1\. Compare winter cars\n2\. Book the best one\n\nResources:\n- \[Travel\]\(#\/thread\/claude-22222222-2222-4222-8222-222222222222\)\n\nThis task is the user's, and you run it\. Each time where it stands changes, set its headline with todo_update update: one line in their words on what you're doing, what you need from them, or what's ready\. .+When the work is done, finish with todo_update complete \(your own task needs no todoId\) and a headline saying what's ready; a chore with nothing for them to see completes with review: false\. .+Never describe the Tasks list, the task's state \(Working, Ready for review, Done\) or clearing it\.$/u)
  assert.deepEqual(
    { threadId: todo.threadId, suggestedByThreadId: todo.suggestedByThreadId, follow: todo.follow, channelId: todo.channelId, cwd: todo.cwd },
    { threadId: 'claude-task-1', suggestedByThreadId: TRAVEL_CHAT, follow: true, channelId: TRAVEL, cwd: folders.travel },
  )
  assert.equal(isFollowedTodo(todo), true)
  assert.deepEqual(published.at(-1), await store.list())

  // The task's chat finishes a reply: the channel's chat gets the [Task] note.
  const notes = new TaskNoteStore({ stateFilePath: files.notes })
  const follower = new TaskFollower({
    todos: store,
    notes,
    mailbox,
    isWorking: () => false,
    chatsWaitingOnUser: async () => new Set(),
    publishTodos() {},
    settleMs: 0,
  })
  await follower.start()
  cleanups.push(() => follower.stop())
  follower.handleNotification({
    method: 'turn/completed',
    params: { threadId: 'claude-task-1', turn: { id: 'turn-a', status: 'completed', items: [{ type: 'agentMessage', text: 'The JR Fit at the station is best.' }] } },
  })
  await eventually(() => assert.deepEqual(chats.sent, [{
    threadId: TRAVEL_CHAT,
    text: `[Task] “Book the Nagano rental car” finished a reply (task ${todo.id}, chat claude-task-1):\nThe JR Fit at the station is best.\n${TASK_NOTE_REMINDER}`,
  }]))
  // The send is recorded after it goes out: let that write land before the test ends.
  await eventually(async () => assert.equal((await notes.ready()).every((note) => note.delivery.state !== 'waiting'), true))
})

test('start runs an existing task; the chat that starts it follows it, and a chat that suggested it stays linked', async (t) => {
  const { store, tool, started, folders } = await setUp(t)
  const suggested = (await store.create({ text: 'Compare ski passes', note: null, cwd: folders.project, dueAtIso: null, suggestedByThreadId: 'chat-old' })).todo
  const own = (await store.create({ text: 'Renew the passport', note: null, cwd: null, dueAtIso: null })).todo
  const work = (await store.create({ text: 'Send the invoice', note: null, cwd: null, dueAtIso: null, channelId: 'ch_work00000000' })).todo

  await tool.run(CODEX_CHAT, { action: 'start', todoId: ` ${suggested.id} ` }, 'turn-1')
  const ski = (await store.list()).find((todo) => todo.id === suggested.id)
  assert.equal(started[0].cwd, folders.project, "the task's own folder comes first")
  assert.equal(ski.suggestedByThreadId, CODEX_CHAT)
  assert.deepEqual(ski.resources, [{ label: null, detail: null, link: { kind: 'chat', target: 'chat-old' } }])
  assert.match(started[0].message, /\n\nResources:\n- \[Fix the build\]\(#\/thread\/019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8\)\n- \[Trip research\]\(#\/thread\/chat-old\)\n\n/u)
  assert.equal('channelId' in ski, false, "an ordinary chat's task stays in Everything")

  await tool.run(TRAVEL_CHAT, { action: 'start', todoId: own.id }, 'turn-1')
  await tool.run(TRAVEL_CHAT, { action: 'start', todoId: work.id }, 'turn-1')
  const after = new Map((await store.list()).map((todo) => [todo.id, todo]))
  assert.deepEqual([after.get(own.id).suggestedByThreadId, after.get(own.id).follow, after.get(own.id).channelId], [TRAVEL_CHAT, true, TRAVEL])
  assert.equal(started[1].cwd, folders.travel, "a task without a folder starts in the channel's")
  assert.equal(after.get(work.id).channelId, 'ch_work00000000', 'a task in another channel stays there')
})

test('one reply starts at most three tasks; a start that fails gives its place back', async (t) => {
  const { tool, started, control } = await setUp(t)
  assert.equal(MAX_STARTS_PER_TURN, 3)
  for (const text of ['One', 'Two', 'Three']) await tool.run(TRAVEL_CHAT, { action: 'start', text }, 'turn-1')
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Four' }, 'turn-1'), {
    message: 'This reply already started 3 tasks, the most one reply may start. Suggest any further work with add, or start it in a later reply if the user asks.',
  })
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Four, next reply' }, 'turn-2')
  await tool.run(MAIN_CHAT, { action: 'start', text: 'Another chat' }, 'turn-1')
  assert.equal(started.length, 5)

  const parallel = await Promise.allSettled(['A', 'B', 'C', 'D'].map((text) => tool.run(TRAVEL_CHAT, { action: 'start', text }, 'turn-3')))
  assert.deepEqual(parallel.map((result) => result.status).sort(), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected'], 'calls at once share the limit')

  control.notReady = 'Claude is down.'
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Fails' }, 'turn-4'), /Claude is down\./u)
  control.notReady = ''
  for (const text of ['X', 'Y', 'Z']) await tool.run(TRAVEL_CHAT, { action: 'start', text }, 'turn-4')

  const codex = await tool.handleDynamicToolCall({ threadId: CODEX_CHAT, turnId: 'codex-turn', callId: 'c1', tool: 'todo_update', arguments: { action: 'start', text: 'From Codex' } })
  assert.match(codex.contentItems[0].text, /^Started "From Codex" in a new Claude chat, claude-task-\d+,/u)
})

test('startTask starts a task as todo_update start does for callers that make no tool call: no reply allowance, any effort, and the reply it started', async (t) => {
  const { store, tool, started, titles, folders } = await setUp(t)
  const suggested = (await store.create({ text: 'Check the job boards', note: 'New roles since yesterday.', cwd: folders.project, dueAtIso: null, suggestedByThreadId: 'chat-old' })).todo

  const run = await tool.startTask({ threadId: TRAVEL_CHAT, todoId: suggested.id, effort: 'low' })
  const [todo] = await store.list()
  assert.deepEqual(run, { todo, threadId: 'claude-task-1', turnId: 'turn-task-1', duplicate: false })
  assert.deepEqual(started, [{ cwd: folders.project, name: 'Check the job boards', message: todoChatMessage(todo, (threadId) => titles[threadId] ?? ''), task: true, effort: 'low' }])
  assert.deepEqual(
    { threadId: todo.threadId, suggestedByThreadId: todo.suggestedByThreadId, follow: todo.follow, channelId: todo.channelId, resources: todo.resources },
    { threadId: 'claude-task-1', suggestedByThreadId: TRAVEL_CHAT, follow: true, channelId: TRAVEL, resources: [{ label: null, detail: null, link: { kind: 'chat', target: 'chat-old' } }] },
    'the chat that starts it follows it, and the one that suggested it stays linked',
  )

  for (const text of ['One', 'Two', 'Three']) await tool.run(TRAVEL_CHAT, { action: 'start', text }, 'turn-1')
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Four' }, 'turn-1'), /^Error: This reply already started 3 tasks/u)
  for (const text of ['A', 'B', 'C', 'D']) {
    const created = await tool.startTask({ threadId: TRAVEL_CHAT, create: { text, note: null, cwd: null, dueAtIso: null } })
    assert.deepEqual([created.todo.text, created.todo.channelId, created.todo.suggestedByThreadId], [text, TRAVEL, TRAVEL_CHAT])
  }
  assert.equal(started.length, 8, "no reply's allowance limits starts that are no tool call")
  assert.equal(started.slice(1).some((input) => 'effort' in input), false, 'without an effort, chats start at the default')
})

test("a fresh start gives a task with a chat a new one, which becomes the task's chat: its follower hears the new chat, not the old", async (t) => {
  const { store, tool, started, chats, mailbox, files, cleanups } = await setUp(t)
  const repeat = (await store.create({ text: 'Check the job boards', note: null, cwd: null, dueAtIso: null, channelId: TRAVEL })).todo
  await tool.startTask({ threadId: TRAVEL_CHAT, todoId: repeat.id })
  await assert.rejects(tool.startTask({ threadId: TRAVEL_CHAT, todoId: repeat.id }), {
    message: '"Check the job boards" already has a chat, claude-task-1. Send it what to do with message instead.',
  })

  const run = await tool.startTask({ threadId: TRAVEL_CHAT, todoId: repeat.id, fresh: true, effort: 'low' })
  const todo = (await store.list()).find((entry) => entry.id === repeat.id)
  assert.deepEqual(run, { todo, threadId: 'claude-task-2', turnId: 'turn-task-2', duplicate: false })
  assert.deepEqual([todo.threadId, todo.suggestedByThreadId, todo.follow, todo.channelId], ['claude-task-2', TRAVEL_CHAT, true, TRAVEL])
  assert.equal(started.length, 2)
  assert.deepEqual(started[1], { ...started[0], effort: 'low' }, 'the new chat gets the same brief, in the same folder')

  const done = (await store.create({ text: 'Done already', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(done.id, { threadId: 'claude-done', completed: true })
  await assert.rejects(tool.startTask({ threadId: TRAVEL_CHAT, todoId: done.id, fresh: true }), {
    message: '"Done already" is done. Reopen it with reopen before starting it again.',
  })
  assert.equal(started.length, 2)

  const notes = new TaskNoteStore({ stateFilePath: files.notes })
  const follower = new TaskFollower({ todos: store, notes, mailbox, isWorking: () => false, chatsWaitingOnUser: async () => new Set(), publishTodos() {}, settleMs: 0 })
  await follower.start()
  cleanups.push(() => follower.stop())
  for (const [chatId, text] of [['claude-task-1', 'Nothing new.'], ['claude-task-2', 'Two new roles.']]) {
    follower.handleNotification({ method: 'turn/completed', params: { threadId: chatId, turn: { id: `turn-${chatId}`, status: 'completed', items: [{ type: 'agentMessage', text }] } } })
  }
  await eventually(() => assert.deepEqual(chats.sent, [{
    threadId: TRAVEL_CHAT,
    text: `[Task] “Check the job boards” finished a reply (task ${todo.id}, chat claude-task-2):\nTwo new roles.\n${TASK_NOTE_REMINDER}`,
  }]))
  // The send is recorded after it goes out: let that write land before the test ends.
  await eventually(async () => assert.equal((await notes.ready()).every((note) => note.delivery.state !== 'waiting'), true))
  assert.equal(chats.sent.length, 1, "the old chat's replies send no notes")
})

test("a start no chat makes, as a scheduled run's, keeps who follows the task as it was, reopens a done task only once its chat starts, and a lead opens the new chat's first message", async (t) => {
  const { store, tool, started, titles, folders, control } = await setUp(t)
  const find = async (id) => (await store.list()).find((entry) => entry.id === id)
  const quiet = (await store.create({ text: 'Check the job boards', note: null, cwd: folders.project, dueAtIso: null, suggestedByThreadId: TRAVEL_CHAT })).todo
  await store.update(quiet.id, { follow: false })
  const own = (await store.create({ text: 'Water the plants', note: null, cwd: folders.project, dueAtIso: null, channelId: TRAVEL })).todo
  const lead = '[Repeat] “Check the job boards” repeats daily at 8:45 AM; this is run 1 (task x):'

  await tool.startTask({ threadId: null, todoId: quiet.id, lead })
  assert.deepEqual([started[0].task, 'model' in started[0]], [true, false], "a scheduled run's chat is a task's, on the model tasks start on, with the backups after it")
  const todo = await find(quiet.id)
  assert.deepEqual([todo.threadId, todo.suggestedByThreadId, todo.follow, todo.resources], ['claude-task-1', TRAVEL_CHAT, false, []], 'the notes the user turned off stay off, and no chat takes over')
  assert.equal(started[0].message, `${lead}\n\n${todoChatMessage(todo, (threadId) => titles[threadId] ?? '')}`)
  await tool.startTask({ threadId: null, todoId: own.id })
  const mine = await find(own.id)
  assert.deepEqual([mine.threadId, mine.suggestedByThreadId, mine.follow, mine.channelId], ['claude-task-2', null, false, TRAVEL], "the user's own to-do stays theirs: nobody follows it, not even its channel's chat")

  // Done: refused unless the start may reopen it, and then only once its chat starts.
  const done = (await store.update(quiet.id, { completed: true })).todo
  await assert.rejects(tool.startTask({ threadId: null, todoId: quiet.id, fresh: true }), { message: '"Check the job boards" is done. Reopen it with reopen before starting it again.' })
  control.startFailure = 'Claude is not connected.'
  await assert.rejects(tool.startTask({ threadId: null, todoId: quiet.id, fresh: true, reopen: true }), { message: 'its chat could not start: Claude is not connected.' })
  assert.deepEqual(await find(quiet.id), done, 'a chat that could not start leaves the task as it was')
  control.startFailure = ''
  const reopened = await tool.startTask({ threadId: null, todoId: quiet.id, fresh: true, reopen: true })
  assert.deepEqual([started.at(-1).task, 'model' in started.at(-1)], [true, false], 'a fresh run too')
  assert.deepEqual([reopened.todo.completedAtIso, reopened.todo.threadId, reopened.todo.follow], [null, 'claude-task-3', false], 'open again, in the same save that gives it its new chat')

  await tool.startTask({ threadId: TRAVEL_CHAT, todoId: quiet.id, fresh: true })
  const again = await find(quiet.id)
  assert.equal(again.follow, true, 'a chat that starts a task follows it, as todo_update start does')
  assert.equal(started.at(-1).message, todoChatMessage(again, (threadId) => titles[threadId] ?? ''), 'without a lead, the brief alone')
})

test('todo_update start refuses while a check-in runs in the calling chat; other chats and scheduled starts go ahead', async (t) => {
  const { store, tool, started, control } = await setUp(t)
  const passport = (await store.create({ text: 'Renew the passport', note: null, cwd: null, dueAtIso: null })).todo
  control.checkIns.add(TRAVEL_CHAT)
  const refusal = { message: "A check-in doesn't start tasks: suggest the work with add instead, for the user to start." }
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the car' }, 'turn-1'), refusal)
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', todoId: passport.id }, 'turn-1'), refusal)
  await assert.rejects(tool.handleDynamicToolCall({ threadId: TRAVEL_CHAT, turnId: 'turn-1', arguments: { action: 'start', text: 'From Codex' } }), refusal)
  assert.deepEqual(started, [])
  assert.deepEqual((await store.list()).map((todo) => [todo.text, todo.threadId]), [['Renew the passport', null]], 'nothing was added or started')
  assert.match(await tool.run(TRAVEL_CHAT, { action: 'add', text: 'Book the car' }), /^Added "Book the car" as an idea for the user to start/u, 'add still suggests work')

  await tool.run(MAIN_CHAT, { action: 'start', text: 'Water the plants' }, 'turn-1')
  await tool.startTask({ threadId: TRAVEL_CHAT, todoId: passport.id })
  assert.deepEqual(started.map((input) => input.name), ['Water the plants', 'Renew the passport'], 'another chat, and a start that is no tool call')

  control.checkIns.delete(TRAVEL_CHAT)
  for (const text of ['One', 'Two', 'Three']) await tool.run(TRAVEL_CHAT, { action: 'start', text }, 'turn-1')
  assert.equal(started.length, 5, "refused calls used none of the reply's starts")
})

test("start refuses what it can't run, says why, and leaves nothing half made", async (t) => {
  const { store, tool, started, control, directory } = await setUp(t)
  const done = (await store.create({ text: 'Done already', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(done.id, { completed: true })
  const running = (await store.create({ text: 'Running', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(running.id, { threadId: 'claude-running' })
  const before = await store.list()

  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', todoId: done.id }), { message: '"Done already" is done. Reopen it with reopen before starting it again.' })
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', todoId: running.id }), { message: '"Running" already has a chat, claude-running. Send it what to do with message instead.' })
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', todoId: 'missing' }), { message: 'No to-do has the id missing.' })
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start' }), /text must be a string/u)
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Somewhere', cwd: join(directory, 'missing') }), {
    message: `The task's folder, ${join(directory, 'missing')}, can't be used: This folder is unavailable. Choose another folder or check the path. Give it another with cwd.`,
  })
  await assert.rejects(tool.run('chat-without-folder', { action: 'start', text: 'Where?' }), { message: 'Give the task a folder to run in with cwd.' })
  control.notReady = "Claude isn't signed in on this computer. Sign in under Accounts, then try again."
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book it' }), { message: control.notReady })
  control.notReady = ''
  await assert.rejects(tool.run('', { action: 'start', text: 'x' }), { message: 'start could not tell which chat called it.' })
  assert.deepEqual(await store.list(), before, 'no to-do was added or changed')
  assert.deepEqual(started, [])

  control.startFailure = 'thread/start timed out'
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the car' }), {
    message: /^"Book the car" is saved as a suggested task \(to-do id [0-9a-f-]{36}\), but its chat could not start: thread\/start timed out$/u,
  })
  const [saved] = await store.list()
  assert.deepEqual([saved.text, saved.threadId, saved.suggestedByThreadId, saved.channelId], ['Book the car', null, TRAVEL_CHAT, TRAVEL])

  const bare = createTodoTool({ store, publish() {}, readThreadCwd: async () => null })
  await assert.rejects(bare.run(TRAVEL_CHAT, { action: 'start', text: 'x' }), { message: 'Starting tasks is not available here.' })
  await assert.rejects(bare.run(TRAVEL_CHAT, { action: 'message', todoId: saved.id, message: 'x' }), { message: 'Messaging tasks is not available here.' })
})

test("message sends a follow-up to the task's chat through the mailbox, headed with the channel or chat that sent it", async (t) => {
  const { store, tool, chats, mailbox } = await setUp(t)
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the Nagano rental car' }, 'turn-1')
  const [todo] = await store.list()

  assert.equal(
    await tool.run(TRAVEL_CHAT, { action: 'message', todoId: todo.id, message: '  Also check the excess cover.  ' }),
    'Sent to the chat of "Book the Nagano rental car" (claude-task-1); it goes out once that chat is not replying. Its answer comes back here as a [Task] note.',
  )
  await eventually(() => assert.deepEqual(chats.sent, [{ threadId: 'claude-task-1', text: '[From channel “Travel”] Also check the excess cover.' }]))
  assert.deepEqual(parseChatMail(chats.sent[0].text), [{ kind: 'message', message: { from: { kind: 'channel', name: 'Travel' }, text: 'Also check the excess cover.' } }])

  chats.replying.add('claude-task-1')
  assert.equal(
    await tool.run(CODEX_CHAT, { action: 'message', todoId: todo.id, message: 'Prefer a 4WD.' }),
    `Sent to the chat of "Book the Nagano rental car" (claude-task-1); it goes out once that chat is not replying. You don't follow this task, so its answer won't come back here.`,
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(chats.sent.length, 1, 'it waits while the task chat replies')
  chats.replying.delete('claude-task-1')
  mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'claude-task-1', turn: { id: 'turn-x' } } })
  await eventually(() => assert.deepEqual(chats.sent.at(-1), { threadId: 'claude-task-1', text: '[From chat “Fix the build”] Prefer a 4WD.' }))

  chats.failures.push('The Claude reply just finished. Send the message again.')
  await tool.run('chat-untitled', { action: 'message', todoId: todo.id, message: 'And snow chains.' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(chats.sent.length, 2, 'a refused send waits to be tried again')
  mailbox.wake('claude-task-1')
  await eventually(() => assert.deepEqual(chats.sent.at(-1), { threadId: 'claude-task-1', text: '[From chat “Untitled chat”] And snow chains.' }))
})

test('a message waiting for a busy task chat survives a restart', async (t) => {
  const { store, tool, chats, files, cleanups } = await setUp(t)
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the car' }, 'turn-1')
  const [todo] = await store.list()
  chats.replying.add('claude-task-1')
  await tool.run(TRAVEL_CHAT, { action: 'message', todoId: todo.id, message: 'Prefer a 4WD.' })
  assert.equal((await stat(files.messages)).mode & 0o777, 0o600)

  const sent = []
  const restarted = new ChatMailbox({
    rpc: async (method, params) => {
      if (method === 'turn/start') sent.push({ threadId: params.threadId, text: params.input[0].text })
      return { turn: { id: 'turn-1' } }
    },
    isReplying: () => false,
    retryIntervalMs: 10,
  })
  restarted.addSource(taskMessageMail(new TaskMessageStore({ stateFilePath: files.messages })))
  await restarted.start()
  cleanups.push(() => restarted.stop())
  await eventually(() => assert.deepEqual(sent, [{ threadId: 'claude-task-1', text: '[From channel “Travel”] Prefer a 4WD.' }]))
  // The send is recorded after it goes out: wait for that write rather than racing it.
  await eventually(async () => assert.deepEqual(await new TaskMessageStore({ stateFilePath: files.messages }).waiting(), []))
})

test('a chat that messages a task nobody follows follows it from then on; message says what it cannot send', async (t) => {
  const { store, tool } = await setUp(t)
  const own = (await store.create({ text: 'Plan the route', note: null, cwd: null, dueAtIso: null })).todo
  await store.update(own.id, { threadId: 'claude-route' })
  assert.match(await tool.run(MAIN_CHAT, { action: 'message', todoId: own.id, message: 'Avoid tolls.' }), /Its answer comes back here as a \[Task\] note\.$/u)
  const claimed = (await store.list()).find((todo) => todo.id === own.id)
  assert.deepEqual([claimed.suggestedByThreadId, claimed.follow], [MAIN_CHAT, true])

  const waiting = (await store.create({ text: 'Not started', note: null, cwd: null, dueAtIso: null })).todo
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'message', todoId: waiting.id, message: 'Go.' }), {
    message: '"Not started" has not started, so it has no chat to message. Start it with start, or add what you meant to say to the task with update.',
  })
  await assert.rejects(tool.run('claude-route', { action: 'message', todoId: own.id, message: 'Me?' }), { message: "This is the task's own chat: carry on here instead." })
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'message', todoId: own.id, message: '  ' }), { message: "message is required: what to tell the task's chat." })
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'message', todoId: own.id, message: 'x'.repeat(16_001) }), { message: 'message is longer than 16000 characters.' })
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'message', message: 'Which?' }), { message: 'todoId is required to message a task.' })
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'message', todoId: 'missing', message: 'Hi' }), { message: 'No to-do has the id missing.' })
})

test('message to a done task opens it again first and says so, so its answer is followed and it can be done again', async (t) => {
  const { store, tool, chats, published, messages } = await setUp(t)
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the car' }, 'turn-1')
  const [todo] = await store.list()
  await store.update(todo.id, { completed: true }, 'claude-task-1')

  const reply = await tool.run(TRAVEL_CHAT, { action: 'message', todoId: todo.id, message: 'Also add a ski rack.' })
  assert.equal(reply, '"Book the car" was done, so it is open again. Sent to the chat of "Book the car" (claude-task-1); it goes out once that chat is not replying. Its answer comes back here as a [Task] note.')
  const reopened = (await store.list())[0]
  assert.deepEqual([reopened.completedAtIso, reopened.completedBy, reopened.follow, reopened.threadId], [null, undefined, true, 'claude-task-1'], 'open, still followed, the same chat')
  assert.deepEqual(published.at(-1), await store.list(), 'open pages hear it is open again')
  await eventually(() => assert.deepEqual(chats.sent, [{ threadId: 'claude-task-1', text: '[From channel “Travel”] Also add a ski rack.' }]))

  assert.match(await tool.run(TRAVEL_CHAT, { action: 'message', todoId: todo.id, message: 'And snow chains.' }), /^Sent to the chat of "Book the car"/u, 'an open task is not reopened again')
  await eventually(() => assert.equal(chats.sent.length, 2))
  // Each send is recorded after it goes out: wait for those writes before the folder goes.
  await eventually(async () => assert.deepEqual(await messages.waiting(), []))
})

test('start with the text of an open task in its channel starts that one, or says it runs already, instead of adding another', async (t) => {
  const { store, tool, started, published } = await setUp(t)
  const idea = (await store.create({ text: 'Compare ski passes', note: 'Suggested yesterday.', cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-old', channelId: TRAVEL })).todo

  const reply = await tool.run(TRAVEL_CHAT, { action: 'start', text: 'compare ski  passes' }, 'turn-1')
  assert.match(reply, new RegExp(`^"Compare ski passes" was open already \\(to-do id ${idea.id}\\), so no new task was added: that one started\\. Started "Compare ski passes" in a new Claude chat, claude-task-1`, 'u'))
  const todos = await store.list()
  assert.deepEqual(todos.map((todo) => [todo.id, todo.threadId, todo.suggestedByThreadId]), [[idea.id, 'claude-task-1', TRAVEL_CHAT]], 'the open one started; nothing added')
  assert.match(started[0].message, /^Compare ski passes\n\nSuggested yesterday\./u, 'with its own brief')
  assert.deepEqual(published.at(-1), todos)

  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Compare ski passes' }, 'turn-2'), {
    message: `"Compare ski passes" is a task already (to-do id ${idea.id}), with a chat of its own, claude-task-1. Send it what to do with message instead of starting it again.`,
  })
  assert.equal(started.length, 1)
  assert.equal((await store.list()).length, 1)
  for (let attempt = 1; attempt < MAX_STARTS_PER_TURN; attempt += 1) {
    await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'Compare ski passes' }, 'turn-2'))
  }
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Book the lodge' }, 'turn-2')
  assert.equal(started.length, 2, 'refused duplicates give their places in the reply back')
})

test('a chat queues work the user asked for to start itself later; the queue goes once it starts, and only an unstarted task can be queued', async (t) => {
  const { store, tool, started } = await setUp(t)
  const reply = await tool.run(TRAVEL_CHAT, { action: 'add', text: 'Book the lodge', queue: true, queueReason: '  after the   car is booked ' })
  const [todo] = await store.list()
  assert.match(reply, new RegExp(`^Queued "Book the lodge" for you to start yourself \\(to-do id ${todo.id}\\)\\. Start it with start, or start and here: true to work on it here, once it can go\\.`, 'u'))
  assert.deepEqual([todo.queued, todo.suggestedByThreadId, todo.channelId], [{ byThreadId: TRAVEL_CHAT, reason: 'after the car is booked' }, TRAVEL_CHAT, TRAVEL])
  assert.deepEqual(JSON.parse(await tool.run(TRAVEL_CHAT, { action: 'list' })).todos.map(({ state, queuedBy, waitsFor }) => [state, queuedBy, waitsFor]), [['queued', TRAVEL_CHAT, 'after the car is booked']])

  await tool.run(TRAVEL_CHAT, { action: 'update', todoId: todo.id, queue: false })
  assert.equal('queued' in (await store.list())[0], false)
  await tool.run(TRAVEL_CHAT, { action: 'update', todoId: todo.id, queue: true })
  assert.deepEqual((await store.list())[0].queued, { byThreadId: TRAVEL_CHAT, reason: null })
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'update', todoId: todo.id, queue: 'later' }), { message: 'queue must be true or false.' })
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'add', text: 'x', queue: true, queueReason: 'r'.repeat(121) }), { message: 'queueReason is longer than 120 characters.' })

  await tool.run(TRAVEL_CHAT, { action: 'start', todoId: todo.id }, 'turn-1')
  const running = (await store.list())[0]
  assert.deepEqual(['queued' in running, running.threadId, started.length], [false, 'claude-task-1', 1], 'starting it takes it off the queue')
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'update', todoId: todo.id, queue: true }), { message: '"Book the lodge" has started already, so it can\'t be queued.' })
})

test("a chat works on a task here: no new chat and no notes, and the task takes that chat's state until it marks it done", async (t) => {
  const { store, tool, started, chats, mailbox, files, cleanups } = await setUp(t)
  const notes = new TaskNoteStore({ stateFilePath: files.notes })
  const replying = new Set()
  const follower = new TaskFollower({ todos: store, notes, mailbox, isWorking: (threadId) => replying.has(threadId), chatsWaitingOnUser: async () => new Set(), publishTodos() {}, settleMs: 0 })
  await follower.start()
  cleanups.push(async () => {
    follower.stop()
    await notes.ready()
  })
  const idea = (await store.create({ text: 'Compare ski passes', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'chat-old', queued: { byThreadId: TRAVEL_CHAT, reason: null } })).todo

  const reply = await tool.run(TRAVEL_CHAT, { action: 'start', todoId: idea.id, here: true }, 'turn-1')
  assert.match(reply, /^You work on "Compare ski passes" here now \(to-do id [^)]+\)\. Keep its headline current, add decisions and updates with update as you go, and finish it with complete\./u)
  const here = (await store.list())[0]
  assert.deepEqual([here.threadId, here.runHere, here.suggestedByThreadId, 'queued' in here, here.channelId, started.length], [TRAVEL_CHAT, true, TRAVEL_CHAT, false, TRAVEL, 0], 'no chat started; this chat runs it')
  assert.deepEqual(here.resources, [{ label: null, detail: null, link: { kind: 'chat', target: 'chat-old' } }], 'the chat that suggested it stays linked')
  assert.match(await tool.run(TRAVEL_CHAT, { action: 'start', todoId: idea.id, here: true }, 'turn-1'), /^You work on "Compare ski passes" here already\./u)
  // list tells its state as its row does: the state of the chat that works on it.
  const listing = createTodoTool({ store, publish() {}, readThreadCwd: async () => null, readProgress: (todos) => follower.progress(todos) })
  const stateOf = async () => JSON.parse(await listing.run(MAIN_CHAT, { action: 'list' })).todos.find((todo) => todo.text === 'Compare ski passes').state
  replying.add(TRAVEL_CHAT)
  assert.equal(await stateOf(), 'working', 'Working while that chat replies')
  replying.delete(TRAVEL_CHAT)
  assert.equal(await stateOf(), 'idle', 'Idle once it rests, never Working while nothing runs')

  // Each is something else the user asked for, so the chat says so (separate) as it works on one already.
  for (const text of ['One', 'Two', 'Three']) await tool.run(TRAVEL_CHAT, { action: 'start', text, here: true, separate: true }, 'turn-2')
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Four in a chat', separate: true }, 'turn-2')
  assert.equal(started.length, 1, 'work here takes nothing from the reply’s allowance')
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', todoId: (await store.list()).find((todo) => todo.text === 'Four in a chat').id, here: true }, 'turn-2'), /already has a chat, claude-task-1/u)

  // The chat's own replies, and the user marking the task done, send nobody a note.
  follower.handleNotification({ method: 'turn/completed', params: { threadId: TRAVEL_CHAT, turn: { id: 'c-1', status: 'completed', items: [{ type: 'agentMessage', text: 'Compared the passes.' }] } } })
  await store.update(idea.id, { completed: true })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(await notes.ready(), [])
  assert.deepEqual(chats.sent, [])
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', todoId: idea.id, here: true }, 'turn-3'), { message: '"Compare ski passes" is done. Reopen it with reopen before starting it again.' })
  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'start', text: 'x', here: 'yes' }, 'turn-3'), { message: 'here must be true or false.' })
})

test('a chat finishing what it worked on here leaves it Ready for review, and is not told the user writing will reopen it', async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run(TRAVEL_CHAT, { action: 'start', text: 'Compare ski passes', here: true }, 'turn-1')
  const [todo] = await store.list()
  assert.equal(await tool.run(TRAVEL_CHAT, { action: 'complete', todoId: todo.id, headline: 'The Madarao 3-day pass is S$40 cheaper' }),
    'Finished "Compare ski passes" for the user to look over. Now reply with the result itself in plain words.')
  assert.deepEqual([(await store.list())[0].completedAtIso, Boolean((await store.list())[0].readyAtIso)], [null, true])
  assert.equal(await tool.run(TRAVEL_CHAT, { action: 'complete', todoId: todo.id, review: false }), 'Finished "Compare ski passes". Now reply with the result itself in plain words.')
  assert.deepEqual((await store.list())[0].completedBy, { kind: 'chat', threadId: TRAVEL_CHAT })
})

test('a queue reason sent as plain `reason` is kept, as models often name it', async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run(TRAVEL_CHAT, { action: 'add', text: 'Book the ski school', queue: true, reason: '  after the lodge   is booked ' })
  const [todo] = await store.list()
  assert.deepEqual(todo.queued, { byThreadId: TRAVEL_CHAT, reason: 'after the lodge is booked' })
  // Without queue, a stray reason queues nothing.
  await tool.run(TRAVEL_CHAT, { action: 'add', text: 'Pack the skis', reason: 'whenever' })
  assert.equal((await store.list()).find((item) => item.text === 'Pack the skis').queued ?? null, null)
})

test("Everything hands a task to a sub-channel with channel: it goes there, in that channel's folder, and that channel's chat follows it, not Everything", async (t) => {
  const { store, tool, started, folders, chats, mailbox, files, cleanups } = await setUp(t)

  const added = await tool.run(MAIN_CHAT, { action: 'add', text: 'Pick a ski school for Vivien', channel: 'travel' })
  const idea = (await store.list()).find((todo) => todo.text === 'Pick a ski school for Vivien')
  assert.match(added, /^Added "Pick a ski school for Vivien" as an idea for the user to start\. To-do id: .+\. It's in "Travel", whose chat follows it, not this one\./u)
  assert.deepEqual(
    { channelId: idea.channelId, suggestedByThreadId: idea.suggestedByThreadId, follow: idea.follow, cwd: idea.cwd, links: idea.resources.map((resource) => resource.link.target) },
    { channelId: TRAVEL, suggestedByThreadId: TRAVEL_CHAT, follow: true, cwd: folders.travel, links: [MAIN_CHAT] },
    "Everything's chat stays linked from the task's page",
  )

  const reply = await tool.run(MAIN_CHAT, { action: 'start', text: 'Book the Nagano rental car', channel: '#Travel' }, 'turn-1')
  const car = (await store.list()).find((todo) => todo.text === 'Book the Nagano rental car')
  assert.match(reply, /It's in "Travel", whose chat follows it, not this one: its \[Task\] notes go there\./u)
  assert.doesNotMatch(reply, /You follow it/u)
  assert.deepEqual(
    { channelId: car.channelId, suggestedByThreadId: car.suggestedByThreadId, follow: car.follow, cwd: started[0].cwd },
    { channelId: TRAVEL, suggestedByThreadId: TRAVEL_CHAT, follow: true, cwd: folders.travel },
  )
  assert.match(started[0].message, /Resources:\n- \[Travel\]\(#\/thread\/claude-2.+\n- \[Main\]\(#\/thread\/claude-1/u, 'its brief links the channel that follows it and Everything that handed it over')

  // Its chat finishes a reply: the note goes to Travel's chat alone, never to Everything's.
  const follower = new TaskFollower({ todos: store, notes: new TaskNoteStore({ stateFilePath: files.notes }), mailbox, isWorking: () => false, chatsWaitingOnUser: async () => new Set(), publishTodos() {}, settleMs: 0 })
  await follower.start()
  cleanups.push(() => follower.stop())
  follower.handleNotification({ method: 'turn/completed', params: { threadId: car.threadId, turn: { id: 'turn-a', status: 'completed', items: [{ type: 'agentMessage', text: 'The JR Fit is cheapest.' }] } } })
  await eventually(() => assert.deepEqual(chats.sent.map((sent) => sent.threadId), [TRAVEL_CHAT]))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(chats.sent.map((sent) => sent.threadId), [TRAVEL_CHAT], 'no copy for Everything')

  // Everything starting a task that lives in a sub-channel hands it down too; working on it here keeps it.
  await tool.run(MAIN_CHAT, { action: 'start', todoId: idea.id }, 'turn-2')
  assert.equal((await store.list()).find((todo) => todo.id === idea.id).suggestedByThreadId, TRAVEL_CHAT)
  const itinerary = (await store.create({ text: 'Draft the ski itinerary', note: null, cwd: folders.travel, dueAtIso: null, suggestedByThreadId: TRAVEL_CHAT, channelId: TRAVEL })).todo
  assert.match(await tool.run(MAIN_CHAT, { action: 'start', todoId: itinerary.id, here: true }), /^You work on "Draft the ski itinerary" here now/u)
})

test('only Everything hands tasks to other channels; channel names a channel by name or id, and list shows one channel', async (t) => {
  const { store, tool, channels, control } = await setUp(t)

  await assert.rejects(tool.run(TRAVEL_CHAT, { action: 'add', text: 'Water the plants', channel: 'Main' }), {
    message: 'Nothing was saved: only Everything, the user\'s main channel, puts tasks in other channels. Tasks this chat adds go in "Travel", so leave channel out.',
  })
  await assert.rejects(tool.run(CODEX_CHAT, { action: 'start', text: 'Book flights', channel: TRAVEL }), /only Everything, the user's main channel, puts tasks in other channels\. Tasks this chat adds go in "Main"/u)
  assert.match(await tool.run(TRAVEL_CHAT, { action: 'add', text: 'Pack the ski gloves', channel: 'travel' }), /^Added/u, 'a chat may name its own channel')
  assert.match(await tool.run(CODEX_CHAT, { action: 'add', text: 'Fix the flaky test', channel: 'everything' }), /^Added/u, 'and an ordinary chat Everything')
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'add', text: 'Plant tulips', channel: 'Garden' }), { message: 'No channel is called "Garden". The channels are "Main" and "Travel".' })
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'add', text: 'Plant tulips', channel: 7 }), /channel must be a channel's name or id/u)
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'start', text: 'Plan the itinerary', here: true, channel: 'Travel' }), /here works on the task in this chat, so it can't go in "Travel"\. To hand it to that channel, start it without here\./u)
  const gloves = (await store.list()).find((todo) => todo.text === 'Pack the ski gloves')
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'start', todoId: gloves.id, channel: 'Main' }), /"Pack the ski gloves" is in "Travel" already, so channel can only name that one/u)

  // A channel with no chat yet gets one, which follows the task; one that can't open saves nothing.
  channels.push({ id: 'ch_garden00000', name: 'Garden', icon: 'leaf', color: 'green', purpose: '', cwd: channels[0].cwd, threadId: null, createdAtIso: NOW, updatedAtIso: NOW })
  await tool.run(MAIN_CHAT, { action: 'add', text: 'Plant tulips', channel: 'garden' })
  assert.equal((await store.list()).find((todo) => todo.text === 'Plant tulips').suggestedByThreadId, 'claude-made-ch_garden00000')
  control.channelChatDown = "Claude isn't signed in on this computer."
  channels[2].threadId = null
  await assert.rejects(tool.run(MAIN_CHAT, { action: 'add', text: 'Prune the roses', channel: 'Garden' }), /Nothing was saved: the chat of "Garden" couldn't open: Claude isn't signed in/u)
  assert.equal((await store.list()).some((todo) => todo.text === 'Prune the roses'), false)

  const listed = JSON.parse(await tool.run(MAIN_CHAT, { action: 'list', channel: 'travel' }))
  assert.deepEqual(listed.todos.map((todo) => [todo.text, todo.channel]), [['Pack the ski gloves', 'Travel']])
  assert.equal(await tool.run(MAIN_CHAT, { action: 'list', channel: 'Main' }).then((text) => JSON.parse(text).todos.map((todo) => todo.text).sort().join(', ')), 'Fix the flaky test')
})
