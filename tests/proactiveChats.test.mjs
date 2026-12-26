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
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-proactive-chats-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'proactive-chats.mjs')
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
    external: ['@anthropic-ai/claude-agent-sdk', 'zod', '@opencode/client', '@opencode/client/service'],
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

const {
  createProactiveChats, codexChatListed, ChatUnavailableError, createModelChecks, CLAUDE_SIGNED_OUT_MESSAGE,
  ClaudeBackend, CLAUDE_HOST_DOWN_MESSAGE, withCodexChatTools, codexChatToolsFor,
  CHANNELS_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS,
} = await loadModules(
  '../src/server/proactiveChats.ts',
  '../src/server/proactiveModels.ts',
  '../src/server/claudeBackend.ts',
  '../src/server/claudeProcessHost.ts',
  '../src/server/codexChatTools.ts',
  '../src/server/channelsTool.ts',
  '../src/server/todoTool.ts',
  '../src/server/inboxTool.ts',
)

const CLAUDE_DEFAULTS = () => ({ model: 'claude-default', effort: 'high' })
const READY = { canStart: true, hasRoom: async () => true }

/**
 * Every agent behind one fake router, as the bridge's is: records each rpc, answers thread/start
 * with a new chat of the agent its model belongs to, and turn/start with its reply.
 */
function fakeRouter({ failTurn = false, turn = { id: 'turn-first' } } = {}) {
  const calls = []
  return {
    calls,
    methods: () => calls.map((call) => call.method),
    rpc: async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/start') {
        const { model } = params
        return { thread: { id: model.startsWith('opencode:') ? 'opencode-ses_new' : model.startsWith('claude-') ? 'claude-new' : '019b0000-0000-7000-8000-codexnew0001' } }
      }
      if (method === 'turn/start' && failTurn) throw new Error('Claude Code closed before the message was sent. Send it again.')
      if (method === 'turn/start') return { turn }
      return {}
    },
  }
}

/**
 * Proactive chats over the fake router. `checks` answers each model's check (READY unless given);
 * `settings` is Jo's main model and backups ('' and none unless given). What else they asked for is
 * recorded: the models checked, usage reads, OpenCode instructions, model lists.
 */
function proactive({ router = fakeRouter(), checks = {}, settings = async () => ({ mainModel: '', backupModels: [] }), defaults = CLAUDE_DEFAULTS, models = [], exists = async () => true } = {}) {
  const asked = { checked: [], usage: [], instructed: [], modelLists: 0, titles: [] }
  const chats = createProactiveChats({
    rpc: router.rpc,
    check: async (model) => {
      asked.checked.push(model)
      const verdict = checks[model] ?? READY
      return verdict.canStart ? { canStart: true, hasRoom: async () => { asked.usage.push(model); return verdict.hasRoom() } } : verdict
    },
    settings,
    defaults,
    saveTitle: async (threadId, name) => { asked.titles.push({ threadId, name }) },
    codexTools: (params, set) => withCodexChatTools(params, codexChatToolsFor(set)),
    instructOpenCode: async (threadId, text) => { asked.instructed.push({ threadId, text }) },
    listModels: async () => { asked.modelLists += 1; return models },
    exists,
  })
  return { chats, router, asked }
}

/** A channel's chat as ChannelService asks for one: its instructions name the agent that runs it. */
const channelSetup = (readsChannels) => ({ instructions: async (agent) => `You are ${agent} in the user's CodexUI channel “Japan trip”.`, readsChannels })

