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

function channel(id, overrides = {}) {
  return { id, name: id, icon: 'layers', color: 'orange', purpose: '', cwd: '/work', threadId: null, createdAtIso: '', updatedAtIso: '', ...overrides }
}

const requests = []
let chatAnswer = () => ({ status: 200, body: { data: { threadId: 'claude-chat', snapshot: { version: 4, channels: [channel('everything', { threadId: 'claude-chat' })] } } } })
globalThis.fetch = async (path, init = {}) => {
  requests.push(`${init.method ?? 'GET'} ${path}`)
  const answer = path.endsWith('/chat')
    ? chatAnswer()
    : { status: 200, body: { data: { version: 4, channels: [channel('everything'), channel('ch_trip', { name: 'Trip' })] } } }
  return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }
}

const { useChannels } = await loadModule('../src/composables/useChannels.ts')

test('a channel being opened is asked for once, however often it is opened meanwhile', async () => {
  const channels = useChannels()
  await channels.refresh()
  requests.length = 0
  const [first, second] = await Promise.all([channels.openChat('everything'), channels.openChat('everything')])
  assert.deepEqual([first, second], ['claude-chat', 'claude-chat'])
  assert.deepEqual(requests, ['POST /codex-api/channels/everything/chat'])
  assert.deepEqual(channels.chatStates.value.everything, { status: 'ready', threadId: 'claude-chat' })
})

test('a snapshot no newer than the one shown changes nothing, so opening a chat does not churn the list', async () => {
  const channels = useChannels()
  const before = channels.channels.value
  await channels.openChat('everything')
  assert.equal(channels.channels.value, before, 'the same version answers with the same list object')
})

test('Claude signed out: a channel without a chat says why, in the server’s words', async () => {
  chatAnswer = () => ({ status: 503, body: { error: "Claude isn't signed in on this CodexUI. Sign in to Claude under Accounts, then try again." } })
  const channels = useChannels()
  assert.equal(await channels.openChat('ch_trip'), '')
  assert.deepEqual(channels.chatStates.value.ch_trip, { status: 'failed', error: "Claude isn't signed in on this CodexUI. Sign in to Claude under Accounts, then try again." })
})
