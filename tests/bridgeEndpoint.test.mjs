import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import ts from 'typescript'

async function compileTypeScriptModule(sourcePath, replacements = []) {
  let source = await readFile(sourcePath, 'utf8')
  for (const [search, replacement] of replacements) source = source.replace(search, replacement)
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  return `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
}

const codexErrorsUrl = await compileTypeScriptModule(
  new URL('../src/api/codexErrors.ts', import.meta.url),
)
const bridgeEndpointUrl = await compileTypeScriptModule(
  new URL('../src/api/bridgeEndpoint.ts', import.meta.url),
  [["from './codexErrors'", `from '${codexErrorsUrl}'`]],
)
const { callBridgeEndpoint } = await import(bridgeEndpointUrl)

test('unwraps a valid bridge result envelope', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => new Response(JSON.stringify({ result: { ok: true } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  assert.deepEqual(await callBridgeEndpoint('/test', {}, 'test'), { ok: true })
})

test('explains frontend/server version skew when an API path returns SPA HTML', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => new Response('<!doctype html><title>CodexUI</title>', {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })

  await assert.rejects(
    callBridgeEndpoint('/codex-api/new-route', {}, 'new-route'),
    (error) => (
      error?.code === 'invalid_response'
      && error.message.includes('newer CodexUI frontend than the running server')
    ),
  )
})

test('preserves a JSON API error from the server', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Unknown CodexUI API route.' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  })

  await assert.rejects(
    callBridgeEndpoint('/codex-api/missing', {}, 'missing'),
    (error) => error?.status === 404 && error.message === 'Unknown CodexUI API route.',
  )
})

test('completed turns clear only their own pending approval and question UI without sending an answer', async () => {
  // Exercise the real notification method without constructing the bridge or
  // starting a Codex process, reading credentials, or loading notification sinks.
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
  const processClass = ast.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === 'AppServerProcess')
  const method = processClass.members.find((node) => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'emitNotification')
  const cleanup = processClass.members.find((node) => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'clearPendingServerRequestsForTurn')
  const compiled = ts.transpileModule(`
    const asRecord = (value) => value && typeof value === 'object' ? value : null;
    const readNestedString = (value, first, second) => value?.[first]?.[second] || '';
    export class NotificationHarness {
      pendingServerRequests = new Map();
      notificationListeners = new Set();
      reviewMutationGate = { markTurnStarted() {}, markTurnCompleted() {} };
      ${method.getText(ast)}
      ${cleanup.getText(ast)}
    }
  `, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
  const { NotificationHarness } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
  const bridge = new NotificationHarness()
  const events = []
  bridge.notificationListeners.add((event) => events.push(event))
  for (const [id, method, threadId, turnId] of [
    [1, 'item/commandExecution/requestApproval', 'lead', 'turn-1'],
    [2, 'item/tool/requestUserInput', 'lead', 'turn-1'],
    [3, 'item/tool/requestUserInput', 'lead', 'turn-2'],
    [4, 'item/tool/requestUserInput', 'other-chat', 'turn-1'],
  ]) bridge.pendingServerRequests.set(id, { id, method, params: { threadId, turnId } })
  const completed = { method: 'turn/completed', params: { threadId: 'lead', turn: { id: 'turn-1', status: 'interrupted' } } }
  bridge.clearPendingServerRequestsForTurn('lead', 'turn-1')
  bridge.emitNotification(completed)
  bridge.emitNotification(completed)
  assert.deepEqual([...bridge.pendingServerRequests.keys()], [3, 4])
  assert.deepEqual(events.filter((event) => event.method === 'server/request/resolved').map((event) => [event.params.id, event.params.mode]), [[1, 'cancelled'], [2, 'cancelled']])
  bridge.emitNotification({ method: 'turn/completed', params: { threadId: 'lead', turn: { id: 'turn-2', status: 'completed' } } })
  assert.deepEqual([...bridge.pendingServerRequests.keys()], [4])
  assert.deepEqual(events.filter((event) => event.method === 'server/request/resolved').map((event) => event.params.id), [1, 2, 3])
})

async function bridgeRouteHarness(path, dependencies) {
  // Run the actual route branch without initializing Codex, user stores, or
  // notification sinks. Validation and forwarding remain production code.
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
  let route
  function visit(node) {
    if (ts.isIfStatement(node) && node.expression.getText(ast).includes(`url.pathname === '${path}'`)) route = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(route, `Missing production route ${path}`)
  const compiled = ts.transpileModule(`
    export function createHarness(dependencies) {
      const { appServer, automationService, shared } = dependencies;
      const asRecord = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
      const readNestedString = (payload, ...path) => { let value = payload; for (const key of path) value = asRecord(value)?.[key]; return typeof value === 'string' ? value : '' };
      const readJsonBody = async (request) => request.body;
      const setJson = (response, status, body) => Object.assign(response, { status, body });
      return async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        ${route.getText(ast)}
      };
    }
  `, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
  return (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).createHarness(dependencies)
}

test('starting and steering a turn reach the backend with their input, turn identity and context unchanged', async () => {
  const calls = []
  const wroteTo = []
  const route = await bridgeRouteHarness('/codex-api/rpc', {
    appServer: { rpc: async (method, params) => { calls.push({ method, params }); return { accepted: true } } },
    // A reply that only [Task] notes started alerts as usual once the user writes into it.
    shared: { mailbox: { userWrote: (threadId) => wroteTo.push(threadId) } },
  })
  const params = { threadId: 'existing-chat', expectedTurnId: 'active-turn', clientUserMessageId: 'reply-id', input: [{ type: 'text', text: 'Also cover the empty state.' }], additionalContext: { prior: { kind: 'application', value: 'Keep this context' } } }
  for (const method of ['turn/start', 'turn/steer']) {
    const response = {}
    await route({ url: '/codex-api/rpc', method: 'POST', socket: { localPort: 12345 }, body: { method, params } }, response)
    assert.equal(response.status, 200)
  }
  assert.deepEqual(calls, [{ method: 'turn/start', params }, { method: 'turn/steer', params }])
  assert.deepEqual(wroteTo, ['existing-chat', 'existing-chat'])
})

test('stops the chat-title Codex engine two minutes after the last title, and starts it again on demand', async (t) => {
  // Inside the checkout, so external packages resolve from its node_modules.
  const cacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
  await mkdir(cacheDir, { recursive: true })
  const bundleDir = await mkdtemp(join(cacheDir, 'codexui-bridge-test-'))
  t.after(() => rm(bundleDir, { recursive: true, force: true }))
  const outfile = join(bundleDir, 'bridge.mjs')
  await build({
    entryPoints: [new URL('../src/server/codexAppServerBridge.ts', import.meta.url).pathname],
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node18', packages: 'external', logLevel: 'silent',
  })
  const { ThreadTitleGenerator } = await import(pathToFileURL(outfile).href)

  let stops = 0
  let starts = 0
  const engine = {
    rpc: async () => { starts += 1; throw new Error('no model in this test') },
    onNotification: () => () => {},
    dispose: () => { stops += 1 },
  }
  const generator = new ThreadTitleGenerator(engine)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await generator.generate('Plan a trip', null).catch(() => null)
  t.mock.timers.tick(119_000)
  await generator.generate('Book a hotel', null).catch(() => null)
  t.mock.timers.tick(119_000)
  assert.equal(stops, 0, 'a title within two minutes keeps the engine running')
  t.mock.timers.tick(1_000)
  assert.equal(stops, 1, 'two idle minutes stop it')
  await generator.generate('Pack', null).catch(() => null)
  assert.equal(starts, 3, 'the next title asks the engine again')
  generator.dispose()
  t.mock.timers.tick(120_000)
  assert.equal(stops, 2, 'dispose stops it once and cancels the idle timer')
})

test('GET /codex-api/schedules answers the schedules, their runs and settings as data', async () => {
  const snapshot = { settings: { chatOffers: false }, schedules: [], runs: [] }
  const route = await bridgeRouteHarness('/codex-api/schedules', { shared: { scheduler: { read: async () => snapshot } } })
  const response = {}
  await route({ url: '/codex-api/schedules', method: 'GET', socket: { localPort: 12345 } }, response)
  assert.deepEqual([response.status, response.body], [200, { data: snapshot }])
})

test("the scheduler hears turn events before any other listener, so a run's reply is tagged before the notifiers read it", async () => {
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  const shared = source.slice(source.indexOf('function getSharedBridgeState()'), source.indexOf('export function createCodexBridgeMiddleware()'))
  const registrations = [...shared.matchAll(/^\s*(\w+)\.onNotification\(\(notification\) => (?:void )?(?:\{\s*)?(?:void )?([\w.]+)/gmu)].map(([, backend, listener]) => `${backend}: ${listener}`)
  assert.deepEqual(registrations.slice(0, 2), ['claude: scheduler.handleNotification', 'appServer: scheduler.handleNotification'])
  assert.ok(registrations.length > 4, registrations.join('; '))
})
