import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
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
  createTaskSchedules,
  createScheduleRoutes,
  SCHEDULES_UPDATED_METHOD,
  TODOS_UPDATED_METHOD,
} = await loadModules(
  '../src/server/scheduler.ts',
  '../src/server/schedules.ts',
  '../src/server/processLease.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/taskSchedules.ts',
  '../src/server/scheduleRoutes.ts',
  '../src/types/schedules.ts',
  '../src/api/chatTasks.ts',
)

const SINGAPORE = 'Asia/Singapore'
const EVERYTHING_CHAT = 'claude-everything'
const CLAUDE_SIGNED_OUT = "Claude isn't signed in on this computer. Sign in under Accounts, then try again."

/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'. */
const sgt = (wall) => Date.parse(`${wall}+08:00`)
const sgtIso = (wall) => new Date(sgt(wall)).toISOString()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
 * The scheduler with task repeats, the real todo_update tool, and the schedule routes on a loopback
 * port, as the bridge wires them, on scratch files and a fake clock. New task chats start only
 * while `claude.signedIn` holds, as on a computer where Claude is signed out.
 */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-schedule-routes-')))
  // node:test runs after-hooks in the order they were added, so one hook stops everything the test
  // started, newest first, before the folder its state files live in is removed.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true })
  })
  const clock = { now: sgt('2026-12-14T08:00:00') }
  const files = { schedules: join(directory, 'codexui-schedules.json'), lock: join(directory, 'codexui-scheduler.lock'), todos: join(directory, 'codexui-todos.json') }
  const todos = new TodoStore({ stateFilePath: files.todos, now: () => new Date(clock.now) })
  const published = []
  const claude = { signedIn: true, starts: [] }
  const tool = createTodoTool({
    store: todos,
    publish: (list) => published.push({ method: TODOS_UPDATED_METHOD, params: { todos: list } }),
    readThreadCwd: async () => directory,
    readChannels: async () => [],
    taskChats: {
      ready: async () => {
        if (!claude.signedIn) throw new Error(CLAUDE_SIGNED_OUT)
      },
      checkFolder: async (cwd) => cwd,
      start: async (input) => {
        claude.starts.push(input)
        return { threadId: `claude-run-${String(claude.starts.length)}`, turnId: `turn-run-${String(claude.starts.length)}` }
      },
      send: async () => {},
      chatTitle: async () => '',
    },
  })
  const mailbox = new ChatMailbox({ rpc: async () => ({ turn: { id: 'turn-mail' } }), isReplying: () => false, settleDelayMs: 0, retryIntervalMs: 20 })
  const scheduler = new Scheduler({
    store: new ScheduleStore({ stateFilePath: files.schedules }),
    lease: createProcessLease(files.lock, { pid: 101, isAlive: () => true }),
    mailbox,
    todos,
    startTask: (input) => tool.startTask(input),
    publish: (method, params) => published.push({ method, params }),
    timeZone: () => SINGAPORE,
    now: () => clock.now,
    timers: { setTimeout: () => ({ unref() {} }), clearTimeout() {} },
    log: () => {},
  })
  const taskSchedules = createTaskSchedules({
    scheduler,
    todos,
    channelChat: async () => EVERYTHING_CHAT,
    publishTodos: (list) => published.push({ method: TODOS_UPDATED_METHOD, params: { todos: list } }),
    timeZone: () => SINGAPORE,
    now: () => clock.now,
  })
  scheduler.addOwner(taskSchedules.owner)
  tool.useRepeats(taskSchedules.repeats)
  cleanups.push(async () => {
    mailbox.stop()
    scheduler.dispose()
    await Promise.race([scheduler.settled(), delay(500)])
  })
  await mailbox.start()
  await scheduler.start()

  const route = createScheduleRoutes({ scheduler, repeats: taskSchedules.page })
  const server = createServer((req, res) => {
    route(req, res, new URL(req.url, 'http://localhost')).then(
      (handled) => {
        if (handled) return
        res.statusCode = 404
        res.end(JSON.stringify({ unhandled: true }))
      },
      (error) => {
        res.statusCode = 500
        res.end(JSON.stringify({ error: error.message }))
      },
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const origin = `http://127.0.0.1:${String(server.address().port)}`
  const call = async (method, path, body) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
  const task = async (text, fields = {}) => (await todos.create({ text, note: null, cwd: directory, dueAtIso: null, ...fields })).todo
  const runs = async () => JSON.parse(await readFile(files.schedules, 'utf8')).runs
  const events = () => published.filter((entry) => entry.method === SCHEDULES_UPDATED_METHOD)
  return { clock, todos, tool, claude, scheduler, call, task, runs, events }
}

test("a task's repeat is read and set over HTTP as todo_update repeat sets it, its rule checked, and every change published", async (t) => {
  const env = await setUp(t)
  const jobs = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  const path = `/codex-api/todos/${jobs.id}/repeat`

  assert.deepEqual(await env.call('GET', path), { status: 200, body: { data: { todoId: jobs.id, schedule: null, when: '', nextIso: null } } })
  assert.deepEqual(await env.call('GET', '/codex-api/todos/td-gone/repeat'), { status: 404, body: { error: 'This task no longer exists.' } })
  for (const [body, error] of [
    [{ every: 'day', at: '25:00' }, 'at is a time such as "08:45" or "8:45 AM", not "25:00".'],
    [{ rule: 'FREQ=MINUTELY;INTERVAL=30' }, 'Runs must be at least an hour apart.'],
    [{ every: 'week', on: 'someday' }, 'on is a day such as "mon", or days such as "mon, thu"; not "someday".'],
    ['not json', 'repeat is { every, at, on, chat, prompt }, an RRULE, or null to stop it.'],
  ]) assert.deepEqual(await env.call('PUT', path, body), { status: 400, body: { error } }, JSON.stringify(body))
  assert.deepEqual((await env.scheduler.read()).schedules, [], 'nothing was saved')

  const set = await env.call('PUT', path, { every: 'day', at: '08:45', chat: 'fresh', prompt: 'List the roles posted since the last run.' })
  assert.equal(set.status, 200)
  const { schedule } = set.body.data
  assert.deepEqual(set.body.data, { todoId: jobs.id, schedule, when: 'daily at 8:45 AM', nextIso: sgtIso('2026-12-14T08:45:00') })
  assert.deepEqual(
    [schedule.owner, schedule.rule, schedule.chat, schedule.prompt, schedule.enabled],
    [{ kind: 'task', todoId: jobs.id }, { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }, 'fresh', 'List the roles posted since the last run.', true],
  )
  assert.deepEqual(env.events().at(-1).params.snapshot, await env.scheduler.read(), 'open pages hear of it')
  assert.deepEqual(JSON.parse(await env.tool.run(EVERYTHING_CHAT, { action: 'list' }, 'turn-x')).todos[0].repeat, { when: 'daily at 8:45 AM', chat: 'fresh', next: 'Mon 14 Dec, 8:45 AM' }, "todo_update list reads the page's change")

  // The tool's change and the page's are one: each keeps what the other leaves out.
  await env.tool.run(EVERYTHING_CHAT, { action: 'repeat', todoId: jobs.id, repeat: { every: 'weekday' } }, 'turn-x')
  const weekdays = (await env.call('GET', path)).body.data
  assert.deepEqual([weekdays.when, weekdays.schedule.chat, weekdays.schedule.prompt], ['every weekday at 8:45 AM', 'fresh', 'List the roles posted since the last run.'])
  const changed = (await env.call('PUT', path, { every: 'week', on: 'mon, thu', at: '9:00 AM', chat: 'same', prompt: '' })).body.data
  assert.deepEqual([changed.when, changed.schedule.chat, changed.schedule.prompt, changed.schedule.id], ['every Monday and Thursday at 9:00 AM', 'same', null, schedule.id], 'an empty prompt goes back to the brief')

  const stopped = await env.call('PUT', path, null)
  assert.deepEqual(stopped, { status: 200, body: { data: { todoId: jobs.id, schedule: null, when: '', nextIso: null } } })
  assert.deepEqual([(await env.scheduler.read()).schedules, await env.runs()], [[], []])
  assert.equal(env.events().at(-1).params.snapshot.schedules.length, 0)
  assert.deepEqual(await env.call('PUT', '/codex-api/todos/td-gone/repeat', { every: 'day' }), { status: 404, body: { error: 'This task no longer exists.' } })
  assert.deepEqual(await env.call('DELETE', path), { status: 404, body: { unhandled: true } })
})

test("Run now starts a task's repeat at once, refuses while its run goes and for a task that doesn't repeat; a failed start reads plainly", async (t) => {
  const env = await setUp(t)
  const jobs = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  const run = `/codex-api/todos/${jobs.id}/repeat/run`
  assert.deepEqual(await env.call('POST', run), { status: 404, body: { error: "This task doesn't repeat, so it has no run to start." } })
  await env.call('PUT', `/codex-api/todos/${jobs.id}/repeat`, { every: 'day', at: '09:00', chat: 'fresh' })
  env.clock.now = sgt('2026-12-14T14:37:00')

  const first = await env.call('POST', run)
  assert.equal(first.status, 200)
  assert.deepEqual(
    [first.body.data.run.trigger, first.body.data.run.number, first.body.data.run.occurrenceIso, first.body.data.repeat.when],
    ['manual', 1, sgtIso('2026-12-14T14:37:00'), 'daily at 9:00 AM'],
  )
  await env.scheduler.settled()
  assert.deepEqual((await env.runs()).map((entry) => [entry.status, entry.threadId]), [['started', 'claude-run-1']])
  assert.deepEqual(await env.call('POST', run), { status: 409, body: { error: 'Its last run is still going.' } })
  assert.deepEqual(await env.call('GET', run), { status: 404, body: { unhandled: true } })

  // Claude signed out: the run is claimed, then fails with words the run list can show as they are.
  env.scheduler.handleNotification({ method: 'turn/completed', params: { threadId: 'claude-run-1', turn: { id: 'turn-run-1', status: 'completed' } } })
  await env.scheduler.settled()
  env.claude.signedIn = false
  env.clock.now = sgt('2026-12-14T15:02:00')
  const second = await env.call('POST', run)
  assert.equal(second.body.data.run.number, 2)
  await eventually(async () => assert.deepEqual((await env.runs()).map((entry) => [entry.number, entry.status, entry.reason]), [[1, 'finished', ''], [2, 'failed', CLAUDE_SIGNED_OUT]]))
})

test("the schedules' settings are read and set over HTTP: chat offers stay off until switched on", async (t) => {
  const env = await setUp(t)
  assert.deepEqual(await env.call('GET', '/codex-api/schedules/settings'), { status: 200, body: { data: { chatOffers: false } } })
  assert.deepEqual(await env.call('PUT', '/codex-api/schedules/settings', { chatOffers: 'yes' }), { status: 400, body: { error: 'chatOffers is true or false.' } })
  assert.deepEqual(await env.call('PUT', '/codex-api/schedules/settings', 'not json'), { status: 400, body: { error: 'Send the settings as a JSON object.' } })
  assert.deepEqual(await env.call('PUT', '/codex-api/schedules/settings', { chatOffers: true }), { status: 200, body: { data: { chatOffers: true } } })
  assert.equal(env.events().at(-1).params.snapshot.settings.chatOffers, true, 'open pages hear of it')
  assert.match(await env.tool.description(), /every morning/u, 'chats may offer to repeat work now')
  assert.deepEqual(await env.call('PUT', '/codex-api/schedules/settings', { chatOffers: false }), { status: 200, body: { data: { chatOffers: false } } })
  assert.deepEqual(await env.call('POST', '/codex-api/schedules/settings', { chatOffers: true }), { status: 404, body: { unhandled: true } })
})

test('GET /codex-api/schedules carries the home time zone and when each switched-on schedule runs next', async (t) => {
  const env = await setUp(t)
  const jobs = await env.task('Check the job boards', { suggestedByThreadId: EVERYTHING_CHAT })
  const plants = await env.task('Water the plants', { suggestedByThreadId: EVERYTHING_CHAT })
  const daily = (await env.call('PUT', `/codex-api/todos/${jobs.id}/repeat`, { every: 'day', at: '08:45' })).body.data.schedule
  const weekly = (await env.call('PUT', `/codex-api/todos/${plants.id}/repeat`, { every: 'week', on: 'wed', at: '18:00' })).body.data.schedule

  const { status, body } = await env.call('GET', '/codex-api/schedules')
  assert.equal(status, 200)
  assert.deepEqual(body.data, await env.scheduler.read())
  assert.equal(body.data.timeZone, SINGAPORE)
  assert.deepEqual(body.data.nextRuns, { [daily.id]: sgtIso('2026-12-14T08:45:00'), [weekly.id]: sgtIso('2026-12-16T18:00:00') })

  // A run moves its schedule's next one on; a schedule switched off has none.
  env.clock.now = sgt('2026-12-14T08:45:00.050')
  await env.scheduler.tick()
  await env.scheduler.settled()
  assert.equal(env.events().at(-1).params.snapshot.nextRuns[daily.id], sgtIso('2026-12-15T08:45:00'), 'the claim publishes the next run')
  await env.scheduler.update(weekly.id, { enabled: false })
  assert.deepEqual(Object.keys((await env.call('GET', '/codex-api/schedules')).body.data.nextRuns), [daily.id])
  assert.deepEqual(await env.call('POST', '/codex-api/schedules'), { status: 404, body: { unhandled: true } })
})

test('the bridge serves the schedule routes, with the task repeats the tool uses', async () => {
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  assert.match(source, /taskRepeats: taskSchedules\.page,/u)
  assert.match(source, /const handleScheduleRoute = createScheduleRoutes\(\{ scheduler: shared\.scheduler, repeats: shared\.taskRepeats \}\)/u)
  assert.match(source, /if \(await handleScheduleRoute\(req, res, url\)\) return/u)
  assert.ok(source.indexOf('todoTool.useRepeats(taskSchedules.repeats)') > source.indexOf('const taskSchedules = createTaskSchedules('), 'one task schedules for the tool and the page')
  assert.doesNotMatch(source, /url\.pathname === '\/codex-api\/schedules'/u, 'GET /codex-api/schedules is served by the routes alone')
})
