import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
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
  createChannelsTool, createClaudeChannelsTool, recentReplies, CHANNELS_TOOL_DESCRIPTION, CHANNELS_DYNAMIC_TOOL_SPEC,
  TaskMessageStore, taskMessageMail, ChatMailbox, parseChatMail, InboxStore,
} = await loadModules(
  '../src/server/channelsTool.ts',
  '../src/server/inboxStore.ts',
  '../src/server/claudeChannelsTool.ts',
  '../src/server/taskMessageStore.ts',
  '../src/server/chatMailbox.ts',
  '../src/utils/chatMail.ts',
)

const NOW = '2026-12-13T06:00:00.000Z'
const ZONE = 'Asia/Singapore'
const EVERYTHING_CHAT = 'claude-11111111-1111-4111-8111-111111111111'
const HOLIDAY_CHAT = 'claude-22222222-2222-4222-8222-222222222222'
const WORK_CHAT = 'claude-33333333-3333-4333-8333-333333333333'
const ORDINARY_CHAT = '019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8'
const HOLIDAY = 'ch_00000000ab01'
const WORK = 'ch_00000000ab02'
const at = (iso) => Date.parse(iso) / 1000

const channel = (id, name, threadId, purpose = '') => ({ id, name, icon: 'plane', color: 'pink', purpose, cwd: '/work', threadId, createdAtIso: NOW, updatedAtIso: NOW })
const todo = (id, text, fields = {}) => ({
  id, text, note: null, createdAtIso: NOW, updatedAtIso: NOW, completedAtIso: null, threadId: null, cwd: '/work', dueAtIso: null,
  suggestedByThreadId: HOLIDAY_CHAT, follow: true, steps: [], updates: [], resources: [], ...fields,
})
const card = (id, kind, threadId, status = 'open') => ({
  id, kind, priority: 'normal', title: `Card ${id}`, summary: '', recommendation: '', options: [], evidence: [], threadId, threadTitle: '', cwd: '/work',
  createdAtIso: NOW, updatedAtIso: NOW, status, snoozedUntilIso: '',
})
const userTurn = (id, text, reply, completedAt, status = 'completed') => ({
  id, status, startedAt: completedAt - 30, completedAt,
  items: [{ type: 'userMessage', id: `${id}-u`, content: [{ type: 'text', text }] }, { type: 'agentMessage', id: `${id}-a`, text: reply }],
})

