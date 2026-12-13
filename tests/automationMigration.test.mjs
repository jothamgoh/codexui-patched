import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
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
  migrateAutomations,
  dryRunAutomationMigration,
  AUTOMATIONS_STATE_FILENAME,
  MIGRATED_AUTOMATIONS_FILENAME,
  Scheduler,
  ScheduleStore,
  createProcessLease,
  ChatMailbox,
  TodoStore,
  createTodoTool,
  createTaskSchedules,
  TaskFollower,
  TaskNoteStore,
  parseChatMail,
  REPEAT_RUN_FINISH,
  buildTasks,
  EVERYTHING_SCOPE,
  repeatTimings,
} = await loadModules(
  '../src/server/automationMigration.ts',
  '../src/server/scheduler.ts',
  '../src/server/schedules.ts',
  '../src/server/processLease.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/taskSchedules.ts',
  '../src/server/taskFollower.ts',
  '../src/server/taskNoteStore.ts',
  '../src/utils/chatMail.ts',
  '../src/utils/inboxTasks.ts',
  '../src/utils/tasksView.ts',
  '../src/utils/schedulesView.ts',
)

const SINGAPORE = 'Asia/Singapore'
/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'. */
const sgt = (wall) => Date.parse(`${wall}+08:00`)
const sgtIso = (wall) => new Date(sgt(wall)).toISOString()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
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

// ── The old screen's state, as it saved it ─────────────────────────────────

const RADAR_PROMPT = 'Read radar/roles.md and list the roles posted since the last run, newest first.'
const LONG_PROMPT = `Check the 4 AM deploy. ${'Open the dashboard, compare the error rate with the hour before, and note anything odd. '.repeat(20)}`

const job = (fields) => ({
  status: 'ACTIVE', kind: 'cron', scheduleType: 'recurring', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', runAtIso: '', cwd: '', targetThreadId: '',
  executionEnvironment: 'local', model: '', reasoningEffort: 'xhigh', notificationPolicy: 'always', timezone: SINGAPORE, nextRunAtIso: '', lastRunAtIso: '',
  ...fields,
})
const run = (automationId, threadId, startedWall, finishedWall) => ({
  id: `run-${automationId}-${startedWall}`, automationId, automationName: 'Old', status: 'succeeded', trigger: 'schedule', threadId,
  startedAtIso: sgtIso(startedWall), finishedAtIso: sgtIso(finishedWall), error: '', unread: false, archived: false,
})
const proposal = (id, status) => ({ id, action: 'create', automationId: '', resolvedAutomationId: '', threadId: 'chat-x', turnId: 'turn-x', draft: { name: 'Ask later', prompt: 'A prompt nobody confirmed.' }, createdAtIso: sgtIso('2026-12-01T09:00:00'), status })

