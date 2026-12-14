import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  allowedHostsFromEnv,
  createAuthSession,
  createRequestGuard,
  isLoopbackAddress,
  startupRefusal,
} = await loadModules('../src/server/requestGuard.ts', '../src/server/authMiddleware.ts')

const quiet = () => {
  const warn = console.warn
  console.warn = () => {}
  return () => { console.warn = warn }
}

function request(method, headers, url = '/codex-api/rpc') {
  return { method, url, headers }
}

function guard(options = {}) {
  return createRequestGuard({ machineName: 'Studio-Mac.local', ...options })
}

test('a request no web page sent passes whatever host it names', () => {
  const g = guard()
  assert.equal(g.refusal(request('POST', { host: 'anything.example:5999' })), null)
  assert.equal(g.refusal(request('POST', { host: 'localhost:5999' }), true), null)
})

test('a page on another site cannot change anything', () => {
  const restore = quiet()
  try {
    const g = guard()
    const fromElsewhere = { host: 'localhost:5999', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }
    assert.match(g.refusal(request('POST', fromElsewhere)), /another website/u)
    assert.match(g.refusal(request('DELETE', fromElsewhere)), /another website/u)
    // A text/plain "simple" POST needs no CORS preflight, so only this check stops it.
    assert.match(g.refusal(request('POST', { ...fromElsewhere, 'content-type': 'text/plain' })), /another website/u)
    // Another port on this computer is another site too.
    assert.match(g.refusal(request('POST', { host: 'localhost:5999', origin: 'http://localhost:8765', 'sec-fetch-site': 'same-site' })), /another website/u)
  } finally {
    restore()
  }
})

