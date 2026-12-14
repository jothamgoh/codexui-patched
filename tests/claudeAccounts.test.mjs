import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

const cache = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(cache, { recursive: true })
const directory = await mkdtemp(join(cache, 'claude-accounts-test-'))
test.after(() => rm(directory, { recursive: true, force: true }))
async function load(path) {
  const outfile = join(directory, path.replace(/\W/gu, '_') + '.mjs')
  await build({ entryPoints: [new URL(path, import.meta.url).pathname], outfile, bundle: true, platform: 'node', format: 'esm', external: ['@anthropic-ai/claude-agent-sdk', 'zod'], logLevel: 'silent' })
  return import(pathToFileURL(outfile).href)
}
const { ClaudeAccountSwitcher, parseCSwapAccounts, CLAUDE_CSWAP_CHECK_MS, CLAUDE_SWITCH_SETTLE_MS } = await load('../src/server/claudeAccountSwitcher.ts')
const { ClaudeBackend, isClaudeHardLimitError } = await load('../src/server/claudeBackend.ts')
const { LIMIT_CONTINUE_TEXT, SWITCH_CONTINUE_TEXT } = await load('../src/utils/continueNotes.ts')
const { isAllowedClaudeHostRequest, startClaudeProcessHost, spawnThroughHost } = await load('../src/server/claudeProcessHost.ts')

function rows(active = 1, percent = 95) {
  return [1, 2, 3].map((number) => ({ number, email: `account${number}@example.test`, active: active === number, usageStatus: 'ok', usage: { fiveHour: { pct: number === 1 ? percent : 20 }, sevenDay: { pct: 30 } } }))
}
async function fixture(options = {}) {
  const scratch = await mkdtemp(join(directory, 'case-'))
  let active = 1
  let busy = false
  let authenticating = false
  let accounts = rows()
  let now = Date.now()
  const calls = []
  let keepBusy = false
  const run = async (_command, args) => {
    calls.push(args)
    if (args[0] === 'list') return { code: 0, stdout: JSON.stringify({ schemaVersion: 1, accounts: accounts.map((row) => ({ ...row, active: row.number === active })) }) }
    assert.equal(busy && !keepBusy, false, 'only a hard-limit recovery may change credentials during an active reply')
    if (args[0] === 'switch') active = Number(args[1])
    if (args[0] === 'auto') active = 2
    if (args[0] === 'remove') accounts = accounts.filter((account) => account.number !== Number(args[1]))
    if (args[0] === 'disable') accounts = accounts.map((account) => account.number === Number(args[1]) ? { ...account, disabled: true } : account)
    if (args[0] === 'enable') accounts = accounts.map((account) => account.number === Number(args[1]) ? { ...account, disabled: false } : account)
    return { code: 0, stdout: '{}' }
  }
  const manager = new ClaudeAccountSwitcher({ stateFilePath: join(scratch, 'settings.json'), executable: '/fixture/cswap', run, isBusy: () => busy, isAuthenticating: () => authenticating, prepareSwitch: async (prepare) => { keepBusy = Boolean(prepare?.keepBusy); calls.push(keepBusy ? ['prepare', 'keepBusy'] : ['prepare']) }, accountChanged: () => calls.push(['changed']), now: () => now, ...options })
  return { manager, scratch, calls, run, now: () => now, advance: (ms) => { now += ms }, setBusy: (next) => { busy = next }, setAuthenticating: (next) => { authenticating = next }, setRows: (next) => { accounts = next } }
}

test('HTTP account metadata excludes credentials, invalid JSON never leaks the original output', () => {
  const source = { schemaVersion: 1, token: 'TOP_SECRET', accounts: [{ ...rows()[0], credentials: { token: 'TOP_SECRET' }, usage: { fiveHour: { pct: 120, resetsAt: 'later', token: 'TOP_SECRET' } } }] }
  const result = parseCSwapAccounts(JSON.stringify(source))
  assert.equal(result.active, 1)
  assert.equal(result.accounts[0].limits[0].usedPercent, 100)
  assert.equal(JSON.stringify(result).includes('TOP_SECRET'), false)
  assert.throws(() => parseCSwapAccounts('{"token":"TOP_SECRET"'), (error) => !error.message.includes('TOP_SECRET'))
})

test('only provider hard-limit messages trigger account recovery', () => {
  assert.equal(isClaudeHardLimitError("You've hit your session limit · resets 9:20pm"), true)
  assert.equal(isClaudeHardLimitError('Your weekly limit has been reached'), true)
  assert.equal(isClaudeHardLimitError("You've hit your 5-hour limit · resets 1:20am (Asia/Singapore)"), true)
  assert.equal(isClaudeHardLimitError("You've hit your weekly Opus limit · resets Nov 23"), true)
  assert.equal(isClaudeHardLimitError('Your 7-day limit has been reached'), true)
  assert.equal(isClaudeHardLimitError('HTTP 429 while refreshing usage'), false)
  assert.equal(isClaudeHardLimitError('Context window limit reached'), false)
})

test('manual selection queues during a reply, blocks new chats, then takes priority over auto', async () => {
  const f = await fixture()
  f.setBusy(true)
  assert.equal((await f.manager.requestSwitch(3)).pendingAccountNumber, 3)
  assert.equal(f.calls.some((args) => args[0] === 'switch'), false)
  await assert.rejects(f.manager.exclusive(() => f.manager.beforeTurn()), /queued/u)
  f.setBusy(false)
  await f.manager.tick()
  assert.equal((await f.manager.snapshot()).activeAccountNumber, 3)
  assert.deepEqual(f.calls.filter((args) => ['prepare', 'switch', 'changed'].includes(args[0])), [['prepare'], ['switch', '3', '--json'], ['changed']])
  await f.manager.tick()
  assert.equal(f.calls.some((args) => args[0] === 'auto'), false)
  f.manager.dispose()
})

test('account switching waits for asynchronously detected Remote Control work', async () => {
  let remoteBusy = true
  const f = await fixture({ isBusy: async () => remoteBusy })
  assert.equal((await f.manager.requestSwitch(2)).pendingAccountNumber, 2)
  assert.equal(f.calls.some((args) => args[0] === 'switch'), false)
  remoteBusy = false
  await f.manager.tick()
  assert.equal((await f.manager.snapshot()).activeAccountNumber, 2)
  f.manager.dispose()
})

test('a hard limit switches to the enabled account with the most quota', async () => {
  const f = await fixture()
  f.setRows([
    ...rows(1, 100).slice(0, 1),
    { ...rows()[1], usage: { fiveHour: { pct: 8 }, sevenDay: { pct: 10 } } },
    { ...rows()[2], usage: { fiveHour: { pct: 3 }, sevenDay: { pct: 5 } } },
  ])
  const recovery = await f.manager.recoverFromLimit(1, [1])
  assert.deepEqual(recovery, { kind: 'ready', accountNumber: 3 })
  assert.deepEqual(f.calls.filter((args) => ['prepare', 'switch', 'changed'].includes(args[0])), [['prepare', 'keepBusy'], ['switch', '3', '--json'], ['changed']])
  assert.match((await f.manager.snapshot()).notice, /continuing the reply/u)
  f.manager.dispose()
})

test('hard-limit recovery switches even while other Claude work, such as a background task, is running', { timeout: 5000 }, async () => {
  const f = await fixture()
  f.setRows(rows(1, 100))
  f.setBusy(true)
  assert.deepEqual(await f.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 2 })
  assert.deepEqual(f.calls.filter((args) => args[0] === 'prepare'), [['prepare', 'keepBusy']], 'busy Claude processes are kept, not refused or killed')
  f.manager.dispose()
})