/** Six jobs as the old screen kept them: one that runs every morning, and five one-offs that are over. */
function oldState(folder) {
  return {
    schemaVersion: 3,
    version: 551,
    updatedAtIso: sgtIso('2026-12-12T23:36:42'),
    tasks: [
      job({
        id: 'job-radar', name: 'Job radar daily summary', prompt: RADAR_PROMPT, kind: 'cron', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45', cwd: folder,
        model: 'claude-default', reasoningEffort: 'low', notificationPolicy: 'always', createdAtIso: '2026-11-17T12:39:15.916Z', updatedAtIso: '2026-11-17T12:39:15.916Z',
        nextRunAtIso: '2026-12-13T00:45:15.916Z', lastRunAtIso: '2026-12-12T00:45:19.280Z',
      }),
      job({ id: 'job-3am', name: 'Verify the 3 AM deploy', prompt: 'Check the 3 AM deploy finished and the site answers.', status: 'PAUSED', scheduleType: 'once', runAtIso: '2026-08-09T03:30:00+08:00', cwd: folder, createdAtIso: sgtIso('2026-08-09T02:28:54'), updatedAtIso: sgtIso('2026-08-09T02:28:54'), lastRunAtIso: sgtIso('2026-08-09T03:30:01') }),
      job({ id: 'job-4am', name: 'Verify the 4 AM deploy', prompt: LONG_PROMPT, status: 'PAUSED', scheduleType: 'once', runAtIso: '2026-08-09T04:00:00+08:00', cwd: folder, createdAtIso: sgtIso('2026-08-08T18:23:58'), updatedAtIso: sgtIso('2026-08-08T18:23:58'), lastRunAtIso: sgtIso('2026-08-09T04:00:01') }),
      job({ id: 'job-staging', name: 'Check the staging deploy', prompt: 'Look at the staging deploy in this chat.', status: 'PAUSED', kind: 'heartbeat', rrule: 'FREQ=DAILY;COUNT=1;BYHOUR=3;BYMINUTE=30', targetThreadId: 'chat-staging', createdAtIso: sgtIso('2026-08-01T12:29:40'), updatedAtIso: sgtIso('2026-08-01T12:29:40'), lastRunAtIso: sgtIso('2026-08-02T03:30:41') }),
      job({ id: 'job-booking', name: 'Audit the booking flow', prompt: 'Walk through booking up to payment, without paying.', rrule: 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=30;BYHOUR=1;BYMINUTE=20;BYSECOND=0;COUNT=1', cwd: folder, createdAtIso: sgtIso('2026-07-29T23:36:24'), updatedAtIso: sgtIso('2026-07-29T23:36:24'), lastRunAtIso: sgtIso('2026-07-30T01:20:01') }),
      job({ id: 'job-payment', name: 'Audit the payment flow', prompt: 'Pay the smallest fare once, keep the receipt.', rrule: 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=30;BYHOUR=0;BYMINUTE=50;BYSECOND=0;COUNT=1', cwd: folder, createdAtIso: sgtIso('2026-07-29T23:36:12'), updatedAtIso: sgtIso('2026-07-29T23:38:24'), lastRunAtIso: sgtIso('2026-07-30T00:50:01') }),
    ],
    runs: [
      run('job-radar', 'claude-radar-1', '2026-12-11T08:45:00', '2026-12-11T08:46:30'),
      run('job-radar', 'claude-radar-2', '2026-12-12T08:45:19', '2026-12-12T08:46:40'),
      run('job-3am', 'chat-3am', '2026-08-09T03:30:01', '2026-08-09T03:31:18'),
      run('job-4am', 'chat-4am', '2026-08-09T04:00:01', '2026-08-09T04:02:24'),
      run('job-staging', 'chat-staging', '2026-08-02T03:30:41', '2026-08-02T03:36:08'),
      run('job-booking', 'chat-booking', '2026-07-30T01:20:01', '2026-07-30T01:25:10'),
      run('job-payment', 'chat-payment', '2026-07-30T00:50:01', '2026-07-30T01:11:47'),
      run('job-gone', 'chat-gone', '2026-07-28T16:56:14', '2026-07-28T16:56:18'),
    ],
    proposals: [proposal('p1', 'pending'), proposal('p2', 'pending'), proposal('p3', 'pending'), proposal('p4', 'pending'), proposal('p5', 'accepted'), proposal('p6', 'dismissed')],
  }
}

/**
 * A CODEX_HOME with the old screen's file, and CodexUI's pieces as the bridge wires them on it, on a
 * fake clock: the to-dos, the scheduler with the task owner, a real chat mailbox and task follower
 * over fake chats, and todo_update whose new task chats are fakes. `start()` runs what the server's
 * start runs: the move, then the scheduler.
 */
async function setUp(t, { state, otherProcessRuns = false } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-automation-migration-')))
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true })
  })
  const home = join(directory, 'codex-home')
  const folder = join(directory, 'radar')
  await mkdir(home)
  await mkdir(folder)
  const files = {
    old: join(home, AUTOMATIONS_STATE_FILENAME),
    migrated: join(home, MIGRATED_AUTOMATIONS_FILENAME),
    todos: join(home, 'codexui-todos.json'),
    schedules: join(home, 'codexui-schedules.json'),
    lock: join(home, 'codexui-scheduler.lock'),
    notes: join(home, 'codexui-task-notes.json'),
  }
  const original = state === undefined ? JSON.stringify(oldState(folder)) : state
  if (original !== null) await writeFile(files.old, original)
  if (otherProcessRuns) await writeFile(files.lock, '4242\n')

  const clock = { now: sgt('2026-12-12T23:50:00') }
  const todos = new TodoStore({ stateFilePath: files.todos, now: () => new Date(clock.now) })
  const chats = { sent: [], starts: [], replying: new Set() }
  const rpc = async (method, params) => {
    if (method !== 'turn/start') return {}
    chats.sent.push({ threadId: params.threadId, text: params.input[0].text })
    return { turn: { id: `turn-mail-${String(chats.sent.length)}` } }
  }
  const published = []
  const tool = createTodoTool({
    store: todos,
    publish: () => {},
    readThreadCwd: async () => null,
    readChannels: async () => [],
    taskChats: {
      ready: async () => {},
      checkFolder: async (cwd) => cwd,
      start: async (input) => {
        chats.starts.push(input)
        return { threadId: `claude-run-${String(chats.starts.length)}`, turnId: `turn-run-${String(chats.starts.length)}` }
      },
      send: async () => {},
      chatTitle: async () => '',
    },
  })
  const mailbox = new ChatMailbox({ rpc, isReplying: (threadId) => chats.replying.has(threadId), settleDelayMs: 0, retryIntervalMs: 20 })
  const notes = new TaskNoteStore({ stateFilePath: files.notes })
  const follower = new TaskFollower({ todos, notes, mailbox, isWorking: (threadId) => chats.replying.has(threadId), chatsWaitingOnUser: async () => new Set(), publishTodos: () => {}, settleMs: 0 })
  const scheduler = new Scheduler({
    store: new ScheduleStore({ stateFilePath: files.schedules }),
    lease: createProcessLease(files.lock, { pid: 101, isAlive: (pid) => pid === 101 || (otherProcessRuns && pid === 4242) }),
    mailbox,
    todos,
    startTask: (input) => tool.startTask(input),
    publish: (method, params) => published.push({ method, params }),
    timeZone: () => SINGAPORE,
    now: () => clock.now,
    timers: { setTimeout: () => ({ unref() {} }), clearTimeout() {} },
    log: () => {},
  })
  const taskSchedules = createTaskSchedules({ scheduler, todos, publishTodos: () => {}, timeZone: () => SINGAPORE, now: () => clock.now })
  scheduler.addOwner(taskSchedules.owner)
  tool.useRepeats(taskSchedules.repeats)
  cleanups.push(async () => {
    follower.stop()
    mailbox.stop()
    scheduler.dispose()
    await Promise.race([scheduler.settled(), delay(500)])
  })
  await follower.start()
  await mailbox.start()

  const logs = []
  const publishedTodos = []
  const migrate = (options = {}) => migrateAutomations({
    codexHome: home,
    todos,
    scheduler,
    publishTodos: (list) => publishedTodos.push(list),
    timeZone: SINGAPORE,
    now: () => new Date(clock.now),
    log: (line) => logs.push(line),
    ...options,
  })
  /** What the server's start does: the move, then the scheduler. */
  const start = async () => {
    const moved = await migrate()
    await scheduler.start()
    return moved
  }
  const tickAt = async (wall) => {
    clock.now = sgt(wall)
    await scheduler.tick()
    await scheduler.settled()
  }
  const read = async (path) => readFile(path, 'utf8').catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error)))
  const emit = (notification) => {
    scheduler.handleNotification(notification)
    mailbox.handleNotification(notification)
    follower.handleNotification(notification)
  }
  return { directory, home, folder, files, original, clock, todos, chats, published, publishedTodos, scheduler, logs, migrate, start, tickAt, read, emit, notes }
}

