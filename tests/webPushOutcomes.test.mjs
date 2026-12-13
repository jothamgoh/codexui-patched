import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// The notifier with web-push replaced by a recorder, so no test sends a real push.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/server/webPushTurnNotifier.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
  plugins: [{
    name: 'recorded-web-push',
    setup(builder) {
      builder.onResolve({ filter: /^web-push$/ }, () => ({ path: 'web-push', namespace: 'recorded' }))
      builder.onLoad({ filter: /.*/, namespace: 'recorded' }, () => ({
        contents: `export default {
          generateVAPIDKeys() { throw new Error('unexpected key generation') },
          async sendNotification(subscription, payload) { globalThis.__recordedPushes.push(JSON.parse(payload)) },
        }`,
      }))
    },
  }],
})
const { createWebPushTurnNotifier } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)

const at = (minute) => new Date(Date.UTC(2026, 11, 12, 9, minute)).toISOString()
const completed = (threadId, minute, turn = {}, params = {}) => ({
  method: 'turn/completed',
  params: { threadId, turn: { id: `turn-${minute}`, status: 'completed', items: [], ...turn }, ...params },
  atIso: at(minute),
})
const reply = (text) => ({ items: [{ type: 'agentMessage', id: 'item', text }] })

/** Completions are handled in the background; poll until `check` gives a value. */
async function waitFor(check) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return assert.fail('the notifier never got there')
}

/** A notifier over a temporary state file with one recorded device; restores the environment after. */
async function setUp(t, storedState = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-push-outcomes-'))
  const stateFile = join(directory, 'codexui-web-push.json')
  const envNames = ['CODEX_HOME', 'CODEXUI_WEB_PUSH_STATE_FILE', 'CODEXUI_WEB_PUSH_PUBLIC_KEY', 'CODEXUI_WEB_PUSH_PRIVATE_KEY']
  const previousEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]))
  Object.assign(process.env, { CODEX_HOME: directory, CODEXUI_WEB_PUSH_STATE_FILE: stateFile, CODEXUI_WEB_PUSH_PUBLIC_KEY: '', CODEXUI_WEB_PUSH_PRIVATE_KEY: '' })
  globalThis.__recordedPushes = []
  t.after(async () => {
    for (const name of envNames) {
      if (previousEnv[name] === undefined) delete process.env[name]
      else process.env[name] = previousEnv[name]
    }
    delete globalThis.__recordedPushes
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(stateFile, JSON.stringify({
    vapid: { publicKey: 'test-public', privateKey: 'test-private' },
    subscriptions: [{ subscription: { endpoint: 'https://push.example.test/device', keys: { p256dh: 'test', auth: 'test' } }, mode: 'always' }],
    history: [],
    dismissals: [],
    ...storedState,
  }))

  const open = () => {
    const notifier = createWebPushTurnNotifier()
    const call = (method, url, body) => new Promise((resolve) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url, headers: { 'content-type': 'application/json' } })
      const res = { statusCode: 200, setHeader() {}, end(text) { resolve({ status: this.statusCode, body: JSON.parse(text) }) } }
      notifier.handleRequest(req, res, () => resolve({ status: 'next' }))
    })
    const history = async () => (await call('GET', '/codex-api/push/history')).body.data
    const settle = (ready) => waitFor(async () => {
      const current = await history()
      return ready(current) ? current : null
    })
    return { notifier, call, history, settle }
  }
  return { open, stateFile }
}

test("keeps every chat's newest outcome past the 30-item history, across a restart", async (t) => {
  const { open, stateFile } = await setUp(t)
  const { notifier, settle } = open()

  for (let index = 0; index < 35; index += 1) notifier.handleNotification(completed(`chat-${index}`, index, reply(`Reply ${index}`)))
  notifier.handleNotification(completed('chat-0', 40, reply('A later reply in the first chat')))
  const data = await settle((current) => current.latestByThreadId?.['chat-0']?.completedAt === at(40))

  assert.equal(data.items.length, 30)
  assert.equal(Object.keys(data.latestByThreadId).length, 35)
  assert.deepEqual(data.latestByThreadId['chat-1'], { body: 'Reply 1', completedAt: at(1) }, 'kept after its history item aged out')
  assert.deepEqual(data.latestByThreadId['chat-0'], { body: 'A later reply in the first chat', completedAt: at(40) })
  assert.equal(data.items.some((item) => item.threadId === 'chat-1'), false)

  const persisted = await waitFor(async () => {
    const saved = JSON.parse(await readFile(stateFile, 'utf8')).latestByThreadId
    return saved?.['chat-0']?.completedAt === at(40) ? saved : null
  })
  assert.deepEqual(persisted, data.latestByThreadId)
  assert.deepEqual((await open().history()).latestByThreadId, data.latestByThreadId, 'a restarted server reads them back')
})