test('an account at 100% is switched even while a background chat keeps Claude busy', { timeout: 5000 }, async () => {
  const f = await fixture()
  f.setRows(rows(1, 100))
  f.setBusy(true)
  await f.manager.tick()
  assert.deepEqual(f.calls.filter((args) => ['prepare', 'switch'].includes(args[0])), [['prepare', 'keepBusy'], ['switch', '2', '--json']])
  assert.equal((await f.manager.snapshot()).activeAccountNumber, 2)
  f.manager.dispose()
})

test('a busy account below 100% or with stale usage is left for the normal idle switch', { timeout: 5000 }, async () => {
  for (const setup of [
    (f) => f.setRows(rows(1, 99)),
    (f) => f.setRows(rows(1, 100).map((row) => row.number === 1 ? { ...row, usageStatus: 'unavailable' } : row)),
  ]) {
    const f = await fixture()
    setup(f)
    f.setBusy(true)
    await f.manager.tick()
    assert.equal(f.calls.some((args) => args[0] === 'switch' || args[0] === 'auto'), false)
    f.manager.dispose()
  }
})

test('hard-limit recovery still waits for a Claude sign-in to finish', async () => {
  const f = await fixture()
  f.setRows(rows(1, 100))
  f.setAuthenticating(true)
  const recovery = f.manager.recoverFromLimit(1, [1])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.calls.some((args) => args[0] === 'switch'), false)
  assert.match((await f.manager.snapshot()).notice, /waiting for Claude sign-in/u)
  f.setAuthenticating(false)
  await f.manager.tick()
  assert.deepEqual(await recovery, { kind: 'ready', accountNumber: 2 })
  f.manager.dispose()
})

test('a queued manual switch is applied during hard-limit recovery despite busy work', async () => {
  const f = await fixture()
  f.setRows(rows(1, 100))
  f.setBusy(true)
  assert.equal((await f.manager.requestSwitch(3)).pendingAccountNumber, 3)
  assert.deepEqual(await f.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 3 })
  f.manager.dispose()
})

test('auto delegates quota and unknown-usage decisions to cswap only when idle and enabled', async () => {
  const f = await fixture()
  f.setBusy(true)
  await f.manager.tick()
  assert.deepEqual(f.calls.filter((args) => args[0] !== 'list'), [], 'busy work only lets usage be read, below 100%')
  f.setBusy(false)
  f.setRows(rows().map((row) => ({ ...row, usageStatus: 'unavailable' })))
  await f.manager.tick()
  assert.deepEqual(f.calls.find((args) => args[0] === 'auto'), ['auto', '--once', '--json', '--threshold', '90'])
  assert.deepEqual(f.calls.filter((args) => args[0] === 'prepare'), [['prepare']])
  f.setRows(rows())
  f.advance(CLAUDE_CSWAP_CHECK_MS + 1)
  await f.manager.configure(false, 90)
  const autoCalls = f.calls.filter((args) => args[0] === 'auto').length
  await f.manager.tick()
  assert.equal(f.calls.filter((args) => args[0] === 'auto').length, autoCalls)
  await f.manager.configure(true, 90)
  await f.manager.tick()
  assert.equal(f.calls.filter((args) => args[0] === 'auto').length, autoCalls + 1)
  assert.equal((await f.manager.snapshot()).activeAccountNumber, 2)
  f.manager.dispose()
})

test('a cswap no-action result does not close idle Claude processes', async () => {
  let f
  f = await fixture({ run: async (_command, args) => {
    f.calls.push(args)
    if (args[0] === 'list') return { code: 0, stdout: JSON.stringify({ schemaVersion: 1, accounts: rows() }) }
    return { code: 2, stdout: '{}' }
  } })
  await f.manager.tick()
  assert.equal(f.calls.some((args) => args[0] === 'auto'), true)
  assert.equal(f.calls.some((args) => args[0] === 'prepare'), false)
  assert.equal(f.calls.some((args) => args[0] === 'changed'), false)
  f.manager.dispose()
})

test('switch settings persist privately and invalid thresholds cannot change them', async () => {
  const f = await fixture()
  await f.manager.configure(false, 95)
  assert.deepEqual(JSON.parse(await readFile(join(f.scratch, 'settings.json'), 'utf8')), { enabled: false, threshold: 95 })
  assert.equal((await stat(join(f.scratch, 'settings.json'))).mode & 0o777, 0o600)
  await assert.rejects(f.manager.configure(true, 100), /50% and 99%/u)
  const restored = new ClaudeAccountSwitcher({ stateFilePath: join(f.scratch, 'settings.json'), executable: null, run: f.run, isBusy: () => false, prepareSwitch: async () => {}, accountChanged: () => {} })
  assert.equal((await restored.snapshot()).enabled, false)
  assert.equal((await restored.snapshot()).threshold, 95)
  restored.dispose(); f.manager.dispose()
})

test('login prevents background token reads and account switching', async () => {
  const f = await fixture()
  await f.manager.snapshot()
  const count = f.calls.length
  f.setAuthenticating(true)
  assert.equal((await f.manager.snapshot(true)).switching, true)
  assert.equal(f.calls.length, count)
  await assert.rejects(f.manager.requestSwitch(2), /Finish or cancel/u)
  f.manager.dispose()
})

test('turn-start lock drains before a queued credential mutation', async () => {
  const f = await fixture()
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const start = f.manager.exclusive(async () => { await gate; f.setBusy(true) })
  const switching = f.manager.requestSwitch(2)
  release()
  await start
  assert.equal((await switching).pendingAccountNumber, 2)
  assert.equal(f.calls.some((args) => args[0] === 'switch'), false)
  f.setBusy(false)
  await f.manager.tick()
  assert.equal((await f.manager.snapshot()).activeAccountNumber, 2)
  f.manager.dispose()
})

test('all accounts unavailable produces an actionable notice without replaying a turn', async () => {
  const f = await fixture({ run: async (_command, args) => args[0] === 'list' ? { code: 0, stdout: JSON.stringify({ schemaVersion: 1, accounts: rows() }) } : { code: 3, stdout: '{}' } })
  await f.manager.tick()
  const state = await f.manager.snapshot()
  assert.match(state.notice, /No saved account is ready/u)
  assert.equal(state.activeAccountNumber, 1)
  f.manager.dispose()
})

test('switch closes idle Claude processes while preserving saved chat and folder history', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), {
    accountSwitcherPath: '/fixture/cswap',
    claudeConfigDir: join(f.scratch, 'claude'),
  })
  backend.runAccountCommand = f.run
  backend.readRuntime = async () => ({ connected: true, account: {}, models: [] })
  const session = 'session-that-must-stay'
  await backend.store.update(session, { cwd: '/work/project', model: 'claude-sonnet', effort: 'low', createdAtMs: 1 })
  await backend.store.writeChain
  let closed = 0
  const old = { sessionId: session, threadId: `claude-${session}`, activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], closed: false, query: { close: () => { closed += 1 } }, input: { release: () => {} } }
  backend.runners.set(session, old)
  const before = await readFile(join(f.scratch, 'threads.json'), 'utf8')
  await backend.accounts.requestSwitch(2)
  assert.equal(closed, 1)
  assert.equal(backend.runners.size, 0)
  assert.equal(await readFile(join(f.scratch, 'threads.json'), 'utf8'), before)
  let resumed
  backend.createRunner = async (threadId, sessionId, stored, cwd, settingsKey) => {
    resumed = { threadId, sessionId, cwd, stored }
    const runner = { ...old, query: {}, closed: false, cwd, settingsKey, totalUsage: {}, contextWindow: 200000, input: { push: () => true }, activeTurn: null, pushedCommands: new Map() }
    backend.runners.set(sessionId, runner)
    return runner
  }
  await backend.rpc('turn/start', { threadId: `claude-${session}`, input: [{ type: 'text', text: 'continue' }] })
  assert.equal(resumed.sessionId, session)
  assert.equal(resumed.cwd, '/work/project')
  assert.equal(resumed.stored.model, 'claude-sonnet')
  await backend.store.writeChain
  backend.runners.clear(); backend.dispose(); f.manager.dispose()
})

