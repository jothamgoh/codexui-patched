import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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
  DAILY_RUN_LIMIT,
  ScheduleStore,
  createProcessLease,
  ChatMailbox,
  MAX_DELIVERY_ATTEMPTS,
  TodoStore,
  createTodoTool,
  createTurnNotificationRouter,
  SCHEDULE_ALERT_METHOD,
  TASK_GRACE_MS,
  turnAlerts,
  TODOS_UPDATED_METHOD,
  SCHEDULES_UPDATED_METHOD,
} = await loadModules(
  '../src/server/scheduler.ts',
  '../src/server/schedules.ts',
  '../src/server/processLease.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/turnNotificationRouter.ts',
  '../src/server/scheduleAlert.ts',
  '../src/server/scheduleRules.ts',
  '../src/utils/turnAlerts.ts',
  '../src/api/chatTasks.ts',
  '../src/types/schedules.ts',
)

const SINGAPORE = 'Asia/Singapore'
/** The chat a task's new chats report to, as a channel's chat does. */
const STARTER = 'claude-channel-chat'
const DAILY_0900 = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' }
const HOURLY = { kind: 'repeat', rrule: 'FREQ=HOURLY;BYMINUTE=0' }
const REASONS = {
  missed: "CodexUI wasn't running in time to start it.",
  overlap: 'The previous run was still going.',
  busy: 'Its chat stayed busy until it was too late to start.',
  limit: '48 runs had started today, the daily limit.',
}

