import assert from 'node:assert/strict'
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
    external: ['@anthropic-ai/claude-agent-sdk', '@opencode/client'],
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  createChannelHistoryTool, searchHistory, createClaudeChannelHistoryTool, historyOfTurns, createOpenCodeChatTools, openCodeToolRoute,
  CHANNEL_HISTORY_TOOL_NAME, CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC,
} = await loadModules(
  '../src/server/channelHistoryTool.ts',
  '../src/server/claudeChannelHistoryTool.ts',
  '../src/server/channelHandover.ts',
  '../src/server/opencodeTools.ts',
)

const ZONE = 'Asia/Singapore'
const T0 = Date.parse('2026-12-14T01:00:00.000Z')
const sec = (minutes) => Math.floor((T0 + minutes * 60_000) / 1000)
const turn = (minutes, items) => ({ startedAt: sec(minutes), completedAt: sec(minutes + 1), items })
const user = (text) => ({ type: 'userMessage', content: [{ type: 'text', text }] })
const reply = (text) => ({ type: 'agentMessage', text })
const entry = (threadId, minutes, offDuty) => ({ threadId, model: '', startedAtIso: new Date(T0 + minutes * 60_000).toISOString(), offDutyAtIso: offDuty, seenUntilIso: new Date(T0).toISOString() })

const CHANNELS = [
  { id: 'everything', name: 'Everything', purpose: '', threadId: 'claude-everything', chats: [entry('claude-everything', 0, null)] },
  {
    id: 'ch_trip', name: 'Japan trip', purpose: '', threadId: 'opencode-ses_now',
    chats: [entry('claude-old', 0, new Date(T0 + 50 * 60_000).toISOString()), entry('opencode-ses_now', 50, null)],
  },
]

const TURNS = {
  'claude-old': [
    turn(0, [user('Which rental car is cheapest in Nagano?'), { type: 'mcpToolCall', server: 'codexui', tool: 'todo_update', arguments: { action: 'add', text: 'Book the Nagano rental car' } }, reply('The JR Fit from Toyota Rent a Car, S$419 for the week.')]),
    turn(10, [{ type: 'contextCompaction', summary: 'Rental car compared: the JR Fit wins.' }]),
    turn(20, [user('And the ski pass?'), reply('The Hakuba Valley pass covers all ten resorts.')]),
  ],
  'opencode-ses_now': [
    turn(60, [user('Remind me which car we picked'), reply('Let me check.')]),
  ],
}

function setUp() {
  const read = []
  const tool = createChannelHistoryTool({
    channels: async () => CHANNELS,
    history: {
      readChats: async (threadIds) => {
        read.push(...threadIds)
        return threadIds.map((threadId) => historyOfTurns(threadId, TURNS[threadId] ?? []))
      },
    },
    timeZone: () => ZONE,
  })
  return { tool, read }
}

test("a chat that isn't a channel's is refused, and nothing is read", async () => {
  const { tool, read } = setUp()
  await assert.rejects(tool.run('claude-ordinary', { query: 'rental car' }), { message: "Only a channel's chat can search its channel's history, and this chat isn't one. Nothing was searched." })
  await assert.rejects(tool.run('', { query: 'rental car' }), /Only a channel's chat/u)
  assert.deepEqual(read, [])
  assert.equal(await tool.availableIn('claude-ordinary'), false, 'a Claude chat that is no channel\'s never lists it')
  assert.equal(await tool.availableIn('opencode-ses_now'), true)
  assert.equal(await tool.availableIn('claude-old'), true, 'an earlier chat of a channel is still the channel\'s')

  // OpenCode lists the tool in every chat: its call from another chat is refused the same way.
  const tools = createOpenCodeChatTools({
    todo: { description: async () => '', run: async () => '' },
    inbox: { run: async () => '' },
    channels: { run: async () => '' },
    history: tool,
  })
  const refused = await openCodeToolRoute(tools, 'POST', `/codex-api/opencode/tools/${CHANNEL_HISTORY_TOOL_NAME}`, async () => ({ sessionID: 'ses_ordinary', arguments: { query: 'car' } }))
  assert.equal(refused.status, 422)
  assert.match(refused.body.error, /^Only a channel's chat can search/u)
  assert.deepEqual(read, [])
})

test("a channel's chat searches what was said across all its chats, best match first, each with when it was said", async () => {
  const { tool, read } = setUp()
  const text = await tool.run('opencode-ses_now', { query: 'rental car' })
  assert.deepEqual(read, ['claude-old', 'opencode-ses_now'], "every chat the channel has had, read where it lives")
  assert.ok(text.startsWith('What was said in “Japan trip” that matches "rental car", best match first (4 found):\n\n'), text)
  const lines = text.split('\n\n').slice(1)
  assert.deepEqual(lines, [
    '[Mon 14 Dec, 9:01 AM] Assistant: [used todo_update: added "Book the Nagano rental car"]',
    '[Mon 14 Dec, 9:00 AM] User: Which rental car is cheapest in Nagano?',
    '[Mon 14 Dec, 10:00 AM] User: Remind me which car we picked',
    '[Mon 14 Dec, 9:01 AM] Assistant: The JR Fit from Toyota Rent a Car, S$419 for the week.',
  ], 'the whole phrase first, then the most words, newest first among equals; a condensed version is never a match')
  assert.match(await tool.run('claude-old', { query: 'ski pass', limit: 1 }), /\(1 found\):\n\n\[Mon 14 Dec, 9:20 AM\] User: And the ski pass\?$/u)
  assert.equal(await tool.run('opencode-ses_now', { query: 'hotel' }), 'Nothing said in “Japan trip” matches "hotel".')
})

test('a search says what it needs when called wrong', async () => {
  const { tool } = setUp()
  await assert.rejects(tool.run('opencode-ses_now', {}), { message: 'query is required: the words to look for.' })
  await assert.rejects(tool.run('opencode-ses_now', { query: 'car', limit: 0 }), { message: 'limit must be a whole number from 1 to 20.' })
  await assert.rejects(tool.run('opencode-ses_now', { query: 'car', channel: 'Japan trip' }), { message: 'channel_history takes query and limit, not channel.' })
  assert.deepEqual(CHANNEL_HISTORY_DYNAMIC_TOOL_SPEC.inputSchema.required, ['query'])
})

test('words match anywhere, in any case, and the newest wins a tie', () => {
  const entries = [
    { kind: 'user', text: 'Book the CAR', atMs: 1, threadId: 'a' },
    { kind: 'reply', text: 'The car is booked.', atMs: 2, threadId: 'a' },
    { kind: 'summary', text: 'car car car', atMs: 3, threadId: 'a' },
  ]
  assert.deepEqual(searchHistory(entries, 'car', 5).map((found) => found.text), ['The car is booked.', 'Book the CAR'])
  assert.deepEqual(searchHistory(entries, '  ', 5), [])
})

test("Claude chats get the tool only in a channel's chats, through the same run", async () => {
  const { tool } = setUp()
  const host = createClaudeChannelHistoryTool(tool)
  assert.equal(host.name, 'channel_history')
  assert.equal(await host.availableIn('claude-old'), true)
  assert.equal(await host.availableIn('claude-ordinary'), false)
  assert.match(await host.handler({ threadId: 'claude-old', turnId: 't', model: 'm' }, { query: 'ski pass' }), /Hakuba|ski pass/u)
  const dynamic = await tool.handleDynamicToolCall({ threadId: 'claude-ordinary', arguments: { query: 'car' } }).catch((error) => error)
  assert.match(dynamic.message, /^Only a channel's chat/u, "a Codex chat that isn't a channel's is refused too")
})
