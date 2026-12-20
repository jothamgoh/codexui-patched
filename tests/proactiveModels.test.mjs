import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Inside the checkout, so the Claude SDK the backend names resolves from its node_modules.
const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-proactive-models-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

async function loadModules(...paths) {
  const outfile = join(bundleDir, 'proactive-models.mjs')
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
  chooseProactiveModel, agentForModel, createModelChecks, checkClaude, checkCodex, checkOpenCode, claudeAccountsHaveRoom,
  claudeAccountsBackAt, codexBackAt, windowsBackAt,
  codexHasRoom, openCodeLimited, isOpenCodeLimitError, CLAUDE_SIGNED_OUT_MESSAGE, CODEX_SIGNED_OUT_MESSAGE,
  OPENCODE_LIMIT_MEMORY_MS, CLAUDE_HOST_DOWN_MESSAGE,
} = await loadModules('../src/server/proactiveModels.ts', '../src/server/opencodeTranscript.ts', '../src/server/claudeProcessHost.ts')

const NOW = Date.parse('2026-12-20T09:00:00.000Z')
const LATER = '2026-12-20T14:00:00.000Z'
const EARLIER = '2026-12-20T08:00:00.000Z'

test('the chooser takes the main model when it can run, else the first backup that can, else the main one all the same', async () => {
  const settings = { mainModel: 'claude-default', backupModels: ['gpt-6.1-sol', 'opencode:deepseek/deepseek-flash'] }
  const asked = []
  const running = (...models) => async (model) => { asked.push(model); return models.includes(model) }

  assert.equal(await chooseProactiveModel(settings, running('claude-default', 'gpt-6.1-sol')), 'claude-default')
  assert.deepEqual(asked, ['claude-default'], 'backups are not checked while the main model can run')

  asked.length = 0
  assert.equal(await chooseProactiveModel(settings, running('opencode:deepseek/deepseek-flash', 'gpt-6.1-sol')), 'gpt-6.1-sol', 'in order')
  assert.deepEqual(asked, ['claude-default', 'gpt-6.1-sol'])

  assert.equal(await chooseProactiveModel(settings, running()), 'claude-default', 'none can run: the main one, which waits or says why')
  assert.equal(await chooseProactiveModel(settings, async (model) => {
    if (model === 'gpt-6.1-sol') throw new Error('Codex app-server exited.')
    return model.startsWith('opencode:')
  }), 'opencode:deepseek/deepseek-flash', 'a check that fails counts as cannot run')

  asked.length = 0
  assert.equal(await chooseProactiveModel({ mainModel: 'claude-default', backupModels: [] }, running()), 'claude-default')
  assert.equal(await chooseProactiveModel({ mainModel: 'claude-default', backupModels: [' ', 'claude-default'] }, running()), 'claude-default')
  assert.deepEqual(asked, [], 'with nothing to pick instead, nothing is checked')
})

test('each model id runs on the agent the router sends it to', () => {
  assert.deepEqual(
    ['claude-default', 'claude-model:fable', 'gpt-6.1-sol', 'opencode:deepseek/deepseek-flash', 'opencode:openrouter/anthropic/claude-x'].map(agentForModel),
    ['Claude', 'Claude', 'Codex', 'OpenCode', 'OpenCode'],
  )
})

/** A saved Claude account as claude-swap lists it. */
const account = (number, fields = {}) => ({
  number, email: `a${number}@example.com`, alias: null, organization: null, active: false, disabled: false,
  usageStatus: 'ok', needsSignIn: false, usageIsStale: false, usageRateLimited: false, usageError: null, usageRetryAt: null, usageFetchedAt: null,
  limits: [{ label: '5 hours', usedPercent: 40, resetsAt: LATER }, { label: '7 days', usedPercent: 60, resetsAt: LATER }],
  ...fields,
})
const pool = (accounts, fields = {}) => ({ installed: true, enabled: true, threshold: 90, activeAccountNumber: 1, pendingAccountNumber: null, switching: false, accounts, notice: null, checkedAt: null, nextCheckAt: null, ...fields })
const full = [{ label: '5 hours', usedPercent: 100, resetsAt: LATER }]

