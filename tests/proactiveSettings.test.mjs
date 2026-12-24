import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-proactive-settings-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'proactive-settings.mjs')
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
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

const {
  ProactiveSettingsStore, createProactiveSettingsRoutes, parseProactiveSettingsPatch, condenseSetPoint,
  DEFAULT_PROACTIVE_SETTINGS, PROACTIVE_SETTINGS_PATH,
} = await loadModules('../src/server/proactiveSettingsStore.ts', '../src/server/proactiveSettingsRoutes.ts', '../src/types/proactive.ts')

const NOW = '2026-12-20T09:00:00.000Z'

/** A scratch CODEX_HOME with the store, served by its routes as the bridge serves them. */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-proactive-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'codexui-proactive.json')
  const store = new ProactiveSettingsStore({ stateFilePath: file, now: () => new Date(NOW) })
  const routes = createProactiveSettingsRoutes(store)
  const server = createServer((req, res) => {
    void routes(req, res, new URL(req.url ?? '/', 'http://localhost')).then((handled) => {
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
  const call = async (method, body) => {
    const response = await fetch(`http://127.0.0.1:${String(port)}${PROACTIVE_SETTINGS_PATH}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
  return { file, store, call }
}

test('a chat condenses at the set point, 200K by default, but never past 60% of its model\'s window', () => {
  assert.equal(DEFAULT_PROACTIVE_SETTINGS.condenseAtTokens, 200_000)
  assert.equal(condenseSetPoint(200_000, 1_000_000), 200_000, 'a 1M window leaves the set point as it is')
  assert.equal(condenseSetPoint(200_000, 200_000), 120_000, 'a 200K window condenses at 120K')
  assert.equal(condenseSetPoint(200_000, 128_000), 76_800, 'a 128K window condenses at about 77K')
  assert.equal(condenseSetPoint(100_000, 1_000_000), 100_000)
  assert.equal(condenseSetPoint(500_000, 1_000_000), 500_000)
  assert.equal(condenseSetPoint(200_000, null), 200_000, 'an unknown window leaves the set point')
  assert.equal(condenseSetPoint(200_000, 0), 200_000)
})

test('settings start at their defaults, and a save changes only the fields it sends, in CODEX_HOME, readable only by the user', async (t) => {
  const { file, call } = await setUp(t)
  assert.deepEqual(await call('GET'), { status: 200, body: { data: DEFAULT_PROACTIVE_SETTINGS } })

  const saved = await call('PUT', { condenseAtTokens: 150_000 })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body.data, { ...DEFAULT_PROACTIVE_SETTINGS, condenseAtTokens: 150_000, updatedAtIso: NOW })

  const models = await call('PUT', { mainModel: ' opencode:deepseek/deepseek-flash ', backupModels: ['claude-sonnet', ' ', 'claude-sonnet', 'gpt-6.1-sol'], coverPausedChannels: true })
  assert.deepEqual(models.body.data, {
    condenseAtTokens: 150_000,
    mainModel: 'opencode:deepseek/deepseek-flash',
    taskModel: '',
    mainEffort: '',
    taskEffort: '',
    backupModels: ['claude-sonnet', 'gpt-6.1-sol'],
    coverPausedChannels: true,
    coverDailyCapUsd: 2,
    updatedAtIso: NOW,
  }, 'the set point stays; model names are trimmed, without empties or repeats')
  assert.deepEqual((await call('GET')).body.data, models.body.data)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).condenseAtTokens, 150_000)

  const sentBack = await call('PUT', { ...models.body.data })
  assert.equal(sentBack.status, 200, 'a page may send the whole copy back, updatedAtIso included')

  const capped = await call('PUT', { coverDailyCapUsd: 5 })
  assert.deepEqual(capped.body.data, { ...models.body.data, coverDailyCapUsd: 5 }, 'the daily cap for backups that charge per use, $2 until changed')
  assert.equal((await call('PUT', { coverDailyCapUsd: 0.5 })).body.data.coverDailyCapUsd, 0.5, 'any amount in range, to the cent')
})

test('tasks start on the main model until a model is picked for them, and "" goes back to it', async (t) => {
  const { call } = await setUp(t)
  assert.equal(DEFAULT_PROACTIVE_SETTINGS.taskModel, '', 'the main model, so nothing changes until Jo picks one')
  const picked = await call('PUT', { taskModel: ' opencode:deepseek/deepseek-flash ' })
  assert.equal(picked.status, 200)
  assert.equal(picked.body.data.taskModel, 'opencode:deepseek/deepseek-flash', 'trimmed')
  assert.equal(picked.body.data.mainModel, '', 'the main model stays as it was')
  assert.equal((await call('GET')).body.data.taskModel, 'opencode:deepseek/deepseek-flash')
  assert.equal((await call('PUT', { taskModel: '' })).body.data.taskModel, '', '"" is the main model again')
  const refused = await call('PUT', { taskModel: ['claude-sonnet'] })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.error, 'Set taskModel to a model name, or "" for the main model.')
})

test('the main model and tasks each keep an effort, and "" goes back to the default', async (t) => {
  const { call } = await setUp(t)
  const picked = await call('PUT', { mainEffort: 'xhigh', taskEffort: 'low' })
  assert.deepEqual([picked.body.data.mainEffort, picked.body.data.taskEffort], ['xhigh', 'low'])
  const cleared = await call('PUT', { taskEffort: '' })
  assert.deepEqual([cleared.body.data.mainEffort, cleared.body.data.taskEffort], ['xhigh', ''], 'the other one stays')
  const refused = await call('PUT', { mainEffort: 'enormous' })
  assert.deepEqual([refused.status, refused.body.error], [400, 'Set mainEffort to an effort such as "high", or "" for the default.'])
  assert.equal((await call('PUT', { taskEffort: null })).status, 400)
  assert.equal((await call('GET')).body.data.mainEffort, 'xhigh')
})

test('a save the user can fix answers 400 with a plain sentence, and changes nothing', async (t) => {
  const { call } = await setUp(t)
  const refused = async (body) => {
    const answer = await call('PUT', body)
    assert.equal(answer.status, 400, JSON.stringify(body))
    assert.match(answer.body.error, /^[A-Z].*\.$/u, 'one sentence the page shows as is')
    return answer.body.error
  }
  assert.match(await refused({ condenseAtTokens: 999 }), /from 1,000 to 2,000,000/u)
  assert.match(await refused({ condenseAtTokens: 150_000.5 }), /whole number/u)
  assert.match(await refused({ condenseAtTokens: '200000' }), /whole number/u)
  assert.match(await refused({ mainModel: 5 }), /model name/u)
  assert.match(await refused({ backupModels: 'claude-sonnet' }), /list of model names/u)
  assert.match(await refused({ backupModels: ['a', 'b', 'c', 'd', 'e', 'f'] }), /5 backup models/u)
  assert.match(await refused({ coverPausedChannels: 'yes' }), /true or false/u)
  assert.match(await refused({ coverDailyCapUsd: 0.25 }), /from \$0\.50 to \$100, to the cent/u)
  assert.match(await refused({ coverDailyCapUsd: 2.005 }), /to the cent/u)
  assert.match(await refused({ coverDailyCapUsd: '2' }), /US dollars/u)
  assert.match(await refused({ condenseAt: 100_000 }), /no "condenseAt"/u)
  await refused('not json')
  assert.deepEqual((await call('GET')).body.data, DEFAULT_PROACTIVE_SETTINGS)
})

test('the parser keeps 1,000 tokens as the lowest set point, for a test that wants a chat condensed at once', () => {
  assert.deepEqual(parseProactiveSettingsPatch({ condenseAtTokens: 1_000 }), { condenseAtTokens: 1_000 })
  assert.deepEqual(parseProactiveSettingsPatch({}), {})
})

test('a damaged settings file is reported and never overwritten', async (t) => {
  const { file, store } = await setUp(t)
  await writeFile(file, '{ not json')
  await assert.rejects(store.read(), /codexui-proactive\.json is not valid proactive settings/u)
  await assert.rejects(store.save({ condenseAtTokens: 100_000 }), /not valid proactive settings/u)
  assert.equal(await readFile(file, 'utf8'), '{ not json')
})

test('a stored field it cannot use takes its default, and the others stay', async (t) => {
  const { file, store } = await setUp(t)
  await writeFile(file, JSON.stringify({ version: 3, condenseAtTokens: -5, mainModel: 'claude-sonnet', backupModels: ['a', 7, 'a'], coverPausedChannels: 'no', coverDailyCapUsd: 0, updatedAtIso: NOW }))
  assert.deepEqual(await store.read(), { condenseAtTokens: 200_000, mainModel: 'claude-sonnet', taskModel: '', mainEffort: '', taskEffort: '', backupModels: ['a'], coverPausedChannels: false, coverDailyCapUsd: 2, updatedAtIso: NOW })
  await writeFile(file, JSON.stringify({ version: 3, taskModel: 7, updatedAtIso: NOW }))
  assert.equal((await store.read()).taskModel, '', 'a task model saved as anything but a name is the main model')
  await writeFile(file, JSON.stringify({ version: 3, mainEffort: 'enormous', taskEffort: 'low', updatedAtIso: NOW }))
  const { mainEffort, taskEffort } = await store.read()
  assert.deepEqual([mainEffort, taskEffort], ['', 'low'])
})