test('Claude host only permits the supported cswap operations', async () => {
  const executable = join(directory, 'cswap')
  await writeFile(executable, '#!/bin/sh\nprintf \'{"schemaVersion":1,"accounts":[]}\\n\'\n')
  await chmod(executable, 0o700)
  for (const args of [['add'], ['remove', '2'], ['disable', '2'], ['enable', '2'], ['list', '--json'], ['switch', '2', '--json'], ['auto', '--once', '--json', '--threshold', '90']]) assert.equal(isAllowedClaudeHostRequest(executable, args), true)
  for (const args of [['export'], ['import', '/tmp/secrets'], ['add', '--token', 'secret'], ['disable', '2;evil'], ['enable', '0'], ['auto'], ['auto', '--once', '--json', '--threshold', '100'], ['switch', '2;evil', '--json']]) assert.equal(isAllowedClaudeHostRequest(executable, args), false)
  const socketDirectory = await mkdtemp('/tmp/codexui-accounts-')
  const socketPath = join(socketDirectory, 'host.sock')
  const server = await startClaudeProcessHost(socketPath)
  try {
    const child = spawnThroughHost(socketPath, { command: executable, args: ['list', '--json'], env: {} })
    let stdout = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stdin.end()
    assert.equal(await new Promise((resolve) => child.once('exit', resolve)), 0)
    assert.deepEqual(JSON.parse(stdout), { schemaVersion: 1, accounts: [] })
  } finally { await new Promise((resolve) => server.close(resolve)); await rm(socketDirectory, { recursive: true, force: true }) }
})

test('refresh clicks and many tabs share a one-minute cswap snapshot', async () => {
  const f = await fixture()
  await Promise.all(Array.from({ length: 12 }, () => f.manager.snapshot(true)))
  assert.equal(f.calls.filter((args) => args[0] === 'list').length, 1)
  await f.manager.tick()
  const afterSwitch = f.calls.filter((args) => args[0] === 'list').length
  await Promise.all(Array.from({ length: 12 }, () => f.manager.snapshot(true)))
  assert.equal(f.calls.filter((args) => args[0] === 'list').length, afterSwitch)
  f.advance(CLAUDE_CSWAP_CHECK_MS + 1)
  await f.manager.snapshot(true)
  assert.equal(f.calls.filter((args) => args[0] === 'list').length, afterSwitch + 1)
  f.manager.dispose()
})

test('a recovered Claude host clears the read error on refresh instead of waiting out the backoff', async () => {
  let f
  let hostUp = false
  f = await fixture({ run: async (command, args) => {
    if (!hostUp) { f.calls.push(args); throw new Error('Could not start claude-swap in the Claude host.') }
    return f.run(command, args)
  } })
  for (let minute = 0; minute < 8; minute += 1) { await f.manager.tick(); f.advance(CLAUDE_CSWAP_CHECK_MS + 1) }
  const down = await f.manager.snapshot()
  assert.equal(down.accounts.length, 0)
  assert.match(down.notice, /Could not start claude-swap/u)
  hostUp = true
  const polled = await f.manager.snapshot()
  assert.match(polled.notice, /Could not start claude-swap/u, 'background polls keep the failure backoff')
  const refreshed = await f.manager.snapshot(true)
  assert.equal(refreshed.accounts.length, 3)
  assert.equal(refreshed.notice, null)
  f.manager.dispose()
})

test('429 preserves cached bars while cswap remains responsible for its retry deadline', async () => {
  let f
  f = await fixture({ run: async (_command, args) => {
    f.calls.push(args)
    if (args[0] === 'list') return { code: 0, stdout: JSON.stringify({ schemaVersion: 1, accounts: f.rateLimited ? rows().map((row) => ({ ...row, usage: null, usageStatus: 'unavailable', usageError: 'http-429', usageRetryAt: f.deadline })) : rows() }) }
    return { code: 2, stdout: '{}' }
  } })
  f.rateLimited = false
  f.deadline = new Date(Date.now() + 90 * 60_000).toISOString()
  const first = await f.manager.snapshot()
  f.rateLimited = true
  f.advance(CLAUDE_CSWAP_CHECK_MS + 1)
  const fallback = await f.manager.snapshot(true)
  assert.deepEqual(fallback.accounts[0].limits, first.accounts[0].limits)
  assert.equal(fallback.accounts[0].usageIsStale, true)
  assert.equal(fallback.accounts[0].usageRateLimited, true)
  assert.ok(Date.parse(fallback.nextCheckAt) < Date.parse(f.deadline))
  assert.match(fallback.notice, /rate limited/u)
  const listCalls = f.calls.filter((args) => args[0] === 'list').length
  await f.manager.tick()
  await f.manager.snapshot(true)
  f.advance(CLAUDE_CSWAP_CHECK_MS + 1)
  await f.manager.snapshot(true)
  assert.equal(f.calls.filter((args) => args[0] === 'list').length, listCalls + 1)
  assert.equal((await f.manager.snapshot()).accounts[0].usageError, 'http-429')
  f.rateLimited = false
  f.advance(CLAUDE_CSWAP_CHECK_MS + 1)
  const recovered = await f.manager.snapshot(true)
  assert.equal(recovered.notice, null, 'the rate-limit notice clears once no account is rate limited')
  assert.equal(recovered.accounts[0].usageError, null)
  f.manager.dispose()
})

test('a refused usage check reports its own status instead of a 429', () => {
  const parsed = parseCSwapAccounts(JSON.stringify({ schemaVersion: 1, accounts: [{ number: 1, email: 'lapsed@example.test', usage: null, usageStatus: 'unavailable', usageError: 'http-403' }] }))
  assert.equal(parsed.accounts[0].usageError, 'http-403')
  assert.equal(parsed.accounts[0].usageRateLimited, false)
  assert.equal(parsed.accounts[0].usageIsStale, true)
})

test('account removal waits for replies and removes only the saved login', async () => {
  const f = await fixture()
  f.setBusy(true)
  await assert.rejects(f.manager.removeAccount(2), /Wait for Claude replies/u)
  f.setBusy(false)
  const state = await f.manager.removeAccount(2)
  assert.deepEqual(state.accounts.map((account) => account.number), [1, 3])
  assert.equal(state.activeAccountNumber, 1)
  assert.deepEqual(f.calls.find((args) => args[0] === 'remove'), ['remove', '2'])
  assert.equal(f.calls.some((args) => args[0] === 'prepare'), false)
  f.manager.dispose()
})

test('accounts can be excluded from and restored to automatic switching without changing the active login', async () => {
  const f = await fixture()
  const excluded = await f.manager.setAccountEnabled(2, false)
  assert.equal(excluded.accounts.find((account) => account.number === 2).disabled, true)
  assert.equal(excluded.activeAccountNumber, 1)
  assert.deepEqual(f.calls.find((args) => args[0] === 'disable'), ['disable', '2'])
  assert.equal(f.calls.some((args) => args[0] === 'prepare'), false)
  assert.equal(f.calls.some((args) => args[0] === 'changed'), false)

  const restored = await f.manager.setAccountEnabled(2, true)
  assert.equal(restored.accounts.find((account) => account.number === 2).disabled, false)
  assert.equal(restored.activeAccountNumber, 1)
  assert.deepEqual(f.calls.find((args) => args[0] === 'enable'), ['enable', '2'])
  await assert.rejects(f.manager.setAccountEnabled(99, false), /no longer available/u)
  await assert.rejects(f.manager.setAccountEnabled(2, 'yes'), /whether it can be used/u)
  f.manager.dispose()
})