test("Claude has room while an account it may use isn't full: the active one, or with switching on, any not switched off", () => {
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true })]), NOW), true)
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true, limits: full }), account(2)]), NOW), true, 'another account takes over')
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true, limits: full }), account(2)], { enabled: false }), NOW), false, 'switching off: the active account alone')
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true, limits: full }), account(2, { disabled: true })]), NOW), false, 'an account switched off is not used')
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true, limits: full }), account(2, { needsSignIn: true })]), NOW), false, 'nor one whose sign-in is dead')
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true, limits: [{ label: '5 hours', usedPercent: 100, resetsAt: EARLIER }] })]), NOW), true, 'a full window past its reset is empty')
  assert.equal(claudeAccountsHaveRoom(pool([account(1, { active: true, limits: [] })]), NOW), true, 'an account with no reading is taken as having room')
  assert.equal(claudeAccountsHaveRoom(pool([], { installed: false }), NOW), null, 'without claude-swap there is nothing to tell by')
  assert.equal(claudeAccountsHaveRoom(pool([]), NOW), null)
})

test("Claude's usage is back when the soonest usable account's full windows have all reset; the signed-in account's own windows tell when no accounts do", async () => {
  const at = (iso) => Date.parse(iso)
  const resetAt = (fiveHours, week) => [{ label: '5 hours', usedPercent: 100, resetsAt: fiveHours }, { label: '7 days', usedPercent: week === null ? 50 : 100, resetsAt: week }]
  assert.equal(windowsBackAt(resetAt(LATER, null), NOW), at(LATER))
  assert.equal(windowsBackAt(resetAt('2026-12-20T11:00:00.000Z', LATER), NOW), at(LATER), 'every full window must reset')
  assert.equal(windowsBackAt([{ usedPercent: 100, resetsAt: null }], NOW), null, 'a full window with no reset tells nothing')
  assert.equal(windowsBackAt([{ usedPercent: 40, resetsAt: LATER }], NOW), null, 'none full: nothing to wait for')

  const soon = '2026-12-20T10:30:00.000Z'
  assert.equal(claudeAccountsBackAt(pool([account(1, { active: true, limits: full }), account(2, { limits: resetAt(soon, null) })]), NOW), at(soon), 'the soonest account')
  assert.equal(claudeAccountsBackAt(pool([account(1, { active: true, limits: full }), account(2, { limits: resetAt(soon, null), disabled: true })]), NOW), at(LATER), 'not one switched off')
  assert.equal(claudeAccountsBackAt(pool([account(1, { active: true, limits: full }), account(2)]), NOW), null, 'one has room now')
  assert.equal(claudeAccountsBackAt(pool([], { installed: false }), NOW), null)

  const sources = (fields) => ({ readProviderStatus: async () => ({ connected: true }), chatsWaitingForUsage: () => 1, now: () => NOW, ...fields })
  const pooled = await checkClaude(sources({ accounts: async () => pool([account(1, { active: true, limits: full })]) }))
  assert.equal(await pooled.backAt(), at(LATER))
  const own = await checkClaude(sources({ accounts: async () => pool([], { installed: false }), usage: async () => ({ limits: [{ usedPercent: 100, resetsAt: soon }] }) }))
  assert.equal(await own.backAt(), at(soon), "without claude-swap, the signed-in account's windows")

  const seconds = (iso) => Date.parse(iso) / 1000
  assert.equal(codexBackAt({ rateLimits: { primary: { usedPercent: 100, resetsAt: seconds(soon) }, secondary: { usedPercent: 20, resetsAt: seconds(LATER) } } }, NOW), at(soon))
  assert.equal(codexBackAt({ rateLimits: { primary: { usedPercent: 30, resetsAt: seconds(soon) } } }, NOW), null)
})