test('a page on another site cannot open the WebSocket, which CORS never covers', () => {
  const restore = quiet()
  try {
    const g = guard()
    const upgrade = request('GET', { host: 'localhost:5999', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, '/codex-api/ws')
    assert.match(g.refusal(upgrade, true), /another website/u)
    // Browsers without Fetch Metadata still send Origin on a WebSocket handshake.
    const originOnly = request('GET', { host: 'localhost:5999', origin: 'https://evil.example' }, '/codex-api/ws')
    assert.match(g.refusal(originOnly, true), /another website/u)
    const ownPage = request('GET', { host: 'localhost:5999', origin: 'http://localhost:5999', 'sec-fetch-site': 'same-origin' }, '/codex-api/ws')
    assert.equal(g.refusal(ownPage, true), null)
  } finally {
    restore()
  }
})

test("CodexUI's own pages still work, and other sites may still link to it or show its images", () => {
  const g = guard()
  assert.equal(g.refusal(request('POST', { host: 'localhost:5999', origin: 'http://localhost:5999', 'sec-fetch-site': 'same-origin' })), null)
  assert.equal(g.refusal(request('POST', { host: '127.0.0.1:5999', 'sec-fetch-site': 'none' })), null)
  assert.equal(g.refusal(request('GET', { host: 'localhost:5999', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }, '/')), null)
  assert.equal(g.refusal(request('GET', { host: 'localhost:5999', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'image' }, '/codex-api/made/x')), null)
})

test('without Sec-Fetch-Site, the Origin must be this server', () => {
  const restore = quiet()
  try {
    const g = guard()
    assert.equal(g.refusal(request('POST', { host: 'localhost:5999', origin: 'http://localhost:5999' })), null)
    assert.match(g.refusal(request('POST', { host: 'localhost:5999', origin: 'http://localhost:8765' })), /another website/u)
    assert.match(g.refusal(request('POST', { host: 'localhost:5999', origin: 'null' })), /another website/u)
  } finally {
    restore()
  }
})

test('a name pointed at this computer by someone else gets no answer (DNS rebinding)', () => {
  const restore = quiet()
  try {
    const g = guard()
    // After rebinding, the browser calls the attacker's page and this server the same origin.
    const rebound = { host: 'rebind.evil.example:5999', origin: 'http://rebind.evil.example:5999', 'sec-fetch-site': 'same-origin' }
    assert.match(g.refusal(request('GET', rebound, '/codex-api/threads')), /doesn't answer to "rebind\.evil\.example"/u)
    assert.match(g.refusal(request('POST', rebound)), /CODEXUI_ALLOWED_HOSTS/u)
    // A malformed Host must not sneak "localhost" past the check.
    assert.match(g.refusal(request('GET', { host: 'evil.example@localhost', 'sec-fetch-site': 'same-origin' })), /doesn't answer/u)
  } finally {
    restore()
  }
})

test('localhost, IP addresses and this computer\'s own name are always answered', () => {
  const g = guard()
  for (const host of ['localhost:5999', 'app.localhost:5999', '127.0.0.1:5999', '[::1]:5999', '192.168.1.20:5999', '100.101.102.103', 'studio-mac.local:5999', 'Studio-Mac:5999']) {
    assert.equal(g.refusal(request('GET', { host, 'sec-fetch-site': 'same-origin' })), null, host)
  }
})

test('the public address from the env file is answered, even when a proxy rewrites Host', () => {
  const g = guard({ allowedHosts: allowedHostsFromEnv({ CODEXUI_PUBLIC_BASE_URL: 'https://codex.example.com/' }) })
  const fromPhone = { host: 'codex.example.com', origin: 'https://codex.example.com', 'sec-fetch-site': 'same-origin' }
  assert.equal(g.refusal(request('POST', fromPhone)), null)
  assert.equal(g.refusal(request('GET', fromPhone, '/codex-api/ws'), true), null)
  // A tunnel set to send Host: localhost, with a browser that sends only Origin.
  assert.equal(g.refusal(request('POST', { host: 'localhost:5999', origin: 'https://codex.example.com' })), null)
})

test('CODEXUI_ALLOWED_HOSTS adds names, a leading dot covers subdomains, and a tunnel can be added later', () => {
  assert.deepEqual(
    allowedHostsFromEnv({ CODEXUI_ALLOWED_HOSTS: 'mac.tail1234.ts.net, .example.org', CODEXUI_PUBLIC_BASE_URL: ' ' }),
    ['mac.tail1234.ts.net', '.example.org'],
  )
  const restore = quiet()
  try {
    const g = guard({ allowedHosts: ['mac.tail1234.ts.net', '.example.org'] })
    const ok = (host) => g.refusal(request('GET', { host, 'sec-fetch-site': 'same-origin' }))
    assert.equal(ok('mac.tail1234.ts.net'), null)
    assert.equal(ok('example.org'), null)
    assert.equal(ok('ui.example.org'), null)
    assert.notEqual(ok('example.org.evil.example'), null)
    assert.notEqual(ok('random-words.trycloudflare.com'), null)
    g.allowHost('https://random-words.trycloudflare.com')
    assert.equal(ok('random-words.trycloudflare.com'), null)
  } finally {
    restore()
  }
})

test('the guard answers a refused request with 403 and never calls the route', () => {
  const restore = quiet()
  try {
    const g = guard()
    let status = 0
    let body = ''
    let reached = false
    const res = {
      status(code) { status = code; return res },
      type() { return res },
      send(text) { body = text; return res },
    }
    g.middleware(request('POST', { host: 'localhost:5999', 'sec-fetch-site': 'cross-site' }), res, () => { reached = true })
    assert.equal(status, 403)
    assert.match(body, /another website/u)
    assert.equal(reached, false)
    g.middleware(request('POST', { host: 'localhost:5999', 'sec-fetch-site': 'same-origin' }), res, () => { reached = true })
    assert.equal(reached, true)
  } finally {
    restore()
  }
})

test('CodexUI refuses to start where anyone could reach it without a password', () => {
  assert.match(startupRefusal({ host: '127.0.0.1', password: undefined, tunnel: true }), /public tunnel without a password/u)
  assert.match(startupRefusal({ host: '0.0.0.0', password: undefined, tunnel: false }), /listen on 0\.0\.0\.0 without a password/u)
  assert.match(startupRefusal({ host: '192.168.1.20', password: undefined, tunnel: false }), /without a password/u)
  assert.equal(startupRefusal({ host: '127.0.0.1', password: undefined, tunnel: false }), null)
  assert.equal(startupRefusal({ host: '0.0.0.0', password: 'pw', tunnel: true }), null)
  for (const host of ['127.0.0.1', '127.0.0.2', 'localhost', '::1', '[::1]']) assert.equal(isLoopbackAddress(host), true, host)
  for (const host of ['0.0.0.0', '::', '192.168.1.20', 'studio-mac.local']) assert.equal(isLoopbackAddress(host), false, host)
})

test('a Host header that says localhost no longer skips the password', () => {
  const session = createAuthSession('pw-123456')
  const fromWifi = { socket: { remoteAddress: '192.168.1.30' }, headers: { host: 'localhost:5999' } }
  assert.equal(session.isRequestAuthorized(fromWifi), false)
  const fromWifiV4Mapped = { socket: { remoteAddress: '::ffff:192.168.1.30' }, headers: { host: '127.0.0.1:5999' } }
  assert.equal(session.isRequestAuthorized(fromWifiV4Mapped), false)
  const fromThisComputer = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'codex.example.com' } }
  assert.equal(session.isRequestAuthorized(fromThisComputer), true)
})

test('with the tunnel on, a request from 127.0.0.1 has to sign in like any other', async () => {
  const session = createAuthSession('pw-123456', { trustLoopback: false })
  assert.equal(session.isRequestAuthorized({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }), false)

  const server = createServer((req, res) => {
    req.path = new URL(req.url, 'http://localhost').pathname
    res.status = (code) => { res.statusCode = code; return res }
    res.json = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
    res.send = (text) => res.end(text)
    session.middleware(req, res, () => res.end('signed in'))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.match(await (await fetch(`${base}/`)).text(), /Password/u)

    const wrong = await fetch(`${base}/auth/login`, { method: 'POST', body: JSON.stringify({ password: 'nope' }) })
    assert.equal(wrong.status, 401)

    const login = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ password: 'pw-123456' }),
    })
    assert.equal(login.status, 200)
    const cookie = login.headers.get('set-cookie')
    assert.match(cookie, /HttpOnly; SameSite=Strict; Secure/u)
    const signedIn = await fetch(`${base}/`, { headers: { cookie: cookie.split(';')[0] } })
    assert.equal(await signedIn.text(), 'signed in')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