/**
 * Everything with two channels under it: holiday plans, with tasks in every state, cards and a chat
 * with history, and work, which checks in by itself and has no chat yet. Messages go through a real
 * mailbox to a fake rpc that records what each chat was sent.
 */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-channels-tool-')))
  const sent = []
  const rpc = async (method, params) => {
    if (method === 'turn/start') sent.push({ threadId: params.threadId, text: params.input[0].text })
    return { turn: { id: `turn-${String(sent.length)}` } }
  }
  const mailbox = new ChatMailbox({ rpc, isReplying: () => false, settleDelayMs: 0, retryIntervalMs: 60_000 })
  const messages = new TaskMessageStore({ stateFilePath: join(directory, 'codexui-task-messages.json'), now: () => new Date(NOW) })
  mailbox.addSource(taskMessageMail(messages))
  t.after(async () => {
    mailbox.stop()
    await messages.waiting()
    await rm(directory, { recursive: true, force: true })
  })
  const channels = [
    channel('everything', 'Everything', EVERYTHING_CHAT),
    channel(HOLIDAY, 'holiday plans', HOLIDAY_CHAT, 'Our December and January trips.'),
    channel(WORK, 'work', null, 'Job search and the CV.'),
  ]
  const todos = [
    todo('car', 'Book the Nagano rental car', { channelId: HOLIDAY, threadId: 'claude-task-car' }),
    todo('xmas', 'Ideas for the Christmas period', { channelId: HOLIDAY, threadId: 'claude-task-xmas', readyAtIso: NOW, headline: { text: 'Your outing shortlist is ready', atIso: NOW } }),
    todo('school', 'Pick a ski school for Vivien', { channelId: HOLIDAY }),
    todo('haiku', 'Write a two-line haiku about the snow', { channelId: HOLIDAY, threadId: 'claude-task-haiku' }),
    todo('done', 'Book the airport transfer', { channelId: HOLIDAY, completedAtIso: NOW }),
    todo('cv', 'Update the CV', { channelId: WORK, suggestedByThreadId: null, follow: false }),
    todo('plants', 'Water the plants', { suggestedByThreadId: EVERYTHING_CHAT }),
  ]
  const progress = new Map([
    ['car', { state: 'needs_input', atIso: null, outcome: '' }],
    ['xmas', { state: 'ready', atIso: '2026-12-13T05:00:00.000Z', outcome: 'Your outing shortlist is ready' }],
    ['school', { state: 'suggested', atIso: null, outcome: '' }],
    ['haiku', { state: 'idle', atIso: '2026-12-13T04:00:00.000Z', outcome: 'Your snow haiku is ready.' }],
    ['cv', { state: 'todo', atIso: null, outcome: '' }],
  ])
  const cards = [
    card('ibx_1', 'decision', 'claude-task-car'),
    card('ibx_2', 'fyi', HOLIDAY_CHAT),
    card('ibx_3', 'review', HOLIDAY_CHAT, 'resolved'),
    card('ibx_4', 'decision', EVERYTHING_CHAT),
  ]
  const turns = {
    [HOLIDAY_CHAT]: [
      userTurn('t1', 'plan our december trips', 'I started on the Christmas ideas and the Nagano car.', at('2026-12-12T02:00:00.000Z')),
      userTurn('t2', '[Task] “Book the Nagano rental car” finished a reply (task car, chat claude-task-car):\nThe JR Fit is cheapest.', 'The car chat found the JR Fit is cheapest at S$419.', at('2026-12-12T12:00:00.000Z')),
      userTurn('t3', 'which hotel did we like in Kyoto?', 'You liked Hotel Kanra, near the station.', at('2026-12-13T01:14:00.000Z')),
    ],
  }
  const made = []
  const tool = createChannelsTool({
    channels: async () => channels,
    todos: async () => todos,
    progress: async (asked) => new Map(asked.flatMap((entry) => (progress.has(entry.id) ? [[entry.id, progress.get(entry.id)]] : []))),
    cards: async () => cards,
    lastReplies: async (threadIds) => Object.fromEntries(threadIds.filter((id) => id === HOLIDAY_CHAT).map((id) => [id, { body: 'You liked Hotel Kanra, near the station.', completedAt: '2026-12-13T01:14:00.000Z' }])),
    readTurns: async (threadId) => turns[threadId] ?? [],
    checkIns: async () => new Map([[WORK, 'daily at 9:00 AM']]),
    channelChat: async (channelId) => {
      const found = channels.find((entry) => entry.id === channelId)
      if (!found.threadId) {
        found.threadId = 'claude-made-work'
        made.push(channelId)
      }
      return found.threadId
    },
    send: async (message) => {
      await messages.add(message)
      mailbox.wake(message.threadId)
    },
    timeZone: () => ZONE,
  })
  return { tool, channels, cards, turns, sent, made, messages, directory }
}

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

