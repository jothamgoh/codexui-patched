import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-opencode-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

async function loadModule(relativePath) {
  const outfile = join(bundleDir, `${relativePath.replace(/[^a-z0-9]/giu, '_')}.mjs`)
  await build({
    entryPoints: [new URL(relativePath, import.meta.url).pathname],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    external: ['@anthropic-ai/claude-agent-sdk', 'zod', '@opencode/client', '@opencode/client/service'],
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

const transcript = await loadModule('../src/server/opencodeTranscript.ts')
const { OpenCodeBackend } = await loadModule('../src/server/opencodeBackend.ts')
const { BackendRouter } = await loadModule('../src/server/backendRouter.ts')
const { openCodeProviderRoute } = await loadModule('../src/server/opencodeRoutes.ts')
const { openCodeToolRoute, createOpenCodeChatTools } = await loadModule('../src/server/opencodeTools.ts')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** An OpenCode client double: records calls, and plays events pushed with `emit`. */
function fakeClient(overrides = {}) {
  const calls = []
  const queue = []
  let wake = null
  const record = (name, result) => async (input) => {
    calls.push({ name, input })
    return typeof result === 'function' ? result(input) : result
  }
  const session = {
    id: 'ses_abc', projectID: 'p', cost: 0.0012, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 900, write: 0 } },
    time: { created: 1_797_000_000_000, updated: 1_797_000_100_000 }, title: 'Greeting',
    model: { providerID: 'deepseek', id: 'deepseek-flash', variant: 'high' }, location: { directory: '/work' },
  }
  const client = {
    calls,
    emit(event) {
      queue.push(event)
      wake?.()
    },
    event: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            while (queue.length === 0) await new Promise((resolve) => { wake = resolve })
            return { done: false, value: queue.shift() }
          },
          return: async () => ({ done: true, value: undefined }),
        }),
      }),
    },
    server: { info: record('server.info', { version: '2.6.5' }) },
    session: {
      create: record('session.create', (input) => ({ ...session, model: input.model, location: input.location })),
      get: record('session.get', session),
      list: record('session.list', { data: [session], cursor: {} }),
      prompt: record('session.prompt', { id: 'msg_user1', type: 'user', delivery: 'steer' }),
      update: record('session.update', undefined),
      remove: record('session.remove', undefined),
      interrupt: record('session.interrupt', { interrupted: true }),
      compact: record('session.compact', { id: 'msg_compact1', sessionID: 'ses_abc', type: 'compaction', payload: {}, delivery: 'steer', time: { created: 1_797_000_200_000 } }),
      switchModel: record('session.switchModel', undefined),
      form: { reply: record('session.form.reply', undefined), cancel: record('session.form.cancel', undefined) },
    },
    permission: { reply: record('permission.reply', undefined) },
    message: { list: record('message.list', { data: [], cursor: {} }) },
    model: {
      list: record('model.list', { data: [{
        id: 'deepseek-flash', modelID: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek Flash', type: 'chat', enabled: true, status: 'active',
        capabilities: {}, variants: [{ id: 'none' }, { id: 'low' }, { id: 'high' }], experimental: { defaultVariant: 'high' },
        time: { released: 0 }, cost: [], limit: { context: 1_048_576, output: 8192 },
      }] }),
    },
    provider: { list: record('provider.list', { data: [{ id: 'deepseek', name: 'DeepSeek' }] }) },
    integration: {
      list: record('integration.list', { data: [{ id: 'deepseek', name: 'DeepSeek', methods: [{ type: 'key' }], connections: [{ type: 'credential', id: 'cred_1', label: 'DeepSeek', method: 'key' }] }] }),
      connect: { key: record('integration.connect.key', undefined) },
      oauth: {},
    },
    credential: { list: record('credential.list', [{ id: 'cred_1', integrationID: 'deepseek', label: 'DeepSeek', active: true, value: 'sk-secret' }]) },
    ...overrides,
  }
  return client
}

function collect(backend) {
  const notes = []
  backend.onNotification((note) => notes.push(note))
  return notes
}

// ── Transcript mapping ──

test('model ids round-trip, keeping slashes in the model part', () => {
  const id = transcript.toModelId({ providerID: 'openrouter', id: 'meta/llama-4' })
  assert.equal(id, 'opencode:openrouter/meta/llama-4')
  assert.deepEqual(transcript.parseModelId(id), { providerID: 'openrouter', id: 'meta/llama-4' })
  assert.equal(transcript.parseModelId('opencode:deepseek'), null)
  assert.equal(transcript.parseModelId('claude-sonnet'), null)
})

