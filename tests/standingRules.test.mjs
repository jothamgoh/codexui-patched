import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Inside the checkout, so the Claude SDK the channel service's imports name resolves from its node_modules.
const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-standing-rules-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'standing-rules.mjs')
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

const {
  StandingRulesStore, createStandingRulesRoutes, MAX_STANDING_RULES, MAX_STANDING_RULE_LENGTH, STANDING_RULES_PATH,
  ChannelStore, ChannelService, channelInstructions, STANDING_RULES_INTRO,
} = await loadModules(
  '../src/server/standingRulesStore.ts',
  '../src/server/standingRulesRoutes.ts',
  '../src/types/standingRules.ts',
  '../src/server/channelStore.ts',
  '../src/server/channelService.ts',
)

const NOW = '2026-12-14T09:00:00.000Z'

/** A scratch CODEX_HOME with the store, served by its routes as the bridge serves them. */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-standing-rules-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'codexui-standing-rules.json')
  const store = new StandingRulesStore({ stateFilePath: file, now: () => new Date(NOW) })
  const routes = createStandingRulesRoutes(store)
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    void routes(req, res, url).then((handled) => {
      if (handled) return
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not ours' }))
    }).catch((error) => {
      res.statusCode = 500
      res.end(JSON.stringify({ error: error.message }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address()
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
  return { directory, file, store, call }
}

test('standing rules start empty, save tidied in the order given, and live in CODEX_HOME, readable only by the user', async (t) => {
  const { file, call } = await setUp(t)
  assert.equal(STANDING_RULES_PATH, '/codex-api/standing-rules')
  assert.deepEqual(await call('GET', STANDING_RULES_PATH), { status: 200, body: { data: { rules: [], updatedAtIso: null } } })

  const saved = await call('PUT', STANDING_RULES_PATH, {
    rules: ['  Add bills as to-dos\n without asking ', '', 'Never touch my personal Gmail', '   ', 'never touch my PERSONAL gmail', 'Draft replies to customers'],
  })
  assert.deepEqual(saved, {
    status: 200,
    body: { data: { rules: ['Add bills as to-dos without asking', 'Never touch my personal Gmail', 'Draft replies to customers'], updatedAtIso: NOW } },
  }, 'one line each, empty ones and repeats in any case left out, in the order given')
  assert.deepEqual((await call('GET', STANDING_RULES_PATH)).body, saved.body)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, rules: saved.body.data.rules, updatedAtIso: NOW })

  assert.deepEqual((await call('PUT', STANDING_RULES_PATH, { rules: [] })).body, { data: { rules: [], updatedAtIso: NOW } }, 'all of them can go')
})

test('a save that sets the rules already there changes nothing', async (t) => {
  const { file, store } = await setUp(t)
  assert.equal((await store.save({ rules: ['Add bills as to-dos without asking'] })).changed, true)
  const before = await readFile(file, 'utf8')
  const again = await store.save({ rules: [' Add bills as to-dos without asking ', ''] })
  assert.deepEqual([again.changed, again.standingRules.rules], [false, ['Add bills as to-dos without asking']])
  assert.equal(await readFile(file, 'utf8'), before, 'not written again')
})

test('a save the page can fix is refused with words it shows as they are, and nothing is saved', async (t) => {
  const { call } = await setUp(t)
  await call('PUT', STANDING_RULES_PATH, { rules: ['Keep me'] })
  const refused = async (body, error) => assert.deepEqual(await call('PUT', STANDING_RULES_PATH, body), { status: 400, body: { error } })
  await refused({ rules: 'Add bills as to-dos' }, 'Send the rules as { rules: [...] }, each a sentence.')
  await refused('not json', 'Send the rules as { rules: [...] }, each a sentence.')
  await refused({ rules: ['Fine', 7] }, 'Write each rule as text.')
  await refused({ rules: ['x'.repeat(MAX_STANDING_RULE_LENGTH + 1)] }, 'Keep each rule to 300 characters.')
  await refused({ rules: Array.from({ length: MAX_STANDING_RULES + 1 }, (_, index) => `Rule ${String(index)}`) }, 'Keep it to 20 rules.')
  assert.deepEqual((await call('GET', STANDING_RULES_PATH)).body.data.rules, ['Keep me'])
  assert.equal((await call('PUT', STANDING_RULES_PATH, { rules: ['x'.repeat(MAX_STANDING_RULE_LENGTH)] })).status, 200, 'up to the limit is fine')
  assert.equal((await call('POST', STANDING_RULES_PATH, { rules: [] })).status, 404, 'only GET and PUT')
})

test('a damaged rules file is reported and never overwritten', async (t) => {
  const { file, call } = await setUp(t)
  await writeFile(file, '{ "rules": "nope" }')
  assert.deepEqual(await call('GET', STANDING_RULES_PATH), { status: 500, body: { error: 'codexui-standing-rules.json is not valid standing rules; fix it or move it aside.' } })
  assert.equal((await call('PUT', STANDING_RULES_PATH, { rules: ['New'] })).status, 500)
  assert.equal(await readFile(file, 'utf8'), '{ "rules": "nope" }')
})

test("every channel's instructions end with the user's standing rules in their words, which never loosen the rule on spending, sending or deleting", () => {
  const rules = ['Add bills as to-dos without asking', 'Never touch my personal Gmail']
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: 'Plan the ski week.' }]) {
    const text = channelInstructions(channel, 'Everything', rules)
    assert.ok(text.endsWith(`\n- ${STANDING_RULES_INTRO}\n  - Add bills as to-dos without asking\n  - Never touch my personal Gmail`), channel.name)
    assert.equal(channelInstructions(channel, 'Everything', []), channelInstructions(channel), `${channel.name}: no rules, no section`)
    assert.doesNotMatch(channelInstructions(channel), /standing rules/u)
  }
  assert.equal(STANDING_RULES_INTRO, "The user's standing rules, in their own words: what you may do without asking, and what to leave alone. Follow them over the lines above where the two differ, but no rule lets you spend, send or delete anything for the user without their explicit OK. Pass on the ones that apply to a task you start, in its instructions.")
})

