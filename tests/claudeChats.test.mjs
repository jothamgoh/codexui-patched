import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Inside the checkout, so the Claude SDK the backend names resolves from its node_modules.
const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-claude-chats-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'claude-chats.mjs')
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

const { createClaudeChats, ClaudeUnavailableError, CLAUDE_SIGNED_OUT_MESSAGE, ClaudeBackend, CLAUDE_HOST_DOWN_MESSAGE } = await loadModules(
  '../src/server/claudeChats.ts',
  '../src/server/claudeBackend.ts',
  '../src/server/claudeProcessHost.ts',
)

/** A Claude backend behind a fake: records each rpc, answers thread/start with a new chat and turn/start with its reply. */
function fakeClaude({ status = async () => ({ connected: true }), failTurn = false, turn = { id: 'turn-first' } } = {}) {
  const calls = []
  return {
    calls,
    claude: {
      readProviderStatus: status,
      isListedChat: async (threadId) => threadId === 'claude-listed',
      rpc: async (method, params) => {
        calls.push({ method, params })
        if (method === 'thread/start') return { thread: { id: 'claude-new' } }
        if (method === 'turn/start' && failTurn) throw new Error('Claude Code closed before the message was sent. Send it again.')
        if (method === 'turn/start') return { turn }
        return {}
      },
    },
  }
}

test('CodexUI starts its own chats as Claude chats on the default model, named, with any first message', async () => {
  const { calls, claude } = fakeClaude()
  const titles = []
  const chats = createClaudeChats({ claude, saveTitle: async (threadId, name) => { titles.push({ threadId, name }) }, defaults: () => ({ model: 'claude-default', effort: 'high' }) })

  assert.deepEqual(await chats.start({ cwd: '/work/trip', name: 'Japan trip' }), { threadId: 'claude-new', turnId: '' }, 'no message, no reply')
  assert.deepEqual(calls, [
    { method: 'thread/start', params: { model: 'claude-default', cwd: '/work/trip', effort: 'high' } },
    { method: 'thread/name/set', params: { threadId: 'claude-new', name: 'Japan trip' } },
  ])
  assert.deepEqual(titles, [{ threadId: 'claude-new', name: 'Japan trip' }], 'the name is kept where pages read chat names')

  calls.length = 0
  assert.deepEqual(
    await chats.start({ cwd: '/work/trip', name: 'Book the car', message: 'Book the car\n\nCompare winter cars.' }),
    { threadId: 'claude-new', turnId: 'turn-first' },
    'the reply the first message started',
  )
  assert.deepEqual(calls.map((call) => call.method), ['thread/start', 'thread/name/set', 'turn/start'])
  assert.deepEqual(calls[2].params, { threadId: 'claude-new', input: [{ type: 'text', text: 'Book the car\n\nCompare winter cars.' }] })

  const effortless = createClaudeChats({ claude, saveTitle: async () => {}, defaults: () => ({ model: 'claude-model:fable', effort: '' }) })
  calls.length = 0
  await effortless.start({ cwd: '/work', name: 'x' })
  assert.deepEqual(calls[0].params, { model: 'claude-model:fable', cwd: '/work' })

  assert.equal(await chats.exists('claude-listed'), true)
  assert.equal(await chats.exists('claude-archived'), false)
  assert.equal(await chats.exists('019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8'), false, 'a Codex chat is never a channel chat')
})

