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
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { ChatCondenser, condenseAfterReply, readReplyContext, CONDENSING_KINDS } = await loadModule('../src/server/chatCondenser.ts')

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** A channel's chat at rest after a reply that left 250K tokens of context in a 1M window. */
const check = (fields = {}) => ({
  kind: 'channel',
  reply: { turnId: 'turn-1', status: 'completed' },
  context: { contextTokens: 250_000, contextWindow: 1_000_000 },
  busy: false,
  waitingOnUser: false,
  paused: false,
  condensedAfter: null,
  condenseAtTokens: 200_000,
  ...fields,
})

test('a channel\'s chat condenses after a reply that leaves it past the set point, and only then', () => {
  assert.deepEqual(condenseAfterReply(check()), { condense: true, setPoint: 200_000 })
  assert.equal(condenseAfterReply(check({ context: { contextTokens: 200_000, contextWindow: 1_000_000 } })).condense, true, 'at the set point counts as past it')
  assert.equal(condenseAfterReply(check({ context: { contextTokens: 199_999, contextWindow: 1_000_000 } })).condense, false)
  assert.equal(condenseAfterReply(check({ context: { contextTokens: 307_000, contextWindow: null } })).condense, true, 'an unknown window keeps the set point')
})

test('a chat with a smaller window condenses earlier: never past 60% of it', () => {
  const small = (contextTokens) => condenseAfterReply(check({ context: { contextTokens, contextWindow: 128_000 } }))
  assert.deepEqual(small(80_000), { condense: true, setPoint: 76_800 })
  assert.equal(small(70_000).condense, false)
  assert.deepEqual(condenseAfterReply(check({ condenseAtTokens: 500_000, context: { contextTokens: 600_000, contextWindow: 1_000_000 } })), { condense: true, setPoint: 500_000 })
})

test('only a channel\'s chat, after a reply that finished, at rest, with nothing waiting on the user, once per reply', () => {
  assert.deepEqual([...CONDENSING_KINDS], ['channel'], 'task chats could join here later')
  const no = (fields) => {
    const decision = condenseAfterReply(check(fields))
    assert.equal(decision.condense, false, JSON.stringify(fields))
    return decision.reason
  }
  assert.match(no({ kind: 'other' }), /not a channel/u)
  assert.match(no({ kind: 'task' }), /not a channel/u)
  assert.match(no({ reply: { turnId: 'turn-1', status: 'failed' } }), /did not finish/u)
  assert.match(no({ reply: { turnId: 'turn-1', status: 'interrupted' } }), /did not finish/u)
  assert.match(no({ busy: true }), /working/u)
  assert.match(no({ waitingOnUser: true }), /waits on the user/u)
  assert.match(no({ paused: true }), /usage limit/u)
  assert.match(no({ context: null }), /no context size/u)
  assert.match(no({ condensedAfter: 'turn-1' }), /already condensed after this reply/u)
  assert.equal(condenseAfterReply(check({ condensedAfter: 'turn-0' })).condense, true, 'a later reply condenses again')
})

test('the context is read the same from every backend: the whole prompt, cached reads included, and its answer', () => {
  // Claude: input + cache read + cache written; OpenCode the same; Codex: input with its cached part.
  const claude = { threadId: 'claude-1', turnId: 't', tokenUsage: { total: {}, last: { inputTokens: 307_000, cachedInputTokens: 306_000, outputTokens: 900, reasoningOutputTokens: 0, totalTokens: 307_900 }, modelContextWindow: 1_000_000 } }
  assert.deepEqual(readReplyContext(claude), { contextTokens: 307_900, contextWindow: 1_000_000 })
  const codex = { threadId: 'c', turnId: 't', tokenUsage: { total: {}, last: { inputTokens: 90_000, cachedInputTokens: 80_000, outputTokens: 2_000, reasoningOutputTokens: 500 }, modelContextWindow: 272_000 } }
  assert.deepEqual(readReplyContext(codex), { contextTokens: 92_000, contextWindow: 272_000 }, 'without a total, input and output')
  assert.equal(readReplyContext({ threadId: 'c', tokenUsage: { last: { totalTokens: 0 } } }), null)
  assert.equal(readReplyContext({ threadId: 'c' }), null)
})