test("a channel's chat follows the rules as they are at each reply: a save reaches its next one, and rules that can't be read leave it the rest", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-standing-rules-channels-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rulesStore = new StandingRulesStore({ stateFilePath: join(directory, 'codexui-standing-rules.json') })
  const reading = { fail: false }
  const service = new ChannelService({
    store: new ChannelStore({ stateFilePath: join(directory, 'codexui-channels.json'), defaultCwd: async () => directory, checkFolder: async (path) => path }),
    todos: { clearChannel: async () => null },
    chats: { start: async ({ name }) => ({ threadId: `claude-${name.toLowerCase()}`, turnId: '' }), rename: async () => {}, exists: async () => true },
    checkFolder: async (path) => path,
    publish: () => {},
    standingRules: async () => {
      if (reading.fail) throw new Error('disk on fire')
      return (await rulesStore.read()).rules
    },
  })
  const { threadId } = await service.ensureChat('everything')
  const plain = await service.instructionsFor(threadId)
  assert.doesNotMatch(plain, /standing rules/u)

  await rulesStore.save({ rules: ['Draft replies to customers'] })
  assert.equal(await service.instructionsFor(threadId), `${plain}\n- ${STANDING_RULES_INTRO}\n  - Draft replies to customers`)
  assert.equal(await service.instructionsFor('claude-ordinary'), null, 'an ordinary chat gets none')

  reading.fail = true
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    assert.equal(await service.instructionsFor(threadId), plain)
  } finally {
    console.warn = warn
  }
  assert.deepEqual(warnings, ['[channels] disk on fire'])
})

test("the bridge keeps the rules in CODEX_HOME, serves them, and gives them to every channel's chat", async () => {
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  assert.match(source, /const standingRulesStore = new StandingRulesStore\(\{ stateFilePath: join\(getCodexHomeDir\(\), STANDING_RULES_STATE_FILENAME\) \}\)/u)
  assert.match(source, /const STANDING_RULES_STATE_FILENAME = 'codexui-standing-rules\.json'/u)
  const channels = source.slice(source.indexOf('new ChannelService({'), source.indexOf('\n  })', source.indexOf('new ChannelService({')))
  assert.ok(channels.includes('standingRules: async () => (await standingRulesStore.read()).rules,'))
  assert.match(source, /const handleStandingRulesRoute = createStandingRulesRoutes\(standingRulesStore\)/u)
  assert.match(source, /if \(await handleStandingRulesRoute\(req, res, url\)\) return/u)
})