const byId = (todos) => new Map(todos.map((todo) => [todo.id, todo]))

// ── The move ────────────────────────────────────────────────────────────────

test('the daily job becomes a task in Everything that repeats at 8:45 AM in a new chat each time, with its prompt, effort, alerts and folder, followed by nobody', async (t) => {
  const env = await setUp(t)
  const moved = await env.start()
  assert.deepEqual(moved.jobs.map((entry) => [entry.name, entry.outcome]), [
    ['Job radar daily summary', 'repeats'],
    ['Verify the 3 AM deploy', 'done'],
    ['Verify the 4 AM deploy', 'done'],
    ['Check the staging deploy', 'done'],
    ['Audit the booking flow', 'done'],
    ['Audit the payment flow', 'done'],
  ])

  const radar = byId(await env.todos.list()).get('job-radar')
  assert.deepEqual(radar, {
    id: 'job-radar',
    text: 'Job radar daily summary',
    note: "It runs daily at 8:45 AM, in a new chat each time, and each run's result waits here for you to look over. It moved here from Scheduled tasks.",
    createdAtIso: '2026-11-17T12:39:15.916Z',
    updatedAtIso: sgtIso('2026-12-12T23:50:00'),
    completedAtIso: null,
    threadId: null,
    cwd: env.folder,
    dueAtIso: null,
    suggestedByThreadId: null,
    follow: false,
    steps: [],
    updates: [],
    resources: [],
  }, 'in Everything, not started, its folder kept for its prompt\'s relative path, and nobody follows it')
  assert.equal(radar.note.includes('\n'), false, 'its note is one line')

  const snapshot = await env.scheduler.read()
  assert.equal(snapshot.schedules.length, 1)
  const [schedule] = snapshot.schedules
  const movedAt = sgtIso('2026-12-12T23:50:00')
  assert.deepEqual(
    { owner: schedule.owner, rule: schedule.rule, enabled: schedule.enabled, chat: schedule.chat, prompt: schedule.prompt, effort: schedule.effort, notify: schedule.notify, ruleStartIso: schedule.ruleStartIso, enabledAtIso: schedule.enabledAtIso },
    { owner: { kind: 'task', todoId: 'job-radar' }, rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }, enabled: true, chat: 'fresh', prompt: RADAR_PROMPT, effort: 'low', notify: 'always', ruleStartIso: movedAt, enabledAtIso: movedAt },
  )
  assert.equal(snapshot.nextRuns[schedule.id], sgtIso('2026-12-13T08:45:00'), 'next: tomorrow at 8:45 AM')

  // On the Tasks screen: quiet in Repeating, saying what it is and when it runs next, until a run leaves a line.
  const view = buildTasks({ todos: await env.todos.list(), cards: [], chatStatus: () => ({ state: 'started', update: '', unread: false, at: '' }), chatTitle: () => '', repeats: repeatTimings(snapshot), timeZone: SINGAPORE, scope: EVERYTHING_SCOPE, filter: 'all', now: env.clock.now })
  const [row] = view.sections[0].rows
  assert.deepEqual([view.sections[0].rows.length, row.title, row.stateLabel, row.update, row.todo.repeat.resting, row.todo.repeat.nextRun], [1, 'Job radar daily summary', '', 'Repeats daily at 8:45 AM', true, 'Next run tomorrow 8:45 AM'])
  assert.deepEqual(view.resolved.map((entry) => entry.title), ['Verify the 4 AM deploy', 'Verify the 3 AM deploy', 'Check the staging deploy', 'Audit the booking flow', 'Audit the payment flow'], 'the one-offs are resolved, newest first')
})