/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'. */
const sgt = (wall) => Date.parse(`${wall}+08:00`)
const sgtIso = (wall) => new Date(sgt(wall)).toISOString()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const owned = (todo) => ({ kind: 'task', todoId: todo.id })
const completed = (threadId, turnId, status = 'completed', error = '') => ({
  method: 'turn/completed',
  params: { threadId, turn: { id: turnId, status, ...(error ? { error: { message: error } } : {}) } },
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

/** Chats behind a fake rpc: turn/start answers a new turn id until told to refuse. */
function fakeChats() {
  const calls = []
  const replying = new Set()
  const refusals = []
  let turns = 0
  return {
    calls,
    replying,
    refusals,
    rpc: async (method, params) => {
      calls.push({ method, params })
      if (method !== 'turn/start') return {}
      if (refusals.length > 0) throw new Error(refusals.shift())
      turns += 1
      return { turn: { id: `turn-${String(turns)}` } }
    },
    /** What each turn/start asked for, exactly. */
    starts: () => calls.filter((call) => call.method === 'turn/start').map((call) => call.params),
  }
}

/**
 * The test owner, standing in for units 7 and 8: a task's run messages the task's chat, or starts a
 * new chat for it when the schedule is fresh or the task has none. `control.targets` forces a target.
 */
function taskOwner({ todos, control }) {
  const find = async (schedule) => (await todos.list()).find((todo) => todo.id === schedule.owner.todoId)
  return {
    kind: 'task',
    graceMs: TASK_GRACE_MS,
    describe: async (schedule) => ({ title: `Repeat · ${(await find(schedule))?.text ?? 'Gone'}`, url: `/#/?todo=${schedule.owner.todoId}` }),
    target: async (schedule) => {
      const forced = control.targets.get(schedule.id)
      if (forced) return forced
      const todo = await find(schedule)
      if (!todo) throw new Error(`No to-do has the id ${schedule.owner.todoId}.`)
      return schedule.chat === 'same' && todo.threadId
        ? { kind: 'chat', threadId: todo.threadId }
        : { kind: 'newChat', start: { todoId: todo.id, threadId: STARTER, fresh: schedule.chat === 'fresh', reopen: true, ...(schedule.effort ? { effort: schedule.effort } : {}) } }
    },
    message: async (schedule) => schedule.prompt ?? 'Run the task again.',
  }
}

/**
 * Scratch files, a fake clock, and CodexUI processes on them as the bridge wires each: a chat
 * mailbox (real) over fake chats, the stores (real), a fake startTask that starts a chat for the
 * task, and the scheduler with the test owner. The clock only moves when a test moves it.
 */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-scheduler-')))
  // node:test runs after-hooks in the order they were added, so one hook stops everything the test
  // started, newest first, before the folder its state files live in is removed.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true })
  })
  const clock = { now: sgt('2026-12-14T08:00:00'), zone: SINGAPORE }
  const files = { schedules: join(directory, 'codexui-schedules.json'), lock: join(directory, 'codexui-scheduler.lock'), todos: join(directory, 'codexui-todos.json') }
  const todos = new TodoStore({ stateFilePath: files.todos, now: () => new Date(clock.now) })
  const chats = fakeChats()
  const published = []
  const started = []
  const logs = []
  const alive = new Set()
  const control = { startFailure: '', startHangs: false, targets: new Map() }

  const fakeStartTask = async (input) => {
    started.push(input)
    if (control.startHangs) return new Promise(() => {})
    if (control.startFailure) throw new Error(control.startFailure)
    const threadId = `claude-run-${String(started.length)}`
    const change = await todos.update(input.todoId, { threadId })
    return { todo: change.todo, threadId, turnId: `turn-run-${String(started.length)}` }
  }

  /** Starts one CodexUI process on the shared files. */
  const boot = async ({ pid = 101, retryIntervalMs = 60_000, startTask = fakeStartTask, timers } = {}) => {
    alive.add(pid)
    const mailbox = new ChatMailbox({ rpc: chats.rpc, isReplying: (threadId) => chats.replying.has(threadId), settleDelayMs: 0, retryIntervalMs })
    const scheduler = new Scheduler({
      store: new ScheduleStore({ stateFilePath: files.schedules }),
      lease: createProcessLease(files.lock, { pid, isAlive: (other) => alive.has(other) }),
      mailbox,
      todos,
      startTask,
      publish: (method, params) => published.push({ method, params }),
      timeZone: () => clock.zone,
      now: () => clock.now,
      // Only the test moves the clock and checks it.
      timers: timers ?? { setTimeout: () => ({ unref() {} }), clearTimeout() {} },
      log: (line) => logs.push(line),
    })
    scheduler.addOwner(taskOwner({ todos, control }))
    cleanups.push(async () => {
      mailbox.stop()
      scheduler.dispose()
      await Promise.race([scheduler.settled(), delay(500)])
    })
    await scheduler.start()
    /** A turn event as the bridge hands it on: to the scheduler first, then the mailbox. Answers its params. */
    const emit = (notification) => {
      scheduler.handleNotification(notification)
      mailbox.handleNotification(notification)
      return notification.params
    }
    return { mailbox, scheduler, emit }
  }

  /** A to-do, started as `threadId` when one is given. */
  const task = async (text, threadId = null) => {
    const { todo } = await todos.create({ text, note: null, cwd: null, dueAtIso: null })
    return threadId ? (await todos.update(todo.id, { threadId })).todo : todo
  }
  /** One check of the clock at a wall-clock time in Singapore, and the runs it started. */
  const tickAt = async (scheduler, wall) => {
    clock.now = sgt(wall)
    await scheduler.tick()
    await scheduler.settled()
  }
  const runs = async () => JSON.parse(await readFile(files.schedules, 'utf8')).runs
  const alerts = () => published.filter((entry) => entry.method === SCHEDULE_ALERT_METHOD).map((entry) => entry.params)
  return { directory, files, clock, todos, chats, published, started, logs, alive, control, boot, task, tickAt, runs, alerts }
}

// ── The plan's list ─────────────────────────────────────────────────────────

test("a run due while its chat is replying waits, then goes to the chat on the chat's own model and effort", async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Water the plants', 'chat-plants')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: DAILY_0900, prompt: 'Water them and say which looked dry.' })
  env.chats.replying.add('chat-plants')
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  let [run] = await env.runs()
  assert.deepEqual([run.status, run.occurrenceIso, run.threadId, run.delivery], ['waiting', sgtIso('2026-12-14T09:00:00'), 'chat-plants', { state: 'waiting', attempts: 0, lastError: '' }])
  assert.deepEqual(env.chats.starts(), [], 'nothing goes to a chat mid-reply')
  await env.tickAt(scheduler, '2026-12-14T09:30:00')
  assert.equal((await env.runs()).length, 1, 'still one run: it waits')

  env.chats.replying.delete('chat-plants')
  emit(completed('chat-plants', 'turn-jo'))
  await eventually(async () => assert.equal((await env.runs())[0].status, 'started'))
  assert.deepEqual(env.chats.starts(), [{ threadId: 'chat-plants', input: [{ type: 'text', text: '[Repeat] Water them and say which looked dry.' }] }], 'no model and no effort: the chat keeps its own')
  ;[run] = await env.runs()
  assert.deepEqual([run.turnId, run.delivery.state, run.startedAtIso], ['turn-1', 'delivered', sgtIso('2026-12-14T09:30:00')])
})