test("until Jo picks a main model, CodexUI starts its own chats exactly as before: Claude chats on the default model, named, with any first message, and no usage read", async () => {
  const { chats, router, asked } = proactive()

  assert.deepEqual(await chats.start({ cwd: '/work/trip', name: 'Japan trip', channel: channelSetup(true) }), { threadId: 'claude-new', model: 'claude-default', turnId: '' }, 'no message, no reply')
  assert.deepEqual(router.calls, [
    { method: 'thread/start', params: { model: 'claude-default', cwd: '/work/trip', effort: 'high' } },
    { method: 'thread/name/set', params: { threadId: 'claude-new', name: 'Japan trip' } },
  ], "a Claude channel chat reads its instructions at each reply, so its start carries none")
  assert.deepEqual(asked.titles, [{ threadId: 'claude-new', name: 'Japan trip' }], 'the name is kept where pages read chat names')

  router.calls.length = 0
  assert.deepEqual(
    await chats.start({ cwd: '/work/trip', name: 'Book the car', message: 'Book the car\n\nCompare winter cars.' }),
    { threadId: 'claude-new', model: 'claude-default', turnId: 'turn-first' },
    'the reply the first message started',
  )
  assert.deepEqual(router.methods(), ['thread/start', 'thread/name/set', 'turn/start'])
  assert.deepEqual(router.calls[2].params, { threadId: 'claude-new', input: [{ type: 'text', text: 'Book the car\n\nCompare winter cars.' }] })
  assert.deepEqual(asked.checked, ['claude-default', 'claude-default'], 'only whether Claude can start a chat')
  assert.deepEqual([asked.usage, asked.instructed, asked.modelLists], [[], [], 0], 'with no backup to pick, no usage is read and nothing else is asked')

  const effortless = proactive({ defaults: () => ({ model: 'claude-model:fable', effort: '' }) })
  await effortless.chats.start({ cwd: '/work', name: 'x' })
  assert.deepEqual(effortless.router.calls[0].params, { model: 'claude-model:fable', cwd: '/work' })

  const blank = proactive({ settings: async () => ({ mainModel: '  ', backupModels: [] }) })
  await blank.chats.start({ cwd: '/work', name: 'x' })
  assert.equal(blank.router.calls[0].params.model, 'claude-default', 'a blank main model is the default too')
})

test('a new chat can start at its own effort, which only its thread/start carries', async () => {
  const { chats, router } = proactive()
  await chats.start({ cwd: '/work', name: 'Check the job boards', message: 'Check the job boards', effort: 'low' })
  assert.deepEqual(router.calls, [
    { method: 'thread/start', params: { model: 'claude-default', cwd: '/work', effort: 'low' } },
    { method: 'thread/name/set', params: { threadId: 'claude-new', name: 'Check the job boards' } },
    { method: 'turn/start', params: { threadId: 'claude-new', input: [{ type: 'text', text: 'Check the job boards' }] } },
  ], 'the first message runs at the effort the chat started with')

  const effortless = proactive({ defaults: () => ({ model: 'claude-model:fable', effort: '' }) })
  await effortless.chats.start({ cwd: '/work', name: 'x', effort: 'max' })
  assert.deepEqual(effortless.router.calls[0].params, { model: 'claude-model:fable', cwd: '/work', effort: 'max' }, 'also without a default effort')

  const quiet = proactive({ router: fakeRouter({ turn: {} }) })
  assert.deepEqual(await quiet.chats.start({ cwd: '/work', name: 'x', message: 'Go' }), { threadId: 'claude-new', model: 'claude-default', turnId: '' }, 'a reply the agent did not name')
})

test('a chat that cannot take its first message is deleted again', async () => {
  const { chats, router } = proactive({ router: fakeRouter({ failTurn: true }) })
  await assert.rejects(chats.start({ cwd: '/work', name: 'Book it', message: 'Go' }), /closed before the message was sent/u)
  assert.deepEqual(router.methods(), ['thread/start', 'thread/name/set', 'turn/start', 'thread/delete'])
})

