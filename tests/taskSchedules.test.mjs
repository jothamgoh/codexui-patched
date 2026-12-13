import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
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
    external: ['@anthropic-ai/claude-agent-sdk'],
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  Scheduler,
  ScheduleStore,
  createProcessLease,
  ChatMailbox,
  TodoStore,
  createTodoTool,
  createClaudeTodoTool,
  TODO_DYNAMIC_TOOL_SPEC,
  TODO_TOOL_INSTRUCTIONS,
  REPEAT_OFFER,
  createTaskSchedules,
  TaskFollower,
  TaskNoteStore,
  parseChatMail,
  TASK_BRIEF_LIFECYCLE,
  REPEAT_RUN_FINISH,
  TODOS_UPDATED_METHOD,
  buildTasks,
  EVERYTHING_SCOPE,
  repeatTimings,
} = await loadModules(
  '../src/server/scheduler.ts',
  '../src/server/schedules.ts',
  '../src/server/processLease.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/claudeTodoTool.ts',
  '../src/server/taskSchedules.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskNoteStore.ts',
  '../src/utils/chatMail.ts',
  '../src/utils/inboxTasks.ts',
  '../src/api/chatTasks.ts',
  '../src/utils/tasksView.ts',
  '../src/utils/schedulesView.ts',
)

const SINGAPORE = 'Asia/Singapore'
const EVERYTHING_CHAT = 'claude-everything'
const TRAVEL = 'ch_000000a1b2c3'
const TRAVEL_CHAT = 'claude-travel'
const DAILY_0900 = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' }
const AGAIN = "It's time to do this task again, as its brief describes."

/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'. */
const sgt = (wall) => Date.parse(`${wall}+08:00`)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const owned = (todo) => ({ kind: 'task', todoId: todo.id })
const completed = (threadId, turnId, reply = '') => ({
  method: 'turn/completed',
  params: { threadId, turn: { id: turnId, status: 'completed', items: reply ? [{ type: 'agentMessage', text: reply }] : [] } },
})

async function eventually(check) {
  let lastError
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      return await check()
    } catch (error) {
      lastError = error
    }
    await delay(5)
  }
  throw lastError
}

