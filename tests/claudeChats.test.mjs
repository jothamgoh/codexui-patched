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

const { ClaudeBackend } = await loadModules('../src/server/claudeBackend.ts')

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
  return { backend, instructions, processes, startChat, send, finish }
}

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
  assert.equal('systemPrompt' in processes[2].options, false)
})

test('ordinary chats start Claude Code exactly as before: no system prompt, and no title unless named early', async (t) => {
  const { instructions, processes, startChat, send } = await withBackend(t)
  const threadId = await startChat()
  await send(threadId, 'Hello')
  assert.equal('systemPrompt' in processes[0].options, false)
  assert.equal('title' in processes[0].options, false)

  const broken = await startChat()
  instructions.set(broken, new Error('codexui-channels.json is not valid channel state'))
  await send(broken, 'Hello')
  assert.equal('systemPrompt' in processes[1].options, false, 'unreadable instructions leave an ordinary chat')
})
