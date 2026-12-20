import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-channel-chats-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'channel-chats.mjs')
  await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(new URL(path, import.meta.url).pathname)}`).join('\n'),
      resolveDir: new URL('.', import.meta.url).pathname,
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    external: ['@anthropic-ai/claude-agent-sdk', 'zod'],
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

const {
  ChannelStore, ChannelService, ChatMailbox, createChannelsTool,
  onDutyChat, earlierChats, channelOfChat, chatOnDutyFor, putChatOnDuty, readStoredChats, chatsOf,
} = await loadModules(
  '../src/server/channelStore.ts',
  '../src/server/channelService.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/channelsTool.ts',
  '../src/utils/channelChats.ts',
)

const CREATED = '2026-11-01T08:00:00.000Z'
const NOW = '2026-12-12T09:00:00.000Z'
const LATER = '2026-12-14T10:30:00.000Z'

const chat = (threadId, fields = {}) => ({ threadId, model: 'claude-default', startedAtIso: CREATED, offDutyAtIso: null, seenUntilIso: CREATED, ...fields })

test("a channel saved with one chat reads as a list of one, on duty, and nothing of it is lost", () => {
  assert.deepEqual(readStoredChats({ threadId: 'claude-old' }, CREATED), [
    { threadId: 'claude-old', model: '', startedAtIso: CREATED, offDutyAtIso: null, seenUntilIso: CREATED },
  ])
  assert.deepEqual(readStoredChats({ threadId: null }, CREATED), [], 'a channel never opened has no chats')
  assert.deepEqual(readStoredChats({}, CREATED), [])
  assert.deepEqual(readStoredChats({ threadId: 'claude-ignored', chats: [] }, CREATED), [], 'a list, once kept, wins over the old field')
})

test('a stored list keeps its order, drops what no longer fits, and has at most one chat on duty', () => {
  const read = readStoredChats({
    chats: [
      chat('claude-1', { offDutyAtIso: '2026-11-20T00:00:00.000Z', seenUntilIso: '2026-11-20T00:00:00.000Z' }),
      { model: 'x' },
      chat('claude-1'),
      chat('opencode-ses_2', { model: 'opencode:deepseek/deepseek-flash', startedAtIso: '2026-11-20T00:00:00.000Z', seenUntilIso: 'not a date' }),
      chat('codex-3', { startedAtIso: '2026-12-01T00:00:00.000Z', model: 42 }),
    ],
  }, CREATED)
  assert.deepEqual(read.map((entry) => entry.threadId), ['claude-1', 'opencode-ses_2', 'codex-3'], 'in order, a repeat and an entry without a chat dropped')
  assert.deepEqual(read.filter((entry) => entry.offDutyAtIso === null).map((entry) => entry.threadId), ['codex-3'], 'only the newest of two on duty stays on duty')
  assert.equal(read[1].offDutyAtIso, '2026-11-20T00:00:00.000Z', 'the other goes off duty as it started')
  assert.equal(read[1].seenUntilIso, '2026-11-20T00:00:00.000Z', 'a bookmark that is no time reads as the chat start')
  assert.equal(read[2].model, '')
})

test('a chat coming on duty sends the one on duty off, bookmarked now, and a chat coming back keeps its place', () => {
  const first = [chat('claude-1')]
  const second = putChatOnDuty(first, { threadId: 'opencode-ses_2', model: 'opencode:deepseek/deepseek-flash', seenUntilIso: '2026-12-12T08:59:00.000Z' }, NOW)
  assert.deepEqual(second, [
    chat('claude-1', { offDutyAtIso: NOW, seenUntilIso: NOW }),
    { threadId: 'opencode-ses_2', model: 'opencode:deepseek/deepseek-flash', startedAtIso: NOW, offDutyAtIso: null, seenUntilIso: '2026-12-12T08:59:00.000Z' },
  ])
  assert.equal(onDutyChat({ chats: second }).threadId, 'opencode-ses_2')
  const back = putChatOnDuty(second, { threadId: 'claude-1', model: 'claude-default' }, LATER)
  assert.deepEqual(back.map((entry) => [entry.threadId, entry.offDutyAtIso, entry.seenUntilIso]), [
    ['claude-1', null, NOW],
    ['opencode-ses_2', LATER, LATER],
  ], 'back on duty in its place, its bookmark where it left off, so it needs only what was said since')
  assert.deepEqual(earlierChats({ chats: back }).map((entry) => entry.threadId), ['opencode-ses_2'])
  assert.deepEqual(putChatOnDuty(back, { threadId: 'claude-1', model: 'claude-default' }, LATER), back, 'putting the chat on duty on duty changes nothing')
})

test('whatever is sent to any chat of a channel goes to its chat on duty; every other chat keeps its own', () => {
  const channels = [
    { id: 'everything', chats: [chat('claude-e1', { offDutyAtIso: NOW }), chat('claude-e2')] },
    { id: 'ch_trip', chats: [chat('claude-t1', { offDutyAtIso: NOW })] },
  ]
  assert.equal(chatOnDutyFor(channels, 'claude-e1'), 'claude-e2')
  assert.equal(chatOnDutyFor(channels, 'claude-e2'), 'claude-e2')
  assert.equal(chatOnDutyFor(channels, 'claude-t1'), 'claude-t1', 'a channel with none on duty keeps the chat it was sent to')
  assert.equal(chatOnDutyFor(channels, 'claude-ordinary'), 'claude-ordinary')
  assert.equal(channelOfChat(channels, 'claude-e1').channel.id, 'everything')
  assert.equal(channelOfChat(channels, ''), null)
  assert.deepEqual(chatsOf({ threadId: 'claude-legacy' }).map((entry) => [entry.threadId, entry.offDutyAtIso]), [['claude-legacy', null]], "a snapshot from a server that kept one chat reads as that chat on duty")
  assert.equal(chatOnDutyFor([{ threadId: 'claude-legacy' }], 'claude-legacy'), 'claude-legacy')
})

/** A channel store and service over a temporary folder, with chats behind a fake. */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-channel-chats-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'codexui-channels.json')
  let now = NOW
  const store = new ChannelStore({ stateFilePath: file, defaultCwd: async () => directory, checkFolder: async (path) => path, now: () => new Date(now) })
  const live = new Set()
  const starts = []
  const chats = {
    start: async (input) => {
      const threadId = `chat-${String(starts.length + 1)}`
      starts.push(input)
      live.add(threadId)
      return { threadId, model: input.model ?? 'claude-default', turnId: input.message ? `turn-${threadId}` : '' }
    },
    rename: async () => {},
    exists: async (threadId) => live.has(threadId),
  }
  const events = []
  const service = new ChannelService({ store, todos: { clearChannel: async () => null }, chats, checkFolder: async (path) => path, publish: (method, params) => events.push({ method, params }) })
  return { file, store, service, live, starts, events, setNow: (value) => { now = value } }
}

test('a file from before keeps its chat on duty, and is written back with the list and the chat on duty both', async (t) => {
  const { file, store, service } = await setUp(t)
  const old = { id: 'ch_0123456789ab', name: 'Work', icon: 'briefcase', color: 'grey', purpose: '', cwd: '/work', threadId: 'claude-old', createdAtIso: CREATED, updatedAtIso: CREATED }
  await writeFile(file, JSON.stringify({ version: 3, channels: [old] }))
  const read = (await store.read()).channels[1]
  assert.equal(read.threadId, 'claude-old')
  assert.deepEqual(read.chats, [{ threadId: 'claude-old', model: '', startedAtIso: CREATED, offDutyAtIso: null, seenUntilIso: CREATED }])
  assert.equal((await service.forChat('claude-old')).id, old.id)

  await store.putOnDuty(old.id, { threadId: 'claude-new', model: 'claude-default', seenUntilIso: NOW })
  const saved = JSON.parse(await readFile(file, 'utf8')).channels[0]
  assert.equal(saved.threadId, 'claude-new', 'the chat on duty, for a server that reads one chat')
  assert.deepEqual(saved.chats.map((entry) => [entry.threadId, entry.offDutyAtIso]), [['claude-old', NOW], ['claude-new', null]])
  assert.equal((await service.forChat('claude-old')).id, old.id, 'an earlier chat is still the channel\'s')
  assert.equal(await service.onDutyFor('claude-old'), 'claude-new')
  assert.equal(await service.onDutyFor('claude-new'), 'claude-new')
  assert.equal(await service.onDutyFor('claude-ordinary'), 'claude-ordinary')
})

test("opening a channel opens its chat on duty; one Jo archived leaves the list and a new one starts afresh, as before", async (t) => {
  const { service, live, starts } = await setUp(t)
  const first = await service.ensureChat('everything')
  assert.equal(first.threadId, 'chat-1')
  assert.deepEqual(first.snapshot.channels[0].chats, [{ threadId: 'chat-1', model: 'claude-default', startedAtIso: NOW, offDutyAtIso: null, seenUntilIso: NOW }])
  assert.equal((await service.ensureChat('everything')).threadId, 'chat-1')

  const next = await service.startNextChat('everything', { model: 'opencode:deepseek/deepseek-flash', message: '[Handover] Pick up.', seenUntilIso: NOW })
  assert.equal(next.threadId, 'chat-2')
  assert.deepEqual(starts[1].model, 'opencode:deepseek/deepseek-flash', 'the next chat starts on the model it is given')
  assert.equal(starts[1].message, '[Handover] Pick up.', 'opened with its handover')
  assert.equal(typeof starts[1].channel.instructions, 'function', 'with the channel\'s instructions, as any channel chat')
  assert.equal((await service.ensureChat('everything')).threadId, 'chat-2', 'everything addressed to the channel reaches the new chat')

  live.delete('chat-2')
  const reopened = await service.ensureChat('everything')
  assert.equal(reopened.threadId, 'chat-3')
  assert.equal(starts[2].message, undefined, 'a chat that replaces one Jo archived starts afresh')
  assert.deepEqual(reopened.snapshot.channels[0].chats.map((entry) => [entry.threadId, entry.offDutyAtIso === null]), [['chat-1', false], ['chat-3', true]], 'the archived chat left; the earlier one stays as history')

  await service.chatDeleted('chat-1')
  assert.deepEqual((await service.read()).channels[0].chats.map((entry) => entry.threadId), ['chat-3'], 'a deleted chat leaves the list')
})

test('mail for a chat a channel moved on from goes to its chat on duty, once that one is not replying', async () => {
  const channels = [{ id: 'everything', chats: [chat('claude-old', { offDutyAtIso: NOW }), chat('opencode-ses_new')] }]
  const calls = []
  const replying = new Set(['opencode-ses_new'])
  const mailbox = new ChatMailbox({
    rpc: async (method, params) => {
      calls.push({ method, threadId: params.threadId, text: params.input?.[0]?.text })
      return { turn: { id: 'turn-1' } }
    },
    isReplying: (threadId) => replying.has(threadId),
    settleDelayMs: 0,
    retryIntervalMs: 60_000,
    onDuty: async (threadId) => chatOnDutyFor(channels, threadId),
  })
  const parts = [{ id: 'n1', threadId: 'claude-old', text: '[Task] The rental car is booked.', atIso: NOW }]
  const delivered = []
  mailbox.addSource({ waiting: async () => parts.filter((part) => !delivered.includes(part.id)), record: async (sent) => { delivered.push(...sent.map((part) => part.id)) }, quiet: true })
  mailbox.wake('claude-old')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(calls, [], 'the chat on duty is replying: it waits')
  replying.delete('opencode-ses_new')
  mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'opencode-ses_new', turn: { id: 'turn-0', status: 'completed' } } })
  for (let attempt = 0; attempt < 100 && delivered.length === 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(calls.filter((call) => call.method === 'turn/start'), [{ method: 'turn/start', threadId: 'opencode-ses_new', text: '[Task] The rental car is booked.' }])
  assert.deepEqual(delivered, ['n1'])
})

test("Everything's earlier chats are still Everything's, and read gives a channel's replies across its chats, newest first", async () => {
  const turn = (id, reply, completedAt) => ({ id, status: 'completed', completedAt, items: [{ type: 'userMessage', content: [{ type: 'text', text: `ask ${id}` }] }, { type: 'agentMessage', text: reply }] })
  const turns = {
    'claude-t1': [turn('a', 'Flights compared.', 1_765_000_000), turn('b', 'Hotel shortlisted.', 1_765_000_100)],
    'opencode-ses_t2': [turn('c', 'NO_REPLY', 1_765_000_200), turn('d', 'Car booked.', 1_765_000_300)],
  }
  const channels = [
    { id: 'everything', name: 'Everything', purpose: '', chats: [chat('claude-e1', { offDutyAtIso: NOW }), chat('claude-e2')], threadId: 'claude-e2' },
    { id: 'ch_trip', name: 'Japan trip', purpose: '', chats: [chat('claude-t1', { offDutyAtIso: NOW }), chat('opencode-ses_t2')], threadId: 'opencode-ses_t2' },
  ]
  const read = []
  const tool = createChannelsTool({
    channels: async () => channels,
    todos: async () => [],
    progress: async () => new Map(),
    cards: async () => [],
    lastReplies: async () => ({}),
    readTurns: async (threadId) => {
      read.push(threadId)
      return turns[threadId] ?? []
    },
    channelChat: async () => 'opencode-ses_t2',
    send: async () => {},
    timeZone: () => 'Asia/Singapore',
  })
  assert.equal(await tool.availableIn('claude-e1'), true)
  assert.equal(await tool.availableIn('claude-t1'), false)
  const text = await tool.run('claude-e2', { action: 'read', channel: 'Japan trip', limit: 3 })
  assert.deepEqual(read, ['opencode-ses_t2', 'claude-t1'], 'the chat on duty first, then the earlier ones until there are enough')
  assert.match(text, /\(3 of 3\)/u)
  assert.ok(text.indexOf('Car booked.') < text.indexOf('Hotel shortlisted.') && text.indexOf('Hotel shortlisted.') < text.indexOf('Flights compared.'), 'newest first, across chats')
  read.length = 0
  await tool.run('claude-e2', { action: 'read', channel: 'Japan trip', limit: 1 })
  assert.deepEqual(read, ['opencode-ses_t2'], 'an earlier chat is read only when the chat on duty has too few')
})