/**
 * CodexUI's pieces as the bridge wires them, on scratch files and a fake clock: the scheduler with
 * the task owner, a real chat mailbox and task follower over fake chats, the real todo_update tool
 * whose task chats are fakes, and two channels with chats. The clock only moves when a test moves it.
 */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-task-schedules-')))
  // node:test runs after-hooks in the order they were added, so one hook stops everything the test
  // started, newest first, before the folder its state files live in is removed.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true })
  })
  const clock = { now: sgt('2026-12-14T08:00:00'), zone: SINGAPORE }
  const files = {
    schedules: join(directory, 'codexui-schedules.json'),
    lock: join(directory, 'codexui-scheduler.lock'),
    todos: join(directory, 'codexui-todos.json'),
    notes: join(directory, 'codexui-task-notes.json'),
  }
  const todos = new TodoStore({ stateFilePath: files.todos, now: () => new Date(clock.now) })

  // Chats: what each was sent, which reply now, and which refuse every message.
  const chats = { sent: [], replying: new Set(), refusing: new Set(), turns: 0 }
  const rpc = async (method, params) => {
    if (method !== 'turn/start') return {}
    if (chats.refusing.has(params.threadId)) throw new Error('This chat is gone.')
    chats.turns += 1
    chats.sent.push({ threadId: params.threadId, text: params.input[0].text, params })
    return { turn: { id: `turn-${String(chats.turns)}` } }
  }
  const sentTo = (threadId) => chats.sent.filter((entry) => entry.threadId === threadId)

  const channels = [
    { id: 'everything', name: 'Everything', icon: 'layers', color: 'orange', purpose: '', cwd: directory, threadId: EVERYTHING_CHAT, createdAtIso: '2026-12-01T00:00:00.000Z', updatedAtIso: '2026-12-01T00:00:00.000Z' },
    { id: TRAVEL, name: 'Travel', icon: 'plane', color: 'blue', purpose: '', cwd: directory, threadId: TRAVEL_CHAT, createdAtIso: '2026-12-01T00:00:00.000Z', updatedAtIso: '2026-12-01T00:00:00.000Z' },
  ]
  const published = []
  // New task chats: each start answers the next claude-run-N and its first reply, unless told it can't start.
  const chatStarts = []
  const control = { startFailure: '' }
  const tool = createTodoTool({
    store: todos,
    publish: (list) => published.push({ method: TODOS_UPDATED_METHOD, params: { todos: list } }),
    readThreadCwd: async () => directory,
    readChannels: async () => channels,
    taskChats: {
      ready: async () => {},
      checkFolder: async (cwd) => cwd,
      start: async (input) => {
        if (control.startFailure) throw new Error(control.startFailure)
        chatStarts.push(input)
        return { threadId: `claude-run-${String(chatStarts.length)}`, turnId: `turn-run-${String(chatStarts.length)}` }
      },
      send: async () => {},
      chatTitle: async () => '',
    },
  })

  // A wake while the mailbox sends to the same chat waits for its retry, as in the server, only sooner.
  const mailbox = new ChatMailbox({ rpc, isReplying: (threadId) => chats.replying.has(threadId), settleDelayMs: 0, retryIntervalMs: 20 })
  const notes = new TaskNoteStore({ stateFilePath: files.notes })
  const follower = new TaskFollower({
    todos,
    notes,
    mailbox,
    isWorking: (threadId) => chats.replying.has(threadId),
    chatsWaitingOnUser: async () => new Set(),
    publishTodos: () => {},
    settleMs: 0,
  })
  const scheduler = new Scheduler({
    store: new ScheduleStore({ stateFilePath: files.schedules }),
    lease: createProcessLease(files.lock, { pid: 101, isAlive: () => true }),
    mailbox,
    todos,
    startTask: (input) => tool.startTask(input),
    publish: (method, params) => published.push({ method, params }),
    timeZone: () => clock.zone,
    now: () => clock.now,
    // Only the test moves the clock and checks it.
    timers: { setTimeout: () => ({ unref() {} }), clearTimeout() {} },
    log: () => {},
  })
  const taskSchedules = createTaskSchedules({
    scheduler,
    todos,
    publishTodos: (list) => published.push({ method: TODOS_UPDATED_METHOD, params: { todos: list } }),
    timeZone: () => clock.zone,
    now: () => clock.now,
  })
  scheduler.addOwner(taskSchedules.owner)
  tool.useRepeats(taskSchedules.repeats)
  cleanups.push(async () => {
    // Notes still waiting go out on the mailbox's next retry, and are marked sent after: let those
    // writes land before anything stops.
    await eventually(async () => assert.deepEqual(await notes.ready(), []))
    follower.stop()
    mailbox.stop()
    scheduler.dispose()
    await Promise.race([scheduler.settled(), delay(500)])
  })
  await follower.start()
  await mailbox.start()
  await scheduler.start()

  /** A turn event as the bridge hands it on: the scheduler first, then the mailbox, then the follower. */
  const emit = (notification) => {
    scheduler.handleNotification(notification)
    mailbox.handleNotification(notification)
    follower.handleNotification(notification)
    return notification.params
  }
  /** One check of the clock at a wall-clock time in Singapore, and the runs it started. */
  const tickAt = async (wall) => {
    clock.now = sgt(wall)
    await scheduler.tick()
    await scheduler.settled()
  }
  /** A to-do, with the fields given, such as a chat that suggested it. */
  const task = async (text, fields = {}) => {
    const { todo } = await todos.create({ text, note: null, cwd: directory, dueAtIso: null, ...fields })
    return todo
  }
  const todo = async (id) => (await todos.list()).find((entry) => entry.id === id)
  const runs = async () => JSON.parse(await readFile(files.schedules, 'utf8')).runs
  return { directory, clock, todos, tool, chats, sentTo, chatStarts, control, published, notes, scheduler, taskSchedules, emit, tickAt, task, todo, runs }
}

/** The one [Repeat] part of a message, read as the chat page reads it. */
function repeatOf(text) {
  const parts = parseChatMail(text)
  assert.deepEqual(parts.map((part) => part.kind), ['repeat'], text)
  return parts[0].repeat
}

// ── Runs ────────────────────────────────────────────────────────────────────