test("only the reply a run started gets its tag and ends it; the chat's other replies alert as usual", async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Check the job boards', 'chat-jobs')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: DAILY_0900, notify: 'failure' })
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await eventually(async () => assert.equal((await env.runs())[0].status, 'started'))
  assert.deepEqual(scheduler.activeRun('chat-jobs'), { runId: (await env.runs())[0].id, scheduleId: (await env.runs())[0].scheduleId, owner: 'task' })

  const other = emit(completed('chat-jobs', 'turn-other'))
  assert.equal(other.codexuiRun, undefined)
  assert.equal(turnAlerts(other, 'completed'), true, "another reply in the run's chat alerts as usual")
  await scheduler.settled()
  assert.equal((await env.runs())[0].status, 'started', 'another reply does not end the run')

  const own = emit(completed('chat-jobs', 'turn-1'))
  assert.deepEqual(own.codexuiRun, { notify: 'failure', title: 'Repeat · Check the job boards' })
  assert.equal(turnAlerts(own, 'completed'), false, "the run's reply follows its schedule: it alerts only on failure")
  await scheduler.settled()
  assert.equal((await env.runs())[0].status, 'finished')
  assert.equal(scheduler.activeRun('chat-jobs'), null)
  assert.equal(emit(completed('chat-jobs', 'turn-1')).codexuiRun, undefined, 'the run is over: nothing is tagged again')
})

test('no effort ever goes to a chat that exists; a new chat starts at the schedule\'s effort', async (t) => {
  const env = await setUp(t)
  const tidy = await env.task('Tidy the inbox', 'chat-inbox')
  const jobs = await env.task('Check the job boards')
  const { scheduler } = await env.boot()
  const { schedule } = await scheduler.create({ owner: owned(tidy), rule: DAILY_0900, chat: 'fresh', effort: 'high' })
  // Even a schedule that has an effort reaches a chat that exists without one.
  env.control.targets.set(schedule.id, { kind: 'chat', threadId: 'chat-inbox' })
  await scheduler.create({ owner: owned(jobs), rule: DAILY_0900, chat: 'fresh', effort: 'low' })
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  // The send is recorded after it goes out: wait for that write rather than racing it.
  await eventually(async () => assert.deepEqual((await env.runs()).map((run) => run.status), ['started', 'started']))
  assert.deepEqual(env.chats.starts(), [{ threadId: 'chat-inbox', input: [{ type: 'text', text: '[Repeat] Run the task again.' }] }])
  assert.deepEqual(env.started, [{ todoId: jobs.id, threadId: STARTER, fresh: true, reopen: true, effort: 'low' }])
})

test('a claim survives a restart: a waiting message goes out once, and a run cut off while starting its chat never runs again', async (t) => {
  const env = await setUp(t)
  const plants = await env.task('Water the plants', 'chat-plants')
  const jobs = await env.task('Check the job boards')
  const first = await env.boot({ pid: 101 })
  await first.scheduler.create({ owner: owned(plants), rule: DAILY_0900 })
  await first.scheduler.create({ owner: owned(jobs), rule: DAILY_0900, chat: 'fresh' })
  env.chats.replying.add('chat-plants')
  env.control.startHangs = true
  env.clock.now = sgt('2026-12-14T09:00:00.050')
  await first.scheduler.tick()
  await eventually(async () => assert.deepEqual((await env.runs()).map((run) => [run.status, run.delivery?.state ?? null]), [['waiting', 'waiting'], ['waiting', null]]))
  assert.equal(env.started.length, 1)

  // That process ends with no word: the lease names a pid that is gone. The chat's reply ends too.
  env.alive.delete(101)
  env.control.startHangs = false
  env.chats.replying.delete('chat-plants')
  const second = await env.boot({ pid: 102, retryIntervalMs: 10 })
  await second.mailbox.start()
  await env.tickAt(second.scheduler, '2026-12-14T09:05:00')
  await eventually(async () => assert.equal((await env.runs())[0].status, 'started'))
  await env.tickAt(second.scheduler, '2026-12-14T09:10:00')
  assert.deepEqual((await env.runs()).map((run) => [run.occurrenceIso, run.status, run.reason]), [
    [sgtIso('2026-12-14T09:00:00'), 'started', ''],
    [sgtIso('2026-12-14T09:00:00'), 'interrupted', 'CodexUI restarted before its chat started.'],
  ])
  await delay(30)
  assert.equal(env.chats.starts().length, 1, 'the waiting message went out once')
  assert.equal(env.started.length, 1, 'the run cut off while starting is not started again')
})