test('nothing runs at the move for what the job "missed"; at 8:45 AM its run starts a new chat at low effort, with no follower, no channel chat and no notes', async (t) => {
  const env = await setUp(t)
  await env.start()
  // Within the move's minute and right after it: today's 8:45 run was the old screen's.
  for (const wall of ['2026-12-12T23:50:30', '2026-12-12T23:51:00.050', '2026-12-13T08:44:00.050']) await env.tickAt(wall)
  assert.deepEqual([env.chats.starts.length, JSON.parse(await env.read(env.files.schedules)).runs], [0, []])

  await env.tickAt('2026-12-13T08:45:00.050')
  const [first] = JSON.parse(await env.read(env.files.schedules)).runs
  assert.deepEqual([first.status, first.number, first.threadId, first.turnId], ['started', 1, 'claude-run-1', 'turn-run-1'])
  assert.equal(env.chats.starts.length, 1, 'one chat starts: the run\'s own')
  const [start] = env.chats.starts
  assert.deepEqual([start.cwd, start.effort, start.name], [env.folder, 'low', 'Job radar daily summary'])
  const [part] = parseChatMail(start.message)
  assert.equal(part.kind, 'repeat')
  assert.deepEqual([part.repeat.todoId, part.repeat.when, part.repeat.run], ['job-radar', 'daily at 8:45 AM', 1])
  assert.ok(part.repeat.text.startsWith(`${RADAR_PROMPT}\n\n${REPEAT_RUN_FINISH}`), 'its prompt, then how its run finishes')
  const radar = byId(await env.todos.list()).get('job-radar')
  assert.deepEqual([radar.threadId, radar.suggestedByThreadId, radar.follow, radar.completedAtIso], ['claude-run-1', null, false, null], 'started, followed by nobody')

  // The run's reply alerts under its own title, as the old job did; no chat hears of it.
  const params = completed('claude-run-1', 'turn-run-1', 'Three new roles since yesterday.').params
  env.emit({ method: 'turn/completed', params })
  assert.deepEqual(params.codexuiRun, { notify: 'always', title: 'Repeat · Job radar daily summary' })
  await env.scheduler.settled()
  await delay(40)
  assert.deepEqual([env.chats.sent, await env.notes.ready()], [[], []], 'no [Task] note goes anywhere')
})