test('a model row offers its variants as efforts and its default variant', () => {
  const row = transcript.modelRow({ id: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek Flash', variants: [{ id: 'default' }, { id: 'low' }, { id: 'max' }], experimental: { defaultVariant: 'max' }, limit: { context: 1000, output: 10 } }, 'DeepSeek')
  assert.equal(row.id, 'opencode:deepseek/deepseek-flash')
  assert.equal(row.modelProvider, 'opencode')
  assert.equal(row.providerName, 'DeepSeek')
  assert.deepEqual(row.supportedReasoningEfforts, [{ reasoningEffort: 'low' }, { reasoningEffort: 'max' }])
  assert.equal(row.defaultReasoningEffort, 'max')
})

test('history becomes turns: tools, text, a steer joining a reply, and a failed turn', () => {
  const messages = [
    { id: 'msg_u1', type: 'user', text: 'Run ls', time: { created: 1000 } },
    { id: 'msg_a1', type: 'assistant', time: { created: 1100 }, content: [
      { type: 'reasoning', text: 'Listing' },
      { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'a\nb' }], metadata: { exit: 0 } }, time: { created: 1 } },
    ] },
    { id: 'msg_u2', type: 'user', text: 'also count them', time: { created: 1150 } },
    { id: 'msg_a2', type: 'assistant', time: { created: 1200 }, content: [{ type: 'text', text: 'Two files.' }] },
    { id: 'msg_i1', type: 'idle', outcome: 'succeeded', time: { created: 1300 } },
    { id: 'msg_s1', type: 'system', text: 'Code Mode catalog updated.', time: { created: 1350 } },
    { id: 'msg_u3', type: 'user', text: 'again', time: { created: 2000 } },
    { id: 'msg_i2', type: 'idle', outcome: 'failed', error: { type: 'provider.free-limit', message: 'Free usage limit reached.' }, time: { created: 2100 } },
  ]
  const turns = transcript.buildTurns(messages, '/work')
  assert.equal(turns.length, 2)
  assert.equal(turns[0].id, 'msg_u1')
  assert.equal(turns[0].status, 'completed')
  assert.deepEqual(turns[0].items.map((item) => item.type), ['userMessage', 'reasoning', 'commandExecution', 'userMessage', 'agentMessage'])
  const command = turns[0].items[2]
  assert.equal(command.command, 'ls')
  assert.equal(command.aggregatedOutput, 'a\nb')
  assert.equal(command.exitCode, 0)
  assert.equal(turns[0].items[4].id, transcript.textItemId('msg_a2', 0))
  assert.equal(turns[1].status, 'failed')
  assert.equal(turns[1].error.message, 'Free usage limit reached.')
})

test('a condense between replies is a quiet turn of its own; one mid-reply stays in that reply; one that failed shows nothing', () => {
  const shape = (messages) => transcript.buildTurns(messages, '/work').map((turn) => [turn.status, turn.items.map((item) => item.type).join(' ')])
  const hi = [
    { id: 'msg_u1', type: 'user', text: 'Say hi', time: { created: 1000 } },
    { id: 'msg_a1', type: 'assistant', time: { created: 1100 }, content: [{ type: 'text', text: 'Hello there, friend.' }] },
    { id: 'msg_i1', type: 'idle', outcome: 'succeeded', time: { created: 1200 } },
  ]
  // As OpenCode 2.6.5 records it when a message comes while the chat condenses: one idle for both.
  const condensed = [
    ...hi,
    { id: 'msg_c1', type: 'compaction', status: 'completed', reason: 'manual', summary: '## Objective', time: { created: 2000 } },
    { id: 'msg_u2', type: 'user', text: 'Say bye', time: { created: 2100 } },
    { id: 'msg_a2', type: 'assistant', time: { created: 2200 }, content: [{ type: 'text', text: 'Bye, friend.' }] },
    { id: 'msg_i2', type: 'idle', outcome: 'succeeded', time: { created: 2300 } },
  ]
  assert.deepEqual(shape(condensed), [['completed', 'userMessage agentMessage'], ['completed', 'contextCompaction'], ['completed', 'userMessage agentMessage']])
  assert.equal(transcript.buildTurns(condensed, '/work')[1].id, 'msg_c1', 'the turn has the id its live reply had: the condense input')

  const failed = [...hi, { id: 'msg_c1', type: 'compaction', status: 'failed', reason: 'manual', error: { type: 'provider', message: 'Insufficient balance' }, time: { created: 2000 } }, { id: 'msg_i2', type: 'idle', outcome: 'failed', time: { created: 2050 } }]
  assert.deepEqual(shape(failed), [['completed', 'userMessage agentMessage'], ['completed', '']])

  const midReply = [
    { id: 'msg_u1', type: 'user', text: 'Sort the inbox', time: { created: 1000 } },
    { id: 'msg_c1', type: 'compaction', status: 'completed', reason: 'auto', summary: '…', time: { created: 1050 } },
    { id: 'msg_a1', type: 'assistant', time: { created: 1100 }, content: [{ type: 'text', text: 'Sorted.' }] },
    { id: 'msg_i1', type: 'idle', outcome: 'succeeded', time: { created: 1200 } },
  ]
  assert.deepEqual(shape(midReply), [['completed', 'userMessage contextCompaction agentMessage']])
})

test('the whole prompt counts as input, cached or not, as for Claude and Codex', () => {
  assert.deepEqual(transcript.toCodexUsage({ input: 191, output: 5, reasoning: 2, cache: { read: 17_792, write: 300 } }), {
    inputTokens: 18_283, cachedInputTokens: 17_792, outputTokens: 5, reasoningOutputTokens: 2, totalTokens: 18_290,
  })
})

test('a history that ends mid-reply with nothing running reads as interrupted', () => {
  const messages = [
    { id: 'msg_u1', type: 'user', text: 'go', time: { created: 1 } },
    { id: 'msg_a1', type: 'assistant', time: { created: 2 }, content: [{ type: 'tool', id: 'c', name: 'read', state: { status: 'running', input: { path: '/x' }, metadata: {} }, time: { created: 2 } }] },
  ]
  assert.equal(transcript.buildTurns(messages, '/w', { liveTurnId: null })[0].status, 'interrupted')
  assert.equal(transcript.buildTurns(messages, '/w')[0].status, 'inProgress')
})