test('a run CodexUI was not running for is recorded once as missed; a late one within its grace still runs', async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Check the job boards')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: DAILY_0900, chat: 'fresh' })
  // Off from before 09:00 on Monday until 19:00 on Thursday: four mornings went by.
  await env.tickAt(scheduler, '2026-12-17T19:00:00')
  assert.deepEqual((await env.runs()).map((run) => [run.occurrenceIso, run.status, run.reason]), [[sgtIso('2026-12-17T09:00:00'), 'missed', REASONS.missed]])
  await env.tickAt(scheduler, '2026-12-17T19:01:00')
  await env.tickAt(scheduler, '2026-12-18T08:59:00')
  assert.equal((await env.runs()).length, 1, 'one miss, however long CodexUI was off')
  assert.equal(env.started.length, 0)

  await env.tickAt(scheduler, '2026-12-18T09:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => run.status), ['missed', 'started'])
  emit(completed('claude-run-1', 'turn-run-1'))
  // Off again until 12:30 the next day: 3 h 30 m late is within a task's 4 h.
  await env.tickAt(scheduler, '2026-12-19T12:30:00')
  assert.deepEqual((await env.runs()).map((run) => [run.occurrenceIso, run.status]).slice(-1), [[sgtIso('2026-12-19T09:00:00'), 'started']])
})