test('Everything lists each channel under it: its purpose, open tasks and cards by state, last activity, and its own check-in', async (t) => {
  const { tool } = await setUp(t)
  const listed = JSON.parse(await tool.run(EVERYTHING_CHAT, { action: 'list' }))
  assert.deepEqual(listed.channels, [
    {
      name: 'holiday plans',
      id: HOLIDAY,
      purpose: 'Our December and January trips.',
      // The app's words (taskStates.ts), each explained once in `states`: a bare "idle" reads as not started.
      tasks: { 'needs input': 1, 'ready for review': 1, suggested: 1, idle: 1 },
      cards: { 'needs input': 1, 'no reply needed': 1 },
      // The newest of its chat's last reply (9:14 AM) and its tasks' results (1:00 PM), on the home clock.
      lastActivity: 'Sun 13 Dec, 1:00 PM, the task “Ideas for the Christmas period”: Your outing shortlist is ready',
    },
    {
      name: 'work',
      id: WORK,
      purpose: 'Job search and the CV.',
      tasks: { 'to do': 1 },
      cards: {},
      lastActivity: 'Nothing yet.',
      checksIn: 'daily at 9:00 AM',
    },
  ], "Everything's own tasks and cards, done tasks and resolved cards are left out")
  const words = listed.channels.flatMap((entry) => Object.keys(entry.tasks))
  assert.deepEqual(words.filter((word) => /not started|hasn't started|\bdone\b/u.test(word)), [], 'no state word says a task that ran has not started, or that an open one is done')
  assert.deepEqual(Object.keys(listed.states).sort(), ['idle', 'needs input', 'ready for review', 'suggested', 'to do'], 'each word counted is explained once')
  assert.equal(listed.states.idle, 'started; its chat finished a reply with nothing new for the user', 'so idle never reads as not started')
})

test('a card its chat closed no longer counts as waiting for an answer', async (t) => {
  const { tool, cards, directory } = await setUp(t)
  const store = new InboxStore({ stateFilePath: join(directory, 'codexui-inbox.json'), now: () => new Date(NOW) })
  const { item } = await store.post({
    kind: 'decision', priority: 'normal', title: 'Which lodge?', summary: 'Two lodges fit.', recommendation: '', options: ['Lodge A', 'Lodge B'], evidence: [],
    threadId: HOLIDAY_CHAT, threadTitle: 'holiday plans', cwd: '/work', replacesItemId: '',
  })
  /** The tool reads the store's cards beside the others. */
  const sync = async () => {
    for (const stored of (await store.read()).items) {
      const at = cards.findIndex((entry) => entry.id === stored.id)
      if (at >= 0) cards[at] = stored
      else cards.push(stored)
    }
  }
  const holidayCards = async () => JSON.parse(await tool.run(EVERYTHING_CHAT, { action: 'list' })).channels[0].cards
  await sync()
  assert.deepEqual(await holidayCards(), { 'needs input': 2, 'no reply needed': 1 })
  assert.equal((await store.close(item.id, HOLIDAY_CHAT, 'You answered in chat')).closed, true)
  await sync()
  assert.deepEqual(await holidayCards(), { 'needs input': 1, 'no reply needed': 1 })
})

test("Everything reads a channel's recent replies as text, newest first, saying what each answered, capped", async (t) => {
  const { tool, turns } = await setUp(t)
  const text = await tool.run(EVERYTHING_CHAT, { action: 'read', channel: '#holiday-plans', limit: 2 })
  assert.equal(text, [
    'Recent replies in "holiday plans", newest first (2 of 3):',
    'Sun 13 Dec, 9:14 AM, after the user wrote “which hotel did we like in Kyoto?”:\nYou liked Hotel Kanra, near the station.',
    'Sat 12 Dec, 8:00 PM, after a note on the task “Book the Nagano rental car”:\nThe car chat found the JR Fit is cheapest at S$419.',
  ].join('\n\n'))

  // A long chat never floods Everything's: each reply is cut, and so are all of them together.
  turns[HOLIDAY_CHAT] = Array.from({ length: 30 }, (_, index) => userTurn(`long-${String(index)}`, `question ${String(index)}`, `${'Long answer. '.repeat(400)}End ${String(index)}.`, at(NOW) - (30 - index) * 60))
  const long = await tool.run(EVERYTHING_CHAT, { action: 'read', channel: HOLIDAY, limit: 50 })
  assert.ok(long.length <= 9_000, String(long.length))
  assert.match(long, /^Recent replies in "holiday plans", newest first \(\d of 30\):/u)
  assert.match(long, /after the user wrote “question 29”/u, 'the newest first')
  assert.doesNotMatch(long, /End 29\./u, 'each reply cut at a word')
  assert.equal(recentReplies(turns[HOLIDAY_CHAT], 3, ZONE).shown.length, 3)

  // A reply that said only NO_REPLY told the user nothing, so Everything never reads it.
  const note = '[Task] “Write a birthday toast” finished a reply (task td1, chat claude-t1):\nYour toast is ready.\n(The user sees this note as a card. If you have nothing to add, reply with only NO_REPLY.)'
  turns[HOLIDAY_CHAT] = [
    userTurn('s1', note, 'I suggest sending it tonight.', at('2026-12-13T01:00:00.000Z')),
    userTurn('s2', note, '`NO_REPLY`', at('2026-12-13T02:00:00.000Z')),
  ]
  assert.equal(await tool.run(EVERYTHING_CHAT, { action: 'read', channel: HOLIDAY }), [
    'Recent replies in "holiday plans", newest first (1 of 1):',
    'Sun 13 Dec, 9:00 AM, after a note on the task “Write a birthday toast”:\nI suggest sending it tonight.',
  ].join('\n\n'))

  assert.equal(await tool.run(EVERYTHING_CHAT, { action: 'read', channel: 'work' }), '"work" has no replies yet: its chat hasn\'t been opened.')
  await assert.rejects(tool.run(EVERYTHING_CHAT, { action: 'read', channel: 'Everything' }), /That is Everything itself, this chat\./u)
  await assert.rejects(tool.run(EVERYTHING_CHAT, { action: 'read', channel: 'garden' }), { message: 'No channel is called "garden". The channels under Everything are "holiday plans" and "work".' })
  await assert.rejects(tool.run(EVERYTHING_CHAT, { action: 'read', channel: HOLIDAY, limit: 0 }), /limit must be a whole number from 1 to 10/u)
  await assert.rejects(tool.run(EVERYTHING_CHAT, { action: 'list', channel: HOLIDAY }), /list doesn't take channel\. It takes no other fields\./u)
})

test("only Everything's chat gets the tool; a channel's chat or an ordinary chat that calls it is refused", async (t) => {
  const { tool } = await setUp(t)
  assert.equal(await tool.availableIn(EVERYTHING_CHAT), true)
  for (const threadId of [HOLIDAY_CHAT, ORDINARY_CHAT, '']) assert.equal(await tool.availableIn(threadId), false, threadId)
  await assert.rejects(tool.run(HOLIDAY_CHAT, { action: 'list' }), {
    message: 'Only Everything, the user\'s main channel, reads and messages other channels. This chat is the channel "holiday plans": work with its own tasks through todo_update.',
  })
  await assert.rejects(tool.run(ORDINARY_CHAT, { action: 'read', channel: 'work' }), { message: "Only Everything, the user's main channel, reads and messages other channels." })
  await assert.rejects(tool.run(HOLIDAY_CHAT, { action: 'message', channel: 'work', message: 'Hi' }), /Only Everything/u)

  const claudeTool = createClaudeChannelsTool(tool)
  assert.equal(claudeTool.name, 'channels')
  assert.equal(claudeTool.description, CHANNELS_TOOL_DESCRIPTION)
  assert.ok(CHANNELS_TOOL_DESCRIPTION.length < 500, 'sent with every request, so it stays short')
  assert.equal(await claudeTool.availableIn(EVERYTHING_CHAT), true)
  assert.equal(await claudeTool.availableIn(HOLIDAY_CHAT), false)
  assert.deepEqual(Object.keys(claudeTool.shape), ['action', 'channel', 'message', 'limit'])
})

test("Everything's chat on Codex gets the same tool as a dynamic tool: the same fields, a call answered for the calling chat, and any other chat refused", async (t) => {
  const { tool, channels } = await setUp(t)
  assert.deepEqual(Object.keys(CHANNELS_DYNAMIC_TOOL_SPEC.inputSchema.properties), Object.keys(createClaudeChannelsTool(tool).shape))
  assert.equal(CHANNELS_DYNAMIC_TOOL_SPEC.description, CHANNELS_TOOL_DESCRIPTION)
  const codexEverything = '019b0000-0000-7000-8000-codexevery01'
  channels[0].threadId = codexEverything
  const listed = await tool.handleDynamicToolCall({ threadId: codexEverything, turnId: 'turn-1', callId: 'call-1', tool: 'channels', arguments: { action: 'list' } })
  assert.equal(listed.success, true)
  assert.equal(listed.contentItems[0].type, 'inputText')
  assert.deepEqual(JSON.parse(listed.contentItems[0].text).channels.map((entry) => entry.name), ['holiday plans', 'work'])
  await assert.rejects(tool.handleDynamicToolCall({ threadId: ORDINARY_CHAT, arguments: { action: 'list' } }), /Only Everything/u, 'the app-server answers a refusal as a failed call')
})

test("Everything messages a channel's chat through the mailbox, headed from Everything, and a channel with no chat gets one", async (t) => {
  const { tool, sent, made } = await setUp(t)
  assert.equal(await tool.run(EVERYTHING_CHAT, { action: 'message', channel: 'Holiday Plans', message: ' Also check whether the hotel has a late checkout. ' }),
    'Sent to "holiday plans": it goes out once its chat isn\'t replying. Its answer stays in that channel; read it there later with read.')
  await eventually(() => assert.deepEqual(sent, [{ threadId: HOLIDAY_CHAT, text: '[From channel “Everything”] Also check whether the hotel has a late checkout.' }]))
  assert.deepEqual(parseChatMail(sent[0].text), [{ kind: 'message', message: { from: { kind: 'channel', name: 'Everything' }, text: 'Also check whether the hotel has a late checkout.' } }],
    'the channel\'s chat shows it as from Everything, as a task\'s chat shows a follow-up')

  await tool.run(EVERYTHING_CHAT, { action: 'message', channel: 'work', message: 'Draft a cover letter for the Grab role.' })
  assert.deepEqual(made, [WORK])
  await eventually(() => assert.deepEqual(sent.at(-1), { threadId: 'claude-made-work', text: '[From channel “Everything”] Draft a cover letter for the Grab role.' }))
  await assert.rejects(tool.run(EVERYTHING_CHAT, { action: 'message', channel: 'work', message: '  ' }), /message is required/u)
  await assert.rejects(tool.run(EVERYTHING_CHAT, { action: 'message', channel: 'work', message: 'x'.repeat(16_001) }), /message is longer than 16000 characters/u)
})