test("a completion without text takes the chat's last reply, and only then", async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()

  notifier.handleNotification(completed('streamed', 1, {}, { codexuiLastReply: 'Fixed **the** login bug.\n\nAll tests pass.' }))
  notifier.handleNotification(completed('own-text', 2, reply('Its own answer'), { codexuiLastReply: 'An older reply' }))
  notifier.handleNotification(completed('silent', 3))
  const data = await settle((current) => Object.keys(current.latestByThreadId ?? {}).length === 3)

  assert.equal(data.latestByThreadId.streamed.body, 'Fixed the login bug. All tests pass.')
  assert.equal(data.latestByThreadId['own-text'].body, 'Its own answer')
  assert.equal(data.latestByThreadId.silent.body, 'Finished its reply')
  assert.deepEqual(data.items.map((item) => item.body).sort(), ['Finished its reply', 'Fixed the login bug. All tests pass.', 'Its own answer'])
  await waitFor(() => globalThis.__recordedPushes.length === 3)
  assert.deepEqual(globalThis.__recordedPushes.map((push) => push.body).sort(), data.items.map((item) => item.body).sort(), 'the device alert says the same')
})

test("a reply that said nothing to the user is no chat's latest reply, and alerts no device", async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()

  notifier.handleNotification(completed('channel', 1, reply('Your toast is ready.')))
  notifier.handleNotification(completed('channel', 2, reply('NO_REPLY'), { codexuiSilent: true }))
  notifier.handleNotification(completed('other', 3, reply('Fixed the login bug.')))
  const data = await settle((current) => Object.keys(current.latestByThreadId ?? {}).length === 2)
  assert.deepEqual(data.latestByThreadId.channel, { body: 'Your toast is ready.', completedAt: at(1) })
  assert.deepEqual(data.items.map((item) => item.body).sort(), ['Fixed the login bug.', 'Your toast is ready.'])
  await waitFor(() => globalThis.__recordedPushes.length === 2)
  assert.ok(!globalThis.__recordedPushes.some((push) => push.body.includes('NO_REPLY')))
})

test("a task's chat that wrote the task's line alerts with it in place of its reply", async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()

  notifier.handleNotification(completed('task-chat', 1, reply('## Job radar\n\nSix new roles came in overnight.'), { codexuiTaskLine: 'Your job list for Mon 14 Dec: 2 roles worth applying to' }))
  notifier.handleNotification(completed('plain-chat', 2, reply('Fixed the login bug.')))
  const data = await settle((current) => Object.keys(current.latestByThreadId ?? {}).length === 2)
  assert.equal(data.latestByThreadId['task-chat'].body, 'Your job list for Mon 14 Dec: 2 roles worth applying to')
  assert.equal(data.latestByThreadId['plain-chat'].body, 'Fixed the login bug.')
  await waitFor(() => globalThis.__recordedPushes.length === 2)
  assert.deepEqual(globalThis.__recordedPushes.map((push) => push.body).sort(), ['Fixed the login bug.', 'Your job list for Mon 14 Dec: 2 roles worth applying to'])
})

test('interrupted turns and older completions leave the outcomes alone', async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()

  notifier.handleNotification(completed('chat-a', 5, reply('Newest')))
  await settle((current) => current.latestByThreadId?.['chat-a'])
  notifier.handleNotification(completed('chat-a', 1, reply('Older, delivered late')))
  notifier.handleNotification(completed('chat-b', 6, { status: 'interrupted' }))
  const data = await settle((current) => current.items.length === 2)

  assert.deepEqual(data.latestByThreadId, { 'chat-a': { body: 'Newest', completedAt: at(5) } })
})

