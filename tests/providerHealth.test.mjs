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

const { firstSentence, providerHealthProblems } = await loadModule('../src/utils/providerHealth.ts')

const HOST_DOWN = "Claude can't run because nobody is logged in to this Mac's desktop. Log in to the Mac, in person or with Screen Sharing, and Claude comes back within a minute. Your Claude accounts are still signed in."

function status(id, overrides = {}) {
  return { id, label: id === 'claude' ? 'Claude' : 'Codex', connected: true, email: 'jo@example.com', organization: null, plan: null, authMethod: null, apiProvider: null, ...overrides }
}

function statuses(claude = {}, codex = {}) {
  return { claude: status('claude', claude), codex: status('codex', codex) }
}

function account(number, overrides = {}) {
  return { number, email: `account${number.toString()}@example.com`, alias: null, organization: null, active: false, disabled: false, usageStatus: 'ok', needsSignIn: false, usageIsStale: false, usageRateLimited: false, usageError: null, usageRetryAt: null, usageFetchedAt: null, limits: [], ...overrides }
}

function pool(accounts, overrides = {}) {
  return { installed: true, enabled: true, threshold: 90, activeAccountNumber: 2, pendingAccountNumber: null, switching: false, accounts, notice: null, checkedAt: null, nextCheckAt: null, ...overrides }
}

const BOTH = { claude: true, codex: true }
const problems = (input) => providerHealthProblems({ accounts: pool([account(1), account(2, { active: true })]), inUse: BOTH, ...input })
const titles = (input) => problems(input).map((problem) => problem.title)

test('all is well says nothing, and nothing is known until the server answers', () => {
  assert.deepEqual(problems({ statuses: statuses() }), [])
  assert.deepEqual(problems({ statuses: null }), [])
})

test('Claude: a dead saved sign-in comes first, then an unreachable host, then no account', () => {
  const expired = pool([account(1, { needsSignIn: true }), account(2, { active: true, needsSignIn: true })])
  assert.deepEqual(problems({ statuses: statuses({ connected: false, notice: HOST_DOWN }), accounts: expired }), [
    { provider: 'claude', title: 'Claude needs you to sign in again', detail: 'Its saved sign-in has expired' },
  ], 'only Jo can renew the sign-in, so it leads')
  assert.deepEqual(problems({ statuses: statuses({ connected: false, notice: HOST_DOWN }) }), [
    { provider: 'claude', title: 'Claude is unreachable', detail: "Claude can't run because nobody is logged in to this Mac's desktop" },
  ], 'the server’s reason, without its advice')
  assert.deepEqual(titles({ statuses: statuses({ connected: false }) }), ["Claude isn't signed in"])
})

test('a saved account other than the active one needing a sign-in is no problem for chats', () => {
  assert.deepEqual(problems({ statuses: statuses(), accounts: pool([account(1, { needsSignIn: true }), account(2, { active: true })]) }), [])
})

test('while Claude signs in or switches accounts, its refused status read is not an outage', () => {
  const switching = pool([account(2, { active: true })], { switching: true })
  assert.deepEqual(problems({ statuses: statuses({ connected: false, notice: 'Claude account sign-in or switching is in progress.' }), accounts: switching }), [])
})

test('without the account list, the status alone still tells', () => {
  assert.deepEqual(titles({ statuses: statuses({ connected: false, notice: 'Claude Code did not respond.' }), accounts: null }), ['Claude is unreachable'])
})

test('Codex: unreachable with the reason, or not signed in; next to a Claude problem', () => {
  assert.deepEqual(problems({ statuses: statuses({}, { connected: false, notice: 'Codex account status is unavailable.' }) }), [
    { provider: 'codex', title: 'Codex is unreachable', detail: 'Codex account status is unavailable' },
  ])
  assert.deepEqual(titles({ statuses: statuses({ connected: false, notice: HOST_DOWN }, { connected: false }) }), ['Claude is unreachable', "Codex isn't signed in"])
})

test('a provider Jo has no chats with is never a problem', () => {
  const down = statuses({ connected: false, notice: HOST_DOWN }, { connected: false })
  assert.deepEqual(titles({ statuses: down, inUse: { claude: false, codex: true } }), ["Codex isn't signed in"])
  assert.deepEqual(titles({ statuses: down, inUse: { claude: true, codex: false } }), ['Claude is unreachable'])
  assert.deepEqual(titles({ statuses: down, inUse: { claude: false, codex: false } }), [])
})

test('a reason is one sentence, cut short when it runs long', () => {
  assert.equal(firstSentence('  Claude Code did\nnot respond.  Try again later. '), 'Claude Code did not respond')
  assert.equal(firstSentence('connect ECONNREFUSED 127.0.0.1:9999'), 'connect ECONNREFUSED 127.0.0.1:9999')
  const long = firstSentence(`${'word '.repeat(60)}end.`)
  assert.equal(long.length, 160)
  assert.ok(long.endsWith('…'))
})