test('a new chat can start at its own effort, which only its thread/start carries', async () => {
  const { calls, claude } = fakeClaude()
  const chats = createClaudeChats({ claude, saveTitle: async () => {}, defaults: () => ({ model: 'claude-default', effort: 'high' }) })
  await chats.start({ cwd: '/work', name: 'Check the job boards', message: 'Check the job boards', effort: 'low' })
  assert.deepEqual(calls.map(({ method, params }) => ({ method, params })), [
    { method: 'thread/start', params: { model: 'claude-default', cwd: '/work', effort: 'low' } },
    { method: 'thread/name/set', params: { threadId: 'claude-new', name: 'Check the job boards' } },
    { method: 'turn/start', params: { threadId: 'claude-new', input: [{ type: 'text', text: 'Check the job boards' }] } },
  ], 'the first message runs at the effort the chat started with')

  const effortless = createClaudeChats({ claude, saveTitle: async () => {}, defaults: () => ({ model: 'claude-model:fable', effort: '' }) })
  calls.length = 0
  await effortless.start({ cwd: '/work', name: 'x', effort: 'max' })
  assert.deepEqual(calls[0].params, { model: 'claude-model:fable', cwd: '/work', effort: 'max' }, 'also without a default effort')

  const unnamed = fakeClaude({ turn: {} })
  const quiet = createClaudeChats({ claude: unnamed.claude, saveTitle: async () => {}, defaults: () => ({ model: 'claude-default', effort: '' }) })
  assert.deepEqual(await quiet.start({ cwd: '/work', name: 'x', message: 'Go' }), { threadId: 'claude-new', turnId: '' }, 'a reply Claude did not name')
})

test('a chat that cannot take its first message is deleted again', async () => {
  const { calls, claude } = fakeClaude({ failTurn: true })
  const chats = createClaudeChats({ claude, saveTitle: async () => {}, defaults: () => ({ model: 'claude-default', effort: '' }) })
  await assert.rejects(chats.start({ cwd: '/work', name: 'Book it', message: 'Go' }), /closed before the message was sent/u)
  assert.deepEqual(calls.map((call) => call.method), ['thread/start', 'thread/name/set', 'turn/start', 'thread/delete'])
})

test("when Claude can't run, starting a chat says so in words the page can show", async () => {
  const cases = [
    [async () => ({ connected: false }), CLAUDE_SIGNED_OUT_MESSAGE],
    [async () => { throw new Error(CLAUDE_HOST_DOWN_MESSAGE) }, CLAUDE_HOST_DOWN_MESSAGE],
    [async () => { throw new Error('Claude Code did not respond.') }, "Claude can't run on this computer right now: Claude Code did not respond."],
  ]
  for (const [status, message] of cases) {
    const { calls, claude } = fakeClaude({ status })
    const chats = createClaudeChats({ claude, saveTitle: async () => {}, defaults: () => ({ model: 'claude-default', effort: '' }) })
    await assert.rejects(chats.start({ cwd: '/work', name: 'x' }), (error) => error instanceof ClaudeUnavailableError && error.message === message)
    assert.deepEqual(calls, [], 'no chat is started')
  }
  assert.equal(CLAUDE_SIGNED_OUT_MESSAGE, "Claude isn't signed in on this computer. Sign in under Accounts, then try again.")
})

/**
 * A Claude backend whose SDK is faked: each Claude Code process it would start is recorded with
 * its options and stays open until closed. `instructions` holds each chat's instructions.
 */