test('removing a chat removes its outcome, and read, unread and dismiss answer with the outcomes', async (t) => {
  const { open } = await setUp(t)
  const { notifier, call, settle } = open()
  notifier.handleNotification(completed('chat-a', 1, reply('First')))
  notifier.handleNotification(completed('helper', 2, reply('Internal')))
  await settle((current) => Object.keys(current.latestByThreadId ?? {}).length === 2)

  await notifier.removeThreadHistory(['helper'])
  const expected = { 'chat-a': { body: 'First', completedAt: at(1) } }
  for (const [path, body] of [
    ['/codex-api/push/history/read', { threadId: 'chat-a' }],
    ['/codex-api/push/history/unread', { threadId: 'chat-a', activityAt: at(1) }],
    ['/codex-api/push/history/dismiss', { threadId: 'chat-a', activityAt: at(1) }],
  ]) {
    const response = await call('POST', path, body)
    assert.equal(response.status, 200, path)
    assert.deepEqual(response.body.data.latestByThreadId, expected, path)
    assert.equal(response.body.data.items.length, 1, path)
  }
})

const savedItem = (threadId, minute, extra = {}) => ({ id: `${threadId}:${minute}`, threadId, turnId: `turn-${minute}`, status: 'completed', title: 'Chat', body: `Body ${minute}`, completedAt: at(minute), readAt: null, ...extra })

test('state saved before outcomes were kept starts from the chats in its history', async (t) => {
  const { open } = await setUp(t, { history: [savedItem('chat-a', 8), savedItem('chat-b', 7), savedItem('chat-a', 6)] })

  assert.deepEqual((await open().history()).latestByThreadId, {
    'chat-a': { body: 'Body 8', completedAt: at(8) },
    'chat-b': { body: 'Body 7', completedAt: at(7) },
  })
})

test('history entries saved by the removed project boards are dropped on load', async (t) => {
  const event = { id: 'board-event', kind: 'question', boardId: 'board', featureId: 'feature', cardId: 'feature', questionId: 'q', occurredAt: at(9) }
  const { open } = await setUp(t, { history: [savedItem('project-board:board:feature', 9, { status: 'question', projectBoard: event }), savedItem('chat-a', 8)] })

  const data = await open().history()
  assert.deepEqual(data.items.map((item) => item.threadId), ['chat-a'])
  assert.equal(data.unreadCount, 1)
  assert.deepEqual(Object.keys(data.latestByThreadId), ['chat-a'])
})

test('saved outcomes without a body or time are dropped', async (t) => {
  const { open } = await setUp(t, { latestByThreadId: { good: { body: 'Kept', completedAt: at(1) }, noBody: { body: ' ', completedAt: at(2) }, noTime: { body: 'x' }, wrong: 'text' } })

  assert.deepEqual((await open().history()).latestByThreadId, { good: { body: 'Kept', completedAt: at(1) } })
})

// --- Quiet hours and scheduled pushes ---------------------------------------------------------

test('a silent completion goes into the inbox unread, alerts no device, and says what it recorded', async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()

  const recorded = notifier.handleNotification(completed('night-chat', 1, reply('Done overnight')), { silent: true })
  assert.deepEqual(recorded, { id: 'night-chat:turn-1', threadId: 'night-chat', status: 'completed', title: 'Agents', url: '/#/thread/night-chat', completedAt: at(1) })
  const data = await settle((current) => current.items.length === 1)
  assert.deepEqual({ body: data.items[0].body, readAt: data.items[0].readAt }, { body: 'Done overnight', readAt: null })
  assert.equal(notifier.handleNotification(completed('night-chat', 1, reply('Done overnight'))), null, 'the same turn again records nothing')

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(globalThis.__recordedPushes, [], 'no device was alerted')
})

test('a scheduled push reaches each device in its own alert mode and stays out of the inbox', async (t) => {
  const device = (name, mode) => ({ subscription: { endpoint: `https://push.example.test/${name}`, keys: { p256dh: 'test', auth: 'test' } }, mode })
  const { open } = await setUp(t, { subscriptions: [device('phone', 'unfocused'), device('desk', 'always')] })
  const { notifier, history } = open()

  await notifier.sendScheduledNotification({ title: 'While you were away', body: '2 chats finished: A, B', url: '/#/?activity=all', tag: 'codexui-away-summary' })
  assert.deepEqual(
    globalThis.__recordedPushes.map(({ title, body, url, tag, mode }) => ({ title, body, url, tag, mode })).sort((left, right) => left.mode.localeCompare(right.mode)),
    ['always', 'unfocused'].map((mode) => ({ title: 'While you were away', body: '2 chats finished: A, B', url: '/#/?activity=all', tag: 'codexui-away-summary', mode })),
    'a device set to "Only when unfocused" keeps that for the summary too',
  )
  assert.deepEqual((await history()).items, [])
})