test("a run due while the schedule's last run is still going is skipped", async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Check the job boards')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: HOURLY, chat: 'fresh' })
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await env.tickAt(scheduler, '2026-12-14T10:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => [run.status, run.reason]), [['started', ''], ['skipped', REASONS.overlap]])
  assert.equal(env.started.length, 1)

  emit(completed('claude-run-1', 'turn-run-1'))
  await scheduler.settled()
  await env.tickAt(scheduler, '2026-12-14T11:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => run.status), ['finished', 'skipped', 'started'])
  assert.equal(env.started.length, 2)
})

test(`at most ${String(DAILY_RUN_LIMIT)} scheduled runs start a day; the limit alerts once, and Run now still goes`, async (t) => {
  const env = await setUp(t)
  const { scheduler, emit } = await env.boot()
  for (let index = 0; index < DAILY_RUN_LIMIT + 2; index += 1) {
    const todo = await env.task(`Task ${String(index)}`)
    await scheduler.create({ owner: owned(todo), rule: DAILY_0900, chat: 'fresh', notify: 'never' })
  }
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  let runs = await env.runs()
  assert.equal(DAILY_RUN_LIMIT, 48)
  assert.equal(runs.filter((run) => run.status === 'started').length, 48)
  assert.deepEqual(runs.filter((run) => run.status === 'skipped').map((run) => run.reason), [REASONS.limit, REASONS.limit])
  assert.equal(env.started.length, 48)
  assert.deepEqual(env.alerts(), [{
    title: 'Scheduled runs stopped for today',
    body: "48 runs started today, the most CodexUI starts in a day. The rest of today's runs are skipped.",
    url: '/#/',
    tag: 'codexui-schedule-limit:2026-12-14',
  }])

  const late = await env.task('Late task')
  const { schedule } = await scheduler.create({ owner: owned(late), rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=15;BYMINUTE=0' }, chat: 'fresh' })
  await env.tickAt(scheduler, '2026-12-14T15:00:00.050')
  assert.deepEqual((await env.runs()).at(-1).reason, REASONS.limit)
  assert.equal(env.alerts().length, 1, 'one alert a day')
  const byHand = await scheduler.runNow(schedule.id)
  await scheduler.settled()
  assert.equal(byHand.trigger, 'manual')
  assert.equal(env.started.length, 49, 'a run Jo asks for is not held to the limit')

  // The next day the count starts again.
  for (const run of (await env.runs()).filter((entry) => entry.status === 'started')) emit(completed(run.threadId, run.turnId))
  await scheduler.settled()
  await env.tickAt(scheduler, '2026-12-15T09:00:00.050')
  runs = await env.runs()
  assert.equal(runs.filter((run) => run.status === 'started').length, 48)
  assert.deepEqual(env.alerts().map((alert) => alert.tag), ['codexui-schedule-limit:2026-12-14', 'codexui-schedule-limit:2026-12-15'])
})

test('only the process holding the lease runs or changes schedules; once its process ends, the next takes over and settles its runs', async (t) => {
  const env = await setUp(t)
  const jobs = await env.task('Check the job boards')
  const plants = await env.task('Water the plants')
  const first = await env.boot({ pid: 101 })
  const { schedule } = await first.scheduler.create({ owner: owned(jobs), rule: HOURLY, chat: 'fresh' })
  await env.tickAt(first.scheduler, '2026-12-14T09:00:00.050')
  assert.equal(env.started.length, 1)

  const second = await env.boot({ pid: 102 })
  assert.equal(await readFile(env.files.lock, 'utf8'), '101\n', 'a live holder keeps the lease')
  const refused = (error) => error.status === 409 && error.message === 'Another CodexUI process (pid 101) runs the schedules on this CODEX_HOME: change them there.'
  await assert.rejects(second.scheduler.create({ owner: owned(plants), rule: DAILY_0900 }), refused)
  await assert.rejects(second.scheduler.runNow(schedule.id), refused)
  await env.tickAt(second.scheduler, '2026-12-14T10:00:00.050')
  assert.equal((await env.runs()).length, 1, 'the other process runs nothing')
  assert.deepEqual((await second.scheduler.read()).schedules.map((entry) => entry.id), [schedule.id], 'it can still read them')
  assert.equal(env.logs.filter((line) => line === '[scheduler] Another CodexUI process (pid 101) runs the schedules.').length, 1)

  env.alive.delete(101)
  await env.tickAt(second.scheduler, '2026-12-14T10:01:00')
  assert.equal(await readFile(env.files.lock, 'utf8'), '102\n')
  assert.deepEqual((await env.runs()).map((run) => [run.occurrenceIso, run.status, run.reason]), [
    [sgtIso('2026-12-14T09:00:00'), 'interrupted', 'CodexUI restarted while it ran.'],
    [sgtIso('2026-12-14T10:00:00'), 'started', ''],
  ])
  assert.equal(env.started.length, 2)
})

// ── More of the engine ──────────────────────────────────────────────────────

test('a run whose reply has not ended after 6 hours fails and alerts, unless its schedule never notifies', async (t) => {
  const env = await setUp(t)
  const loud = await env.task('Check the job boards')
  const quiet = await env.task('Water the plants')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(loud), rule: DAILY_0900, chat: 'fresh' })
  await scheduler.create({ owner: owned(quiet), rule: DAILY_0900, chat: 'fresh', notify: 'never' })
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await env.tickAt(scheduler, '2026-12-14T14:59:00')
  assert.deepEqual((await env.runs()).map((run) => run.status), ['started', 'started'])

  await env.tickAt(scheduler, '2026-12-14T15:00:00.050')
  const runs = await env.runs()
  assert.deepEqual(runs.map((run) => [run.status, run.reason]), [['failed', 'Its reply had not ended after 6 hours.'], ['failed', 'Its reply had not ended after 6 hours.']])
  assert.deepEqual(env.alerts(), [{ title: 'Failed · Repeat · Check the job boards', body: 'Its reply had not ended after 6 hours.', url: `/#/?todo=${loud.id}`, tag: `codexui-schedule-run:${runs[0].id}` }])
  assert.equal(emit(completed(runs[0].threadId, runs[0].turnId)).codexuiRun, undefined, 'a reply ending after that is not the run any more')
})

test("a run whose chat can't start fails and alerts; the router sends it as it sends inbox alerts, and quiet hours hold it", async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Check the job boards')
  const { scheduler } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: DAILY_0900, chat: 'fresh' })
  env.control.startFailure = "Claude isn't signed in on this CodexUI."
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  const [run] = await env.runs()
  assert.deepEqual([run.status, run.reason], ['failed', "Claude isn't signed in on this CodexUI."])
  const alert = { title: 'Failed · Repeat · Check the job boards', body: "Claude isn't signed in on this CodexUI.", url: `/#/?todo=${todo.id}`, tag: `codexui-schedule-run:${run.id}` }
  assert.deepEqual(env.alerts(), [alert])

  const quiet = { on: false }
  const pushes = []
  const telegram = []
  const held = []
  let listener = null
  const router = createTurnNotificationRouter({
    bridge: {
      listThreads: async () => ({ data: [], nextCursor: null }),
      readThread: async () => ({ thread: {} }),
      subscribeNotifications: (next) => {
        listener = next
        return () => { listener = null }
      },
    },
    telegramTurnNotifier: { handleNotification() {}, sendScheduledMessage: async (text, path) => telegram.push({ text, path }) },
    webPushTurnNotifier: { handleNotification: () => null, removeThreadHistory: async () => {}, sendScheduledNotification: async (push) => pushes.push(push) },
    quietHours: { isQuiet: () => quiet.on, hold: (push) => held.push(push) },
    backfillRequestTimeoutMs: 20,
  })
  t.after(() => router.dispose())
  const published = env.published.find((entry) => entry.method === SCHEDULE_ALERT_METHOD)
  listener({ ...published, atIso: '2026-12-14T01:00:00.000Z' })
  await delay(10)
  assert.deepEqual(pushes, [alert])
  assert.deepEqual(telegram, [{ text: "Failed · Repeat · Check the job boards · Claude isn't signed in on this CodexUI.", path: `/#/?todo=${todo.id}` }])
  quiet.on = true
  listener({ ...published, atIso: '2026-12-14T15:00:00.000Z' })
  await delay(10)
  assert.equal(pushes.length, 1, 'quiet hours hold it: it asks nothing of Jo')
  assert.deepEqual(held, [{ id: alert.tag, kind: 'alert', title: alert.title, url: alert.url, atIso: '2026-12-14T15:00:00.000Z' }])
})