test("a same-chat run waits for a busy chat, then goes to the task's chat as a [Repeat] part on the chat's own model and effort", async (t) => {
  const env = await setUp(t)
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  await env.todos.update(plants.id, { threadId: 'claude-plants' })
  await env.scheduler.create({ owner: owned(plants), rule: DAILY_0900 })
  env.chats.replying.add('claude-plants')

  await env.tickAt('2026-12-14T09:00:00.050')
  await env.tickAt('2026-12-14T09:30:00')
  const [waiting] = await env.runs()
  assert.deepEqual([waiting.status, waiting.threadId, waiting.delivery?.state], ['waiting', 'claude-plants', 'waiting'])
  assert.deepEqual(env.chats.sent, [], 'nothing goes to a chat mid-reply')
  assert.equal((await env.runs()).length, 1, 'it waits as one run')

  env.chats.replying.delete('claude-plants')
  env.emit(completed('claude-plants', 'turn-jo'))
  await eventually(async () => assert.equal((await env.runs())[0].status, 'started'))
  const [sent] = env.sentTo('claude-plants')
  assert.deepEqual(Object.keys(sent.params).sort(), ['input', 'threadId'], 'no model and no effort: the chat keeps its own')
  assert.deepEqual(repeatOf(sent.text), {
    todoId: plants.id,
    title: 'Water the plants',
    when: 'daily at 9:00 AM',
    run: 1,
    text: `${AGAIN}\n\n${REPEAT_RUN_FINISH}`,
  })
  assert.equal(env.chatStarts.length, 0, 'no new chat')
})

test("a fresh run starts a new chat each time: the task's chat is the newest, and the run log keeps the earlier ones", async (t) => {
  const env = await setUp(t)
  const jobs = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  const prompt = 'List the roles posted since the last run.'
  await env.scheduler.create({ owner: owned(jobs), rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }, chat: 'fresh', effort: 'low', prompt })

  await env.tickAt('2026-12-14T08:45:00.050')
  let [first] = await env.runs()
  assert.deepEqual([first.status, first.threadId, first.turnId], ['started', 'claude-run-1', 'turn-run-1'])
  assert.equal(env.chatStarts[0].effort, 'low', "a new chat starts at the schedule's effort")
  const opening = repeatOf(env.chatStarts[0].message)
  assert.deepEqual({ ...opening, text: '' }, { todoId: jobs.id, title: 'Check the job boards', when: 'daily at 8:45 AM', run: 1, text: '' })
  assert.ok(opening.text.startsWith(`${prompt}\n\n${REPEAT_RUN_FINISH}\n\nCheck the job boards\n\n`), 'the prompt, how the run finishes, then the brief')
  assert.ok(opening.text.endsWith(TASK_BRIEF_LIFECYCLE), 'the brief ends saying how the chat finishes the task')
  const ended = env.emit(completed('claude-run-1', 'turn-run-1', 'Two new roles.'))
  assert.deepEqual(ended.codexuiRun, { notify: 'always', title: 'Repeat · Check the job boards' })
  await env.scheduler.settled()
  // The run's chat finishes the task, as a task's chat does: its result waits for the user.
  await env.tool.run('claude-run-1', { action: 'complete', headline: 'Two new roles' }, 'turn-run-1')
  assert.equal((await env.todo(jobs.id)).readyAtIso !== undefined, true)

  await env.tickAt('2026-12-15T08:45:00.050')
  const runs = await env.runs()
  assert.deepEqual(runs.map((run) => [run.status, run.threadId]), [['finished', 'claude-run-1'], ['started', 'claude-run-2']], 'the earlier chat stays in the log')
  const task = await env.todo(jobs.id)
  assert.deepEqual([task.threadId, task.completedAtIso], ['claude-run-2', null], 'the newest chat is the task\'s, and the task is open again')
  assert.deepEqual([task.readyAtIso, task.headline], [undefined, undefined], "the last run's result gives way to this run's")
  assert.equal(repeatOf(env.chatStarts[1].message).run, 2)
  assert.deepEqual(env.chatStarts.map((start) => start.effort), ['low', 'low'])
})