test("when Claude can't run, starting a chat says so in words the page can show, and starts nothing", async () => {
  const cases = [
    [async () => ({ connected: false }), CLAUDE_SIGNED_OUT_MESSAGE],
    [async () => { throw new Error(CLAUDE_HOST_DOWN_MESSAGE) }, CLAUDE_HOST_DOWN_MESSAGE],
    [async () => { throw new Error('Claude Code did not respond.') }, "Claude can't run on this computer right now: Claude Code did not respond."],
  ]
  for (const [readProviderStatus, message] of cases) {
    const router = fakeRouter()
    const check = createModelChecks({
      claude: { readProviderStatus, accounts: async () => { throw new Error('not read') }, chatsWaitingForUsage: () => 0 },
      codex: { readAccount: async () => ({}), readRateLimits: async () => ({}) },
      opencode: { readProviderStatus: async () => ({ connected: false, notice: null }), listModels: async () => [], limitFailures: () => [] },
    })
    const chats = createProactiveChats({ rpc: router.rpc, check, settings: async () => ({ mainModel: '', backupModels: [] }), defaults: CLAUDE_DEFAULTS, saveTitle: async () => {}, codexTools: (params) => params, instructOpenCode: async () => {}, listModels: async () => [], exists: async () => true })
    await assert.rejects(chats.start({ cwd: '/work', name: 'x' }), (error) => error instanceof ChatUnavailableError && error.message === message)
    await assert.rejects(chats.ready(), (error) => error instanceof ChatUnavailableError && error.message === message)
    assert.deepEqual(router.calls, [], 'no chat is started')
  }
  assert.equal(CLAUDE_SIGNED_OUT_MESSAGE, "Claude isn't signed in on this computer. Sign in under Accounts, then try again.")
})