test('active usage card reuses cswap data without querying the SDK usage endpoint', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), {
    accountSwitcherPath: '/fixture/cswap',
    claudeConfigDir: join(f.scratch, 'claude'),
  })
  backend.runAccountCommand = f.run
  backend.readRuntime = async () => ({ connected: true, account: { apiProvider: 'firstParty' }, models: [] })
  backend.sdk = () => { throw new Error('duplicate collector is forbidden') }
  const usage = await backend.readUsage(true)
  assert.equal(usage.limits[0].usedPercent, 95)
  await backend.readUsage(true)
  assert.equal(f.calls.length, 1)
  backend.dispose(); f.manager.dispose()
})

test('SDK-only usage fallback keeps cached limits after 429 and refresh cannot bypass Retry-After', async () => {
  const scratch = await mkdtemp(join(directory, 'sdk-cache-'))
  const backend = new ClaudeBackend(join(scratch, 'threads.json'), { accountSwitcherPath: null, claudeConfigDir: join(scratch, 'claude') })
  backend.readRuntime = async () => ({ connected: true, account: { apiProvider: 'firstParty' }, models: [] })
  let calls = 0
  backend.sdk = async () => ({ query: () => ({
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => { calls += 1; throw Object.assign(new Error('HTTP 429'), { status: 429, headers: { 'retry-after': '7200' } }) },
    close: () => {},
  }) })
  backend.usageCache = { at: Date.now(), value: { plan: 'team', limits: [{ key: 'five_hour', label: '5 hours', usedPercent: 15, resetsAt: null }] } }
  const fallback = await backend.readUsage(true)
  assert.equal(fallback.limits[0].usedPercent, 15)
  assert.match(fallback.notice, /429/u)
  assert.ok(backend.usageNextReadAt >= Date.now() + 7199_000)
  await Promise.all([backend.readUsage(true), backend.readUsage(true)])
  assert.equal(calls, 1)
  backend.dispose()
})

test('background tasks keep the Claude process alive and block account changes until they end', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), {
    accountSwitcherPath: '/fixture/cswap',
    claudeConfigDir: join(f.scratch, 'claude'),
  })
  backend.runAccountCommand = f.run
  backend.refreshClaudeSessionStates = async () => ({ uncertain: false, states: new Map() })
  const session = 'session-with-background-work'
  const runner = { sessionId: session, threadId: `claude-${session}`, activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], idleTimer: null, closed: false, query: { close: () => {} }, input: { release: () => {} } }
  backend.runners.set(session, runner)
  const updates = []
  backend.onNotification((notification) => {
    if (notification.method === 'thread/backgroundTasks/updated') updates.push(notification.params)
  })
  const changed = (tasks) => backend.handleMessage(runner, { type: 'system', subtype: 'background_tasks_changed', tasks, uuid: 'u', session_id: session })

  changed([
    { task_id: 'b1', task_type: 'local_bash', description: 'npm run build' },
    { task_id: 'w1', task_type: 'monitor', description: 'file watcher', ambient: true },
  ])
  assert.deepEqual(updates.at(-1), { threadId: `claude-${session}`, tasks: [{ id: 'b1', type: 'local_bash', description: 'npm run build' }] })
  backend.scheduleIdleClose(runner)
  assert.equal(runner.idleTimer, null, 'a reply ending must not start the idle close while work runs')
  await assert.rejects(backend.prepareAccountChange(), /Wait for Claude replies/u)

  changed([])
  assert.deepEqual(updates.at(-1).tasks, [])
  assert.notEqual(runner.idleTimer, null, 'the idle close starts once the last task ends')
  clearTimeout(runner.idleTimer)
  backend.runners.clear(); backend.dispose(); f.manager.dispose()
})

test('a hard-limit result retires its background work, switches accounts, and continues the same Claude chat', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), {
    accountSwitcherPath: '/fixture/cswap',
    claudeConfigDir: join(f.scratch, 'claude'),
  })
  backend.runAccountCommand = f.run
  backend.refreshClaudeSessionStates = async () => ({ uncertain: false, states: new Map() })
  const session = 'session-that-hit-the-limit'
  let closes = 0
  let releases = 0
  const runner = {
    sessionId: session,
    threadId: `claude-${session}`,
    cwd: '/work/project',
    settingsKey: 'claude-sonnet|low|/work/project',
    activeTurn: null,
    pushedCommands: new Map(),
    backgroundTasks: [{ id: 'watcher', type: 'local_bash', description: 'tail -F pipeline.log' }],
    idleTimer: null,
    interruptTimer: null,
    closed: false,
    totalUsage: {},
    contextWindow: 200000,
    query: { close: () => { closes += 1 } },
    input: { release: () => { releases += 1 } },
  }
  backend.runners.set(session, runner)
  await backend.accounts.snapshot()
  const resumed = new Promise((resolve) => {
    backend.startTurn = async (request, extra) => {
      resolve({ request, extra })
      return {}
    }
  })
  backend.beginTurn(runner, 'turn-at-limit', runner.cwd, null)
  backend.handleMessage(runner, {
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: ["You've hit your session limit · resets 9:20pm (Asia/Singapore)"],
  })
  const continuation = await resumed
  assert.equal(continuation.request.threadId, `claude-${session}`)
  assert.equal(continuation.request.input[0].text, SWITCH_CONTINUE_TEXT, 'the chat is told it continues on another account')
  assert.deepEqual(continuation.extra.limitRecoveryAccountNumbers, [1])
  assert.equal(runner.activeTurn, null)
  assert.equal(runner.closed, true)
  assert.deepEqual(runner.backgroundTasks, [])
  assert.equal(backend.runners.has(session), false)
  assert.equal(closes, 1)
  assert.equal(releases, 1)
  assert.deepEqual(f.calls.find((args) => args[0] === 'switch'), ['switch', '2', '--json'])
  backend.dispose(); f.manager.dispose()
})