test('a run in a new chat starts its done task fresh through startTask, which reopens it once the chat starts, and not if it can\'t', async (t) => {
  const env = await setUp(t)
  const chatStarts = []
  const failure = { message: '' }
  const tool = createTodoTool({
    store: env.todos,
    publish() {},
    readThreadCwd: async () => env.directory,
    taskChats: {
      ready: async () => {},
      checkFolder: async (cwd) => cwd,
      start: async (input) => {
        if (failure.message) throw new Error(failure.message)
        chatStarts.push(input)
        return { threadId: `claude-task-${String(chatStarts.length)}`, turnId: `turn-task-${String(chatStarts.length)}` }
      },
      send: async () => {},
      chatTitle: async () => '',
    },
  })
  const done = await env.task('Check the job boards', 'claude-old-chat')
  const before = (await env.todos.update(done.id, { completed: true })).todo
  const { scheduler, emit } = await env.boot({ startTask: (input) => tool.startTask(input) })
  await scheduler.create({ owner: owned(done), rule: DAILY_0900, chat: 'fresh', effort: 'low' })

  failure.message = 'Claude is not connected.'
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => [run.status, run.reason]), [['failed', 'its chat could not start: Claude is not connected.']])
  assert.deepEqual(await env.todos.list(), [before], 'the task is as it was: done, with its old chat')
  assert.equal(env.published.some((entry) => entry.method === TODOS_UPDATED_METHOD), false)

  failure.message = ''
  await env.tickAt(scheduler, '2026-12-15T09:00:00.050')
  const run = (await env.runs()).at(-1)
  assert.deepEqual([run.status, run.threadId, run.turnId], ['started', 'claude-task-1', 'turn-task-1'])
  const [todo] = await env.todos.list()
  assert.deepEqual([todo.completedAtIso, todo.threadId, todo.suggestedByThreadId], [null, 'claude-task-1', STARTER])
  assert.deepEqual([chatStarts.length, chatStarts[0].effort], [1, 'low'])
  assert.deepEqual(emit(completed('claude-task-1', 'turn-task-1')).codexuiRun, { notify: 'always', title: 'Repeat · Check the job boards' })
})

test('a message its chat refuses is retried, then fails and alerts after the last try', async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Water the plants', 'chat-plants')
  const { scheduler, mailbox } = await env.boot({ retryIntervalMs: 10 })
  await scheduler.create({ owner: owned(todo), rule: DAILY_0900 })
  env.chats.refusals.push(...Array.from({ length: MAX_DELIVERY_ATTEMPTS }, () => 'Session is busy in another app'))
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await mailbox.start()
  await eventually(async () => assert.equal((await env.runs())[0].status, 'failed'))
  const [run] = await env.runs()
  assert.deepEqual([run.reason, run.delivery], ["Its chat didn't take the message: Session is busy in another app", { state: 'failed', attempts: MAX_DELIVERY_ATTEMPTS, lastError: 'Session is busy in another app' }])
  // The run is saved as failed before its alert goes out: wait for the alert rather than race it.
  await eventually(() => assert.deepEqual(env.alerts().map((alert) => [alert.title, alert.body]), [['Failed · Repeat · Water the plants', run.reason]]))
  await delay(40)
  assert.equal(env.chats.starts().length, MAX_DELIVERY_ATTEMPTS, 'a message that failed for good is not sent again')
})