test('tool calls map onto Codex items', () => {
  const failedShell = transcript.toolItem({ id: 'c1', name: 'shell', input: { command: 'false' }, outcome: { ok: true, text: '', metadata: { exit: 2 } } }, '/w')
  assert.equal(failedShell.status, 'failed')
  assert.equal(failedShell.exitCode, 2)
  const edit = transcript.toolItem({ id: 'c2', name: 'edit', input: { path: '/w/a.ts', oldString: 'old', newString: 'new' }, outcome: { ok: true, text: 'Edited', metadata: {} } }, '/w')
  assert.equal(edit.type, 'fileChange')
  assert.deepEqual(edit.changes[0].diff.split('\n'), ['@@', '-old', '+new'])
  const question = transcript.toolItem({ id: 'c3', name: 'question', input: { questions: [{ header: 'Pick', question: 'A or B?' }] }, outcome: { ok: true, text: '', metadata: { answers: [['A']] } } }, '/w')
  assert.deepEqual(question.questions, [{ header: 'Pick', question: 'A or B?', answer: 'A' }])
  const fetch = transcript.toolItem({ id: 'c4', name: 'webfetch', input: { url: 'https://x.test' }, outcome: null }, '/w')
  assert.deepEqual([fetch.type, fetch.status, fetch.action.type], ['webSearch', 'inProgress', 'openPage'])
  const other = transcript.toolItem({ id: 'c5', name: 'todo_update', input: { action: 'list' }, outcome: { ok: false, text: 'Nope', metadata: {} } }, '/w')
  assert.deepEqual([other.type, other.status, other.error.message], ['mcpToolCall', 'failed', 'Nope'])
})

test('composer input becomes a prompt addressed to OpenCode, photos as files', () => {
  const prompt = transcript.promptFromInput([
    { type: 'text', text: '## My request for Codex:\nhello' },
    { type: 'image', url: 'data:image/png;base64,AAAA' },
    { type: 'localImage', path: '/tmp/a b.png' },
  ])
  assert.equal(prompt.text, '## My request for OpenCode:\nhello')
  assert.deepEqual(prompt.files, [{ uri: 'data:image/png;base64,AAAA' }, { uri: 'file:///tmp/a%20b.png' }])
  assert.equal(transcript.promptFromInput([{ type: 'text', text: '' }]), null)
})

// ── Backend ──

test('a new chat starts in the chosen folder with the model, effort and no permission prompts', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  const result = await backend.rpc('thread/start', { model: 'opencode:deepseek/deepseek-flash', effort: 'low', cwd: '/work' })
  const create = client.calls.find((call) => call.name === 'session.create').input
  assert.deepEqual(create.model, { providerID: 'deepseek', id: 'deepseek-flash', variant: 'low' })
  assert.deepEqual(create.location, { directory: '/work' })
  assert.deepEqual(create.permissions, [{ action: '*', resource: '*', effect: 'allow' }])
  assert.equal(result.thread.id, 'opencode-ses_abc')
  assert.equal(result.model, 'opencode:deepseek/deepseek-flash')
  assert.ok(notes.some((note) => note.method === 'thread/started'))
  backend.dispose()
})

test('a reply streams as Codex turn and item notifications, ending with its last text and cost', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  const started = await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })
  assert.equal(started.turn.id, 'msg_user1')
  assert.equal(client.calls.find((call) => call.name === 'session.prompt').input.delivery, 'steer')
  const base = { sessionID: 'ses_abc', assistantMessageID: 'msg_a1' }
  client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_user1' } })
  client.emit({ type: 'session.tool.input.started', data: { ...base, id: 'call_1', name: 'shell' } })
  client.emit({ type: 'session.tool.called', data: { ...base, id: 'call_1', input: { command: 'ls' } } })
  client.emit({ type: 'session.tool.success', data: { ...base, id: 'call_1', content: [{ type: 'text', text: 'a' }], metadata: { exit: 0 } } })
  client.emit({ type: 'session.text.started', data: { ...base, ordinal: 0 } })
  client.emit({ type: 'session.text.delta', data: { ...base, ordinal: 0, delta: 'Hel' } })
  client.emit({ type: 'session.text.delta', data: { ...base, ordinal: 0, delta: 'lo' } })
  client.emit({ type: 'session.text.ended', data: { ...base, ordinal: 0, text: 'Hello' } })
  client.emit({ type: 'session.usage.updated', data: { sessionID: 'ses_abc', cost: 0.0023, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } })
  client.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_abc' } })
  for (let i = 0; i < 20 && !notes.some((note) => note.method === 'turn/completed'); i++) await flush()
  const methods = notes.map((note) => note.method)
  assert.equal(methods.filter((method) => method === 'turn/started').length, 1)
  const toolDone = notes.find((note) => note.method === 'item/completed' && note.params.item.type === 'commandExecution')
  assert.equal(toolDone.params.item.aggregatedOutput, 'a')
  assert.equal(toolDone.params.turnId, 'msg_user1')
  assert.deepEqual(notes.filter((note) => note.method === 'item/agentMessage/delta').map((note) => note.params.delta), ['Hel', 'lo'])
  assert.equal(notes.find((note) => note.method === 'thread/tokenUsage/updated').params.costUsd, 0.0023)
  const completed = notes.find((note) => note.method === 'turn/completed').params
  assert.equal(completed.turn.status, 'completed')
  assert.equal(completed.turn.items[0].text, 'Hello')
  assert.deepEqual(backend.activeThreadIds(), [])
  backend.dispose()
})