test('a limit switch keeps busy Claude chats running, and a later limit is blamed on the account they are then on', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), {
    accountSwitcherPath: '/fixture/cswap',
    claudeConfigDir: join(f.scratch, 'claude'),
  })
  const closed = []
  const runnerFor = (session, extra) => ({
    sessionId: session, threadId: `claude-${session}`, cwd: '/work/project', accountNumber: 1,
    activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], idleTimer: null, closed: false,
    totalUsage: {}, contextWindow: 200000, input: { release: () => {} },
    query: { close: () => closed.push(session), interrupt: async () => {} },
    ...extra,
  })
  const withBackgroundTask = runnerFor('with-background-task', { backgroundTasks: [{ id: 'task-1', description: 'long build' }] })
  const idle = runnerFor('idle')
  backend.runners.set(withBackgroundTask.sessionId, withBackgroundTask)
  backend.runners.set(idle.sessionId, idle)
  backend.refreshClaudeSessionStates = async () => ({ uncertain: false, states: new Map() })

  await assert.rejects(backend.prepareAccountChange(), /Wait for Claude replies/u, 'ordinary switches still wait')
  await backend.prepareAccountChange({ keepBusy: true })
  assert.equal(backend.runners.has('with-background-task'), true, 'the background task keeps running')
  assert.equal(backend.runners.has('idle'), false, 'idle processes restart on the new login')
  assert.deepEqual(closed, ['idle'])

  backend.accountChanged()
  // The login then changes under the kept process, as a limit switch in another chat does.
  backend.runAccountCommand = f.run
  let clock = Date.now()
  backend.accounts.options.now = () => clock
  await backend.accounts.snapshot()
  assert.deepEqual(await backend.accounts.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 2 })
  backend.accounts.tick = async () => {}
  const blamed = []
  backend.accounts.recoverFromLimit = async (accountNumber) => {
    blamed.push(accountNumber)
    return { kind: 'blocked', reason: 'no-account' }
  }
  const later = runnerFor('still-running-later', { backgroundTasks: [{ id: 'task-2', description: 'long test run' }] })
  // Started just after a restart, before the accounts were first read.
  const unread = runnerFor('started-before-accounts-were-read', { accountNumber: null, backgroundTasks: [{ id: 'task-3', description: 'long deploy' }] })
  for (const runner of [later, unread]) backend.runners.set(runner.sessionId, runner)
  backend.failTurn(withBackgroundTask, backend.beginTurn(withBackgroundTask, 'turn-on-old-login', withBackgroundTask.cwd, null), "You've hit your session limit · resets 2:30am")
  backend.failTurn(unread, backend.beginTurn(unread, 'turn-on-unread-login', unread.cwd, null), "You've hit your session limit · resets 2:30am")
  assert.deepEqual(blamed, [1, 1], 'requests under way at the switch failed on the old login, not on the newly active account 2')
  // Half an hour on, the kept process has long been on the new login: its limit is account 2's.
  clock += 30 * 60_000
  backend.failTurn(later, backend.beginTurn(later, 'turn-on-new-login', later.cwd, null), "You've hit your session limit · resets 7:00am")
  assert.deepEqual(blamed, [1, 1, 2], 'the account the process started on is not the one it stopped on')
  await new Promise((resolve) => setTimeout(resolve, 50))
  backend.runners.clear(); backend.dispose(); f.manager.dispose()
  await backend.store.writeChain
})

test('a hard-limit exception from the Claude SDK uses the same continuation path', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), {
    accountSwitcherPath: '/fixture/cswap',
    claudeConfigDir: join(f.scratch, 'claude'),
  })
  const session = 'session-whose-sdk-threw-the-limit'
  const runner = {
    sessionId: session,
    threadId: `claude-${session}`,
    cwd: '/work/project',
    settingsKey: 'claude-sonnet|low|/work/project',
    activeTurn: null,
    pushedCommands: new Map(),
    backgroundTasks: [],
    idleTimer: null,
    interruptTimer: null,
    closed: false,
    totalUsage: {},
    contextWindow: 200000,
    query: {
      async *[Symbol.asyncIterator]() {
        throw new Error("Claude Code returned an error result: You've hit your session limit · resets 2:30am (Asia/Singapore)")
      },
      close: () => {},
    },
    input: { release: () => {} },
  }
  backend.runners.set(session, runner)
  backend.accounts.activeAccountNumber = () => 2
  backend.accounts.tick = async () => {}
  backend.accounts.recoverFromLimit = async () => ({ kind: 'ready', accountNumber: 3 })
  const resumed = new Promise((resolve) => {
    backend.startTurn = async (request) => {
      resolve(request)
      return {}
    }
  })
  backend.beginTurn(runner, 'turn-with-thrown-limit', runner.cwd, null)
  await backend.consumeRunner(runner)
  assert.match((await resumed).input[0].text, /Continue where you left off/u)
  assert.equal(runner.activeTurn, null)
  backend.dispose(); f.manager.dispose()
})

test('a chat the previous server was running can be continued at once, unlike one active elsewhere', async () => {
  const f = await fixture()
  const configDir = join(f.scratch, 'claude')
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), { accountSwitcherPath: '/fixture/cswap', claudeConfigDir: configDir })
  backend.runAccountCommand = f.run
  backend.readRuntime = async () => ({ connected: true, account: {}, models: [] })
  backend.refreshClaudeSessionStates = async () => ({ uncertain: false, states: new Map() })
  const cwd = '/work/project'
  const session = 'interrupted-by-restart'
  await backend.store.update(session, { cwd, model: 'claude-sonnet', effort: 'low', createdAtMs: 1 })
  const projectDir = join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/gu, '-'))
  await mkdir(projectDir, { recursive: true })
  await writeFile(join(projectDir, `${session}.jsonl`), '')
  backend.createRunner = async (threadId, sessionId, stored, runnerCwd, settingsKey) => {
    const runner = { sessionId, threadId, cwd: runnerCwd, settingsKey, query: {}, closed: false, totalUsage: {}, contextWindow: 200000, input: { push: () => true }, activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], idleTimer: null }
    backend.runners.set(sessionId, runner)
    return runner
  }
  const send = () => backend.rpc('turn/start', { threadId: `claude-${session}`, input: [{ type: 'text', text: 'continue' }] })
  await assert.rejects(send(), /active in another app/u, 'a chat written moments ago by an unknown process is refused')
  backend.adoptInterruptedSession(`claude-${session}`)
  await send()
  assert.equal(backend.runners.has(session), true)
  await backend.store.writeChain
  backend.runners.clear(); backend.dispose(); f.manager.dispose()
})

test('a refused send to a Claude session running in another app does not list it as a CodexUI chat', async () => {
  const f = await fixture()
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), { accountSwitcherPath: '/fixture/cswap', claudeConfigDir: join(f.scratch, 'claude') })
  backend.runAccountCommand = f.run
  backend.readRuntime = async () => ({ connected: true, account: {}, models: [] })
  const session = 'pipeline-job-in-terminal'
  // The constructor's real registry scan must not land after the fake busy state.
  await backend.claudeSessionScan
  backend.refreshClaudeSessionStates = async () => {
    backend.claudeSessionStates = new Map([[session, 'busy']])
    return { uncertain: false, states: backend.claudeSessionStates }
  }
  await assert.rejects(
    backend.rpc('turn/start', { threadId: `claude-${session}`, input: [{ type: 'text', text: 'continue' }] }),
    /active in another app/u,
  )
  assert.equal(await backend.store.get(session), undefined)
  assert.equal(await backend.isListedChat(`claude-${session}`), false, 'restart recovery skips it')
  await backend.store.update('codexui-chat', { cwd: '/w', createdAtMs: 1 })
  assert.equal(await backend.isListedChat('claude-codexui-chat'), true)
  await backend.store.update('codexui-chat', { archived: true })
  assert.equal(await backend.isListedChat('claude-codexui-chat'), false)
  await backend.store.writeChain
  backend.runners.clear(); backend.dispose(); f.manager.dispose()
})

async function limitContinuationFixture(session, registryStates) {
  const f = await fixture()
  const configDir = join(f.scratch, 'claude')
  const backend = new ClaudeBackend(join(f.scratch, 'threads.json'), { accountSwitcherPath: '/fixture/cswap', claudeConfigDir: configDir })
  backend.runAccountCommand = f.run
  backend.readRuntime = async () => ({ connected: true, account: {}, models: [] })
  await backend.claudeSessionScan
  const cwd = '/work/project'
  await backend.store.update(session, { cwd, model: 'claude-sonnet', effort: 'low', createdAtMs: 1 })
  const projectDir = join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/gu, '-'))
  await mkdir(projectDir, { recursive: true })
  await writeFile(join(projectDir, `${session}.jsonl`), '')
  let scans = 0
  backend.refreshClaudeSessionStates = async () => {
    const state = registryStates(scans++)
    backend.claudeSessionStates = new Map(state ? [[session, state]] : [])
    return { uncertain: false, states: backend.claudeSessionStates }
  }
  const sent = []
  backend.createRunner = async (threadId, sessionId, stored, runnerCwd, settingsKey) => {
    const runner = { sessionId, threadId, cwd: runnerCwd, settingsKey, query: { close: () => {} }, closed: false, totalUsage: {}, contextWindow: 200000, input: { push: (message) => { sent.push(message.message.content); return true }, release: () => {} }, activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], idleTimer: null }
    backend.runners.set(sessionId, runner)
    return runner
  }
  const limited = {
    sessionId: session, threadId: `claude-${session}`, cwd, settingsKey: `claude-sonnet|low|${cwd}`, accountNumber: 1,
    activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], idleTimer: null, interruptTimer: null, closed: false,
    totalUsage: {}, contextWindow: 200000, query: { close: () => {}, interrupt: async () => {} }, input: { release: () => {} },
  }
  backend.runners.set(session, limited)
  const notices = []
  backend.onNotification((notification) => {
    if (notification.method === 'thread/limitContinuation/updated') notices.push(notification.params)
  })
  const hitLimit = () => backend.failTurn(limited, backend.beginTurn(limited, 'turn-at-limit', cwd, null), "You've hit your session limit · resets 8:50pm (Asia/Singapore)")
  const done = async () => {
    for (const runner of backend.runners.values()) runner.closed = true
    backend.runners.clear(); backend.dispose(); f.manager.dispose()
    await backend.store.writeChain
  }
  return { backend, sent, notices, hitLimit, done, scans: () => scans, setRows: f.setRows, calls: f.calls }
}