test('a message still waiting at its deadline, or after its schedule is switched off, is skipped and never sent', async (t) => {
  const env = await setUp(t)
  const plants = await env.task('Water the plants', 'chat-plants')
  const jobs = await env.task('Check the job boards', 'chat-jobs')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(plants), rule: DAILY_0900 })
  const { schedule } = await scheduler.create({ owner: owned(jobs), rule: DAILY_0900 })
  env.chats.replying.add('chat-plants')
  env.chats.replying.add('chat-jobs')
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await scheduler.update(schedule.id, { enabled: false })
  await env.tickAt(scheduler, '2026-12-14T12:59:00')
  assert.deepEqual((await env.runs()).map((run) => [run.status, run.reason]), [['waiting', ''], ['skipped', 'Its schedule was switched off before it started.']])
  await env.tickAt(scheduler, '2026-12-14T13:00:00')
  assert.deepEqual((await env.runs()).map((run) => [run.status, run.reason])[0], ['skipped', REASONS.busy])

  env.chats.replying.clear()
  emit(completed('chat-plants', 'turn-a'))
  emit(completed('chat-jobs', 'turn-b'))
  await delay(30)
  assert.deepEqual(env.chats.starts(), [])
})

test('a reply that also answers Jo, or other mail, keeps its usual alerts', async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Water the plants', 'chat-plants')
  const { scheduler, mailbox, emit } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: HOURLY, notify: 'never' })
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await eventually(async () => assert.equal((await env.runs())[0].status, 'started'))
  // Jo writes into the run's reply, as the composer does, and the chat goes on replying to him.
  mailbox.userWrote('chat-plants')
  const joined = emit(completed('chat-plants', 'turn-1'))
  env.chats.replying.add('chat-plants')
  assert.equal(joined.codexuiRun, undefined)
  assert.equal(turnAlerts(joined, 'completed'), true)
  await scheduler.settled()
  assert.equal((await env.runs())[0].status, 'finished')

  // Meanwhile another source's part waits for the chat too: once it is idle, both go as one message.
  const notes = { parts: [{ id: 'note-1', threadId: 'chat-plants', text: '[Task] “Book the car” finished a reply.', atIso: '2026-12-14T01:59:00.000Z' }] }
  mailbox.addSource({ waiting: async () => notes.parts, record: async () => { notes.parts = [] }, quiet: true })
  await env.tickAt(scheduler, '2026-12-14T10:00:00.050')
  env.chats.replying.delete('chat-plants')
  emit(completed('chat-plants', 'turn-jo'))
  await eventually(async () => assert.equal((await env.runs())[1].status, 'started'))
  assert.equal(env.chats.starts().length, 2)
  assert.match(env.chats.starts()[1].input[0].text, /^\[Task\] “Book the car” finished a reply\.\n\n\[Repeat\] Run the task again\.$/u)
  const shared = emit(completed('chat-plants', 'turn-2'))
  assert.equal(shared.codexuiRun, undefined)
  assert.equal(turnAlerts(shared, 'completed'), true)
})

test("deleting a task deletes its schedules and their runs: a run waiting for the task's chat goes nowhere", async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Water the plants', 'chat-plants')
  const keep = await env.task('Check the job boards')
  const { scheduler, emit } = await env.boot()
  await scheduler.create({ owner: owned(todo), rule: DAILY_0900 })
  const { schedule: kept } = await scheduler.create({ owner: owned(keep), rule: DAILY_0900 })
  env.chats.replying.add('chat-plants')
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  await env.todos.delete(todo.id)
  await eventually(async () => assert.deepEqual((await scheduler.read()).schedules.map((schedule) => schedule.id), [kept.id]))
  assert.deepEqual((await env.runs()).map((run) => run.scheduleId), [kept.id])
  const updates = env.published.filter((entry) => entry.method === SCHEDULES_UPDATED_METHOD)
  assert.deepEqual(updates.at(-1).params.snapshot, await scheduler.read(), 'open pages hear each change')

  env.chats.replying.clear()
  emit(completed('chat-plants', 'turn-jo'))
  await delay(30)
  assert.deepEqual(env.chats.starts(), [])
})