async function withBackend(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-claude-chats-')))
  const previous = process.env.CODEXUI_CLAUDE_COMPUTER_USE_MCP_FILE
  delete process.env.CODEXUI_CLAUDE_COMPUTER_USE_MCP_FILE
  const instructions = new Map()
  const backend = new ClaudeBackend(join(directory, 'threads.json'), {
    accountSwitcherPath: null,
    claudeConfigDir: directory,
    chatInstructions: async (threadId) => {
      const value = instructions.get(threadId)
      if (value instanceof Error) throw value
      return value ?? null
    },
  })
  backend.readRuntime = async () => ({ connected: true, account: {}, models: [] })
  const processes = []
  backend.sdk = async () => ({
    query: ({ options }) => {
      const process = { options, closed: false }
      processes.push(process)
      let release
      const ended = new Promise((resolve) => { release = resolve })
      return {
        async *[Symbol.asyncIterator]() { await ended },
        close: () => { process.closed = true; release() },
        interrupt: async () => {},
      }
    },
  })
  t.after(async () => {
    backend.dispose()
    if (previous === undefined) delete process.env.CODEXUI_CLAUDE_COMPUTER_USE_MCP_FILE
    else process.env.CODEXUI_CLAUDE_COMPUTER_USE_MCP_FILE = previous
    // The backend saves chat settings in the background; a last save can land while this runs.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const startChat = async () => (await backend.rpc('thread/start', { model: 'claude-default', cwd: directory })).thread.id
  const send = (threadId, text) => backend.rpc('turn/start', { threadId, input: [{ type: 'text', text }] })
  /** Ends the chat's reply as Claude Code does, leaving its process open for the next one. */
  const finish = (threadId) => backend.handleMessage(backend.runners.get(threadId.slice('claude-'.length)), { type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: {} })
  return { backend, directory, instructions, processes, startChat, send, finish }
}

test("a new chat's first reply, as start answers it, is the one the Claude backend completes, at the effort asked for", async (t) => {
  const { backend, directory, processes, finish } = await withBackend(t)
  const completed = []
  backend.onNotification(({ method, params }) => {
    if (method === 'turn/completed') completed.push({ threadId: params.threadId, turnId: params.turn.id })
  })
  const chats = createClaudeChats({ claude: backend, saveTitle: async () => {}, defaults: () => ({ model: 'claude-default', effort: 'high' }) })

  const { threadId, turnId } = await chats.start({ cwd: directory, name: 'Check the job boards', message: 'Check the job boards', effort: 'low' })
  assert.notEqual(turnId, '')
  assert.equal(processes.length, 1)
  assert.deepEqual([processes[0].options.effort, processes[0].options.title], ['low', 'Check the job boards'], 'Claude Code runs the first message at that effort')
  finish(threadId)
  assert.deepEqual(completed, [{ threadId, turnId }])
})

/** The SDK's empty prompt that ordinary chats always had, now never recorded in the session either. */
const ORDINARY_PROMPT = { type: 'custom', prompt: '', snapshot: false }

test("a channel chat's instructions reach each reply as its system prompt, and an edit reaches the next reply", async (t) => {
  const { backend, instructions, processes, startChat, send, finish } = await withBackend(t)
  const threadId = await startChat()
  await backend.rpc('thread/name/set', { threadId, name: 'Japan trip' })
  assert.equal((await backend.rpc('thread/read', { threadId })).thread.name, 'Japan trip', 'named before its first message')
  instructions.set(threadId, 'You are Claude in the user\'s CodexUI channel “Japan trip”.')

  await send(threadId, 'What is left to book?')
  assert.equal(processes.length, 1)
  assert.deepEqual(processes[0].options.systemPrompt, { type: 'custom', prompt: 'You are Claude in the user\'s CodexUI channel “Japan trip”.', snapshot: false })
  assert.equal(processes[0].options.title, 'Japan trip', 'Claude Code names the new session after the channel')
  assert.equal(processes[0].options.sessionId, threadId.slice('claude-'.length))
  finish(threadId)

  await send(threadId, 'And the lifts?')
  assert.equal(processes.length, 1, 'unchanged instructions keep the warm process')
  finish(threadId)

  const warm = backend.runners.get(threadId.slice('claude-'.length))
  instructions.set(threadId, 'You are Claude in the user\'s CodexUI channel “Ski week”.')
  await send(threadId, 'Anything else?')
  assert.equal(processes.length, 2, 'changed instructions start a new process for the next reply')
  assert.equal(warm.closed, true, 'the old process is let go')
  assert.notEqual(backend.runners.get(threadId.slice('claude-'.length)), warm)
  assert.equal(processes[1].options.systemPrompt.prompt, 'You are Claude in the user\'s CodexUI channel “Ski week”.')
  finish(threadId)

  instructions.delete(threadId)
  await send(threadId, 'Still a channel?')
  assert.equal(processes.length, 3, 'a deleted channel leaves an ordinary chat')
  assert.deepEqual(processes[2].options.systemPrompt, ORDINARY_PROMPT)
})

test('ordinary chats get no instructions, an unrecorded prompt, and no title unless named early', async (t) => {
  const { instructions, processes, startChat, send } = await withBackend(t)
  const threadId = await startChat()
  await send(threadId, 'Hello')
  assert.deepEqual(processes[0].options.systemPrompt, ORDINARY_PROMPT)
  assert.equal('title' in processes[0].options, false)

  const broken = await startChat()
  instructions.set(broken, new Error('codexui-channels.json is not valid channel state'))
  await send(broken, 'Hello')
  assert.deepEqual(processes[1].options.systemPrompt, ORDINARY_PROMPT, 'unreadable instructions leave an ordinary chat')
})