const continuationText = (content) => (Array.isArray(content) ? content.map((block) => block.text).join('') : String(content))
const until = async (check, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('a limit continuation waits for the retired Claude process to exit instead of giving up', { timeout: 15_000 }, async () => {
  const session = 'slow-to-exit-after-limit'
  // The retired process is still registered as busy for its first scans, as it was in production.
  const f = await limitContinuationFixture(session, (scan) => (scan < 3 ? 'busy' : null))
  f.hitLimit()
  await until(() => f.sent.length > 0)
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  assert.equal(f.sent.length, 1, 'the continuation is sent exactly once')
  assert.match(continuationText(f.sent[0]), /Continue where you left off/u)
  assert.ok(f.scans() >= 3, 'the registry was polled until the old process was gone')
  assert.deepEqual(f.notices, [], 'no Continue button when automatic continuation worked')
  await f.done()
})

test('a limit continuation never joins a chat genuinely busy elsewhere and offers Continue instead', { timeout: 15_000 }, async () => {
  const session = 'busy-in-terminal-after-limit'
  const f = await limitContinuationFixture(session, () => 'busy')
  f.backend.limitContinuationWaitMs = 2_000
  f.hitLimit()
  await until(() => f.notices.length > 0)
  assert.deepEqual(f.sent, [], 'the active-elsewhere guard is never bypassed')
  assert.deepEqual(f.notices, [{ threadId: `claude-${session}`, needed: true }])
  assert.equal((await f.backend.rpc('thread/read', { threadId: `claude-${session}` })).thread.needsLimitContinuation, true)
  // The user presses Continue once the other app is done.
  f.backend.refreshClaudeSessionStates = async () => ({ uncertain: false, states: (f.backend.claudeSessionStates = new Map()) })
  f.backend.adoptInterruptedSession(`claude-${session}`)
  await f.backend.rpc('turn/start', { threadId: `claude-${session}`, input: [{ type: 'text', text: 'Continue where you left off.' }] })
  assert.deepEqual(f.notices.at(-1), { threadId: `claude-${session}`, needed: false })
  await f.done()
})

test('a limit continuation is dropped when the user resumes the chat during the wait', { timeout: 15_000 }, async () => {
  const session = 'resumed-by-user-after-limit'
  let userResumed = false
  const f = await limitContinuationFixture(session, (scan) => (scan < 2 ? 'busy' : null))
  const original = f.backend.refreshClaudeSessionStates
  f.backend.refreshClaudeSessionStates = async () => {
    const result = await original()
    if (!userResumed && result.states.size === 0) {
      userResumed = true
      // The user's own message started a new process before recovery sent its continuation.
      await f.backend.createRunner(`claude-${session}`, session, {}, '/work/project', 'user')
    }
    return result
  }
  f.hitLimit()
  await until(() => userResumed)
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  assert.deepEqual(f.sent, [], 'recovery does not send a second continue into the resumed chat')
  assert.deepEqual(f.notices, [])
  await f.done()
})

test('the account a chat stopped on has usage again only once a reading from after the stop, or a reset since, says so', async () => {
  const f = await fixture()
  const stoppedAt = f.now()
  const stops = [{ accountNumber: 1, sinceMs: stoppedAt }]
  const at = (ms) => new Date(ms).toISOString()
  const soon = at(stoppedAt + 60 * 60_000)
  // Every other account is used up for hours, so only account 1 coming back can end the wait.
  const others = (rows) => rows.map((row) => row.number === 1 ? row : { ...row, usage: { fiveHour: { pct: 100, resetsAt: at(stoppedAt + 5 * 60 * 60_000) }, sevenDay: { pct: 30 } } })
  const active = (fiveHour, extra = {}) => others(rows(1).map((row) => row.number === 1 ? { ...row, usage: { fiveHour, sevenDay: { pct: 30 } }, ...extra } : row))
  const check = async () => { f.advance(CLAUDE_CSWAP_CHECK_MS); return f.manager.accountForWaitingChats(stops) }

  f.setRows(active({ pct: 100, resetsAt: soon }, { usageFetchedAt: at(stoppedAt + 1000) }))
  assert.equal(await check(), null, 'still at the limit')
  f.setRows(active({ pct: 97, resetsAt: soon }, { usageFetchedAt: at(stoppedAt - 4 * 60_000) }))
  assert.equal(await check(), null, 'a reading from before the stop, 97% used, is no evidence that the limit is gone')
  f.setRows(active({ pct: 100, resetsAt: soon }, { usageStatus: 'unavailable', usage: null, lastGoodUsage: { fiveHour: { pct: 20 } } }))
  assert.equal(await check(), null, 'nor is an old reading cswap no longer trusts')
  f.setRows(active({ pct: 97, resetsAt: soon }, { usageFetchedAt: at(stoppedAt - 4 * 60_000) }))
  f.advance(2 * 60 * 60_000)
  assert.deepEqual(await check(), { accountNumber: 1, switched: false }, 'a window that reset since the stop is free even before cswap reads it again')
  f.setRows(active({ pct: 3 }, { usageFetchedAt: at(f.now()) }))
  assert.deepEqual(await check(), { accountNumber: 1, switched: false })
  assert.equal(f.calls.some((args) => args[0] === 'switch'), false)
  f.manager.dispose()
})

test('a window past its reset time is empty, whatever its last reading says', async () => {
  const at = (ms) => new Date(ms).toISOString()
  const f = await fixture()
  const spent = (number, resetsAt) => ({ ...rows(1)[number - 1], usage: { fiveHour: { pct: 100, resetsAt }, sevenDay: { pct: 30 } } })
  // cswap reads a used-up account again only a minute after its reset, so the reading lags it.
  f.setRows([spent(1, at(f.now() + 3 * 60 * 60_000)), spent(2, at(f.now() + 60 * 60_000)), spent(3, at(f.now() - 30_000))])
  assert.deepEqual(await f.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 3 }, 'account 3 reset 30 seconds ago')
  f.manager.dispose()

  const g = await fixture()
  g.setRows([spent(1, at(g.now() - 30_000)), rows()[1], rows()[2]])
  g.setBusy(true)
  await g.manager.tick()
  assert.equal(g.calls.some((args) => args[0] === 'switch'), false, 'an active account whose window just reset is not switched away from')
  g.manager.dispose()
})