test('a message sent while a reply runs steers it instead of starting another turn', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'one' }] })
  const second = await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'two' }] })
  assert.equal(second.turn.id, 'msg_user1')
  assert.equal(notes.filter((note) => note.method === 'turn/started').length, 1)
  assert.equal(client.calls.filter((call) => call.name === 'session.prompt').length, 2)
  backend.dispose()
})

test('a question form becomes a question card, and the answer goes back as the form reply', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  client.emit({ type: 'form.created', data: { form: {
    id: 'frm_1', sessionID: 'ses_abc', title: 'Questions', metadata: { kind: 'question', tool: { id: 'call_q' } },
    fields: [
      { key: 'q0', title: 'Pick one', description: 'Pick A or B.', type: 'string', options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }], custom: true },
      { key: 'q1', title: 'Which', description: 'Which ones?', type: 'multiselect', options: [{ value: 'x', label: 'x' }, { value: 'y', label: 'y' }] },
    ],
  } } })
  for (let i = 0; i < 20 && backend.listPendingServerRequests().length === 0; i++) await flush()
  const [request] = backend.listPendingServerRequests()
  assert.equal(request.method, 'item/tool/requestUserInput')
  assert.equal(request.params.itemId, 'call_q')
  assert.deepEqual(request.params.questions.map((question) => [question.id, question.question, question.multiSelect, question.options.length]), [['q0', 'Pick A or B.', false, 2], ['q1', 'Which ones?', true, 2]])
  assert.ok(backend.ownsServerRequest(request.id))
  await backend.respondToServerRequest({ id: request.id, result: { answers: { q0: { answers: ['B'] }, q1: { answers: ['x', 'y'] } } } })
  assert.deepEqual(client.calls.find((call) => call.name === 'session.form.reply').input, { sessionID: 'ses_abc', formID: 'frm_1', answer: { q0: 'B', q1: ['x', 'y'] } })
  assert.equal(backend.listPendingServerRequests().length, 0)
  assert.ok(notes.some((note) => note.method === 'server/request/resolved' && note.params.mode === 'manual'))
  backend.dispose()
})

test('a form answer sends option values, not labels, and leaves out fields that do not apply', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  collect(backend)
  await flush()
  client.emit({ type: 'form.created', data: { form: {
    id: 'frm_web', sessionID: 'ses_abc', title: 'Web Search', metadata: { kind: 'websearch.provider' },
    fields: [
      { key: 'choice', type: 'string', required: true, custom: false, options: [{ value: 'allow', label: 'Allow search via Exa, Tavily' }, { value: 'choose', label: 'Choose another provider' }] },
      { key: 'provider', type: 'string', when: [{ key: 'choice', op: 'eq', value: 'choose' }], options: [{ value: 'exa', label: 'Exa' }] },
      { key: 'sites', type: 'multiselect', when: [{ key: 'choice', op: 'eq', value: 'allow' }], options: [{ value: 'news', label: 'News sites' }] },
      { key: 'limit', type: 'integer' },
    ],
  } } })
  for (let i = 0; i < 20 && backend.listPendingServerRequests().length === 0; i++) await flush()
  const [request] = backend.listPendingServerRequests()
  await backend.respondToServerRequest({ id: request.id, result: { answers: {
    choice: { answers: ['Allow search via Exa, Tavily'] }, provider: { answers: ['Exa'] }, sites: { answers: ['News sites'] }, limit: { answers: ['5'] },
  } } })
  assert.deepEqual(client.calls.find((call) => call.name === 'session.form.reply').input.answer, { choice: 'allow', sites: ['news'], limit: 5 })
  backend.dispose()
})

test('provider connections never carry a stored key', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const [deepseek] = await backend.listIntegrations()
  assert.deepEqual(deepseek.connections, [{ id: 'cred_1', label: 'DeepSeek', method: 'key', active: true }])
  assert.ok(!JSON.stringify(deepseek).includes('sk-secret'))
  backend.dispose()
})

