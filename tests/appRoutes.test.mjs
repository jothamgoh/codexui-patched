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

const { backAction, chatRoute, channelForThread, coldTaskLanding, landingRoute, legacyCardFromQuery, phoneTabFor, returnOverlayFrom, taskRoute } = await loadModule('../src/utils/appRoutes.ts')
const { inboxCardLink } = await loadModule('../src/utils/inbox.ts')
const { parseAppHref } = await loadModule('../src/utils/taskLinks.ts')
const { todoPageHref } = await loadModule('../src/api/chatTasks.ts')

const CHANNELS = [
  { id: 'everything', name: 'Everything', threadId: 'claude-everything' },
  { id: 'ch_000000a1b2c3', name: 'Japan trip', threadId: 'claude-trip' },
  { id: 'ch_000000d4e5f6', name: 'CodexUI', threadId: null },
]

/** What `/#/<path>?<query>` lands on, as the router reads it. */
function land(query) {
  return landingRoute(query, 'ch_000000a1b2c3')
}

test('a card push opens Tasks with its sheet, at the new address and at the old one', () => {
  assert.equal(inboxCardLink('ibx_0123456789ab'), '/#/tasks?card=ibx_0123456789ab')
  assert.equal(inboxCardLink('a b'), '/#/tasks?card=a%20b', 'the id is encoded')
  // Pushes already on the phone say /#/?activity=all&card=<id>.
  assert.deepEqual(land({ activity: 'all', card: 'ibx_0123456789ab' }), { name: 'tasks', query: { card: 'ibx_0123456789ab' } })
  assert.equal(legacyCardFromQuery({ activity: 'needs_you', card: ' ibx_1 ' }), 'ibx_1')
  assert.equal(legacyCardFromQuery({ card: 'ibx_1' }), '', 'only the old form carries activity')
})

test('a task link opens its page over the channel Jo is in; a started task opens as its conversation', () => {
  const href = todoPageHref('a1f0c9d2-1111-4c55-9a0e-000000000001')
  assert.deepEqual(parseAppHref(href), { kind: 'todo', todoId: 'a1f0c9d2-1111-4c55-9a0e-000000000001' })
  assert.deepEqual(land({ todo: 't1' }), { name: 'channel', params: { channelId: 'ch_000000a1b2c3' }, query: { todo: 't1' } }, 'the page opens over the current view and back returns there')
  assert.deepEqual(taskRoute('t1'), { name: 'task', params: { todoId: 't1' } })
})

test('a chat link opens the chat full screen, or the channel when it is a channel’s chat', () => {
  assert.deepEqual(parseAppHref('#/thread/claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'), { kind: 'thread', threadId: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' })
  assert.deepEqual(chatRoute('claude-other', CHANNELS), { name: 'thread', params: { threadId: 'claude-other' } })
  assert.deepEqual(chatRoute('claude-trip', CHANNELS), { name: 'channel', params: { channelId: 'ch_000000a1b2c3' } }, '"Followed by" a channel opens its Chat tab')
  assert.equal(channelForThread('', CHANNELS), null, 'a channel without a chat yet owns no chat')
})

test('the app opens on the channel Jo was in; voice, the to-do list and the bell keep their links', () => {
  assert.deepEqual(land({}), { name: 'channel', params: { channelId: 'ch_000000a1b2c3' }, query: {} })
  assert.deepEqual(land({ voice: 'v123' }), { name: 'new-chat', query: { voice: 'v123' } }, 'a voice command’s new chat is typed in on the new-chat screen')
  assert.deepEqual(land({ activity: 'todos' }), { name: 'tasks', query: {} }, 'a chat’s link to the to-do list opens Tasks')
  assert.deepEqual(land({ activity: 'needs_you', voice: 'v9' }), { name: 'channel', params: { channelId: 'ch_000000a1b2c3' }, query: { activity: 'needs_you', voice: 'v9' } }, 'the bell opens over the channel')
})

test('the tab bar shows on the three tabs; a chat, a task and the new-chat screen are full screen', () => {
  assert.deepEqual(['channel', 'tasks', 'chats'].map(phoneTabFor), ['chat', 'tasks', 'chats'])
  assert.deepEqual(['thread', 'task', 'new-chat', 'skills', 'voice', undefined].map(phoneTabFor), [null, null, null, null, null, null])
})

test('back goes where Jo came from, to the bell when he opened the chat there, else to Chats', () => {
  assert.equal(backAction({ back: '/chats', current: '/thread/x' }), 'history')
  assert.equal(backAction({ back: null, current: '/thread/x' }), 'chats', 'a push opened the chat: nothing to go back to')
  assert.equal(backAction(null), 'chats')
  assert.equal(returnOverlayFrom({ back: '/channel/everything', returnTo: 'bell' }), 'bell')
  assert.equal(returnOverlayFrom({ back: '/chats' }), null)
})

test('a phone sent straight to a task lands on Tasks with the task asked for, so it opens over Tasks', () => {
  assert.deepEqual(coldTaskLanding({ name: 'task', params: { todoId: 'td-rental' }, query: {} }), { name: 'tasks', query: { todo: 'td-rental' } })
  // A push's /#/?todo=<id> reaches the router as the current channel with the task in its query.
  const fromPush = land({ todo: 'td-rental' })
  assert.deepEqual(coldTaskLanding({ ...fromPush, params: fromPush.params }), { name: 'tasks', query: { todo: 'td-rental' } })
  assert.equal(coldTaskLanding({ name: 'tasks', query: { todo: 'td-rental' } }), null, 'Tasks opens it itself')
  assert.equal(coldTaskLanding({ name: 'channel', params: { channelId: 'everything' }, query: {} }), null)
  assert.equal(coldTaskLanding({ name: 'task', params: { todoId: '  ' }, query: {} }), null)
  assert.equal(coldTaskLanding({ name: 'thread', params: { threadId: 'claude-a' }, query: { todo: ['a', 'b'] } }), null, 'a repeated query names no one task')
})
