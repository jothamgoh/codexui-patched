import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Bundled to a file under output/ so external packages resolve from node_modules.
const bundleDir = fileURLToPath(new URL('../output/test-bundles/', import.meta.url))
async function loadModule(path) {
  const outfile = join(bundleDir, `${path.split('/').at(-1).replace(/\.ts$/u, '')}-scheduler-${process.pid}.mjs`)
  await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    outfile,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    packages: 'external',
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    await rm(outfile, { force: true })
  }
}

const { createNotificationScheduler } = await loadModule('../src/server/notificationScheduler.ts')
const { createTelegramTurnNotifier } = await loadModule('../src/server/telegramTurnNotifier.ts')

/** A wall-clock time in Singapore, the default schedule zone. */
const sgt = (time, day = '2026-12-13') => Date.parse(`${day}T${time.length === 5 ? `${time}:00` : time}+08:00`)

/** Timers that only run when the test fires them. */
function manualTimers() {
  const armed = []
  return {
    armed,
    setTimeout(callback, delayMs) {
      const timer = { callback, delayMs, cleared: false, unref() {} }
      armed.push(timer)
      return timer
    },
    clearTimeout(timer) { timer.cleared = true },
    /**
     * Runs the newest timer and waits for the check it starts. The scheduler re-arms only once its
     * check, state write included, has finished, so waiting for the next timer doesn't depend on how
     * fast the disk is (a fixed number of event-loop turns was too short on CI).
     */
    async fire() {
      const timer = armed.at(-1)
      assert.ok(timer && !timer.cleared, 'a timer is armed')
      const before = armed.length
      timer.callback()
      for (let waited = 0; armed.length === before && waited < 5_000; waited += 5) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      assert.ok(armed.length > before, 'the check finished and re-armed the timer')
    },
  }
}

/**
 * Schedulers on one state file in a temporary folder, with a settable clock, recorded sends and
 * timers that never fire on their own. `open()` again is a server restart.
 */
