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

const { searchSubChannels } = await loadModule('../src/utils/channelTree.ts')
const { accountLine } = await loadModule('../src/utils/deskSidebar.ts')

const channel = (id, name, purpose = '') => ({ id, name, purpose })
const CHANNELS = [
  channel('everything', 'Everything'),
  channel('ch_1', 'holiday plans', 'Christmas in Singapore, then the Japan ski week'),
  channel('ch_2', 'health fitness', 'my health and fitness coach'),
  channel('ch_3', 'CodexUI check', 'A temporary channel for testing'),
]
const names = (channels) => channels.map((entry) => entry.name)

test("the sidebar's channel search keeps the channels under Everything whose name or purpose has every word, in any case", () => {
  assert.deepEqual(names(searchSubChannels(CHANNELS, '')), ['holiday plans', 'health fitness', 'CodexUI check'], 'an empty search lists every channel but Everything, a destination of its own')
  assert.deepEqual(names(searchSubChannels(CHANNELS, '  ')), ['holiday plans', 'health fitness', 'CodexUI check'])
  assert.deepEqual(names(searchSubChannels(CHANNELS, 'HEALTH')), ['health fitness'])
  assert.deepEqual(names(searchSubChannels(CHANNELS, 'japan')), ['holiday plans'], 'its purpose counts')
  assert.deepEqual(names(searchSubChannels(CHANNELS, 'ski singapore')), ['holiday plans'], 'every word, in any order')
  assert.deepEqual(names(searchSubChannels(CHANNELS, 'ski coach')), [])
  assert.deepEqual(names(searchSubChannels(CHANNELS, 'everything')), [], 'Everything is never one of them')
})

test("the sidebar's account line names who is signed in, then their organization only when it has a name of its own", () => {
  assert.deepEqual(accountLine({ email: 'jo@example.com', organization: 'The Wise Otter' }), { name: 'jo@example.com', organization: 'The Wise Otter' })
  assert.deepEqual(accountLine({ email: 'jo@example.com', organization: "jo@example.com's Organization" }), { name: 'jo@example.com', organization: '' }, "Claude's name for a personal account's organization")
  assert.deepEqual(accountLine({ email: 'jo@example.com', organization: 'Jo’s Organisation' }), { name: 'jo@example.com', organization: '' })
  assert.deepEqual(accountLine({ email: ' jo@example.com ', organization: null }), { name: 'jo@example.com', organization: '' })
  assert.deepEqual(accountLine({ email: null, organization: null }), { name: '', organization: '' }, 'no one is signed in')
})