test("Claude can run when signed in with its host up and an account has room; with no accounts to read, while no chat waits for usage", async () => {
  const sources = (fields = {}) => ({
    readProviderStatus: async () => ({ connected: true }),
    accounts: async () => pool([account(1, { active: true })]),
    chatsWaitingForUsage: () => 0,
    now: () => NOW,
    ...fields,
  })
  const ok = await checkClaude(sources())
  assert.equal(ok.canStart, true)
  assert.equal(await ok.hasRoom(), true)
  assert.equal(await (await checkClaude(sources({ accounts: async () => pool([account(1, { active: true, limits: full })]) }))).hasRoom(), false)
  assert.equal(await (await checkClaude(sources({ accounts: async () => pool([], { installed: false }), chatsWaitingForUsage: () => 2 }))).hasRoom(), false, 'chats waiting at a limit say Claude is out')
  assert.equal(await (await checkClaude(sources({ accounts: async () => { throw new Error('cswap failed') } }))).hasRoom(), true, 'an unreadable pool with no chat waiting proves nothing')

  let read = false
  await checkClaude(sources({ accounts: async () => { read = true; return pool([]) } }))
  assert.equal(read, false, 'usage is read only when asked')

  assert.deepEqual(await checkClaude(sources({ readProviderStatus: async () => ({ connected: false }) })), { canStart: false, why: CLAUDE_SIGNED_OUT_MESSAGE })
  assert.deepEqual(await checkClaude(sources({ readProviderStatus: async () => { throw new Error(CLAUDE_HOST_DOWN_MESSAGE) } })), { canStart: false, why: CLAUDE_HOST_DOWN_MESSAGE })
  assert.deepEqual(await checkClaude(sources({ readProviderStatus: async () => { throw new Error('Claude Code did not respond.') } })), { canStart: false, why: "Claude can't run on this computer right now: Claude Code did not respond." })
})

test("Codex has room unless its usage read says its ordinary usage is used up, a limit or spend cap is reached, or a window is full and not reset; credits carry on", () => {
  const read = (rateLimits, fields = {}) => ({ ordinaryUsageAllowed: null, rateLimits: { primary: null, secondary: null, credits: null, ...rateLimits }, ...fields })
  const window = (usedPercent, resetsAtMs) => ({ usedPercent, windowDurationMins: 300, resetsAt: resetsAtMs === null ? null : Math.floor(resetsAtMs / 1000) })
  assert.equal(codexHasRoom(read({ primary: window(40, NOW + 3_600_000) }), NOW), true)
  assert.equal(codexHasRoom(read({ primary: window(100, NOW + 3_600_000) }), NOW), false)
  assert.equal(codexHasRoom(read({ secondary: window(100, null) }), NOW), false)
  assert.equal(codexHasRoom(read({ primary: window(100, NOW - 60_000) }), NOW), true, 'past its reset')
  assert.equal(codexHasRoom(read({ primary: window(100, NOW + 3_600_000), credits: { hasCredits: true, unlimited: false, balance: '12' } }), NOW), true, 'credits')
  assert.equal(codexHasRoom(read({}, { ordinaryUsageAllowed: false }), NOW), false, "the account's own say")
  assert.equal(codexHasRoom(read({ primary: window(100, NOW + 3_600_000) }, { ordinaryUsageAllowed: true }), NOW), true, 'over the percentages')
  assert.equal(codexHasRoom(read({ rateLimitReachedType: 'rate_limit_reached' }), NOW), false)
  assert.equal(codexHasRoom(read({ spendControlReached: true }, { ordinaryUsageAllowed: true }), NOW), false)
  assert.equal(codexHasRoom(read({ credits: { hasCredits: false, unlimited: true, balance: null } }, { ordinaryUsageAllowed: false }), NOW), true)
  assert.equal(codexHasRoom(null, NOW), true, 'nothing read, nothing full')
})

test('Codex can run when signed in and not at its limit; a usage read that fails proves nothing', async () => {
  const sources = (fields = {}) => ({
    readAccount: async () => ({ account: { type: 'chatgpt', email: 'jo@example.com' }, requiresOpenaiAuth: true }),
    readRateLimits: async () => ({ ordinaryUsageAllowed: true, rateLimits: {} }),
    now: () => NOW,
    ...fields,
  })
  assert.equal(await (await checkCodex(sources())).hasRoom(), true)
  assert.equal(await (await checkCodex(sources({ readRateLimits: async () => ({ ordinaryUsageAllowed: false, rateLimits: {} }) }))).hasRoom(), false)
  assert.equal(await (await checkCodex(sources({ readRateLimits: async () => { throw new Error('usage read failed') } }))).hasRoom(), true)
  assert.equal((await checkCodex(sources({ readAccount: async () => ({ account: null, requiresOpenaiAuth: false }) }))).canStart, true, 'a provider that needs no sign-in')
  assert.deepEqual(await checkCodex(sources({ readAccount: async () => ({ account: null, requiresOpenaiAuth: true }) })), { canStart: false, why: CODEX_SIGNED_OUT_MESSAGE })
  assert.deepEqual(await checkCodex(sources({ readAccount: async () => { throw new Error('Codex app-server exited.') } })), { canStart: false, why: "Codex can't run on this computer right now: Codex app-server exited." })
})