test("a done task reopens for each run in its own chat, and the run's chat closes a chore; its follower hears both as [Task] notes", async (t) => {
  const env = await setUp(t)
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  // Done by the chat that follows it, which hears no note about what it did itself.
  await env.todos.update(plants.id, { threadId: 'claude-plants', completed: true }, EVERYTHING_CHAT)
  await env.scheduler.create({ owner: owned(plants), rule: DAILY_0900 })

  for (const [day, run] of [['2026-12-14', 1], ['2026-12-15', 2]]) {
    const published = env.published.length
    await env.tickAt(`${day}T09:00:00.050`)
    await eventually(async () => assert.equal((await env.runs()).at(-1).status, 'started'))
    await env.scheduler.settled()
    assert.equal((await env.todo(plants.id)).completedAtIso, null, 'the run opened the task again once its chat took the message')
    assert.ok(env.published.slice(published).some((entry) => entry.method === TODOS_UPDATED_METHOD && entry.params.todos.some((todo) => todo.id === plants.id && !todo.completedAtIso)), 'open pages hear it')
    assert.equal(repeatOf(env.sentTo('claude-plants').at(-1).text).run, run)

    // The run's reply: its chat does the chore, closes the task (nothing for the user to look at), and ends.
    const { turnId } = (await env.runs()).at(-1)
    env.chats.replying.add('claude-plants')
    assert.match(await env.tool.run('claude-plants', { action: 'complete', review: false }, turnId), /^Finished "Water the plants"\. Now reply/u)
    env.chats.replying.delete('claude-plants')
    env.emit(completed('claude-plants', turnId, `Watered all six (day ${String(run)}).`))
    await env.scheduler.settled()
    assert.equal((await env.runs()).at(-1).status, 'finished')
    const done = await env.todo(plants.id)
    assert.deepEqual([Boolean(done.completedAtIso), done.completedBy], [true, { kind: 'chat', threadId: 'claude-plants' }])
    await eventually(() => assert.equal(env.sentTo(EVERYTHING_CHAT).length, run))
    const notes = parseChatMail(env.sentTo(EVERYTHING_CHAT).at(-1).text)
    assert.deepEqual(notes.map((part) => [part.note.event, part.note.excerpt]), [['finished', `Watered all six (day ${String(run)}).`], ['done', '']])
  }
})

test("a run's result waits as Ready for review with its line, until the next run's takes its place", async (t) => {
  const env = await setUp(t)
  const radar = await env.task('Job radar daily summary', { suggestedByThreadId: EVERYTHING_CHAT })
  await env.todos.update(radar.id, { threadId: 'claude-radar' })
  await env.scheduler.create({ owner: owned(radar), rule: DAILY_0900 })

  await env.tickAt('2026-12-14T09:00:00.050')
  await eventually(async () => assert.equal((await env.runs()).at(-1).status, 'started'))
  const { turnId } = (await env.runs()).at(-1)
  env.chats.replying.add('claude-radar')
  assert.match(await env.tool.run('claude-radar', { action: 'complete', headline: 'Your job list for Mon 14 Dec: 6 new roles' }, turnId), /^Finished "Job radar daily summary" for the user to look over\./u)
  env.chats.replying.delete('claude-radar')
  env.emit(completed('claude-radar', turnId, 'Six new roles came in.'))
  await env.scheduler.settled()
  const ready = await env.todo(radar.id)
  assert.deepEqual([ready.completedAtIso, ready.headline.text, Boolean(ready.readyAtIso)], [null, 'Your job list for Mon 14 Dec: 6 new roles', true], 'the result waits for the user, open')

  // The user hasn't cleared it when the next run reaches the chat: the old result gives way.
  await env.tickAt('2026-12-15T09:00:00.050')
  await eventually(async () => assert.equal((await env.runs()).at(-1).status, 'started'))
  await env.scheduler.settled()
  const next = await env.todo(radar.id)
  assert.deepEqual([next.completedAtIso, next.headline, next.readyAtIso], [null, undefined, undefined])
})