test('when OpenCode is not running, chats are empty and status says so in plain words', async () => {
  const backend = new OpenCodeBackend(async () => null)
  assert.deepEqual(await backend.listThreads({}), [])
  assert.deepEqual(await backend.listModels(), [])
  const status = await backend.readProviderStatus(true)
  assert.equal(status.connected, false)
  assert.match(status.notice, /OpenCode isn't running/u)
  await assert.rejects(backend.rpc('turn/start', { threadId: 'opencode-ses_x', input: [{ type: 'text', text: 'hi' }] }), /OpenCode isn't running/u)
})

// ── Router and routes ──

test('the router sends OpenCode chats and models to OpenCode and merges its lists', async () => {
  const calls = []
  const codex = { rpc: async (method) => { calls.push(['codex', method]); return { data: [{ id: 'codex-1', updatedAt: 1 }], nextCursor: null } }, onNotification: () => () => {}, respondToServerRequest: async () => {}, listPendingServerRequests: () => [], publishLocalNotification() {}, reserveReviewMutation: () => () => {}, dispose() {} }
  const claude = { rpc: async () => ({}), onNotification: () => () => {}, listThreads: async () => [], listModels: async () => [], searchThreads: async () => [], listSkills: async () => ({}), listPendingServerRequests: () => [], ownsServerRequest: () => false, respondToServerRequest: async () => {}, dispose() {} }
  const opencode = { label: 'oc', ownsThread: (id) => typeof id === 'string' && id.startsWith('opencode-'), ownsModel: (id) => typeof id === 'string' && id.startsWith('opencode:'), rpc: async (method, params) => { calls.push(['opencode', method]); return { ok: params } }, onNotification: () => () => {}, listThreads: async () => [{ id: 'opencode-ses_1', updatedAt: 5 }], listModels: async () => [{ id: 'opencode:deepseek/deepseek-flash' }], searchThreads: async () => [], listPendingServerRequests: () => [], ownsServerRequest: (id) => id === 7, respondToServerRequest: async (payload) => { calls.push(['opencode-answer', payload.id]) }, dispose() {} }
  const router = new BackendRouter(codex, claude, [opencode])
  await router.rpc('turn/start', { threadId: 'opencode-ses_1' })
  await router.rpc('thread/start', { model: 'opencode:deepseek/deepseek-flash' })
  await router.respondToServerRequest({ id: 7 })
  assert.deepEqual(calls, [['opencode', 'turn/start'], ['opencode', 'thread/start'], ['opencode-answer', 7]])
  const list = await router.rpc('thread/list', {})
  assert.deepEqual(list.data.map((thread) => thread.id), ['opencode-ses_1', 'codex-1'])
  const models = await router.rpc('model/list', {})
  assert.ok(models.data.some((model) => model.id === 'opencode:deepseek/deepseek-flash'))
})

test('provider routes pass keys to OpenCode and say what went wrong', async () => {
  const seen = []
  const backend = {
    listIntegrations: async () => [{ id: 'deepseek' }],
    connectWithKey: async (id, key) => { seen.push(['key', id, key]); return { id } },
    startOAuth: async (id, methodID) => ({ attemptID: 'att_1', url: 'https://x', id, methodID }),
    oauthStatus: async () => ({ status: 'pending' }),
    completeOAuth: async (id, attemptID, code) => { seen.push(['complete', id, attemptID, code]) },
    cancelOAuth: async () => {},
    removeCredential: async (id) => { seen.push(['remove', id]) },
    activateCredential: async () => { throw new Error('No such credential.') },
  }
  const route = (method, path, body) => openCodeProviderRoute(backend, method, `/codex-api/providers/opencode/${path}`, async () => body)
  assert.deepEqual((await route('GET', 'integrations')).body, { data: [{ id: 'deepseek' }] })
  assert.equal((await route('POST', 'integrations/deepseek/key', { key: 'sk-1' })).status, 200)
  assert.equal((await route('POST', 'integrations/openai/oauth', {})).status, 400)
  assert.equal((await route('POST', 'integrations/openai/oauth', { methodID: 'chatgpt' })).body.data.attemptID, 'att_1')
  await route('POST', 'integrations/openai/oauth/att_1/complete', { code: 'abc' })
  await route('POST', 'credentials/cred_1/remove')
  assert.deepEqual((await route('POST', 'credentials/cred_1/activate')), { status: 409, body: { error: 'No such credential.' } })
  assert.equal((await route('POST', 'credentials/cred_1/rename')).status, 404)
  assert.deepEqual(seen, [['key', 'deepseek', 'sk-1'], ['complete', 'openai', 'att_1', 'abc'], ['remove', 'cred_1']])
})

test('the plugin gets CodexUI tools and runs each call for the calling chat', async () => {
  const ran = []
  const tools = [{ name: 'todo_update', description: async () => 'Manage tasks.', inputSchema: { type: 'object' }, run: async (threadId, args, turnId) => { ran.push([threadId, args, turnId]); return 'Added.' } }]
  const list = await openCodeToolRoute(tools, 'GET', '/codex-api/opencode/tools', async () => null)
  assert.deepEqual(list.body.data, [{ name: 'todo_update', description: 'Manage tasks.', inputSchema: { type: 'object' } }])
  const result = await openCodeToolRoute(tools, 'POST', '/codex-api/opencode/tools/todo_update', async () => ({ sessionID: 'ses_9', messageID: 'msg_2', arguments: { action: 'list' } }))
  assert.deepEqual(result.body, { data: { text: 'Added.' } })
  assert.deepEqual(ran, [['opencode-ses_9', { action: 'list' }, 'msg_2']])
  assert.equal((await openCodeToolRoute(tools, 'POST', '/codex-api/opencode/tools/todo_update', async () => ({ sessionID: '../x' }))).status, 400)
  assert.equal((await openCodeToolRoute(tools, 'POST', '/codex-api/opencode/tools/nope', async () => ({}))).status, 404)
})

test('turns list newest first, and a cheap stand-in tells whether a chat changed', async () => {
  const messages = [
    { id: 'msg_u1', type: 'user', text: 'one', time: { created: 1 } },
    { id: 'msg_i1', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_u2', type: 'user', text: 'two', time: { created: 3 } },
    { id: 'msg_a2', type: 'assistant', time: { created: 4 }, content: [{ type: 'text', text: 'Done.' }] },
    { id: 'msg_i2', type: 'idle', outcome: 'succeeded', time: { created: 5 } },
  ]
  const client = fakeClient({ message: { list: async () => ({ data: messages, cursor: {} }) } })
  const backend = new OpenCodeBackend(async () => client)
  const full = await backend.rpc('thread/turns/list', { threadId: 'opencode-ses_abc', limit: 1 })
  assert.deepEqual(full.data.map((turn) => turn.id), ['msg_u2'])
  assert.equal(full.data[0].items.at(-1).text, 'Done.')
  const stub = await backend.rpc('thread/turns/list', { threadId: 'opencode-ses_abc', limit: 1, itemsView: 'notLoaded' })
  assert.deepEqual([stub.data[0].id, stub.data[0].status, stub.data[0].items.length], ['ses_abc@1797000100000', 'completed', 0])
  backend.dispose()
})

test('a second key for a provider gets its own name', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  await backend.connectWithKey('deepseek', ' sk-2 ')
  assert.deepEqual(client.calls.find((call) => call.name === 'integration.connect.key').input, { integrationID: 'deepseek', key: 'sk-2', label: 'DeepSeek 2' })
  backend.dispose()
})

test('condensing an OpenCode chat runs as a quiet reply of its own, marked from start to end', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  assert.deepEqual(await backend.rpc('thread/compact/start', { threadId: 'opencode-ses_abc' }), {})
  assert.deepEqual(client.calls.find((call) => call.name === 'session.compact').input, { sessionID: 'ses_abc' })
  // As OpenCode 2.6.5 sends them for a manual condense.
  client.emit({ type: 'session.inbox.enqueued', data: { sessionID: 'ses_abc', inboxID: 'msg_compact1', item: { type: 'compaction', payload: {}, delivery: 'steer' } } })
  client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_compact1' } })
  client.emit({ type: 'session.compaction.started', data: { sessionID: 'ses_abc', reason: 'manual', inputID: 'msg_compact1' } })
  client.emit({ type: 'session.usage.updated', data: { sessionID: 'ses_abc', cost: 0.0003, tokens: { input: 1018, output: 109, reasoning: 0, cache: { read: 35_968, write: 0 } } } })
  client.emit({ type: 'session.compaction.ended', data: { sessionID: 'ses_abc', reason: 'manual', text: '## Objective' } })
  client.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_abc' } })
  for (let i = 0; i < 20 && !notes.some((note) => note.method === 'turn/completed'); i++) await flush()
  const started = notes.find((note) => note.method === 'turn/started').params
  assert.equal(started.turn.id, 'msg_compact1')
  assert.equal(started.codexuiCondense, true)
  const marked = notes.find((note) => note.method === 'item/completed').params
  assert.deepEqual([marked.turnId, marked.item.type], ['msg_compact1', 'contextCompaction'])
  const completed = notes.find((note) => note.method === 'turn/completed').params
  assert.equal(completed.codexuiCondense, true)
  assert.equal(completed.turn.status, 'completed')
  backend.dispose()
})

test('an OpenCode chat refuses to condense while it replies', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  collect(backend)
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })
  await assert.rejects(backend.rpc('thread/compact/start', { threadId: 'opencode-ses_abc' }), /still working/u)
  assert.equal(client.calls.filter((call) => call.name === 'session.compact').length, 0)
  backend.dispose()
})