test("an OpenCode reply that fails for credit or at a limit counts, by OpenCode's error type or HTTP status; other failures don't", () => {
  for (const error of [
    { type: 'provider.free-limit', message: 'Free usage limit reached' }, { type: 'provider.rate-limit', message: '' }, { type: 'provider.quota', message: '' },
    { type: 'provider.budget-limit', message: '' }, { type: 'provider.go-limit', message: '' }, { type: 'provider.unknown', message: 'Insufficient Balance', status: 402 },
    { type: 'provider.transport', message: 'Too many requests', status: 429 },
  ]) assert.equal(isOpenCodeLimitError(error), true, JSON.stringify(error))
  for (const error of [{ type: 'provider.auth', message: 'Bad key', status: 401 }, { type: 'provider.content-filter', message: '' }, { type: 'provider.timeout', message: '' }, null, 'oops']) {
    assert.equal(isOpenCodeLimitError(error), false, JSON.stringify(error))
  }
})

test("a limit failure passes the model's whole provider over for 30 minutes, a budget set on one model only that model", () => {
  const failure = (fields) => ({ providerID: 'deepseek', modelID: 'deepseek-flash', type: 'provider.unknown', atMs: NOW - 60_000, ...fields })
  assert.equal(openCodeLimited('opencode:deepseek/deepseek-v4-pro', [failure()], NOW), true, 'credit runs out for the provider')
  assert.equal(openCodeLimited('opencode:openrouter/some-model', [failure()], NOW), false)
  assert.equal(openCodeLimited('opencode:deepseek/deepseek-flash', [failure({ atMs: NOW - OPENCODE_LIMIT_MEMORY_MS })], NOW), false, 'forgotten after 30 minutes')
  assert.equal(openCodeLimited('opencode:deepseek/deepseek-v4-pro', [failure({ type: 'provider.model-budget-limit' })], NOW), false)
  assert.equal(openCodeLimited('opencode:deepseek/deepseek-flash', [failure({ type: 'provider.model-budget-limit' })], NOW), true)
})

test('OpenCode can run a model when its service answers, lists the model, and its provider failed at no limit lately', async () => {
  const model = 'opencode:deepseek/deepseek-flash'
  const sources = (fields = {}) => ({
    readProviderStatus: async () => ({ connected: true, notice: null }),
    listModels: async () => [{ id: model }, { id: 'opencode:deepseek/deepseek-v4-pro' }],
    limitFailures: () => [],
    now: () => NOW,
    ...fields,
  })
  assert.equal(await (await checkOpenCode(model, sources())).hasRoom(), true)
  assert.equal(await (await checkOpenCode(model, sources({ limitFailures: () => [{ providerID: 'deepseek', modelID: 'deepseek-v4-pro', type: 'provider.quota', atMs: NOW - 1_000 }] }))).hasRoom(), false)
  assert.deepEqual(await checkOpenCode('opencode:anthropic/claude-x', sources()), { canStart: false, why: "OpenCode can't run claude-x now: connect its provider in Settings › OpenCode, then try again." })
  assert.deepEqual(
    await checkOpenCode(model, sources({ readProviderStatus: async () => ({ connected: false, notice: "OpenCode isn't running on this computer. Open the OpenCode app, then try again." }) })),
    { canStart: false, why: "OpenCode isn't running on this computer. Open the OpenCode app, then try again." },
  )
})

test('one check answers for any model, by its agent', async () => {
  const seen = []
  const check = createModelChecks({
    claude: { readProviderStatus: async () => { seen.push('claude'); return { connected: true } }, accounts: async () => pool([]), chatsWaitingForUsage: () => 0 },
    codex: { readAccount: async () => { seen.push('codex'); return { account: {} } }, readRateLimits: async () => ({}) },
    opencode: { readProviderStatus: async () => { seen.push('opencode'); return { connected: true, notice: null } }, listModels: async () => [], limitFailures: () => [] },
  })
  await check('claude-default')
  await check('gpt-6.1-sol')
  await check('opencode:deepseek/deepseek-flash')
  assert.deepEqual(seen, ['claude', 'codex', 'opencode'])
})