test('each one-off that is over becomes a done to-do: when it last ran, the start of its prompt, and its last run\'s chat', async (t) => {
  const env = await setUp(t)
  await env.start()
  const todos = byId(await env.todos.list())
  const done = (id) => {
    const todo = todos.get(id)
    return { note: todo.note, completedAtIso: todo.completedAtIso, completedBy: todo.completedBy, threadId: todo.threadId, resources: todo.resources, follow: todo.follow }
  }
  assert.deepEqual(done('job-3am'), {
    note: 'It last ran Sun 9 Aug, 3:30 AM, before it moved here from Scheduled tasks. Each run was asked:\n\nCheck the 3 AM deploy finished and the site answers.',
    completedAtIso: sgtIso('2026-08-09T03:31:18'),
    completedBy: undefined,
    threadId: null,
    resources: [{ label: null, detail: 'Its last run, Sun 9 Aug, 3:30 AM', link: { kind: 'chat', target: 'chat-3am' } }],
    follow: false,
  }, 'done when its last run ended, by nobody named')
  assert.deepEqual(done('job-staging').resources, [{ label: null, detail: 'Its last run, Sun 2 Aug, 3:30 AM', link: { kind: 'chat', target: 'chat-staging' } }], 'a job that ran in a chat links that chat')

  const long = todos.get('job-4am').note
  const [line, prompt] = long.split('\n\n')
  assert.equal(line, 'It last ran Sun 9 Aug, 4:00 AM, before it moved here from Scheduled tasks. Each run was asked:')
  assert.ok(prompt.length <= 1000 && prompt.endsWith('…') && LONG_PROMPT.startsWith(prompt.slice(0, -1).trimEnd()), 'the first 1,000 characters of its prompt, cut at a word')
  assert.deepEqual(['job-booking', 'job-payment'].map((id) => todos.get(id).completedAtIso), [sgtIso('2026-07-30T01:25:10'), sgtIso('2026-07-30T01:11:47')])
  assert.equal(todos.size, 6, 'proposals become nothing')
})