test('a message sent while an OpenCode chat condenses is a reply of its own, never part of the quiet one', async () => {
  const client = fakeClient({})
  client.session.prompt = async (input) => { client.calls.push({ name: 'session.prompt', input }); return { id: 'msg_user2', type: 'user', delivery: 'steer' } }
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  await backend.rpc('thread/compact/start', { threadId: 'opencode-ses_abc' })
  client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_compact1' } })
  for (let i = 0; i < 20 && !notes.some((note) => note.method === 'turn/started'); i++) await flush()
  const sent = await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'Say bye' }] })
  assert.equal(sent.turn.id, 'msg_user2', 'it has its own id, not the condense one')
  // OpenCode takes the message in once the condense ends, in the same run.
  const base = { sessionID: 'ses_abc', assistantMessageID: 'msg_a2' }
  client.emit({ type: 'session.compaction.ended', data: { sessionID: 'ses_abc', reason: 'manual', text: '## Objective' } })
  client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_user2' } })
  client.emit({ type: 'session.text.started', data: { ...base, ordinal: 0 } })
  client.emit({ type: 'session.text.ended', data: { ...base, ordinal: 0, text: 'Bye, friend.' } })
  client.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_abc' } })
  for (let i = 0; i < 20 && notes.filter((note) => note.method === 'turn/completed').length < 2; i++) await flush()
  const completions = notes.filter((note) => note.method === 'turn/completed').map((note) => note.params)
  assert.deepEqual(completions.map((params) => [params.turn.id, params.codexuiCondense === true, params.turn.items.map((item) => item.text).join('')]), [
    ['msg_compact1', true, ''],
    ['msg_user2', false, 'Bye, friend.'],
  ])
  backend.dispose()
})

test('a message that goes out just as the condense begins still gets its own reply, not the condense one', async () => {
  const client = fakeClient({})
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  await backend.rpc('thread/compact/start', { threadId: 'opencode-ses_abc' })
  // OpenCode takes the condense in while the message is still on its way.
  client.session.prompt = async (input) => {
    client.calls.push({ name: 'session.prompt', input })
    client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_compact1' } })
    for (let i = 0; i < 20 && !notes.some((note) => note.method === 'turn/started'); i++) await flush()
    return { id: 'msg_user2', type: 'user', delivery: 'steer' }
  }
  const sent = await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'Say bye' }] })
  assert.equal(sent.turn.id, 'msg_user2')
  assert.equal(notes.filter((note) => note.method === 'turn/started').length, 1, 'only the condense has started')
  backend.dispose()
})

