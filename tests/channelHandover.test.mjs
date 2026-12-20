import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModule(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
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
  buildHandover, historyOfTurns, mergeHistories, toolLine, codexCompactionSummaries, isHandoverMessage, estimateTokens,
  HANDOVER_HEAD, DEFAULT_CONTEXT_WINDOW,
} = await loadModule('../src/server/channelHandover.ts')
const { createChannelHistory } = await loadModule('../src/server/channelHistory.ts')
const { buildTurnsFromChain } = await loadModule('../src/server/claudeTranscript.ts')
const { buildTurns } = await loadModule('../src/server/opencodeTranscript.ts')

const ZONE = 'Asia/Singapore'
const T0 = Date.parse('2026-12-14T01:00:00.000Z')
const sec = (minutes) => Math.floor((T0 + minutes * 60_000) / 1000)
const user = (text, images = []) => ({ type: 'userMessage', id: `u-${text.slice(0, 8)}`, content: [{ type: 'text', text }, ...images.map((url) => ({ type: 'image', url }))] })
const reply = (text) => ({ type: 'agentMessage', id: `a-${text.slice(0, 8)}`, text })
const turn = (minutes, items, length = 1) => ({ id: `t${String(minutes)}`, status: 'completed', startedAt: sec(minutes), completedAt: sec(minutes + length), items })

const todoAdd = { type: 'mcpToolCall', id: 'tool-1', server: 'codexui', tool: 'todo_update', arguments: { action: 'add', text: 'Book the Nagano car', userDoes: true }, status: 'completed', result: { content: [{ type: 'text', text: 'Added [Book the Nagano car](#/?todo=t1). SECRET TOOL OUTPUT' }] } }

/** The words a handover frames the conversation with, which never name an agent, a provider or why the chat changed. */
const PROVIDER_WORDS = /Claude|Codex|OpenCode|DeepSeek|OpenAI|Anthropic|GPT|usage|limit|out of|backup|while .* is out/iu

test('a chat\'s history is what was said, one line per tool call, and nothing else', () => {
  const entries = historyOfTurns('claude-a', [
    turn(0, [
      user('Plan the Nagano trip', ['data:image/png;base64,AAAA']),
      { type: 'reasoning', id: 'r1', summary: ['secret thoughts'], content: [] },
      todoAdd,
      { type: 'mcpToolCall', id: 'tool-2', server: 'codexui', tool: 'todo_update', arguments: { action: 'list' }, status: 'completed' },
      { type: 'mcpToolCall', id: 'tool-3', server: 'Update plan', tool: 'Update plan', arguments: {}, status: 'completed' },
      { type: 'commandExecution', id: 'c1', command: 'ls -la /secret\necho hi', description: '', aggregatedOutput: 'TOOL OUTPUT', status: 'completed' },
      { type: 'webSearch', id: 'w1', query: 'Nagano winter tyres', action: { type: 'search', query: 'Nagano winter tyres' } },
      reply('I added the car booking to your list.'),
    ]),
    turn(5, [user(`${HANDOVER_HEAD} You're picking up an ongoing conversation.`), reply('NO_REPLY')]),
    turn(10, [user('[From channel “Everything”] Which car did we pick?'), reply('`NO_REPLY`')]),
  ])
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.text]), [
    ['user', 'Plan the Nagano trip'],
    ['tool', '[used todo_update: added "Book the Nagano car" as the user\'s own to-do]'],
    ['tool', '[ran a command: ls -la /secret]'],
    ['tool', '[searched the web: Nagano winter tyres]'],
    ['reply', 'I added the car booking to your list.'],
    ['mail', '[From channel “Everything”] Which car did we pick?'],
  ], 'no photos, reasoning, tool output, plan bookkeeping, handover or silent reply')
  assert.equal(entries[0].atMs, (sec(0)) * 1000, 'a message at its reply\'s start')
  assert.equal(entries[4].atMs, sec(1) * 1000, 'a reply at its end')
})

