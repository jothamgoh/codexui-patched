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

// The server's channels: Everything and Japan trip each have their chat.
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ data: { version: 7, channels: [
    channel('everything', { name: 'Everything', threadId: 'claude-everything' }),
    channel('ch_trip', { name: 'Japan trip', threadId: 'claude-trip' }),
  ] } }),
})

const { useChannels } = await loadModule('../src/composables/useChannels.ts')
const { composerSettingsLayout, contextNote } = await loadModule('../src/utils/phoneChrome.ts')

const channels = useChannels()
await channels.refresh()

/** What the composer shows for a chat: App asks the channels snapshot, and the composer lays out by the answer. */
function layoutFor(threadId, contextPercent = 10) {
  return composerSettingsLayout({ isChannel: Boolean(channels.channelForThread(threadId)), contextPercent })
}

test('chips are hidden in a channel’s chat, which offers the model and effort in its "+" sheet', () => {
  assert.deepEqual(layoutFor('claude-everything'), { chips: false, contextNote: false })
  assert.deepEqual(layoutFor('claude-trip'), { chips: false, contextNote: false })
})

test('chips are shown in ordinary chats, which have no "Model and effort" entry or context note', () => {
  // Names don't make a channel: a chat titled "Everything" is ordinary unless the snapshot names it.
  for (const threadId of ['claude-ordinary', 'everything', 'Everything', '__new-thread__', '']) {
    assert.deepEqual(layoutFor(threadId, 90), { chips: true, contextNote: false }, threadId)
  }
})

test('a channel mentions its context use only once it passes 70%', () => {
  assert.equal(layoutFor('claude-everything', null).contextNote, false, 'unknown use says nothing')
  assert.equal(layoutFor('claude-everything', 69).contextNote, false)
  assert.equal(layoutFor('claude-everything', 70).contextNote, true)
  assert.equal(layoutFor('claude-trip', 100).contextNote, true)
})

test('the context note says how full the chat is and what Claude does when it fills', () => {
  assert.equal(contextNote(74), 'Context 74% full. Claude sums up older messages when it fills.')
  assert.equal(contextNote(100), 'Context full. Claude sums up older messages to make room.')
})