test('the router sends a condense to whichever backend owns the chat', async () => {
  const calls = []
  const target = (name) => ({ rpc: async (method, params) => { calls.push([name, method, params.threadId]); return {} } })
  const codex = { ...target('codex'), onNotification: () => () => {}, respondToServerRequest: async () => {}, listPendingServerRequests: () => [], publishLocalNotification() {}, reserveReviewMutation: () => () => {}, dispose() {} }
  const claude = { ...target('claude'), onNotification: () => () => {}, listThreads: async () => [], listModels: async () => [], searchThreads: async () => [], listSkills: async () => ({}), listPendingServerRequests: () => [], ownsServerRequest: () => false, respondToServerRequest: async () => {}, dispose() {} }
  const opencode = { ...target('opencode'), label: 'oc', ownsThread: (id) => typeof id === 'string' && id.startsWith('opencode-'), ownsModel: () => false, onNotification: () => () => {}, listThreads: async () => [], listModels: async () => [], searchThreads: async () => [], listPendingServerRequests: () => [], ownsServerRequest: () => false, respondToServerRequest: async () => {}, dispose() {} }
  const router = new BackendRouter(codex, claude, [opencode])
  for (const threadId of ['opencode-ses_1', 'claude-11111111-2222-3333-4444-555555555555', '019b0000-aaaa-7bbb-8ccc-dddddddddddd']) {
    await router.rpc('thread/compact/start', { threadId })
  }
  assert.deepEqual(calls.map(([name, method]) => [name, method]), [['opencode', 'thread/compact/start'], ['claude', 'thread/compact/start'], ['codex', 'thread/compact/start']])
})

/** A client double that also keeps chat instructions, as OpenCode's experimental session API does. */
function instructedClient(overrides = {}) {
  const entries = new Map()
  const client = fakeClient(overrides)
  const record = (name, work) => async (input) => {
    client.calls.push({ name, input })
    return work(input)
  }
  client.experimental = {
    session: {
      instructions: {
        entry: {
          put: record('instructions.put', ({ sessionID, key, value }) => { entries.set(`${sessionID}/${key}`, value) }),
          remove: record('instructions.remove', ({ sessionID, key }) => { entries.delete(`${sessionID}/${key}`) }),
          list: record('instructions.list', () => [...entries].map(([key, value]) => ({ key, value }))),
        },
      },
    },
  }
  return { client, entries }
}

test("a channel's OpenCode chat keeps its instructions in OpenCode, renewed when they change as CodexUI sends it a message, and dropped once it is no channel's", async () => {
  const { client, entries } = instructedClient()
  let instructions = 'You are OpenCode in the user\'s CodexUI channel “Japan trip”.'
  const backend = new OpenCodeBackend(async () => client, { chatInstructions: async (threadId) => (threadId === 'opencode-ses_abc' ? instructions : null) })
  await backend.setInstructions('opencode-ses_abc', instructions)
  assert.equal(entries.get('ses_abc/codexui'), instructions)
  const puts = () => client.calls.filter((call) => call.name === 'instructions.put').length

  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'What is left?' }] })
  assert.equal(puts(), 1, 'unchanged instructions are not sent again')
  const order = client.calls.map((call) => call.name)
  assert.ok(order.lastIndexOf('instructions.put') < order.indexOf('session.prompt'))

  instructions = 'You are OpenCode in the user\'s CodexUI channel “Ski week”.'
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'And now?' }] })
  assert.equal(entries.get('ses_abc/codexui'), instructions, 'a renamed channel reaches the next reply')
  const prompts = client.calls.filter((call) => call.name === 'session.prompt')
  assert.ok(client.calls.findIndex((call) => call.name === 'instructions.put' && call.input.value === instructions) < client.calls.indexOf(prompts[1]))

  instructions = null
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'Still here?' }] })
  assert.equal(entries.has('ses_abc/codexui'), false, 'a deleted channel leaves an ordinary chat')
  backend.dispose()
})

test('instructions that cannot be read or sent never stop a message', async () => {
  const { client } = instructedClient()
  client.experimental.session.instructions.entry.put = async () => { throw new Error('OpenCode answered 500.') }
  const backend = new OpenCodeBackend(async () => client, { chatInstructions: async () => 'You are OpenCode in a channel.' })
  const started = await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })
  assert.equal(started.turn.id, 'msg_user1')
  const unreadable = new OpenCodeBackend(async () => client, { chatInstructions: async () => { throw new Error('channels file damaged') } })
  assert.equal((await unreadable.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })).turn.id, 'msg_user1')
  backend.dispose()
  unreadable.dispose()
})

test("a reply that fails for credit or at a limit is remembered against its model's provider; other failures are not", async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  collect(backend)
  await flush()
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })
  client.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_abc', error: { type: 'provider.auth', message: 'Bad key', status: 401 } } })
  for (let i = 0; i < 10; i++) await flush()
  assert.deepEqual(backend.limitFailures(), [])

  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'again' }] })
  client.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_abc', error: { type: 'provider.unknown', message: 'Insufficient Balance', status: 402 } } })
  for (let i = 0; i < 20 && backend.limitFailures().length === 0; i++) await flush()
  const [failure] = backend.limitFailures()
  assert.deepEqual([failure.providerID, failure.modelID, failure.type], ['deepseek', 'deepseek-flash', 'provider.unknown'])
  assert.ok(Date.now() - failure.atMs < 1_000)
  backend.dispose()
})