test('the old file is renamed, and one log line names what moved, never a prompt; a second start does nothing', async (t) => {
  const env = await setUp(t)
  await env.start()
  assert.equal(await env.read(env.files.old), null)
  assert.equal(await env.read(env.files.migrated), env.original, 'kept whole beside the rest, to roll back to')
  assert.equal(env.logs.length, 1)
  assert.equal(env.logs[0], '[schedules] Moved 6 scheduled tasks onto tasks: "Job radar daily summary" repeats daily at 8:45 AM; done: "Verify the 3 AM deploy", "Verify the 4 AM deploy", "Check the staging deploy", "Audit the booking flow", "Audit the payment flow". Left 4 pending proposals and 8 runs in codexui-automations.migrated.json.')
  for (const prompt of [RADAR_PROMPT, LONG_PROMPT, 'A prompt nobody confirmed.']) assert.equal(env.logs[0].includes(prompt.slice(0, 20)), false)
  assert.equal(env.publishedTodos.length, 1, 'open pages hear of the new to-dos once')

  const before = { todos: await env.read(env.files.todos), schedules: await env.read(env.files.schedules) }
  assert.equal(await env.migrate(), null, 'nothing to move')
  assert.deepEqual({ todos: await env.read(env.files.todos), schedules: await env.read(env.files.schedules) }, before)
  assert.equal(env.logs.length, 1, 'and nothing to say')
})

test('a move cut short finishes at the next start, adding nothing twice', async (t) => {
  const env = await setUp(t)
  const failing = {
    ownsSchedules: () => env.scheduler.ownsSchedules(),
    read: () => env.scheduler.read(),
    create: async () => { throw new Error('The disk is full.') },
  }
  await assert.rejects(env.migrate({ scheduler: failing }), { message: 'The disk is full.' })
  assert.equal(await env.read(env.files.old), env.original, 'the old file stays until everything moved')
  assert.equal((await env.todos.list()).length, 1, 'the daily task was added before its schedule failed')

  const moved = await env.start()
  assert.equal(moved.jobs.length, 6)
  assert.deepEqual((await env.todos.list()).map((todo) => todo.id).sort(), ['job-3am', 'job-4am', 'job-booking', 'job-payment', 'job-radar', 'job-staging'])
  assert.equal((await env.scheduler.read()).schedules.length, 1)
  // Put back by hand and moved once more: still one of each, and the earlier copy is kept.
  await writeFile(env.files.old, env.original)
  await env.migrate()
  assert.equal((await env.todos.list()).length, 6)
  assert.equal((await env.scheduler.read()).schedules.length, 1)
  assert.equal((await readdir(env.home)).filter((name) => name.startsWith('codexui-automations.migrated')).length, 2)
})

test('the dry run prints the plan, names and counts only, and writes nothing', async (t) => {
  const env = await setUp(t)
  const listing = async () => Promise.all((await readdir(env.home)).sort().map(async (name) => [name, (await stat(join(env.home, name))).mtimeMs, await env.read(join(env.home, name))]))
  const before = await listing()
  const text = await dryRunAutomationMigration(env.home, new Date(env.clock.now))
  assert.deepEqual(await listing(), before, 'every file as it was')
  assert.deepEqual(text.split('\n'), [
    `Dry run on ${env.home}, on Asia/Singapore time; nothing was written.`,
    '6 scheduled tasks to move:',
    '- "Job radar daily summary": a task in Everything that repeats daily at 8:45 AM, a new chat each run, effort low, alerts always, its prompt kept, in its folder, no chat following it.',
    '- "Verify the 3 AM deploy": a done to-do in Resolved, its last run\'s chat linked.',
    '- "Verify the 4 AM deploy": a done to-do in Resolved, its last run\'s chat linked.',
    '- "Check the staging deploy": a done to-do in Resolved, its last run\'s chat linked.',
    '- "Audit the booking flow": a done to-do in Resolved, its last run\'s chat linked.',
    '- "Audit the payment flow": a done to-do in Resolved, its last run\'s chat linked.',
    'Left behind: 4 pending proposals and 8 past runs, in codexui-automations.migrated.json.',
  ])
  for (const prompt of [RADAR_PROMPT, LONG_PROMPT]) assert.equal(text.includes(prompt.slice(0, 20)), false, 'no prompt')
  assert.equal(text.includes(env.folder), false, 'no folder')
  assert.equal(await dryRunAutomationMigration(join(env.directory, 'empty')), `No ${AUTOMATIONS_STATE_FILENAME} in ${join(env.directory, 'empty')}: nothing to move.`)
})