/** A condenser over a fake router; `channels` lists the chats that are channels' chats. */
function condenserWith({ channels = ['claude-everything'], condenseAtTokens = 200_000, waiting = [], paused = [], rpc } = {}) {
  const calls = []
  const logs = []
  const condenser = new ChatCondenser({
    chatKind: async (threadId) => (channels.includes(threadId) ? 'channel' : 'other'),
    settings: async () => ({ condenseAtTokens }),
    waitingOnUser: (threadId) => waiting.includes(threadId),
    paused: (threadId) => paused.includes(threadId),
    rpc: async (method, params) => {
      calls.push([method, params.threadId])
      if (rpc) return rpc(method, params)
      return {}
    },
    log: (line) => logs.push(line),
  })
  const hear = (method, params) => {
    condenser.handleNotification({ method, params })
    return params
  }
  const reply = async (threadId, turnId, contextTokens, { status = 'completed', usageAfterEnd = false } = {}) => {
    hear('turn/started', { threadId, turn: { id: turnId } })
    const usage = { threadId, turnId, tokenUsage: { total: {}, last: { totalTokens: contextTokens }, modelContextWindow: 1_000_000 } }
    if (!usageAfterEnd) hear('thread/tokenUsage/updated', usage)
    const completed = hear('turn/completed', { threadId, turn: { id: turnId, status } })
    if (usageAfterEnd) hear('thread/tokenUsage/updated', usage)
    await flush()
    return completed
  }
  return { condenser, calls, logs, hear, reply }
}

test('after a reply past the set point, the channel\'s chat is told to condense once, through its own backend', async () => {
  const { calls, logs, hear, reply } = condenserWith()
  await reply('claude-everything', 'turn-1', 150_000)
  assert.deepEqual(calls, [], 'under the set point')
  await reply('claude-everything', 'turn-2', 307_000)
  assert.deepEqual(calls, [['thread/compact/start', 'claude-everything']])
  assert.match(logs[0], /307000 tokens, past its set point of 200000/u)

  // The same reply reported again (a usage update, a resume) condenses nothing more.
  hear('thread/tokenUsage/updated', { threadId: 'claude-everything', turnId: 'turn-2', tokenUsage: { last: { totalTokens: 307_000 }, modelContextWindow: 1_000_000 } })
  await flush()
  assert.equal(calls.length, 1)

  // Claude marks its condense reply; its end is no reply to weigh.
  hear('turn/started', { threadId: 'claude-everything', turn: { id: 'condense-1' }, codexuiCondense: true })
  hear('turn/completed', { threadId: 'claude-everything', turn: { id: 'condense-1', status: 'completed' }, codexuiCondense: true })
  await flush()
  assert.equal(calls.length, 1)

  await reply('claude-everything', 'turn-3', 40_000)
  assert.equal(calls.length, 1, 'condensed, the next reply is small')
  await reply('claude-everything', 'turn-4', 210_000)
  assert.equal(calls.length, 2, 'a later reply past the set point condenses again')
})

test('no other chat condenses, nor one working, waiting on the user or paused at a usage limit', async () => {
  const { calls, hear, reply } = condenserWith({ channels: ['claude-everything', 'claude-holiday', 'opencode-ses_1'], waiting: ['claude-holiday'], paused: ['opencode-ses_1'] })
  await reply('claude-coding', 'turn-1', 900_000)
  await reply('claude-holiday', 'turn-1', 900_000)
  await reply('opencode-ses_1', 'turn-1', 900_000)
  await reply('claude-everything', 'turn-1', 900_000, { status: 'failed' })
  hear('thread/backgroundTasks/updated', { threadId: 'claude-everything', tasks: [{ id: 'tests' }] })
  await reply('claude-everything', 'turn-2', 900_000)
  assert.deepEqual(calls, [])
  hear('thread/backgroundTasks/updated', { threadId: 'claude-everything', tasks: [] })
  await reply('claude-everything', 'turn-3', 900_000)
  assert.deepEqual(calls, [['thread/compact/start', 'claude-everything']])
})