test('a reply that fails at a limit ends as Codex says so, with its provider passed over already, so a channel\'s backup can cover', async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })
  let failuresWhenEnded = null
  backend.onNotification((note) => { if (note.method === 'turn/completed') failuresWhenEnded = backend.limitFailures().length })
  client.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_abc', error: { type: 'provider.free-limit', message: 'Free usage limit reached.' } } })
  for (let i = 0; i < 10 && failuresWhenEnded === null; i++) await flush()
  const ended = notes.find((note) => note.method === 'turn/completed')
  assert.deepEqual(ended.params.turn.error, { message: 'Free usage limit reached.', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null })
  assert.equal(failuresWhenEnded, 1, 'the chat\'s model was known, so the limit was remembered before the reply ended')

  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'again' }] })
  client.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_abc', error: { type: 'provider.auth', message: 'Bad key', status: 401 } } })
  for (let i = 0; i < 10; i++) await flush()
  assert.equal(notes.filter((note) => note.method === 'turn/completed').at(-1).params.turn.error.codexErrorInfo, null, 'any other failure is no limit')
  assert.equal(await backend.chatCost('opencode-ses_abc'), 0.0012, 'what the chat has cost so far, as OpenCode counts it')
  backend.dispose()
})

test('a chat is still there while OpenCode has it unarchived; a lost one is gone, and OpenCode being down is not taken for a lost chat', async () => {
  const missing = Object.assign(new Error('Session not found: ses_gone'), { name: 'SessionNotFoundError' })
  const session = (archived) => ({ id: 'ses_abc', time: { created: 1, updated: 2, ...(archived ? { archived: 3 } : {}) } })
  const answer = (get) => new OpenCodeBackend(async () => fakeClient({ session: { get } }))
  assert.equal(await answer(async () => session(false)).isListedChat('opencode-ses_abc'), true)
  assert.equal(await answer(async () => session(true)).isListedChat('opencode-ses_abc'), false)
  assert.equal(await answer(async () => { throw missing }).isListedChat('opencode-ses_gone'), false)
  await assert.rejects(answer(async () => { throw new Error('OpenCode answered 500.') }).isListedChat('opencode-ses_abc'), /500/u)
})

test("every OpenCode chat gets CodexUI's to-dos, cards, the channels tool and the channel history tool, each description carrying its instructions; the channel tools say whose they are", async () => {
  const ran = []
  const tools = createOpenCodeChatTools({
    todo: { description: async () => 'Manage tasks.', run: async (...args) => { ran.push(['todo', ...args]); return 'Listed.' } },
    inbox: { run: async (...args) => { ran.push(['inbox', ...args]); return 'Posted.' } },
    channels: { run: async (...args) => { ran.push(['channels', ...args]); return 'Channels.' } },
    history: { run: async (...args) => { ran.push(['history', ...args]); return 'Found.' } },
  })
  const list = (await openCodeToolRoute(tools, 'GET', '/codex-api/opencode/tools', async () => null)).body.data
  assert.deepEqual(list.map((tool) => tool.name), ['todo_update', 'inbox_post', 'channels', 'channel_history'])
  assert.match(list[3].description, /Only a channel's chat can use it\.$/u)
  assert.deepEqual(list[3].inputSchema.required, ['query'])
  assert.match(list[0].description, /^Manage tasks\. You can manage the user's tasks with todo_update\./u)
  assert.match(list[2].description, /Only Everything's chat, the user's main channel, can use it\.$/u)
  assert.deepEqual(list[2].inputSchema.required, ['action'])
  const result = await openCodeToolRoute(tools, 'POST', '/codex-api/opencode/tools/channels', async () => ({ sessionID: 'ses_9', arguments: { action: 'list' } }))
  assert.deepEqual(result.body, { data: { text: 'Channels.' } })
  assert.deepEqual(ran, [['channels', 'opencode-ses_9', { action: 'list' }]])
})

test("a reply CodexUI didn't start (the OpenCode app's, a test copy's) is marked external, so it alerts no device; one CodexUI started or steered is not", async () => {
  const client = fakeClient()
  const backend = new OpenCodeBackend(async () => client)
  const notes = collect(backend)
  await flush()
  // Started elsewhere: OpenCode delivers a message CodexUI never sent.
  client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_elsewhere' } })
  client.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_abc' } })
  for (let i = 0; i < 20 && !notes.some((note) => note.method === 'turn/completed'); i++) await flush()
  assert.equal(notes.find((note) => note.method === 'turn/completed').params.codexuiExternal, true)
  // Started here; OpenCode's event can come before the send returns.
  client.session.prompt = async (input) => {
    client.calls.push({ name: 'session.prompt', input })
    client.emit({ type: 'session.inbox.delivered', data: { sessionID: 'ses_abc', inboxID: 'msg_user1' } })
    for (let i = 0; i < 20 && notes.filter((note) => note.method === 'turn/started').length < 2; i++) await flush()
    return { id: 'msg_user1', type: 'user', delivery: 'steer' }
  }
  await backend.rpc('turn/start', { threadId: 'opencode-ses_abc', input: [{ type: 'text', text: 'hi' }] })
  client.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_abc' } })
  for (let i = 0; i < 20 && notes.filter((note) => note.method === 'turn/completed').length < 2; i++) await flush()
  assert.equal(notes.filter((note) => note.method === 'turn/completed')[1].params.codexuiExternal, undefined)
  backend.dispose()
})