test('occurrences while a schedule is switched off never run; switched on, the next one does', async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Check the job boards')
  const { scheduler } = await env.boot()
  const { schedule } = await scheduler.create({ owner: owned(todo), rule: DAILY_0900, chat: 'fresh', enabled: false })
  await env.tickAt(scheduler, '2026-12-14T09:00:00.050')
  env.clock.now = sgt('2026-12-14T10:30:00')
  await scheduler.update(schedule.id, { enabled: true })
  await env.tickAt(scheduler, '2026-12-14T10:31:00')
  assert.deepEqual(await env.runs(), [], "09:00 passed while it was off: it doesn't run late, nor count as missed")
  await env.tickAt(scheduler, '2026-12-15T09:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => [run.occurrenceIso, run.status]), [[sgtIso('2026-12-15T09:00:00'), 'started']])
})

test("a stored rule a new home time zone can't search alerts once instead of hanging the server", async (t) => {
  const env = await setUp(t)
  const todo = await env.task('Check the job boards')
  env.clock.now = sgt('2026-12-14T07:00:00')
  const { scheduler } = await env.boot()
  // Every other hour from 07:00 reaches 09:00 in Singapore; in Tokyo the start reads 08:00 and never does.
  await scheduler.create({ owner: owned(todo), rule: { kind: 'repeat', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=9;BYMINUTE=0' }, chat: 'fresh' })
  env.clock.zone = 'Asia/Tokyo'
  await env.tickAt(scheduler, '2026-12-14T08:30:00')
  await env.tickAt(scheduler, '2026-12-14T08:31:00')
  assert.deepEqual(env.alerts().map((alert) => [alert.title, alert.body]), [["Repeat · Check the job boards can't run", 'Every 2 hours from 08:00, the rule never reaches BYHOUR=9.']])
  assert.deepEqual(await env.runs(), [])
})

test('the clock is checked after the start delay, then just after each minute starts', async (t) => {
  const env = await setUp(t)
  const armed = []
  const timers = {
    setTimeout: (callback, delayMs) => {
      armed.push({ callback, delayMs })
      return { unref() {} }
    },
    clearTimeout() {},
  }
  await env.boot({ timers })
  assert.deepEqual(armed.map((entry) => entry.delayMs), [30_000])
  env.clock.now = sgt('2026-12-14T08:00:20')
  armed[0].callback()
  await eventually(() => assert.equal(armed.length, 2))
  assert.equal(armed[1].delayMs, 40_050, '50 ms after 08:01:00')
})

test('a check stays quick with 200 hourly schedules a year old: each searches from its last run', async (t) => {
  const env = await setUp(t)
  const schedules = []
  const runs = []
  for (let index = 0; index < 200; index += 1) {
    const id = `sch_${index.toString(16).padStart(12, '0')}`
    const yearAgo = '2025-12-14T00:00:00.000Z'
    schedules.push({ id, owner: { kind: 'task', todoId: `todo-${String(index)}` }, rule: HOURLY, ruleStartIso: yearAgo, enabled: true, enabledAtIso: yearAgo, chat: 'fresh', prompt: null, effort: null, notify: 'always', createdAtIso: yearAgo, updatedAtIso: yearAgo })
    const occurrenceIso = sgtIso('2026-12-14T08:00:00')
    runs.push({ id: `run_${index.toString(16).padStart(12, '0')}`, scheduleId: id, occurrenceIso, trigger: 'schedule', status: 'finished', reason: '', threadId: null, turnId: null, delivery: null, deadlineIso: occurrenceIso, createdAtIso: occurrenceIso, startedAtIso: occurrenceIso, finishedAtIso: occurrenceIso })
  }
  await writeFile(env.files.schedules, JSON.stringify({ version: 1, settings: { chatOffers: false }, schedules, runs, daily: {} }))
  const { scheduler } = await env.boot()
  let started = performance.now()
  await env.tickAt(scheduler, '2026-12-14T08:30:00')
  const firstMs = performance.now() - started
  started = performance.now()
  await env.tickAt(scheduler, '2026-12-14T08:31:00')
  const secondMs = performance.now() - started
  assert.equal((await env.runs()).length, 200, 'nothing was due')
  // Searching each from its start would take about 24 ms a schedule, 5 s a check.
  assert.ok(firstMs < 1_500 && secondMs < 300, `checks took ${firstMs.toFixed(0)} ms and ${secondMs.toFixed(0)} ms`)
})
