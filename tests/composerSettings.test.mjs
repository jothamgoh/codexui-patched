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
const { composerSettingsLayout, contextNote, isCalmChat } = await loadModule('../src/utils/phoneChrome.ts')
const { taskChatIds } = await loadModule('../src/utils/inboxTasks.ts')

const channels = useChannels()
await channels.refresh()

function todo(id, overrides = {}) {
  return { id, text: id, note: null, createdAtIso: '', updatedAtIso: '', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything', follow: true, steps: [], updates: [], resources: [], ...overrides }
}

/** The tasks: one working in its own chat, one waiting for review, one done, one a chat took on itself, one not started. */
const todos = [
  todo('working', { threadId: 'claude-task-working' }),
  todo('ready', { threadId: 'claude-task-ready', readyAtIso: '2026-12-13T09:00:00.000Z', headline: { text: 'Your heat pump note is ready to read', atIso: '2026-12-13T09:00:00.000Z' } }),
  todo('done', { threadId: 'claude-task-done', completedAtIso: '2026-12-13T09:00:00.000Z', completedBy: { kind: 'chat', threadId: 'claude-task-done' } }),
  todo('here', { threadId: 'claude-ordinary-working-here', runHere: true }),
  todo('idea'),
]

/** What the composer shows for a chat: App decides whether it is calm, and the composer lays out by the answer. */
function layoutFor(threadId, contextPercent = 10) {
  const channelThreadIds = new Set(channels.channels.value.flatMap((channel) => channel.threadId ? [channel.threadId] : []))
  return composerSettingsLayout({ calm: isCalmChat(threadId, { channelThreadIds, taskThreadIds: taskChatIds(todos) }), contextPercent })
}

test('chips are hidden in a channel’s chat, which offers the model and effort in its "+" sheet', () => {
  assert.deepEqual(layoutFor('claude-everything'), { chips: false, contextNote: false })
  assert.deepEqual(layoutFor('claude-trip'), { chips: false, contextNote: false })
})

test('chips are hidden in a task’s own chat, whether the task is working, ready for review or done', () => {
  for (const threadId of ['claude-task-working', 'claude-task-ready', 'claude-task-done']) {
    assert.deepEqual(layoutFor(threadId), { chips: false, contextNote: false }, threadId)
    assert.deepEqual(layoutFor(threadId, 82), { chips: false, contextNote: true }, `${threadId}, nearly full`)
  }
})

test('chips are shown in ordinary chats, which have no "Model and effort" entry or context note', () => {
  // Names don't make a channel: a chat titled "Everything" is ordinary unless the snapshot names it.
  // A chat that took a task on itself (runHere) is still an ordinary chat, doing more than the task.
  for (const threadId of ['claude-ordinary', 'claude-ordinary-working-here', 'idea', 'everything', 'Everything', '__new-thread__', '']) {
    assert.deepEqual(layoutFor(threadId, 90), { chips: true, contextNote: false }, threadId)
  }
})

test('a calm chat mentions its context use only once it passes 70%', () => {
  assert.equal(layoutFor('claude-everything', null).contextNote, false, 'unknown use says nothing')
  assert.equal(layoutFor('claude-everything', 69).contextNote, false)
  assert.equal(layoutFor('claude-everything', 70).contextNote, true)
  assert.equal(layoutFor('claude-trip', 100).contextNote, true)
})

test('the context note says how full the chat is and what Claude does when it fills', () => {
  assert.equal(contextNote(74), 'Context 74% full. Claude sums up older messages when it fills.')
  assert.equal(contextNote(100), 'Context full. Claude sums up older messages to make room.')
})