async function setUp(t, { inputs = { todos: [], needsYou: 0, unread: 3 }, titles = {}, state } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-schedule-'))
  const stateFilePath = join(directory, 'codexui-notification-schedule.json')
  if (state) await writeFile(stateFilePath, JSON.stringify(state))
  const harness = {
    now: sgt('07:00'),
    inputs,
    sent: [],
    logs: [],
    stateFilePath,
    scheduler: null,
    timers: null,
    /** What the scheduler reads while it puts the brief together. */
    onReadInputs: () => undefined,
    open() {
      harness.scheduler?.dispose()
      harness.timers = manualTimers()
      harness.scheduler = createNotificationScheduler({
        stateFilePath,
        readBriefInputs: async () => {
          harness.onReadInputs()
          return harness.inputs
        },
        readChatTitles: async () => titles,
        send: async (push) => { harness.sent.push(push) },
        now: () => harness.now,
        timers: harness.timers,
        log: (line) => harness.logs.push(line),
      })
      return harness.scheduler
    },
    /** Moves the clock and runs one check, as the minute timer does. */
    async checkAt(at) {
      harness.now = at
      await harness.scheduler.check()
    },
    async saved() {
      return JSON.parse(await readFile(stateFilePath, 'utf8'))
    },
  }
  harness.open()
  t.after(async () => {
    harness.scheduler?.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  return harness
}

const chatPush = (threadId, kind = 'finished', atIso = '2026-12-12T17:00:00Z') =>
  ({ id: `${threadId}:turn`, kind, title: `Chat ${threadId}`, url: `/#/thread/${threadId}`, atIso, threadId })
const alertPush = { id: 'codexui-claude-sign-in', kind: 'alert', title: 'Claude sign-in expired', url: '/#/', atIso: '2026-12-12T18:00:00Z' }
const quietState = (briefEnabled = true) => ({
  schedule: { timeZone: 'Asia/Singapore', morningBrief: { enabled: briefEnabled, time: '08:00' }, quietHours: { enabled: true, from: '23:00', to: '08:00' } },
})

// --- The morning brief -----------------------------------------------------------------------

test('the brief goes out at 08:00 once, and a restart later that morning does not repeat it', async (t) => {
  const harness = await setUp(t)
  await harness.checkAt(sgt('07:59'))
  assert.equal(harness.sent.length, 0)
  await harness.checkAt(sgt('08:00'))
  await harness.checkAt(sgt('08:01'))
  assert.deepEqual(harness.sent, [{ title: 'Good morning', body: '3 unread', url: '/#/?activity=all', tag: 'codexui-morning-brief' }])
  assert.equal((await harness.saved()).lastBriefDate, '2026-12-13', 'the date is saved next to the other state')

  harness.open()
  await harness.checkAt(sgt('08:30'))
  assert.equal(harness.sent.length, 1, 'restarted at 08:30, it remembers this morning')
  await harness.checkAt(sgt('07:59', '2026-12-14'))
  await harness.checkAt(sgt('08:00', '2026-12-14'))
  assert.equal(harness.sent.length, 2, 'and sends again the next morning')
})

test('a server down at 08:00 catches up once when it starts before noon, and not after', async (t) => {
  const late = await setUp(t)
  await late.checkAt(sgt('09:30'))
  await late.checkAt(sgt('09:31'))
  assert.equal(late.sent.length, 1)

  const afterNoon = await setUp(t)
  await afterNoon.checkAt(sgt('12:30'))
  assert.equal(afterNoon.sent.length, 0)
})

test('with nothing to say no brief goes out, and none later that day', async (t) => {
  const harness = await setUp(t, { inputs: { todos: [], needsYou: 0, unread: 0 } })
  await harness.checkAt(sgt('08:00'))
  harness.inputs = { todos: [], needsYou: 0, unread: 4 }
  await harness.checkAt(sgt('08:05'))
  harness.open()
  await harness.checkAt(sgt('09:00'))
  assert.equal(harness.sent.length, 0)
  assert.match(harness.logs.join('\n'), /Nothing to say/u)
})

test('the timer first checks after the start delay, then at the start of every minute', async (t) => {
  const harness = await setUp(t)
  assert.equal(harness.timers.armed.length, 1)
  assert.equal(harness.timers.armed[0].delayMs, 30_000, 'it lets the chat backends start first')
  harness.now = sgt('07:59:30')
  await harness.timers.fire()
  assert.equal(harness.timers.armed.length, 2)
  assert.equal(harness.timers.armed[1].delayMs, 30_050, 'just after 08:00:00')
  harness.now = sgt('08:00:00.050')
  await harness.timers.fire()
  assert.equal(harness.sent.length, 1, 'the re-armed timer sent the brief at 08:00')
  assert.equal(harness.timers.armed[2].delayMs, 60_000, 'and checks again a minute later')
  harness.scheduler.dispose()
  assert.equal(harness.timers.armed[2].cleared, true, 'disposing stops the timer')
})

// --- Quiet hours ---------------------------------------------------------------------------------

test('quiet hours hold pushes and end with one summary of them', async (t) => {
  const harness = await setUp(t, { state: quietState(false), titles: { b: 'Fix the login bug' } })
  harness.now = sgt('22:59', '2026-12-12')
  assert.equal(harness.scheduler.isQuiet(), false)
  harness.now = sgt('23:30', '2026-12-12')
  assert.equal(harness.scheduler.isQuiet(), true)
  harness.scheduler.hold(chatPush('a'))
  harness.scheduler.hold(chatPush('a'))
  harness.scheduler.hold(chatPush('b', 'finished', '2026-12-12T18:00:00Z'))
  harness.scheduler.hold({ id: 'board-1', kind: 'board', title: 'Feature complete', url: '/#/board/x', atIso: '2026-12-12T19:00:00Z' })
  await harness.checkAt(sgt('03:00'))
  await harness.checkAt(sgt('07:59'))
  assert.equal(harness.sent.length, 0)
  await harness.checkAt(sgt('08:00'))
  await harness.checkAt(sgt('08:01'))
  assert.deepEqual(harness.sent, [{
    title: 'While you were away',
    body: '2 chats finished: Fix the login bug, Chat a · 1 board update',
    url: '/#/?activity=all',
    tag: 'codexui-away-summary',
  }])
  assert.deepEqual((await harness.saved()).held, [])
})

test('a brief due when quiet hours end stands for the held chats; only alerts still get a summary', async (t) => {
  const harness = await setUp(t, { state: quietState(true) })
  harness.now = sgt('01:00')
  harness.scheduler.hold(chatPush('a'))
  harness.scheduler.hold(alertPush)
  await harness.checkAt(sgt('08:00'))
  assert.deepEqual(harness.sent.map((push) => `${push.title} · ${push.body}`), [
    'Good morning · 3 unread',
    'While you were away · Claude sign-in expired',
  ], 'the brief first, then the alert it does not cover')
})

test('a push held while the brief is put together waits for the summary', async (t) => {
  const harness = await setUp(t, { state: { schedule: { ...quietState(true).schedule, morningBrief: { enabled: true, time: '07:30' } } } })
  harness.now = sgt('01:00')
  harness.scheduler.hold(chatPush('before'))
  harness.onReadInputs = () => harness.scheduler.hold(chatPush('during', 'finished', '2026-12-12T23:30:00Z'))
  await harness.checkAt(sgt('07:30'))
  assert.deepEqual(harness.sent.map((push) => push.title), ['Good morning'], 'the brief goes out during quiet hours')
  await harness.checkAt(sgt('08:00'))
  assert.deepEqual(harness.sent.map((push) => push.body), ['3 unread', '1 chat finished: Chat during'])
  assert.equal(harness.sent[1].url, '/#/thread/during', 'one held chat opens that chat')
})

test('held pushes survive a restart and go out when the server starts after quiet hours', async (t) => {
  const harness = await setUp(t, { state: quietState(false) })
  harness.now = sgt('01:00')
  harness.scheduler.hold(chatPush('a'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal((await harness.saved()).held.length, 1, 'saved as soon as it is held')
  harness.open()
  await harness.checkAt(sgt('09:30'))
  assert.deepEqual(harness.sent.map((push) => push.body), ['1 chat finished: Chat a'])
})

test('turning quiet hours off sends what they held at the next check', async (t) => {
  const harness = await setUp(t, { state: quietState(false) })
  harness.now = sgt('01:00')
  harness.scheduler.hold(chatPush('a'))
  const server = await serve(t, harness.scheduler)
  assert.equal((await server.put({ quietHours: { enabled: false } })).status, 200)
  assert.equal(harness.scheduler.isQuiet(), false)
  await harness.checkAt(sgt('01:01'))
  assert.equal(harness.sent.length, 1)
})

// --- The settings endpoints -------------------------------------------------------------------------

/** The scheduler's routes on a loopback port; anything they leave alone answers 404 `{ unhandled: true }`. */
async function serve(t, scheduler) {
  const server = createServer((req, res) => scheduler.handleRequest(req, res, () => {
    res.statusCode = 404
    res.end(JSON.stringify({ unhandled: true }))
  }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
  return {
    call,
    get: () => call('GET', '/codex-api/notifications/schedule'),
    put: (body) => call('PUT', '/codex-api/notifications/schedule', body),
  }
}

test('GET answers the defaults; PUT changes only what it names, is saved, and a restart reads it back', async (t) => {
  const harness = await setUp(t)
  const server = await serve(t, harness.scheduler)
  assert.deepEqual(await server.get(), {
    status: 200,
    body: { data: { timeZone: 'Asia/Singapore', morningBrief: { enabled: true, time: '08:00' }, quietHours: { enabled: false, from: '23:00', to: '08:00' } } },
  })
  const changed = await server.put({ morningBrief: { time: '07:15' }, quietHours: { enabled: true, from: '22:30' } })
  const expected = { timeZone: 'Asia/Singapore', morningBrief: { enabled: true, time: '07:15' }, quietHours: { enabled: true, from: '22:30', to: '08:00' } }
  assert.deepEqual(changed, { status: 200, body: { data: expected } })
  assert.deepEqual((await server.get()).body.data, expected)
  assert.deepEqual((await harness.saved()).schedule, expected)

  const restarted = await serve(t, harness.open())
  assert.deepEqual((await restarted.get()).body.data, expected)
})

test('PUT refuses bad input with 400 and keeps the settings; other methods and paths are not its own', async (t) => {
  const harness = await setUp(t)
  const server = await serve(t, harness.scheduler)
  const before = (await server.get()).body.data
  for (const [body, message] of [
    [{ morningBrief: { time: '8 o\'clock' } }, /morningBrief\.time must be a time/u],
    [{ quietHours: { from: '08:00' } }, /different start and end/u],
    [{ timeZone: 'Nowhere/Town' }, /IANA time zone/u],
    ['{not json', /JSON object/u],
  ]) {
    const answer = await server.put(body)
    assert.equal(answer.status, 400)
    assert.match(answer.body.error, message)
  }
  assert.deepEqual((await server.get()).body.data, before)
  assert.equal((await server.call('DELETE', '/codex-api/notifications/schedule')).status, 405)
  assert.deepEqual((await server.call('GET', '/codex-api/notifications/other')).body, { unhandled: true })
})

test('a damaged state file falls back on the defaults and is replaced on the next save', async (t) => {
  const harness = await setUp(t)
  await writeFile(harness.stateFilePath, '{ damaged')
  const server = await serve(t, harness.open())
  assert.equal((await server.get()).body.data.morningBrief.time, '08:00')
  assert.match(harness.logs.join('\n'), /not valid JSON/u)
  assert.equal((await server.put({ morningBrief: { enabled: false } })).status, 200)
  assert.equal((await harness.saved()).schedule.morningBrief.enabled, false)
})

// --- Channels -----------------------------------------------------------------------------------------

test('Telegram sends a scheduled message with its link only while its alerts are on', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-schedule-telegram-'))
  const names = ['CODEX_HOME', 'CODEXUI_TELEGRAM_BOT_TOKEN', 'CODEXUI_TELEGRAM_CHAT_ID', 'CODEXUI_PUBLIC_BASE_URL', 'CODEXUI_TELEGRAM_NOTIFICATIONS', 'CODEXUI_BASE_URL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'MY_TELEGRAM_CHAT_ID', 'PUBLIC_BASE_URL', 'PUBLIC_URL']
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  const realFetch = globalThis.fetch
  const requests = []
  // No real message leaves: fetch is replaced and the bot token is made up.
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) })
    return new Response('{}', { status: 200 })
  }
  for (const name of names) delete process.env[name]
  Object.assign(process.env, { CODEX_HOME: directory, CODEXUI_TELEGRAM_BOT_TOKEN: 'test-token', CODEXUI_TELEGRAM_CHAT_ID: '42', CODEXUI_PUBLIC_BASE_URL: 'https://agents.example.test' })
  t.after(async () => {
    globalThis.fetch = realFetch
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
    await rm(directory, { recursive: true, force: true })
  })

  await createTelegramTurnNotifier().sendScheduledMessage('Good morning · 3 unread', '/#/?activity=all')
  assert.deepEqual(requests.map((request) => request.body.text), ['Good morning · 3 unread\nhttps://agents.example.test/#/?activity=all'])
  assert.equal(requests[0].url, 'https://api.telegram.org/bottest-token/sendMessage')

  process.env.CODEXUI_TELEGRAM_NOTIFICATIONS = 'off'
  await createTelegramTurnNotifier().sendScheduledMessage('Good morning · 3 unread', '/#/?activity=all')
  assert.equal(requests.length, 1, 'Telegram alerts turned off send nothing')
})

test('the production and Vite dev servers both run the scheduler, serve its settings and hand it to the router', async () => {
  for (const path of ['../src/server/httpServer.ts', '../vite.config.ts']) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8')
    assert.match(source, /createServerNotificationScheduler\(\{ bridge, webPush: webPushTurnNotifier, telegram: telegramTurnNotifier \}\)/u, path)
    assert.match(source, /quietHours: notificationScheduler,/u, path)
    assert.match(source, /\.use\(notificationScheduler\.handleRequest\)/u, path)
    assert.match(source, /notificationScheduler\.dispose\(\)/u, path)
  }
})