test("a run keeps the follower's notes as the user left them; a task nobody follows runs with no follower, no channel chat and no notes", async (t) => {
  const env = await setUp(t)
  const quiet = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  await env.todos.update(quiet.id, { follow: false })
  const followed = await env.task('Check the exchange rate', { suggestedByThreadId: EVERYTHING_CHAT })
  // The user's own to-dos: nobody follows them, in a channel or in Everything.
  const own = await env.task('Water the plants', { channelId: TRAVEL })
  const radar = await env.task('Job radar daily summary', { follow: false })
  await env.scheduler.create({ owner: owned(quiet), rule: DAILY_0900, chat: 'fresh' })
  await env.scheduler.create({ owner: owned(followed), rule: DAILY_0900, chat: 'fresh' })
  // In its own chat: the first run starts the task.
  await env.scheduler.create({ owner: owned(own), rule: DAILY_0900 })
  await env.scheduler.create({ owner: owned(radar), rule: DAILY_0900, chat: 'fresh', effort: 'low', prompt: 'Summarise the new roles.' })

  await env.tickAt('2026-12-14T09:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => run.status), ['started', 'started', 'started', 'started'])
  const after = await Promise.all([quiet, followed, own, radar].map((task) => env.todo(task.id)))
  assert.deepEqual(after.map((task) => [task.suggestedByThreadId, task.follow]), [[EVERYTHING_CHAT, false], [EVERYTHING_CHAT, true], [null, false], [null, false]])
  assert.deepEqual(env.chatStarts.map((start) => start.name), ['Check the job boards', 'Check the exchange rate', 'Water the plants', 'Job radar daily summary'], 'each run starts its own chat, and no other chat starts')
  const radarStart = env.chatStarts[3]
  assert.equal(repeatOf(radarStart.message).text.startsWith(`Summarise the new roles.\n\n${REPEAT_RUN_FINISH}`), true, "a task nobody suggested hears in its [Repeat] part how its chat finishes it")

  for (const task of after) env.emit(completed(task.threadId, `turn-run-${task.threadId.slice('claude-run-'.length)}`, `Done: ${task.text}.`))
  await eventually(() => assert.equal(env.sentTo(EVERYTHING_CHAT).length, 1))
  await delay(30)
  const heard = (threadId) => env.sentTo(threadId).flatMap((entry) => parseChatMail(entry.text).map((part) => part.note.title))
  assert.deepEqual(heard(EVERYTHING_CHAT), ['Check the exchange rate'], 'no note for the task whose notes the user turned off, nor for the user\'s own')
  assert.deepEqual(env.sentTo(TRAVEL_CHAT), [], "a task in a channel nobody follows sends its channel's chat nothing")
})

test("a run that can't start leaves its task as it was, and the task's row comes up in Needs input as Failed, saying why", async (t) => {
  const env = await setUp(t)
  // Done by its last run's chat, which is still its chat.
  const radar = await env.task('Job radar daily summary', { follow: false })
  await env.todos.update(radar.id, { threadId: 'claude-run-old' })
  const done = (await env.todos.update(radar.id, { completed: true }, 'claude-run-old')).todo
  await env.scheduler.create({ owner: owned(radar), rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }, chat: 'fresh', effort: 'low' })
  env.control.startFailure = "Claude isn't signed in on this computer. Sign in under Accounts, then try again."

  await env.tickAt('2026-12-14T08:45:00.050')
  const [run] = await env.runs()
  assert.deepEqual([run.status, run.reason], ['failed', `its chat could not start: ${env.control.startFailure}`])
  assert.deepEqual(await env.todo(radar.id), done, 'not reopened: still done, still with its last chat')
  assert.equal(env.published.some((entry) => entry.method === TODOS_UPDATED_METHOD), false, 'open pages hear of no change to it')

  const snapshot = await env.scheduler.read()
  const view = buildTasks({ todos: await env.todos.list(), cards: [], chatStatus: () => ({ state: 'finished', update: '', unread: false, at: '' }), chatTitle: () => '', repeats: repeatTimings(snapshot), timeZone: SINGAPORE, scope: EVERYTHING_SCOPE, now: env.clock.now })
  assert.equal(view.groups.some((group) => group.id === 'repeating'), false, 'a failed run needs the user, so it leaves the folded Repeating group')
  const [row] = view.groups.find((group) => group.id === 'needs_input').rows
  assert.deepEqual([row.title, row.state, row.stateLabel, row.update, row.todo.repeat.failed], [
    'Job radar daily summary',
    'failed',
    'Last run failed',
    `Its chat could not start: ${env.control.startFailure}`,
    `its chat could not start: ${env.control.startFailure}`,
  ], 'quiet, saying in plain words that its last run failed and why, and not its schedule')
  assert.deepEqual(view.resolved, [], 'it waits in Repeating, not in Resolved')

  // Signed in again: the next run starts, and only then does the task open again.
  env.control.startFailure = ''
  await env.tickAt('2026-12-15T08:45:00.050')
  const latest = await env.todo(radar.id)
  assert.deepEqual([(await env.runs()).at(-1).status, latest.threadId, latest.completedAtIso], ['started', 'claude-run-1', null])
  const next = buildTasks({ todos: [latest], cards: [], chatStatus: () => ({ state: 'working', update: 'Working', unread: false, at: '' }), chatTitle: () => '', repeats: repeatTimings(await env.scheduler.read()), timeZone: SINGAPORE, scope: EVERYTHING_SCOPE, now: env.clock.now })
  assert.equal(next.groups.find((group) => group.id === 'in_progress').rows[0].todo.repeat.failed, null, 'the failure goes once a run starts: the run is In progress')
})

