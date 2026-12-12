import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { testIsolationProblems } from '../scripts/check-test-isolation.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('every test that starts Vite, a server, app server code or a child process isolates its environment', () => {
  assert.deepEqual(testIsolationProblems(root), [])
})

/** A repo whose tests/ folder holds `files`, by path under tests/. */
function repoWith(t, files) {
  const repo = mkdtempSync(join(tmpdir(), 'codexui-test-isolation-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  for (const [name, source] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, 'tests', name)), { recursive: true })
    writeFileSync(join(repo, 'tests', name), source)
  }
  return repo
}

// A browser test as they were: Vite started in the inherited environment. (`${'vite'}` keeps this file
// from matching its own check.)
const OLD_BROWSER_TEST = `import { createServer } from '${'vite'}'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright'
const server = await createServer({ root, configFile: false, plugins: [vue()], server: { host: '127.0.0.1', port: 4195, strictPort: true, watch: null } })
await server.listen()
`

// The native probe as it was: codex app-server handed process.env.
const OLD_NATIVE_PROBE = `import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
const provider = createServer(() => {})
const proc = spawn(process.env.CODEXUI_CODEX_COMMAND || 'codex', ['app-server', '--stdio'], {
  cwd: home, env: { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: '' }, stdio: ['pipe', 'pipe', 'pipe'],
})
`

test('the old browser test and native probe fail, naming the fix', (t) => {
  const problems = testIsolationProblems(repoWith(t, { 'approval.e2e.mjs': OLD_BROWSER_TEST, 'probe.native.mjs': OLD_NATIVE_PROBE }))
  assert.equal(problems.length, 2)
  assert.match(problems[0], /^tests\/approval\.e2e\.mjs: imports vite\. Start it with startIsolatedVite\(\) from tests\/helpers\/isolatedEnv\.mjs/u)
  assert.match(problems[1], /^tests\/probe\.native\.mjs: starts a child process and a server in the inherited environment\. Use tests\/helpers\/isolatedEnv\.mjs: isolatedEnv\(\) for a child's env/u)
})

test('with the helper, a child still needs its env, and server code loads only after isolating', (t) => {
  const problems = testIsolationProblems(repoWith(t, {
    'probe.native.mjs': `import { spawn, execFileSync } from 'node:child_process'
import { isolatedEnv } from './helpers/isolatedEnv.mjs'
const isolation = isolatedEnv()
spawn('codex', ['app-server'], { cwd: isolation.dir })
execFileSync('git', ['init'], { env: { ...process.env, GIT_DIR: isolation.dir } })
`,
    'bridge.e2e.mjs': `import { createCodexBridgeMiddleware } from '../src/server/codexAppServerBridge.ts'
import { isolateProcessEnv } from './helpers/isolatedEnv.mjs'
const isolation = isolateProcessEnv()
`,
    'vite.test.mjs': `const { createServer } = await import('${'vite'}')\n`,
  }))
  assert.deepEqual(problems, [
    'tests/bridge.e2e.mjs:1: loads app server code before the environment is isolated. Call isolateProcessEnv() from tests/helpers/isolatedEnv.mjs first, then import() the server.',
    'tests/probe.native.mjs:4: spawn() gives its child the inherited environment. Pass { env } from isolatedEnv() in tests/helpers/isolatedEnv.mjs.',
    'tests/probe.native.mjs:5: execFileSync() gives its child the inherited environment. Pass { env } from isolatedEnv() in tests/helpers/isolatedEnv.mjs.',
    'tests/vite.test.mjs: imports vite. Start it with startIsolatedVite() from tests/helpers/isolatedEnv.mjs, which isolates the environment and leaves out vite.config.ts (the real bridge).',
  ])
})

test('tests that use the helper pass, and unit tests may start loopback servers and git', (t) => {
  assert.deepEqual(testIsolationProblems(repoWith(t, {
    'helpers/isolatedEnv.mjs': `import { createServer } from 'node:net'\nconst { createServer: vite } = await import('${'vite'}')\n`,
    'approval.e2e.mjs': `import { chromium } from 'playwright'
import { startIsolatedVite } from './helpers/isolatedEnv.mjs'
const vite = await startIsolatedVite()
const match = /^\\/codex-api\\/voice\\/(\\w+)$/u.exec(path)
`,
    'probe.native.mjs': `import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { isolatedEnv } from './helpers/isolatedEnv.mjs'
const isolation = isolatedEnv()
const proc = spawn(process.env.CODEXUI_CODEX_COMMAND || 'codex', ['app-server'], { env: { ...isolation.env, OPENAI_API_KEY: '' } })
`,
    'bridge.e2e.mjs': `import { isolateProcessEnv } from './helpers/isolatedEnv.mjs'
const isolation = isolateProcessEnv()
const { createCodexBridgeMiddleware } = await import('../src/server/codexAppServerBridge.ts')
`,
    'routes.test.mjs': `import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
execFileSync('git', ['init', '-q'], { cwd: repo })
createServer(handler).listen(0, '127.0.0.1')
`,
  })), [])
})