test('a limit is blamed on the active account, except in the moments after a switch', async () => {
  const f = await fixture()
  await f.manager.snapshot()
  assert.equal(f.manager.limitedAccountNumber(1), 1)
  assert.equal(f.manager.limitedAccountNumber(3), 1, 'a process started on another account long ago stops on the login every reply shares')
  assert.deepEqual(await f.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 2 })
  assert.equal(f.manager.limitedAccountNumber(1), 1, 'a reply already under way failed on the account before the switch')
  assert.equal(f.manager.limitedAccountNumber(null), 1, 'as did one whose starting account was never read')
  assert.equal(f.manager.limitedAccountNumber(2), 2, 'a process started after the switch is on the new account')
  f.advance(CLAUDE_SWITCH_SETTLE_MS)
  assert.equal(f.manager.limitedAccountNumber(1), 2)
  assert.equal(f.manager.limitedAccountNumber(null), 2)
  f.manager.dispose()
})

test('another chat\'s switch does not count as recovery when it landed on a used-up account', async () => {
  const f = await fixture()
  // Account 2 is active and at its limit too; the chat that stopped on account 1 needs account 3.
  f.setRows(rows(1).map((row) => row.number === 3 ? row : { ...row, usage: { fiveHour: { pct: 100 }, sevenDay: { pct: 30 } } }))
  await f.run('', ['switch', '2'])
  assert.deepEqual(await f.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 3 })
  assert.deepEqual(f.calls.filter((args) => args[0] === 'switch').at(-1), ['switch', '3', '--json'])
  f.manager.dispose()
})

test('a stopped chat moves to an account past the switching threshold rather than wait beside it', async () => {
  const f = await fixture()
  const used = (number, fiveHour, sevenDay) => ({ ...rows(1)[number - 1], usage: { fiveHour: { pct: fiveHour }, sevenDay: { pct: sevenDay } } })
  // Account 2 was left at 96% by the switch at 90%; account 3 has a fresh 5-hour window and 92% of its week used.
  f.setRows([used(1, 100, 40), used(2, 96, 30), used(3, 0, 92)])
  assert.deepEqual(await f.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 3 }, 'the one with the most room')
  f.manager.dispose()

  const g = await fixture()
  g.setRows([used(1, 100, 40), used(2, 96, 30), used(3, 20, 50)])
  assert.deepEqual(await g.manager.recoverFromLimit(1, [1]), { kind: 'ready', accountNumber: 3 }, 'an account under the threshold still comes first')
  g.manager.dispose()

  const h = await fixture()
  h.setRows([used(1, 100, 40), used(2, 100, 30), used(3, 0, 100)])
  assert.equal((await h.manager.recoverFromLimit(1, [1])).reason, 'no-account', 'a used-up account is never a target')
  h.manager.dispose()
})

test('recovery says why no account could take over, without naming an email', async () => {
  const f = await fixture()
  const resetsAt = new Date(f.now() + 60 * 60_000).toISOString()
  f.setRows([
    { ...rows(1, 100)[0] },
    { ...rows()[1], usage: { fiveHour: { pct: 100, resetsAt }, sevenDay: { pct: 30 } } },
    { ...rows()[2], usageStatus: 'relogin_required', usage: null },
    { ...rows()[2], number: 4, email: 'account4@example.test', disabled: true },
    { ...rows()[2], number: 5, email: 'account5@example.test', usageStatus: 'unavailable', usage: null, usageError: 'http-429' },
  ])
  const recovery = await f.manager.recoverFromLimit(1, [1])
  assert.equal(recovery.kind, 'blocked')
  assert.equal(recovery.reason, 'no-account')
  assert.equal(recovery.detail, `no other account has room: account 2 100% used, resets ${resetsAt}; account 3 needs sign-in; account 4 switched off; account 5 no usable reading (unavailable, http-429)`)
  assert.doesNotMatch(recovery.detail, /@/u)
  f.manager.dispose()
})

test('a chat stopped with every account at its limit continues by itself once usage is back', { timeout: 15_000 }, async () => {
  const session = 'every-account-used-up'
  const f = await limitContinuationFixture(session, () => null)
  f.backend.accounts.recoverFromLimit = async () => ({ kind: 'blocked', reason: 'no-account' })
  let ready = null
  const asked = []
  f.backend.accounts.accountForWaitingChats = async (stops) => { asked.push(stops); return ready }
  const before = Date.now()
  f.hitLimit()
  await until(() => f.notices.length > 0)
  assert.deepEqual(f.notices, [{ threadId: `claude-${session}`, needed: true }], 'the chat shows Continue while it waits')
  await until(() => Boolean(f.backend.store.cache.threads[session].limitWait))

  await f.backend.continueChatsWaitingForUsage()
  assert.deepEqual(f.sent, [], 'nothing is sent while every account is still at its limit')
  assert.equal(asked.length, 1, 'the first check asks at once, not ten minutes later')
  assert.equal(asked[0][0].accountNumber, 1, 'the account the chat stopped on')
  assert.ok(asked[0][0].sinceMs >= before && asked[0][0].sinceMs <= Date.now(), 'and when')

  ready = { accountNumber: 1, switched: false }
  await f.backend.continueChatsWaitingForUsage()
  assert.equal(f.sent.length, 1)
  assert.equal(continuationText(f.sent[0]), LIMIT_CONTINUE_TEXT, 'its own account is back, so it did wait for the reset')
  assert.deepEqual(f.notices.at(-1), { threadId: `claude-${session}`, needed: false })
  assert.equal((await f.backend.store.get(session)).limitWait, null)
  await f.backend.continueChatsWaitingForUsage()
  assert.equal(f.sent.length, 1, 'continued exactly once')
  await f.done()
})

test('a waiting chat moves to another account as soon as one has room, even while other replies run', { timeout: 15_000 }, async () => {
  const session = 'waiting-while-another-account-frees-up'
  const f = await limitContinuationFixture(session, () => null)
  const at = (ms) => new Date(ms).toISOString()
  const spent = (number, resetsAt) => ({ ...rows(1)[number - 1], usage: { fiveHour: { pct: 100, resetsAt }, sevenDay: { pct: 30 } } })
  const hour = 60 * 60_000
  f.setRows([spent(1, at(Date.now() + 4 * hour)), spent(2, at(Date.now() + 2 * hour)), spent(3, at(Date.now() + 3 * hour))])
  let clock = Date.now()
  f.backend.accounts.options.now = () => clock
  // A terminal session keeps Claude busy, which holds back the ordinary switch at 90%.
  f.backend.isClaudeBusy = async () => true
  f.hitLimit()
  await until(() => Boolean(f.backend.store.cache.threads[session]?.limitWait))
  assert.equal(f.calls.some((args) => args[0] === 'switch'), false, 'every account is used up')

  clock += CLAUDE_CSWAP_CHECK_MS
  await f.backend.continueChatsWaitingForUsage()
  assert.deepEqual(f.sent, [], 'still nothing to continue on')

  // Account 2's window resets two hours before account 1's. cswap has not read it again yet.
  clock += 2 * hour + 1000
  await f.backend.continueChatsWaitingForUsage()
  assert.deepEqual(f.calls.filter((args) => args[0] === 'switch'), [['switch', '2', '--json']], 'the chat does not sit out its own account\'s reset')
  assert.equal(f.sent.length, 1)
  assert.equal(continuationText(f.sent[0]), SWITCH_CONTINUE_TEXT, 'and reads that it moved, not that the limit reset')
  await f.done()
})