test('a damaged old file is reported and left alone, and the scheduler starts all the same; a missing one says nothing', async (t) => {
  const env = await setUp(t, { state: '{"tasks": [' })
  assert.equal(await env.start(), null)
  assert.deepEqual(env.logs, [`[schedules] ${AUTOMATIONS_STATE_FILENAME} can't be read, so its scheduled tasks weren't moved: it is not JSON the Scheduled tasks screen wrote. Fix it or move it aside.`])
  assert.equal(await env.read(env.files.old), '{"tasks": [')
  assert.deepEqual([await env.todos.list(), await env.read(env.files.migrated)], [[], null])
  assert.match(await env.read(env.files.lock), /^101\n$/u, 'the scheduler runs')
  assert.match(await dryRunAutomationMigration(env.home), /can't be read, so nothing would move: it is not JSON the Scheduled tasks screen wrote\.$/u)

  const missing = await setUp(t, { state: null })
  assert.equal(await missing.start(), null)
  assert.deepEqual([missing.logs, await missing.todos.list()], [[], []])
})

test('while another CodexUI process runs the schedules, this one moves nothing: that one does', async (t) => {
  const env = await setUp(t, { otherProcessRuns: true })
  assert.equal(await env.migrate(), null)
  assert.deepEqual(env.logs, ['[schedules] Another CodexUI process runs the schedules here; it moves the old scheduled tasks.'])
  assert.deepEqual([await env.todos.list(), await env.read(env.files.old)], [[], env.original])
})

test('a paused repeat moves switched off, a repeat in a chat moves into that chat, a one-off still to come keeps its time, and a schedule the scheduler refuses becomes a to-do saying why', async (t) => {
  const folder = '/Users/you/project'
  const state = {
    tasks: [
      job({ id: 'job-paused', name: 'Weekly report', prompt: 'Write the weekly report.', status: 'PAUSED', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0', cwd: folder, reasoningEffort: 'medium', notificationPolicy: 'failure', createdAtIso: sgtIso('2026-11-01T09:00:00') }),
      job({ id: 'job-chat', name: 'Nudge the inbox chat', prompt: 'Anything new since this morning?', kind: 'heartbeat', targetThreadId: 'chat-inbox', rrule: 'FREQ=DAILY;BYHOUR=17;BYMINUTE=0', createdAtIso: sgtIso('2026-11-02T09:00:00') }),
      job({ id: 'job-soon', name: 'Renew the certificate', prompt: 'Renew the TLS certificate.', scheduleType: 'once', runAtIso: '2026-12-20T10:00:00+08:00', nextRunAtIso: sgtIso('2026-12-20T10:00:00'), cwd: folder, createdAtIso: sgtIso('2026-12-01T09:00:00') }),
      job({ id: 'job-minute', name: 'Poll the queue', prompt: 'Poll the queue.', rrule: 'FREQ=MINUTELY;INTERVAL=5', cwd: folder, createdAtIso: sgtIso('2026-12-01T09:00:00') }),
    ],
    runs: [],
    proposals: [],
  }
  const env = await setUp(t, { state: JSON.stringify(state) })
  const moved = await env.start()
  assert.deepEqual(moved.jobs.map((entry) => [entry.name, entry.outcome, entry.when]), [
    ['Weekly report', 'repeats', 'every Monday at 9:00 AM'],
    ['Nudge the inbox chat', 'repeats', 'daily at 5:00 PM'],
    ['Renew the certificate', 'repeats', 'once, on Sun 20 Dec, 10:00 AM'],
    ['Poll the queue', 'refused', ''],
  ])
  const todos = byId(await env.todos.list())
  const schedules = new Map((await env.scheduler.read()).schedules.map((schedule) => [schedule.owner.todoId, schedule]))
  const shape = (id) => {
    const schedule = schedules.get(id)
    return schedule && [schedule.enabled, schedule.chat, schedule.effort, schedule.notify, schedule.rule]
  }
  assert.deepEqual(shape('job-paused'), [false, 'fresh', 'medium', 'failure', { kind: 'repeat', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0' }])
  assert.equal(todos.get('job-paused').note, "It runs every Monday at 9:00 AM, in a new chat each time, and each run's result waits here for you to look over. It moved here from Scheduled tasks. Its repeat is off, as the job was paused.")
  assert.deepEqual(shape('job-chat'), [true, 'same', null, 'always', { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=17;BYMINUTE=0' }], 'a chat that exists keeps its own effort')
  assert.deepEqual([todos.get('job-chat').threadId, Boolean(todos.get('job-chat').completedAtIso)], ['chat-inbox', true], 'its chat is the task\'s, and it waits done for its first run')
  assert.deepEqual(shape('job-soon'), [true, 'fresh', 'xhigh', 'always', { kind: 'once', atIso: sgtIso('2026-12-20T10:00:00') }])
  assert.equal(schedules.has('job-minute'), false)
  assert.deepEqual([todos.get('job-minute').completedAtIso, todos.get('job-minute').note], [null, "Its schedule couldn't move here from Scheduled tasks: Runs must be at least an hour apart. Setting a repeat that runs it again is yours to do. Each run was asked:\n\nPoll the queue."])
})

test('TodoStore.importTodo adds a to-do with the id and times it had, once', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-import-todo-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json'), now: () => new Date(sgt('2026-12-12T23:50:00')) })
  const heard = []
  store.subscribe((change) => heard.push([change.before, change.after?.id, change.actorThreadId]))
  const input = { id: 'job-1', text: 'Verify the deploy', note: 'Moved.', cwd: null, dueAtIso: null, createdAtIso: sgtIso('2026-08-01T09:00:00'), completedAtIso: sgtIso('2026-08-02T09:00:00'), threadId: null }
  const first = await store.importTodo(input)
  assert.deepEqual([first.added, first.todo.id, first.todo.createdAtIso, first.todo.completedAtIso, 'completedBy' in first.todo, first.todo.follow], [true, 'job-1', sgtIso('2026-08-01T09:00:00'), sgtIso('2026-08-02T09:00:00'), false, false])
  const again = await store.importTodo({ ...input, text: 'Something else' })
  assert.deepEqual([again.added, again.todo], [false, first.todo], 'the one there stays as it is')
  assert.deepEqual(heard, [[null, 'job-1', null]])
})

test('the server moves the old scheduled tasks as it starts, and starts the scheduler after, whatever came of the move', async () => {
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  const shared = source.slice(source.indexOf('function getSharedBridgeState()'), source.indexOf('export function createCodexBridgeMiddleware()'))
  const move = shared.indexOf('void migrateAutomations({')
  assert.notEqual(move, -1)
  assert.match(shared.slice(move), /^void migrateAutomations\(\{[\s\S]*?\}\)\n\s+\.catch\([^\n]+\)\n\s+\.then\(\(\) => scheduler\.start\(\)\)/u)
  assert.equal(shared.indexOf('scheduler.start()'), shared.indexOf('.then(() => scheduler.start())') + '.then(() => '.length, 'the scheduler starts there and nowhere else')
})