test("a channel's chat on Codex starts with the channel's instructions and CodexUI's tools, Everything's with the channels tool too; a task's chat takes its effort with its brief", async () => {
  const model = 'gpt-6.1-sol'
  const { chats, router } = proactive({
    settings: async () => ({ mainModel: model, backupModels: [] }),
    models: [{ id: model, supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'low' }] }],
  })
  const everything = await chats.start({ cwd: '/work/home', name: 'Everything', channel: channelSetup(true) })
  assert.equal(everything.threadId, '019b0000-0000-7000-8000-codexnew0001')
  const started = router.calls[0].params
  assert.deepEqual([started.model, started.cwd, 'effort' in started], [model, '/work/home', false], 'Codex takes the effort with a first message')
  assert.equal(started.developerInstructions, ['You are Codex in the user\'s CodexUI channel “Japan trip”.', TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'))
  assert.deepEqual(started.dynamicTools.map((tool) => tool.name), ['todo_update', 'inbox_post', 'channel_history', 'channels'])
  assert.deepEqual(started.dynamicTools[3], CHANNELS_DYNAMIC_TOOL_SPEC)
  assert.deepEqual(router.methods(), ['thread/start', 'thread/name/set'])

  router.calls.length = 0
  await chats.start({ cwd: '/work/trip', name: 'Japan trip', channel: channelSetup(false) })
  assert.deepEqual(router.calls[0].params.dynamicTools.map((tool) => tool.name), ['todo_update', 'inbox_post', 'channel_history'], 'every channel searches its own history; only Everything reads other channels')

  router.calls.length = 0
  await chats.start({ cwd: '/work/trip', name: 'Book the car', message: 'Book the car', effort: 'low' })
  assert.equal(router.calls[0].params.developerInstructions, [TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'), "a task's chat gets the tools' instructions; its brief is its first message")
  assert.deepEqual(router.calls[2], { method: 'turn/start', params: { threadId: '019b0000-0000-7000-8000-codexnew0001', input: [{ type: 'text', text: 'Book the car' }], effort: 'low' } })

  router.calls.length = 0
  await chats.start({ cwd: '/work/trip', name: 'x', message: 'Go', effort: 'max' })
  assert.equal('effort' in router.calls[2].params, false, 'an effort the model does not list is left to its default')
})

test("a channel's chat on OpenCode gets the channel's instructions as OpenCode keeps them, and starts at an effort its model lists", async () => {
  const model = 'opencode:deepseek/deepseek-flash'
  const { chats, router, asked } = proactive({
    settings: async () => ({ mainModel: model, backupModels: [] }),
    defaults: () => ({ model: 'claude-default', effort: 'none' }),
    models: [{ id: model, supportedReasoningEfforts: [{ reasoningEffort: 'none' }, { reasoningEffort: 'high' }] }],
  })
  assert.deepEqual(await chats.start({ cwd: '/work/trip', name: 'Japan trip', channel: channelSetup(false) }), { threadId: 'opencode-ses_new', model, turnId: '' })
  assert.deepEqual(router.calls[0], { method: 'thread/start', params: { model, cwd: '/work/trip', effort: 'none' } })
  assert.deepEqual(asked.instructed, [{ threadId: 'opencode-ses_new', text: 'You are OpenCode in the user\'s CodexUI channel “Japan trip”.' }])

  router.calls.length = 0
  asked.instructed.length = 0
  await chats.start({ cwd: '/work/trip', name: 'Book the car', message: 'Book the car', effort: 'xhigh' })
  assert.deepEqual(router.calls.map(({ method, params }) => [method, params]), [
    ['thread/start', { model, cwd: '/work/trip' }],
    ['thread/name/set', { threadId: 'opencode-ses_new', name: 'Book the car' }],
    ['turn/start', { threadId: 'opencode-ses_new', input: [{ type: 'text', text: 'Book the car' }] }],
  ], "a task's chat gets no instructions, and an effort its model lacks is left out")
  assert.deepEqual(asked.instructed, [])

  const failing = fakeRouter()
  const broken = createProactiveChats({
    rpc: failing.rpc, check: async () => READY, settings: async () => ({ mainModel: model, backupModels: [] }), defaults: CLAUDE_DEFAULTS,
    saveTitle: async () => {}, codexTools: (params) => params, listModels: async () => [], exists: async () => true,
    instructOpenCode: async () => { throw new Error('OpenCode answered 500.') },
  })
  await assert.rejects(broken.start({ cwd: '/work', name: 'Japan trip', channel: channelSetup(false) }), /OpenCode answered 500/u)
  assert.deepEqual(failing.methods(), ['thread/start', 'thread/delete'], 'a channel chat that could not be told its channel is deleted again')
})

test('a new chat starts on the first backup that can run when the main model cannot, and on the main one when none can', async () => {
  const main = 'claude-model:fable'
  const codex = 'gpt-6.1-sol'
  const deepseek = 'opencode:deepseek/deepseek-flash'
  const settings = async () => ({ mainModel: main, backupModels: [codex, deepseek] })
  const out = { canStart: true, hasRoom: async () => false }

  const fallback = proactive({ settings, checks: { [main]: out, [codex]: { canStart: false, why: "Codex isn't signed in on this computer." } } })
  assert.equal((await fallback.chats.start({ cwd: '/work', name: 'x' })).threadId, 'opencode-ses_new')
  assert.deepEqual(fallback.router.calls[0].params.model, deepseek)

  const stuck = proactive({ settings, checks: { [main]: out, [codex]: out, [deepseek]: out } })
  assert.equal((await stuck.chats.start({ cwd: '/work', name: 'x' })).threadId, 'claude-new', "none can run: the main model starts, and Claude's reply waits for usage as it always did")

  const signedOut = proactive({ settings, checks: { [main]: { canStart: false, why: CLAUDE_SIGNED_OUT_MESSAGE }, [codex]: out, [deepseek]: out } })
  await assert.rejects(signedOut.chats.ready(), { message: CLAUDE_SIGNED_OUT_MESSAGE })
  await assert.rejects(signedOut.chats.start({ cwd: '/work', name: 'x' }), { message: CLAUDE_SIGNED_OUT_MESSAGE })
  assert.deepEqual(signedOut.router.calls, [], 'and when the main model cannot start at all, it says why, as before')

  const unreadable = proactive({ settings: async () => { throw new Error('codexui-proactive-settings.json is damaged') } })
  await unreadable.chats.start({ cwd: '/work', name: 'x' })
  assert.equal(unreadable.router.calls[0].params.model, 'claude-default', 'settings that cannot be read leave the default')
})

test("a task's chat starts on the model tasks start on, else the main model, with the backups after either; a model given wins", async () => {
  const main = 'claude-model:opus'
  const flash = 'opencode:deepseek/deepseek-flash'
  const pro = 'opencode:deepseek/deepseek-v4-pro'
  const codex = 'gpt-6.1-sol'
  const out = { canStart: true, hasRoom: async () => false }

  const picked = proactive({ settings: async () => ({ mainModel: main, taskModel: flash, backupModels: [codex] }) })
  assert.equal((await picked.chats.start({ cwd: '/work', name: 'Book the car', message: 'Go', task: true })).model, flash, "a task's chat on the model picked for tasks")
  assert.equal((await picked.chats.start({ cwd: '/work', name: 'Japan trip', channel: channelSetup(false) })).model, main, "a channel's chat stays on the main model")
  await picked.chats.ready({ task: true })
  assert.equal(picked.asked.checked.at(-1), flash, 'ready asks of the model a task would start on')

  const mainOnly = proactive({ settings: async () => ({ mainModel: main, taskModel: ' ', backupModels: [] }) })
  assert.equal((await mainOnly.chats.start({ cwd: '/work', name: 'x', task: true })).model, main, '"Main model": the main one')
  const older = proactive({ settings: async () => ({ mainModel: main, backupModels: [] }) })
  assert.equal((await older.chats.start({ cwd: '/work', name: 'x', task: true })).model, main, 'settings saved before tasks had their own model')
  const defaults = proactive({ settings: async () => ({ mainModel: '', taskModel: '', backupModels: [] }) })
  assert.equal((await defaults.chats.start({ cwd: '/work', name: 'x', task: true })).model, 'claude-default', 'nothing picked: the default, as before')

  const backedUp = proactive({ settings: async () => ({ mainModel: main, taskModel: flash, backupModels: [codex, pro] }), checks: { [flash]: out, [codex]: { canStart: false, why: "Codex isn't signed in on this computer." } } })
  assert.equal((await backedUp.chats.start({ cwd: '/work', name: 'x', task: true })).model, pro, 'the task model out of credit: the first backup that can run')
  assert.deepEqual(backedUp.asked.checked.slice(0, 3), [flash, codex, pro], 'tried in order, the task model first, the main model not among them')

  const given = proactive({ settings: async () => ({ mainModel: main, taskModel: flash, backupModels: [codex] }), checks: { [pro]: out } })
  assert.equal((await given.chats.start({ cwd: '/work', name: 'x', task: true, model: pro })).model, pro, 'a model picked for this task is never switched for a backup')
})

test("a new chat starts at the effort Jo picked: a task's at the tasks' one, else the main one, else the default; an effort asked for wins", async () => {
  const flash = 'opencode:deepseek/deepseek-flash'
  const models = [{ id: flash, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }]
  const effortOf = async (settings, input) => {
    const { chats, router } = proactive({ settings: async () => ({ mainModel: '', backupModels: [], ...settings }), models })
    await chats.start({ cwd: '/work', name: 'x', ...input })
    return router.calls[0].params.effort
  }
  const both = { mainEffort: 'xhigh', taskEffort: 'low' }
  assert.equal(await effortOf(both, { task: true }), 'low')
  assert.equal(await effortOf(both, { channel: channelSetup(false) }), 'xhigh', "a channel's chat never takes the tasks' effort")
  assert.equal(await effortOf({ mainEffort: 'xhigh', taskEffort: '' }, { task: true }), 'xhigh')
  assert.equal(await effortOf({ mainEffort: '', taskEffort: '' }, { task: true }), 'high')
  assert.equal(await effortOf(both, { task: true, effort: 'max' }), 'max', 'picked for this task, or a repeat\'s own')
  assert.equal(await effortOf(both, { task: true, model: flash }), 'low', 'a model picked for one task still starts at the tasks\' effort')
  assert.equal(await effortOf({ mainEffort: 'xhigh' }, { task: true, model: flash }), undefined, "an effort the model doesn't take leaves its own default")
})

test("a chat started like another runs on that chat's model and effort, not those in Settings, with the backups after it", async () => {
  const opus = 'claude-opus'
  const flash = 'opencode:deepseek/deepseek-flash'
  const settings = async () => ({ mainModel: 'claude-sonnet', taskModel: 'claude-haiku', mainEffort: 'low', taskEffort: 'low', backupModels: [flash] })
  const models = [{ id: flash, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]
  const startLike = async (like, options = {}) => {
    const { chats, router } = proactive({ settings, models, ...options })
    await chats.start({ cwd: '/work', name: 'x', task: true, like })
    return router.calls[0].params
  }
  assert.deepEqual(await startLike({ model: opus, effort: 'max' }), { model: opus, cwd: '/work', effort: 'max' })
  assert.deepEqual(await startLike({ model: opus, effort: null }), { model: opus, cwd: '/work' }, "a chat on its model's default effort: the task too, not the effort in Settings")

  const out = { checks: { [opus]: { canStart: true, hasRoom: async () => false } } }
  assert.deepEqual(await startLike({ model: opus, effort: 'max' }, out), { model: flash, cwd: '/work' }, "out of usage: the first backup, at its own default when it doesn't take the effort")

  const { chats, asked } = proactive({ settings })
  await chats.ready({ task: true, like: { model: opus, effort: null } })
  assert.deepEqual([...new Set(asked.checked)], [opus], 'ready asks of that model too, never of the ones in Settings')
})

test('a model Jo picks says why it cannot run now, and names the first backup that can, switching nothing', async () => {
  const flash = 'opencode:deepseek/deepseek-flash'
  const pro = 'opencode:deepseek/deepseek-v4-pro'
  const codex = 'gpt-6.1-sol'
  const out = { canStart: true, hasRoom: async () => false }
  const settings = async () => ({ mainModel: 'claude-default', backupModels: [codex, flash, pro] })
  const { chats, router } = proactive({ settings, checks: { [flash]: out, [codex]: { canStart: false, why: "Codex isn't signed in on this computer." } } })
  assert.equal(await chats.unavailable(pro), null, 'one that can run')
  assert.deepEqual(await chats.unavailable(flash), { why: 'deepseek-flash ran out of credit or hit a limit in the last 30 minutes.', backup: pro }, 'never itself, nor a backup that cannot run')
  assert.deepEqual(await chats.unavailable(codex), { why: "Codex isn't signed in on this computer.", backup: pro })
  const none = proactive({ settings: async () => ({ mainModel: '', backupModels: [] }), checks: { 'claude-default': out } })
  assert.deepEqual(await none.chats.unavailable('claude-default'), { why: 'Claude has no usage left right now.', backup: null })
  assert.deepEqual(router.calls, [], 'nothing started')
})

test('a chat is still there unless its agent has archived or lost it; Codex being down is not taken for a lost chat', async () => {
  const codex = (answers) => async (method, params) => {
    const answer = answers[method]
    if (answer instanceof Error) throw answer
    return typeof answer === 'function' ? answer(params) : answer
  }
  const id = '019b0000-0000-7000-8000-codexnew0001'
  const listed = codex({ 'thread/read': { thread: { id, cwd: '/work' } }, 'thread/list': (params) => ({ data: params.archived && params.cwd === '/work' ? [{ id: 'other' }] : [{ id }] }) })
  assert.equal(await codexChatListed(listed, id), true)
  const archived = codex({ 'thread/read': { thread: { id, cwd: '/work' } }, 'thread/list': { data: [{ id }] } })
  assert.equal(await codexChatListed(archived, id), false)
  assert.equal(await codexChatListed(codex({ 'thread/read': new Error(`thread not found: ${id}`) }), id), false)
  assert.equal(await codexChatListed(codex({ 'thread/read': new Error('no rollout found for thread id') }), id), false)
  await assert.rejects(codexChatListed(codex({ 'thread/read': new Error('Codex app-server exited.') }), id), /exited/u)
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
  const chats = createProactiveChats({
    rpc: (method, params) => backend.rpc(method, params),
    check: (model) => createModelChecks({
      claude: { readProviderStatus: () => backend.readProviderStatus(), accounts: () => backend.accounts.snapshot(), chatsWaitingForUsage: () => backend.chatsWaitingForUsage() },
      codex: { readAccount: async () => ({}), readRateLimits: async () => ({}) },
      opencode: { readProviderStatus: async () => ({ connected: false, notice: null }), listModels: async () => [], limitFailures: () => [] },
    })(model),
    settings: async () => ({ mainModel: '', backupModels: [] }),
    defaults: () => ({ model: 'claude-default', effort: 'high' }),
    saveTitle: async () => {},
    codexTools: (params) => params,
    instructOpenCode: async () => {},
    listModels: async () => [],
    exists: (threadId) => backend.isListedChat(threadId),
  })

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