test('each tool call reads as one short line saying what it did', () => {
  assert.equal(toolLine({ type: 'dynamicToolCall', tool: 'todo_update', arguments: { action: 'start', text: 'Compare winter cars' } }), '[used todo_update: started "Compare winter cars"]')
  assert.equal(toolLine({ type: 'mcpToolCall', server: 'codexui', tool: 'todo_update', arguments: { action: 'message', todoId: 't1', message: 'Check the excess too' } }), '[used todo_update: messaged the chat of a task: "Check the excess too"]')
  assert.equal(toolLine({ type: 'mcpToolCall', server: 'codexui', tool: 'todo_update', arguments: { action: 'complete' } }), '[used todo_update: finished a task]')
  assert.equal(toolLine({ type: 'mcpToolCall', server: 'codexui', tool: 'inbox_post', arguments: { kind: 'decision', title: 'Which car should I book?' } }), '[used inbox_post: posted a decision card "Which car should I book?"]')
  assert.equal(toolLine({ type: 'mcpToolCall', server: 'codexui', tool: 'channels', arguments: { action: 'list' } }), null, 'a look at the channels is bookkeeping')
  assert.equal(toolLine({ type: 'mcpToolCall', server: 'gmail', tool: 'search_threads', arguments: { query: 'from:airline' } }), '[used search_threads: from:airline]')
  assert.equal(toolLine({ type: 'fileChange', changes: [{ path: '/a/b/plan.md' }, { path: '/a/c.md' }, { path: 'd.md' }, { path: 'e.md' }] }), '[changed plan.md, c.md, d.md and 1 more]')
  assert.equal(toolLine({ type: 'webSearch', query: 'x', action: { type: 'openPage', url: 'https://example.com/fares' } }), '[opened https://example.com/fares]')
  assert.equal(toolLine({ type: 'askedQuestions', questions: [{ question: 'Which car?', answer: 'JR Fit' }] }), '[asked the user "Which car?", answered "JR Fit"]')
  assert.equal(toolLine({ type: 'reasoning', summary: ['x'] }), null)
  assert.ok(toolLine({ type: 'commandExecution', command: 'x'.repeat(500) }).length <= 160, 'one short line')
})