test('a waiting chat continues at once when something else switched to an account with room', { timeout: 15_000 }, async () => {
  const session = 'waiting-when-the-account-changes'
  const f = await limitContinuationFixture(session, () => null)
  f.setRows(rows(1).map((row) => ({ ...row, usage: { fiveHour: { pct: 100, resetsAt: new Date(Date.now() + 60 * 60_000).toISOString() }, sevenDay: { pct: 30 } } })))
  let clock = Date.now()
  f.backend.accounts.options.now = () => clock
  f.hitLimit()
  await until(() => Boolean(f.backend.store.cache.threads[session]?.limitWait))
  // Three minutes on, account 3 is active and has room: the account check or Jo switched to it.
  f.setRows(rows(1).map((row) => row.number === 3 ? row : { ...row, usage: { fiveHour: { pct: 100, resetsAt: new Date(Date.now() + 60 * 60_000).toISOString() }, sevenDay: { pct: 30 } } }))
  await f.backend.runAccountCommand('', ['switch', '3'])
  clock += 3 * 60_000
  await f.backend.continueChatsWaitingForUsage()
  assert.equal(f.sent.length, 1, 'it does not wait out ten minutes first')
  assert.equal(continuationText(f.sent[0]), SWITCH_CONTINUE_TEXT)
  await f.done()
})

test('the log says why a chat waits at a usage limit, and when', { timeout: 15_000 }, async (t) => {
  const session = 'waiting-with-a-reason'
  const f = await limitContinuationFixture(session, () => null)
  f.setRows(rows(1, 100).map((row) => row.number === 1 ? row : { ...row, disabled: true }))
  const logged = []
  t.mock.method(console, 'info', (line) => { logged.push(String(line)) })
  const before = Date.now()
  f.hitLimit()
  await until(() => logged.length > 0)
  const line = logged[0]
  assert.match(line, new RegExp(`^\\[claude-backend\\] Claude session ${session} stopped at a usage limit on account 1 at `, 'u'))
  assert.match(line, /and waits: no other account has room: account 2 switched off; account 3 switched off\. CodexUI continues it once an account has usage\.$/u)
  const stoppedAt = Date.parse(/ at (\S+) and waits/u.exec(line)[1])
  assert.ok(stoppedAt >= before && stoppedAt <= Date.now(), 'the service log has no times of its own')
  await f.done()
})

test('a chat waiting for usage still continues after a restart, but not after another app continued it', { timeout: 15_000 }, async () => {
  const f = await fixture()
  const configDir = join(f.scratch, 'claude')
  const storePath = join(f.scratch, 'threads.json')
  const cwd = '/work/project'
  const projectDir = join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/gu, '-'))
  await mkdir(projectDir, { recursive: true })
  const hourAgo = Date.now() - 60 * 60_000
  const waits = {}
  for (const session of ['waiting-across-restart', 'continued-in-terminal']) {
    const transcript = join(projectDir, `${session}.jsonl`)
    await writeFile(transcript, '')
    await utimes(transcript, hourAgo / 1000, hourAgo / 1000)
    waits[session] = { sinceMs: hourAgo, transcriptMtimeMs: (await stat(transcript)).mtimeMs }
  }
  // The terminal session wrote to its transcript after CodexUI parked it.
  const later = (hourAgo + 30 * 60_000) / 1000
  await utimes(join(projectDir, 'continued-in-terminal.jsonl'), later, later)
  await writeFile(storePath, JSON.stringify({ threads: Object.fromEntries(Object.entries(waits).map(([session, limitWait]) => [
    session, { cwd, model: 'claude-sonnet', effort: 'low', createdAtMs: 1, limitWait },
  ])) }))

  const backend = new ClaudeBackend(storePath, { accountSwitcherPath: '/fixture/cswap', claudeConfigDir: configDir })
  backend.runAccountCommand = f.run
  backend.readRuntime = async () => ({ connected: true, account: {}, models: [] })
  await backend.claudeSessionScan
  backend.refreshClaudeSessionStates = async () => ({ uncertain: false, states: (backend.claudeSessionStates = new Map()) })
  backend.accounts.accountForWaitingChats = async () => ({ accountNumber: 1, switched: false })
  const sent = []
  backend.createRunner = async (threadId, sessionId, stored, runnerCwd, settingsKey) => {
    const runner = { sessionId, threadId, cwd: runnerCwd, settingsKey, query: { close: () => {} }, closed: false, totalUsage: {}, contextWindow: 200000, input: { push: () => { sent.push(sessionId); return true }, release: () => {} }, activeTurn: null, pushedCommands: new Map(), backgroundTasks: [], idleTimer: null }
    backend.runners.set(sessionId, runner)
    return runner
  }
  await backend.continueChatsWaitingForUsage()
  assert.deepEqual(sent, ['waiting-across-restart'])
  assert.equal((await backend.store.get('continued-in-terminal')).limitWait, null, 'the wait ends without interrupting the other app')
  for (const runner of backend.runners.values()) runner.closed = true
  backend.runners.clear(); backend.dispose(); f.manager.dispose()
  await backend.store.writeChain
})

test('with nobody logged in to the desktop, Claude status and accounts say so instead of "signed out"', async () => {
  const scratch = await mkdtemp(join(directory, 'host-down-'))
  // Linux limits socket paths to 108 bytes, which a repo-relative path can exceed.
  const socketDirectory = await mkdtemp('/tmp/codexui-host-down-')
  const socketPath = join(socketDirectory, 'host.sock')
  const backend = new ClaudeBackend(join(scratch, 'threads.json'), { accountSwitcherPath: '/fixture/cswap', claudeConfigDir: join(scratch, 'claude'), hostSocketPath: socketPath })
  backend.readRuntime = async () => ({ connected: true, account: { email: 'me@example.test', apiProvider: 'firstParty' }, models: [] })
  try {
    await assert.rejects(backend.readProviderStatus(true), /nobody is logged in to this Mac's desktop/u)
    assert.match((await backend.accounts.snapshot(true)).notice, /nobody is logged in to this Mac's desktop/u)
    const server = await startClaudeProcessHost(socketPath)
    try {
      assert.equal((await backend.readProviderStatus(true)).connected, true)
    } finally { await new Promise((resolve) => server.close(resolve)) }
  } finally { backend.dispose(); await rm(socketDirectory, { recursive: true, force: true }) }
})

test('an expired saved sign-in is flagged, refused as a switch target, and alerts once across restarts', async () => {
  const alerts = []
  const expire = (dead) => rows().map((row) => dead.includes(row.number) ? { ...row, usageStatus: 'relogin_required', usage: null, lastGoodUsage: row.usage } : row)
  const scratch = await mkdtemp(join(directory, 'sign-in-alerts-'))
  const signInExpiry = { filePath: join(scratch, 'alerts.json'), notify: (accounts) => alerts.push(accounts.map((account) => account.email)) }
  const first = await fixture({ signInExpiry })
  first.setRows(expire([2]))
  const pool = await first.manager.snapshot()
  assert.deepEqual(pool.accounts.map((account) => account.needsSignIn), [false, true, false])
  await assert.rejects(first.manager.requestSwitch(2), /account2@example\.test has expired/u)
  assert.equal(first.calls.some((args) => args[0] === 'switch'), false)
  first.advance(CLAUDE_CSWAP_CHECK_MS)
  await first.manager.snapshot()
  assert.deepEqual(alerts, [['account2@example.test']])
  first.manager.dispose()

  // A restarted server remembers the alert; an account signed in again alerts when it next expires.
  const restarted = await fixture({ signInExpiry })
  restarted.setRows(expire([2, 3]))
  await restarted.manager.snapshot()
  assert.deepEqual(alerts, [['account2@example.test'], ['account3@example.test']])
  restarted.setRows(expire([3]))
  restarted.advance(CLAUDE_CSWAP_CHECK_MS)
  await restarted.manager.snapshot()
  restarted.setRows(expire([2, 3]))
  restarted.advance(CLAUDE_CSWAP_CHECK_MS)
  await restarted.manager.snapshot()
  assert.deepEqual(alerts, [['account2@example.test'], ['account3@example.test'], ['account2@example.test']])
  restarted.manager.dispose()
})