test("a chat's reply to [Task] notes alerts no device and stays out of the inbox, unless it failed", async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()

  assert.equal(notifier.handleNotification(completed('chat-c', 1, reply('Noted: the car is booked.'), { codexuiFollowUp: true })), null)
  assert.notEqual(notifier.handleNotification(completed('chat-c', 2, { status: 'failed', error: { message: 'Usage limit' } }, { codexuiFollowUp: true })), null)
  notifier.handleNotification(completed('chat-d', 3, reply('An ordinary reply')))
  const data = await settle((current) => current.items.length === 2)
  assert.deepEqual(data.items.map((item) => [item.threadId, item.status]).sort(), [['chat-c', 'failed'], ['chat-d', 'completed']])
  await waitFor(() => globalThis.__recordedPushes.length === 2)
  assert.equal(globalThis.__recordedPushes.some((push) => push.body === 'Noted: the car is booked.'), false)
})

test("a scheduled run's reply alerts under the run's title, on devices and in the inbox, as its schedule says", async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()
  const run = (notify, title) => ({ codexuiRun: { notify, title } })

  notifier.handleNotification(completed('chat-check-in', 1, reply('Two things need you.'), run('always', 'Check-in · Work')))
  notifier.handleNotification(completed('chat-repeat', 2, { status: 'failed', error: { message: 'Usage limit' } }, run('failure', 'Repeat · Job radar')))
  assert.equal(notifier.handleNotification(completed('chat-quiet', 3, reply('All fine'), run('failure', 'Repeat · Backups'))), null)
  assert.equal(notifier.handleNotification(completed('chat-never', 4, { status: 'failed' }, run('never', 'Repeat · Silent'))), null)
  const data = await settle((current) => current.items.length === 2)
  assert.deepEqual(data.items.map((item) => [item.threadId, item.title]).sort(), [['chat-check-in', 'Check-in · Work'], ['chat-repeat', 'Failed · Repeat · Job radar']])
  await waitFor(() => globalThis.__recordedPushes.length === 2)
  assert.deepEqual(globalThis.__recordedPushes.map(({ title, body }) => [title, body]).sort(), [['Check-in · Work', 'Two things need you.'], ['Failed · Repeat · Job radar', 'Usage limit']])

  // Quiet hours hold the alert under the same title.
  const held = notifier.handleNotification(completed('chat-night', 5, reply('One thing for the morning.'), run('always', 'Check-in · Home')), { silent: true })
  assert.equal(held.title, 'Check-in · Home')
  const later = await settle((current) => current.items.length === 3)
  assert.equal(later.items.find((item) => item.threadId === 'chat-night').title, 'Check-in · Home')
})

test("a scheduled run's own alert text, such as a check-in's first line, is the push's body; a failure still says its error", async (t) => {
  const { open } = await setUp(t)
  const { notifier, settle } = open()
  const run = (body) => ({ codexuiRun: { notify: 'always', title: 'Check-in · Work', body } })

  notifier.handleNotification(completed('chat-work', 1, reply('Two things need you.\n\n- [Book the car](#/?todo=td_1)\n- [Visa form](#/?todo=td_2)'), run('Two things need you.')))
  notifier.handleNotification(completed('chat-home', 2, { status: 'failed', error: { message: 'Usage limit' } }, run('Half a reply')))
  const data = await settle((current) => current.items.length === 2)
  assert.deepEqual(data.items.map((item) => [item.threadId, item.title, item.body]).sort(), [
    ['chat-home', 'Failed · Check-in · Work', 'Usage limit'],
    ['chat-work', 'Check-in · Work', 'Two things need you.'],
  ])
  await waitFor(() => globalThis.__recordedPushes.length === 2)
  assert.deepEqual(globalThis.__recordedPushes.map(({ title, body }) => [title, body]).sort(), [['Check-in · Work', 'Two things need you.'], ['Failed · Check-in · Work', 'Usage limit']])
})
