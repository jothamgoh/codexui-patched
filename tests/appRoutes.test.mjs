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

const { activityLinkLanding, backAction, chatRoute, channelForThread, coldTaskLanding, landingRoute, legacyCardFromQuery, phoneTabFor, taskOpensAs, taskRoute, TASKS_SPLIT_MIN_WIDTH, tasksColumnShows, tasksListFillsPage, tasksPanelFits } = await loadModule('../src/utils/appRoutes.ts')
const { activityLinkFromQuery } = await loadModule('../src/utils/voiceLanding.ts')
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

test('the app opens on the channel Jo was in; voice, the to-do list and old ?activity= links keep their links', () => {
  assert.deepEqual(land({}), { name: 'channel', params: { channelId: 'ch_000000a1b2c3' }, query: {} })
  assert.deepEqual(land({ voice: 'v123' }), { name: 'new-chat', query: { voice: 'v123' } }, 'a voice command’s new chat is typed in on the new-chat screen')
  assert.deepEqual(land({ activity: 'todos' }), { name: 'tasks', query: {} }, 'a chat’s link to the to-do list opens Tasks')
  assert.deepEqual(land({ activity: 'needs_you', voice: 'v9' }), { name: 'channel', params: { channelId: 'ch_000000a1b2c3' }, query: { activity: 'needs_you', voice: 'v9' } }, 'the channel keeps the link, and App opens Chats from there')
})

test('the tab bar shows on the three tabs; a chat, a task and the new-chat screen are full screen', () => {
  assert.deepEqual(['channel', 'tasks', 'chats'].map(phoneTabFor), ['chat', 'tasks', 'chats'])
  assert.deepEqual(['thread', 'task', 'new-chat', 'skills', 'voice', undefined].map(phoneTabFor), [null, null, null, null, null, null])
})

test('back goes where Jo came from, else to Chats', () => {
  assert.equal(backAction({ back: '/chats', current: '/thread/x' }), 'history')
  assert.equal(backAction({ back: null, current: '/thread/x' }), 'chats', 'a push opened the chat: nothing to go back to')
  assert.equal(backAction(null), 'chats')
  assert.equal(backAction({ back: '/channel/everything', returnTo: 'bell' }), 'history', 'an entry from when the bell existed goes back as any other')
})

test('old ?activity= links land in Chats on their section, or in Tasks for cards and to-dos, never an error', () => {
  const landing = (query, phone = true) => {
    const link = activityLinkFromQuery(query)
    return activityLinkLanding(link, query, phone)
  }
  for (const focus of ['needs_you', 'running', 'unread', 'recent', 'all']) {
    assert.deepEqual(landing({ activity: focus }), { kind: 'chats', focus, route: { name: 'chats' } }, focus)
  }
  assert.deepEqual(landing({ activity: 'everything' }), { kind: 'chats', focus: 'all', route: { name: 'chats' } }, 'an unknown section is the top of Chats')
  assert.deepEqual(landing({ activity: 'needs_you', voice: 'v9', other: 'kept' }, false), { kind: 'chats', focus: 'needs_you', route: { query: { other: 'kept' } } }, 'a wide screen stays on its channel, the chats in its sidebar, and the link leaves the address')
  for (const phone of [true, false]) assert.deepEqual(landing({ activity: 'todos' }, phone), { kind: 'tasks', route: { name: 'tasks', query: {} } }, `the old to-do list opens Tasks (${phone ? 'phone' : 'wide screen'})`)
  assert.deepEqual(landing({ activity: 'all', card: 'ibx_4f2a' }), { kind: 'tasks', route: { name: 'tasks', query: { card: 'ibx_4f2a' } } }, "a card's old push opens its sheet in Tasks")
  assert.deepEqual(landing({ activity: 'needs_you', card: 'ibx_4f2a' }, false), { kind: 'tasks', route: { name: 'tasks', query: { card: 'ibx_4f2a' } } })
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

test('on a wide screen, the Tasks panel opens beside a chat, never on the Tasks page or a task, and never on a phone', () => {
  for (const name of ['channel', 'thread', 'new-chat']) assert.equal(tasksPanelFits(name, false), true, name)
  for (const name of ['tasks', 'task', 'chats', 'skills', 'mcps', 'plugins', 'voice', undefined]) assert.equal(tasksPanelFits(name, false), false, String(name))
  for (const name of ['channel', 'thread', 'new-chat', 'tasks']) assert.equal(tasksPanelFits(name, true), false, `phone ${name}`)
})

test('on a wide screen the Tasks page and a task list the tasks in a column beside the task; a phone never does', () => {
  assert.equal(tasksColumnShows('tasks', false), true)
  assert.equal(tasksColumnShows('task', false), true)
  for (const name of ['channel', 'thread', 'new-chat', 'chats', 'skills', undefined]) assert.equal(tasksColumnShows(name, false), false, String(name))
  assert.equal(tasksColumnShows('tasks', true), false)
  assert.equal(tasksColumnShows('task', true), false)
})

test('a wide screen opens every task beside the Tasks list; a phone opens a started one as its conversation and the rest as a sheet', () => {
  const unstarted = { threadId: null }
  const started = { threadId: 'claude-1' }
  const workedOnElsewhere = { threadId: 'claude-2', runHere: true }
  for (const todo of [unstarted, started, workedOnElsewhere, null]) assert.equal(taskOpensAs(todo, false), 'route')
  assert.equal(taskOpensAs(started, true), 'route')
  assert.equal(taskOpensAs(unstarted, true), 'sheet')
  assert.equal(taskOpensAs(workedOnElsewhere, true), 'sheet')
  assert.equal(taskOpensAs(null, true), 'sheet', 'a task the list has not loaded opens as its page, which says it is gone')
})


test("below about 1,100 px a desktop's Tasks page shows the list alone, and a picked task opens full width with a back arrow to it", async () => {
  assert.equal(TASKS_SPLIT_MIN_WIDTH, 1100)
  assert.deepEqual(['tasks', 'task'].map((name) => tasksColumnShows(name, false, true)), [false, false], 'no list beside a task when narrow')
  assert.deepEqual(['tasks', 'task'].map((name) => tasksColumnShows(name, false, false)), [true, true], 'wide: the list beside the task it opens')
  assert.equal(tasksListFillsPage('tasks', false, true), true, 'narrow: the list fills the page')
  assert.equal(tasksListFillsPage('task', false, true), false, 'and a task fills it in its place')
  assert.equal(tasksListFillsPage('tasks', false, false), false, 'wide: the page beside the list stays empty until a task is picked')
  assert.equal(tasksListFillsPage('tasks', true, false), true, "a phone's Tasks tab")
  const { readFileSync } = await import('node:fs')
  const app = readFileSync(fileURLToPath(new URL('../src/App.vue', import.meta.url)), 'utf8')
  assert.match(app, /useMediaQuery\(`\(max-width: \$\{\(TASKS_SPLIT_MIN_WIDTH - 1\)\.toString\(\)\}px\)`\)/u)
  assert.match(app, /v-if="isTaskRoute && narrowDesk"[^>]*aria-label="Back to Tasks"/u, 'a back arrow to the list')
})