test('condensed versions are read where each agent keeps them: in the history, or in a rollout', () => {
  const claude = buildTurnsFromChain([
    { type: 'user', uuid: 'u1', timestamp: '2026-12-14T01:00:00.000Z', message: { role: 'user', content: 'Plan the trip' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-14T01:00:05.000Z', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } },
    { type: 'user', uuid: 'c1', parentUuid: 'a1', timestamp: '2026-12-14T01:10:00.000Z', message: { role: 'user', content: '<command-name>/compact</command-name>' } },
    { type: 'system', subtype: 'compact_boundary', uuid: 'b1', logicalParentUuid: 'c1', timestamp: '2026-12-14T01:10:30.000Z', compactMetadata: { trigger: 'manual' } },
    { type: 'user', uuid: 's1', parentUuid: 'b1', timestamp: '2026-12-14T01:10:31.000Z', isCompactSummary: true, message: { role: 'user', content: 'Summary: Jo is planning a Nagano ski week, 23 to 30 Jan.' } },
  ], '/work').turns
  const marks = claude.flatMap((entry) => entry.items).filter((item) => item.type === 'contextCompaction')
  assert.deepEqual(marks, [{ type: 'contextCompaction', id: 'b1', summary: 'Summary: Jo is planning a Nagano ski week, 23 to 30 Jan.' }], 'one mark, with its summary')

  const opencode = buildTurns([
    { type: 'user', id: 'msg_1', text: 'Plan the trip', time: { created: T0 } },
    { type: 'assistant', id: 'msg_2', content: [{ type: 'text', text: 'On it.' }], time: { created: T0 + 1000 } },
    { type: 'idle', id: 'msg_3', outcome: 'succeeded', time: { created: T0 + 2000 } },
    { type: 'compaction', id: 'msg_4', status: 'completed', reason: 'manual', summary: 'The user plans a ski week.', time: { created: T0 + 60_000 } },
  ], '/work')
  assert.deepEqual(opencode.at(-1).items, [{ type: 'contextCompaction', id: 'msg_4', summary: 'The user plans a ski week.' }])

  const rollout = [
    JSON.stringify({ timestamp: '2026-12-14T01:00:00.000Z', type: 'session_meta', payload: { id: 'x' } }),
    JSON.stringify({ timestamp: '2026-12-14T01:20:00.000Z', type: 'compacted', payload: { message: 'Older summary.' } }),
    '{ half a line',
    JSON.stringify({ timestamp: '2026-12-14T01:40:00.000Z', type: 'compacted', payload: { message: '', replacement_history: [{ type: 'compaction', encrypted_content: 'gAAA' }] } }),
    JSON.stringify({ timestamp: '2026-12-14T02:00:00.000Z', type: 'compacted', payload: { message: 'Newest summary: the car is the last thing left.' } }),
  ].join('\n')
  const summaries = codexCompactionSummaries(rollout)
  assert.deepEqual(summaries, [
    { atMs: Date.parse('2026-12-14T01:20:00.000Z'), text: 'Older summary.' },
    { atMs: Date.parse('2026-12-14T02:00:00.000Z'), text: 'Newest summary: the car is the last thing left.' },
  ], 'one kept only in a form no one else can read is left out')
  const codex = historyOfTurns('019b-codex', [turn(0, [user('Before')]), turn(30, [user('Between')]), turn(90, [user('After')])], summaries)
  assert.deepEqual(codex.map((entry) => entry.kind === 'summary' ? entry.text : entry.text), ['Before', 'Older summary.', 'Between', 'Newest summary: the car is the last thing left.', 'After'], 'each in its place in time')
})

test('reading a channel\'s chats asks each one\'s agent, and a Codex chat\'s rollout for its condensed versions', async () => {
  const asked = []
  const history = createChannelHistory({
    rpc: async (method, params) => {
      asked.push(params.threadId)
      if (params.threadId === 'claude-gone') throw new Error('Claude chat claude-gone was not found.')
      return { thread: { path: params.threadId.startsWith('019b') ? '/rollouts/x.jsonl' : null, turns: [turn(0, [user(`hi from ${params.threadId}`)])] } }
    },
    readText: async (path) => {
      assert.equal(path, '/rollouts/x.jsonl')
      return JSON.stringify({ timestamp: '2026-12-14T00:59:00.000Z', type: 'compacted', payload: { message: 'Codex summary.' } })
    },
  })
  const [codex, gone, opencode] = await history.readChats(['019b-codex', 'claude-gone', 'opencode-ses_1'])
  assert.deepEqual(codex.map((entry) => entry.text), ['Codex summary.', 'hi from 019b-codex'])
  assert.deepEqual(gone, [], 'a chat that is gone gives no history')
  assert.deepEqual(opencode.map((entry) => entry.text), ['hi from opencode-ses_1'])
  assert.deepEqual(asked, ['019b-codex', 'claude-gone', 'opencode-ses_1'])
})

/** A channel that ran on Claude, then OpenCode, whose first chat condensed once. */
function channelHistories() {
  const claude = historyOfTurns('claude-a', [
    turn(0, [user('Plan the Nagano ski week, 23 to 30 Jan.'), reply('Noted. Flights first?')]),
    turn(20, [{ type: 'contextCompaction', id: 'cc', summary: 'Jo plans a Nagano ski week, 23 to 30 Jan; flights are booked.' }]),
    turn(30, [user('Find a hotel near the lifts.'), todoAdd, reply('Hotel Hakuba is closest; I added the car booking.')]),
    turn(60, [user('Which pass covers both resorts?'), reply('The Hakuba Valley pass.')]),
  ])
  const opencode = historyOfTurns('opencode-ses_b', [
    turn(45, [user('[From channel “Everything”] Also check the excess on the rental car.'), reply('The excess is ¥100,000.')]),
    turn(70, [user('Thanks, book the Hakuba Valley pass reminder.'), reply('Done.')]),
  ])
  return [claude, opencode]
}

test('a new chat is handed the newest condensed version and everything after it, in time order across its chats', () => {
  const handover = buildHandover({ channel: { name: 'Japan trip', purpose: 'Plan the ski week.' }, histories: channelHistories(), forThreadId: '', seenUntilMs: 0, contextWindow: 1_000_000, timeZone: ZONE })
  const { text } = handover
  assert.ok(isHandoverMessage(text))
  assert.ok(text.startsWith(`${HANDOVER_HEAD} You're picking up an ongoing conversation. Here's what it's for, a condensed version of earlier messages, and the latest messages.`))
  assert.match(text, /\n\nWhat it's for: the user's channel “Japan trip”\. Plan the ski week\.\n\n/u)
  assert.match(text, /\n\nA condensed version of earlier messages:\nJo plans a Nagano ski week, 23 to 30 Jan; flights are booked\.\n\n/u)
  assert.doesNotMatch(text, /Flights first\?/u, 'what the condensed version covers is not repeated')
  const latest = text.slice(text.indexOf('The latest messages, oldest first:'))
  const order = ['Find a hotel near the lifts.', '[used todo_update: added "Book the Nagano car"', 'Hotel Hakuba is closest', 'Also check the excess', 'The excess is ¥100,000.', 'Which pass covers both resorts?', 'The Hakuba Valley pass.', 'Thanks, book the Hakuba', 'Done.']
  const at = order.map((words) => latest.indexOf(words))
  assert.ok(at.every((index) => index > 0), `every line is there: ${JSON.stringify(at)}`)
  assert.deepEqual([...at].sort((left, right) => left - right), at, 'in time order, across both chats')
  assert.match(latest, /\n\[Mon 14 Dec, 9:30 AM\] User: Find a hotel near the lifts\.\n/u, 'each with when it was said, in the home time zone')
  assert.match(latest, /\nCodexUI: |\] CodexUI: \[From channel “Everything”\]/u, 'a message CodexUI sent says so')
  assert.match(latest, /\] Assistant: The excess is ¥100,000\./u)
  assert.doesNotMatch(text, /SECRET TOOL OUTPUT/u)
  assert.equal(handover.condensed, true)
  assert.equal(handover.leftOut, 0)
  assert.doesNotMatch(text, /left out/u, 'nothing left out, so nothing said about it')
  assert.match(text, /Search anything earlier with the channel_history tool\.$/u)
  assert.doesNotMatch(text.replace(latest, ''), PROVIDER_WORDS, 'its own words name no agent or provider')
  assert.doesNotMatch(latest.replace(/^The latest messages, oldest first:\n/u, '').split('\n').filter((line) => !/^\[/u.test(line)).join('\n'), PROVIDER_WORDS)
})

test('without a condensed version, it hands over the latest messages alone, and says nothing of one', () => {
  const [claude, opencode] = channelHistories()
  const handover = buildHandover({ channel: { name: 'Japan trip', purpose: '' }, histories: [claude.filter((entry) => entry.kind !== 'summary'), opencode], forThreadId: '', seenUntilMs: 0, contextWindow: null, timeZone: ZONE })
  assert.ok(handover.text.startsWith(`${HANDOVER_HEAD} You're picking up an ongoing conversation. Here's what it's for, and the latest messages.`))
  assert.match(handover.text, /What it's for: the user's channel “Japan trip”\.\n\n/u)
  assert.doesNotMatch(handover.text, /condensed version of earlier/u)
  assert.match(handover.text, /Plan the Nagano ski week, 23 to 30 Jan\./u, 'from the very first message')
  assert.equal(handover.budget, DEFAULT_CONTEXT_WINDOW / 4, 'a quarter of the default window for a model whose window is unknown')
})

test('a chat coming back on duty gets only what the others said since its bookmark, and not its own', () => {
  const histories = channelHistories()
  const handover = buildHandover({ channel: { name: 'Japan trip', purpose: '' }, histories, forThreadId: 'claude-a', seenUntilMs: (sec(44)) * 1000, contextWindow: 1_000_000, timeZone: ZONE })
  assert.equal(handover.condensed, false, 'a condensed version older than the bookmark stays out')
  const latest = handover.text.slice(handover.text.indexOf('The latest messages'))
  assert.match(latest, /The excess is ¥100,000\./u)
  assert.match(latest, /Thanks, book the Hakuba/u)
  assert.doesNotMatch(latest, /Which pass covers/u, 'its own messages, which it holds, stay out')
  assert.equal(buildHandover({ channel: { name: 'Japan trip', purpose: '' }, histories, forThreadId: 'claude-a', seenUntilMs: sec(200) * 1000, contextWindow: null, timeZone: ZONE }), null, 'nothing new: no handover')
})

test('a handover fits a quarter of the receiving model\'s window: the oldest messages go first, and it says how many', () => {
  const many = historyOfTurns('claude-a', Array.from({ length: 200 }, (_, index) => turn(index * 2, [user(`Question ${String(index)}: ${'word '.repeat(60)}`), reply(`Answer ${String(index)}: ${'reply '.repeat(60)}`)])))
  const handover = buildHandover({ channel: { name: 'Big', purpose: '' }, histories: [many], forThreadId: '', seenUntilMs: 0, contextWindow: 40_000, timeZone: ZONE })
  assert.equal(handover.budget, 10_000)
  assert.ok(handover.tokens <= handover.budget, `${String(handover.tokens)} tokens fit in ${String(handover.budget)}`)
  assert.equal(estimateTokens(handover.text), handover.tokens)
  assert.ok(handover.leftOut > 0 && handover.kept > 0)
  assert.equal(handover.kept + handover.leftOut, 400)
  assert.match(handover.text, /Answer 199: /u, 'the newest is kept')
  assert.doesNotMatch(handover.text, /Question 0: /u, 'the oldest goes first')
  assert.match(handover.text, new RegExp(`The ${String(handover.leftOut)} oldest of the latest messages \\(about [\\d,]+ words\\) were left out to fit\\. Search anything earlier with the channel_history tool\\.$`, 'u'))

  const longSummary = [{ kind: 'summary', text: `START ${'detail '.repeat(20_000)} END`, atMs: T0, threadId: 'claude-a' }, { kind: 'user', text: 'Latest ask', atMs: T0 + 1000, threadId: 'claude-a' }]
  const clipped = buildHandover({ channel: { name: 'Big', purpose: '' }, histories: [longSummary], forThreadId: '', seenUntilMs: 0, contextWindow: 40_000, timeZone: ZONE })
  assert.ok(clipped.tokens <= clipped.budget)
  assert.match(clipped.text, /END/u)
  assert.doesNotMatch(clipped.text, /START/u, 'a condensed version too long to fit loses its start')
  assert.match(clipped.text, /The start of the condensed version was left out to fit\./u)
})

test('histories merge by time, and entries at the same moment keep the order the chats started', () => {
  const merged = mergeHistories([
    [{ kind: 'user', text: 'a1', atMs: 10, threadId: 'a' }, { kind: 'reply', text: 'a2', atMs: 30, threadId: 'a' }],
    [{ kind: 'user', text: 'b1', atMs: 20, threadId: 'b' }, { kind: 'reply', text: 'b2', atMs: 30, threadId: 'b' }],
  ])
  assert.deepEqual(merged.map((entry) => entry.text), ['a1', 'b1', 'a2', 'b2'])
})