test("a run in the task's own chat reopens the task only once the chat takes its message: a busy chat until too late, or one that refuses it, leaves it done", async (t) => {
  const env = await setUp(t)
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  await env.todos.update(plants.id, { threadId: 'claude-plants' })
  await env.todos.update(plants.id, { completed: true }, 'claude-plants')
  await env.scheduler.create({ owner: owned(plants), rule: DAILY_0900 })
  env.chats.replying.add('claude-plants')

  await env.tickAt('2026-12-14T09:00:00.050')
  assert.equal((await env.runs())[0].status, 'waiting')
  assert.notEqual((await env.todo(plants.id)).completedAtIso, null, 'waiting for its chat, the task stays done')
  // Still busy past the run's grace: skipped, and the task as it was.
  await env.tickAt('2026-12-14T13:00:00')
  assert.deepEqual((await env.runs()).map((run) => run.status), ['skipped'])
  assert.notEqual((await env.todo(plants.id)).completedAtIso, null)
  assert.deepEqual(env.sentTo('claude-plants'), [])

  // The next day the chat refuses the message every time it is tried: the run fails, and the task stays done.
  env.chats.replying.delete('claude-plants')
  env.chats.refusing.add('claude-plants')
  await env.tickAt('2026-12-15T09:00:00.050')
  await eventually(async () => assert.deepEqual((await env.runs()).map((run) => run.status), ['skipped', 'failed']))
  await env.scheduler.settled()
  assert.match((await env.runs())[1].reason, /^Its chat didn't take the message: This chat is gone\./u)
  assert.notEqual((await env.todo(plants.id)).completedAtIso, null)

  // Taken the day after: the task opens again as its reply starts.
  env.chats.refusing.delete('claude-plants')
  await env.tickAt('2026-12-16T09:00:00.050')
  await eventually(async () => assert.equal((await env.runs()).at(-1).status, 'started'))
  await env.scheduler.settled()
  assert.equal((await env.todo(plants.id)).completedAtIso, null)
})

// ── todo_update repeat ──────────────────────────────────────────────────────

test("todo_update repeat sets, changes and stops a task's repeat, with chat offers off; list shows it", async (t) => {
  const env = await setUp(t)
  const call = (args, threadId = EVERYTHING_CHAT) => env.tool.run(threadId, args, 'turn-x')
  await call({ action: 'add', text: 'Check the job boards' })
  const [jobs] = await env.todos.list()
  assert.equal((await env.scheduler.read()).settings.chatOffers, false, 'offers are off, as they ship: the user asked, so the chat sets it')

  assert.equal(await call({ action: 'repeat', todoId: jobs.id, repeat: { every: 'day', at: '08:45' } }), '"Check the job boards" repeats daily at 8:45 AM, in its own chat. Next run: Mon 14 Dec, 8:45 AM.')
  let [schedule] = (await env.scheduler.read()).schedules
  assert.deepEqual([schedule.owner, schedule.rule, schedule.chat, schedule.prompt, schedule.enabled], [{ kind: 'task', todoId: jobs.id }, { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }, 'same', null, true])
  assert.deepEqual(JSON.parse(await call({ action: 'list' })).todos[0].repeat, { when: 'daily at 8:45 AM', chat: 'same', next: 'Mon 14 Dec, 8:45 AM' })

  // A change keeps what it leaves out: the time here, the rule there.
  assert.equal(await call({ action: 'repeat', todoId: jobs.id, repeat: { every: 'weekday', chat: 'fresh' } }), '"Check the job boards" repeats every weekday at 8:45 AM, in a new chat each time. Next run: Mon 14 Dec, 8:45 AM.')
  await call({ action: 'repeat', todoId: jobs.id, repeat: { prompt: 'Only roles in Singapore.' } })
  const { schedules } = await env.scheduler.read()
  ;[schedule] = schedules
  assert.deepEqual([schedules.length, schedule.rule.rrule, schedule.chat, schedule.prompt], [1, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=45', 'fresh', 'Only roles in Singapore.'])
  assert.match(await call({ action: 'repeat', todoId: jobs.id, repeat: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0' }), /^"Check the job boards" repeats every Monday at 9:00 AM, in a new chat each time\. Next run: Mon 14 Dec, 9:00 AM\.$/u)
  // A fresh run's effort, as a moved job keeps it, goes when runs move to the task's own chat.
  await env.scheduler.update(schedule.id, { effort: 'low' })
  assert.match(await call({ action: 'repeat', todoId: jobs.id, repeat: { chat: 'same' } }), /, in its own chat\./u)
  assert.deepEqual([(await env.scheduler.read()).schedules[0].chat, (await env.scheduler.read()).schedules[0].effort], ['same', null])

  // null stops it: Monday 9:00 comes and nothing runs.
  assert.equal(await call({ action: 'repeat', todoId: jobs.id, repeat: null }), '"Check the job boards" no longer repeats.')
  assert.equal(await call({ action: 'repeat', todoId: jobs.id, repeat: null }), '"Check the job boards" doesn\'t repeat.')
  await env.tickAt('2026-12-21T09:00:00.050')
  assert.deepEqual([(await env.scheduler.read()).schedules, await env.runs(), env.chatStarts], [[], [], []])
  assert.equal('repeat' in JSON.parse(await call({ action: 'list' })).todos[0], false)
})

test("a task's own chat repeats it without a todoId; repeat reads times and days as people write them, and refuses what it can't take", async (t) => {
  const env = await setUp(t)
  const call = (args, threadId = 'claude-plants') => env.tool.run(threadId, args, 'turn-x')
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  await env.todos.update(plants.id, { threadId: 'claude-plants' })
  const rrule = async () => (await env.scheduler.read()).schedules[0].rule.rrule

  assert.equal(await call({ action: 'repeat', repeat: { every: 'week', on: 'thursdays, Mon', at: '9 pm' } }), '"Water the plants" repeats every Monday and Thursday at 9:00 PM, in its own chat. Next run: Mon 14 Dec, 9:00 PM.')
  assert.equal(await rrule(), 'FREQ=WEEKLY;BYDAY=MO,TH;BYHOUR=21;BYMINUTE=0')
  await call({ action: 'repeat', repeat: { every: 'week', at: '7:30 a.m.' } })
  assert.equal(await rrule(), 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=7;BYMINUTE=30', 'one day a week, today when none is kept')
  await call({ action: 'repeat', repeat: { every: 'week', on: 'fri' } })
  await call({ action: 'repeat', repeat: { every: 'week', at: '12:00' } })
  assert.equal(await rrule(), 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=12;BYMINUTE=0', 'the day kept, the time changed')
  assert.match(await call({ action: 'repeat', repeat: { every: 'hour', at: ':30' } }), /repeats every hour at :30, in its own chat\. Next run: Mon 14 Dec, 8:30 AM\.$/u)

  const before = await env.scheduler.read()
  for (const [repeat, message] of [
    [{ every: 'month' }, 'every is "day", "weekday", "week" or "hour".'],
    [{ every: 'day', at: '25:00' }, 'at is a time such as "08:45" or "8:45 AM", not "25:00".'],
    [{ every: 'day', at: ':15' }, 'at needs an hour for every: "day", such as "08:45".'],
    [{ every: 'day', on: 'mon' }, 'on is for every: "week". Use every: "weekday" for Monday to Friday.'],
    [{ every: 'week', on: 'someday' }, 'on is a day such as "mon", or days such as "mon, thu"; not "someday".'],
    [{ every: 'day', time: '09:00' }, 'repeat takes every, at, on, rule, chat and prompt, not time.'],
    [{ every: 'day', rule: 'FREQ=DAILY' }, 'Give every or rule, not both.'],
    [{ at: '09:00' }, 'Give every with at and on, such as { every: "week", on: "mon", at: "09:00" }.'],
    ['FREQ=MINUTELY;INTERVAL=30', 'Runs must be at least an hour apart.'],
    [{ every: 'day', chat: 'new' }, 'chat is "same" or "fresh".'],
    [42, 'repeat is { every, at, on, chat, prompt }, an RRULE, or null to stop it.'],
  ]) await assert.rejects(call({ action: 'repeat', repeat }), { message }, JSON.stringify(repeat))
  await assert.rejects(call({ action: 'repeat' }), { message: 'Give repeat: { every: "day", at: "08:45" }, an RRULE, or null to stop it.' })
  await assert.rejects(call({ action: 'repeat', repeat: { every: 'day' } }, EVERYTHING_CHAT), { message: 'todoId is required to repeat a task that this chat was not started from.' })
  const inbox = await env.task('Tidy the inbox')
  await assert.rejects(call({ action: 'repeat', todoId: inbox.id, repeat: { chat: 'fresh' } }), { message: 'Say when it repeats: { every: "day", at: "08:45" }, or an RRULE.' })
  assert.deepEqual(await env.scheduler.read(), before, 'nothing changed')
})

test("deleting a task drops its schedule: the task's runs stop, and other tasks' go on", async (t) => {
  const env = await setUp(t)
  const call = (args) => env.tool.run(EVERYTHING_CHAT, args, 'turn-x')
  const jobs = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  for (const task of [jobs, plants]) await call({ action: 'repeat', todoId: task.id, repeat: { every: 'day', at: '09:00', chat: 'fresh' } })

  assert.equal(await call({ action: 'delete', todoId: jobs.id }), 'Deleted: "Check the job boards".')
  await eventually(async () => assert.deepEqual((await env.scheduler.read()).schedules.map((schedule) => schedule.owner.todoId), [plants.id]))
  await env.tickAt('2026-12-14T09:00:00.050')
  assert.deepEqual(env.chatStarts.map((start) => start.name), ['Water the plants'])
})

test('the offer to repeat work joins the description only while chat offers are on; repeat works either way', async (t) => {
  const env = await setUp(t)
  const claudeTool = createClaudeTodoTool(env.tool)
  const jobs = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  const offered = /Should I send you a list like this every morning\?/u
  assert.equal(await env.tool.description(), TODO_DYNAMIC_TOOL_SPEC.description, 'off, as it ships')
  assert.doesNotMatch(await claudeTool.describe(), offered)

  await env.scheduler.updateSettings({ chatOffers: true })
  assert.equal(await env.tool.description(), `${TODO_DYNAMIC_TOOL_SPEC.description} ${REPEAT_OFFER}`)
  assert.equal(await claudeTool.describe(), `${TODO_DYNAMIC_TOOL_SPEC.description} ${REPEAT_OFFER} ${TODO_TOOL_INSTRUCTIONS}`)
  assert.match(REPEAT_OFFER, offered)
  assert.doesNotMatch(claudeTool.description, offered, 'the fixed description, used when the setting cannot be read, never offers')
  assert.match(await env.tool.run(EVERYTHING_CHAT, { action: 'repeat', todoId: jobs.id, repeat: { every: 'day', at: '09:00' } }), /^"Check the job boards" repeats daily at 9:00 AM/u)

  await env.scheduler.updateSettings({ chatOffers: false })
  assert.doesNotMatch(await claudeTool.describe(), offered)
  assert.match(await env.tool.run(EVERYTHING_CHAT, { action: 'repeat', todoId: jobs.id, repeat: { every: 'day', at: '10:00' } }), /^"Check the job boards" repeats daily at 10:00 AM/u, 'offers off: the repeat the user asks for is set all the same')
})

test("a run in the task's own chat gets the user's comments written since its last run; one before any run gets them all", async (t) => {
  const env = await setUp(t)
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  await env.todos.update(plants.id, { threadId: 'claude-plants' })
  await env.todos.addComment(plants.id, 'Skip the cactus')
  await env.scheduler.create({ owner: owned(plants), rule: DAILY_0900 })

  await env.tickAt('2026-12-14T09:00:00.050')
  await eventually(async () => assert.equal(env.sentTo('claude-plants').length, 1))
  const first = repeatOf(env.sentTo('claude-plants')[0].text).text
  assert.match(first, /The user's comments since the last run, which win over the brief where they differ:\n- Skip the cactus \(/u, 'no run before: every comment')
  env.emit(completed('claude-plants', (await env.runs())[0].turnId ?? 'turn-run'))

  await env.tickAt('2026-12-14T12:00:00')
  await env.todos.addComment(plants.id, 'The fern needs a bigger pot')
  await env.tickAt('2026-12-15T09:00:00.050')
  await eventually(async () => assert.equal(env.sentTo('claude-plants').length, 2))
  const second = repeatOf(env.sentTo('claude-plants')[1].text).text
  assert.match(second, /- The fern needs a bigger pot \(/u)
  assert.doesNotMatch(second, /Skip the cactus/u, 'the first run had that one already')
  assert.ok(second.endsWith(REPEAT_RUN_FINISH), 'how the run finishes stays last')
})