test('a reply that starts while the condenser weighs the last one stops it', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const calls = []
  const condenser = new ChatCondenser({
    chatKind: async () => 'channel',
    settings: async () => {
      await gate
      return { condenseAtTokens: 200_000 }
    },
    waitingOnUser: () => false,
    paused: () => false,
    rpc: async (method, params) => { calls.push([method, params.threadId]) },
    log: () => {},
  })
  const hear = (method, params) => condenser.handleNotification({ method, params })
  hear('turn/started', { threadId: 'claude-everything', turn: { id: 'turn-1' } })
  hear('thread/tokenUsage/updated', { threadId: 'claude-everything', turnId: 'turn-1', tokenUsage: { last: { totalTokens: 300_000 } } })
  hear('turn/completed', { threadId: 'claude-everything', turn: { id: 'turn-1', status: 'completed' } })
  hear('turn/started', { threadId: 'claude-everything', turn: { id: 'turn-2' } })
  release()
  await flush()
  assert.deepEqual(calls, [])
})

test('a backend that reports a reply\'s size after its end is weighed then', async () => {
  const { calls, reply } = condenserWith({ channels: ['opencode-ses_1'] })
  await reply('opencode-ses_1', 'msg_user1', 250_000, { usageAfterEnd: true })
  assert.deepEqual(calls, [['thread/compact/start', 'opencode-ses_1']])
})

test('a condense that fails, such as out of usage, is not tried again until the next reply', async () => {
  let fail = true
  const { calls, logs, hear, reply } = condenserWith({ rpc: async () => { if (fail) throw new Error('You\'ve hit your session limit') } })
  await reply('claude-everything', 'turn-1', 300_000)
  hear('thread/tokenUsage/updated', { threadId: 'claude-everything', turnId: 'turn-1', tokenUsage: { last: { totalTokens: 300_000 } } })
  await flush()
  assert.equal(calls.length, 1)
  assert.match(logs.at(-1), /Could not condense chat claude-everything; it tries again after its next reply: You've hit your session limit/u)
  fail = false
  await reply('claude-everything', 'turn-2', 301_000)
  assert.equal(calls.length, 2)
})

test('a Codex chat\'s condense reply is marked for every later listener, since Codex marks nothing itself', async () => {
  const { calls, hear, reply } = condenserWith({ channels: ['019b-codex-chat'] })
  await reply('019b-codex-chat', 'turn-1', 230_000)
  assert.deepEqual(calls, [['thread/compact/start', '019b-codex-chat']])
  const started = hear('turn/started', { threadId: '019b-codex-chat', turn: { id: 'turn-compact' } })
  assert.equal(started.codexuiCondense, true)
  // Still marked as Codex reports the old size again.
  hear('thread/tokenUsage/updated', { threadId: '019b-codex-chat', turnId: 'turn-compact', tokenUsage: { last: { totalTokens: 230_000 } } })
  const completed = hear('turn/completed', { threadId: '019b-codex-chat', turn: { id: 'turn-compact', status: 'completed' } })
  await flush()
  assert.equal(completed.codexuiCondense, true)
  assert.equal(calls.length, 1, 'the condense is no reply to weigh')
  const next = hear('turn/started', { threadId: '019b-codex-chat', turn: { id: 'turn-2' } })
  assert.equal(next.codexuiCondense, undefined, 'only the one turn after the request')
})
