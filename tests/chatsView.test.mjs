import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

const { buildChatsView, chatRowLine, chatRowMarks, chatsTabDot, filterChatRows, folderCountsLine, mergeSubsetOrder, nextRecentLimit, RECENT_CHAT_LIMIT, sessionRows } = await loadModule('../src/utils/chatsView.ts')
const { selectNotificationActivity } = await loadModule('../src/utils/notificationActivity.ts')
const { channelActivity, chatTabDot } = await loadModule('../src/utils/channelActivity.ts')
const { formatTimeAgo } = await loadModule('../src/utils/relativeTime.ts')
const { taskChatIds } = await loadModule('../src/utils/inboxTasks.ts')
const { taskLandingForChat } = await loadModule('../src/utils/appRoutes.ts')

const NOW = Date.UTC(2026, 11, 12, 9, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

function thread(id, folder, minutes, overrides = {}) {
  return {
    id,
    title: `Chat ${id}`,
    projectName: folder,
    cwd: `/work/${folder}`,
    hasWorktree: false,
    createdAtIso: minutesAgo(minutes + 60),
    updatedAtIso: minutesAgo(minutes),
    preview: `First prompt of ${id}`,
    unread: false,
    inProgress: false,
    ...overrides,
  }
}

/**
 * The scenario the screenshots use: two chats replying (one a channel's chat, which Chats leaves to
 * its channel), one waiting on an approval, one with an open decision, a pinned chat, unread chats,
 * task chats, a chat that failed, and two helpers of a running chat, across five folders.
 */
function scenario(changes = {}) {
  const threads = {
    vue: thread('vue', 'web-app', 2, { inProgress: true }),
    release: thread('release', 'web-app', 12, { unread: true }),
    login: thread('login', 'web-app', 60 * 5),
    blog: thread('blog', 'web-app', 60 * 9),
    css: thread('css', 'web-app', 60 * 75),
    newsletters: thread('newsletters', 'home', 45),
    disk: thread('disk', 'home', 60 * 26),
    macos: thread('macos', 'home', 60 * 48),
    radar: thread('radar', 'home', 60 * 72, { unread: true }),
    payments: thread('payments', 'payments-api', 4),
    apiDocs: thread('apiDocs', 'payments-api', 60 * 50),
    retry: thread('retry', 'payments-api', 60 * 120),
    weekly: thread('weekly', 'reports', 30),
    invoice: thread('invoice', 'reports', 60 * 96),
    rental: thread('rental', 'trip', 75, { unread: true }),
    packing: thread('packing', 'trip', 60 * 144),
    everything: thread('everything', 'home', 3, { title: 'Everything', inProgress: true }),
    tripChannel: thread('tripChannel', 'trip', 90, { title: 'Japan trip' }),
    helper1: thread('helper1', 'web-app', 1, { title: 'Count lines in src/components', inProgress: true, parentThreadId: 'vue', isInternalSubagent: true }),
    helper2: thread('helper2', 'web-app', 2, { title: 'Scan src/server', parentThreadId: 'vue', isInternalSubagent: true }),
    ...changes.threads,
  }
  const folderOrder = ['web-app', 'home', 'payments-api', 'reports', 'trip']
  const channelIds = new Set(['everything', 'tripChannel'])
  const helperIds = new Set(['helper1', 'helper2'])
  const listed = Object.values(threads).filter((entry) => !channelIds.has(entry.id) && !helperIds.has(entry.id))
  const groups = folderOrder.map((projectName) => ({ projectName, threads: listed.filter((entry) => entry.projectName === projectName) }))
  const all = Object.values(threads)
  const pendingRequests = changes.pendingRequests ?? [
    { id: 1, method: 'item/commandExecution/requestApproval', threadId: 'payments', receivedAtIso: minutesAgo(3), params: { command: 'npm test', reason: 'Run the tests after adding the cache.' } },
  ]
  const activity = selectNotificationActivity({
    threads: all,
    threadSources: Object.fromEntries([...helperIds].map((id) => [id, { isInternalSubagent: true, parentThreadId: 'vue' }])),
    pendingRequests,
    history: [{ id: 'h-disk', threadId: 'disk', turnId: 'turn-disk', status: 'failed', title: 'Chat disk', body: 'Turn failed', completedAt: minutesAgo(60 * 26), readAt: minutesAgo(60 * 25) }],
    dismissedActivityByThreadId: {},
  })
  return {
    threads,
    input: {
      chats: {
        activity,
        threads: all,
        liveSteps: { vue: 'Running wc -l', everything: 'Searching the web', ...changes.liveSteps },
      },
      groups,
      pinnedThreadIds: ['vue', 'macos'],
      decisions: { weekly: { title: 'Which day should the weekly report go out?', at: minutesAgo(29) }, ...changes.decisions },
      channelNames: { everything: 'Everything', tripChannel: 'Japan trip' },
      ...changes.input,
    },
  }
}

const ids = (rows) => rows.map((row) => row.threadId)

test('sections come in Duet order: needs you, unread, running, pinned, recent, then folders', () => {
  const view = buildChatsView(scenario().input)
  assert.deepEqual(ids(view.needsYou), ['payments', 'weekly'])
  assert.deepEqual(ids(view.unread), ['release', 'rental', 'radar'])
  assert.deepEqual(ids(view.running), ['vue'])
  assert.deepEqual(ids(view.pinned), ['macos'])
  assert.equal(RECENT_CHAT_LIMIT, 6)
  assert.deepEqual(ids(view.recent), ['newsletters', 'login', 'blog', 'disk', 'apiDocs', 'css'])
  assert.deepEqual(view.recentPaging, { more: 3, fewer: false })
  assert.deepEqual(view.folders.map((folder) => [folder.projectName, ids(folder.rows)]), [
    ['web-app', []],
    ['home', []],
    ['payments-api', ['retry']],
    ['reports', ['invoice']],
    ['trip', ['packing']],
  ])
})

test("each chat is listed in one place; helpers sit under their parent and a channel's chat stays in its channel", () => {
  const { threads, input } = scenario()
  const view = buildChatsView(input)
  const listed = [...view.needsYou, ...view.unread, ...view.running, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)].map((row) => row.threadId)
  assert.equal(new Set(listed).size, listed.length, `listed twice: ${listed.filter((id, index) => listed.indexOf(id) !== index).join(', ')}`)
  const expected = Object.keys(threads).filter((id) => !['everything', 'tripChannel', 'helper1', 'helper2'].includes(id))
  assert.deepEqual([...listed].sort(), expected.sort())
  assert.deepEqual(view.running[0].helpers.map((helper) => helper.id), ['helper1', 'helper2'])
})

test("a channel's chat is never listed, not even while it replies, waits on Jo, has a decision open or is pinned", () => {
  const resting = { everything: thread('everything', 'home', 3, { title: 'Everything' }) }
  const approval = { id: 1, method: 'item/commandExecution/requestApproval', threadId: 'payments', receivedAtIso: minutesAgo(3), params: { command: 'npm test' } }
  const cases = {
    replying: {},
    'waiting on its OK': { threads: resting, pendingRequests: [approval, { id: 4, method: 'item/fileChange/requestApproval', threadId: 'everything', receivedAtIso: minutesAgo(2), params: {} }] },
    'asking a question': { threads: resting, pendingRequests: [approval, { id: 5, method: 'item/tool/requestUserInput', threadId: 'everything', receivedAtIso: minutesAgo(2), params: { questions: [{ question: 'Which inbox should I clear first?' }] } }] },
    'with a decision open': { threads: resting, decisions: { everything: { title: 'Which card should I pay first?', at: minutesAgo(1) } } },
    pinned: { threads: resting, input: { pinnedThreadIds: ['vue', 'macos', 'everything'] } },
  }
  for (const [name, changes] of Object.entries(cases)) {
    const { threads, input } = scenario(changes)
    // Even when the folders hand them in, they stay out.
    const channelChats = [threads.everything, threads.tripChannel]
    const groups = input.groups.map((group) => ({ ...group, threads: [...group.threads, ...channelChats.filter((entry) => entry.projectName === group.projectName)] }))
    for (const organize of ['folders', 'newest']) {
      const view = buildChatsView({ ...input, groups, organize })
      const listed = [...view.needsYou, ...view.unread, ...view.running, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)].map((row) => row.threadId)
      assert.deepEqual(listed.filter((id) => id === 'everything' || id === 'tripChannel'), [], `Everything ${name} is listed (${organize})`)
      assert.deepEqual(ids(view.needsYou), ['payments', 'weekly'], `${name} (${organize})`)
      assert.deepEqual(ids(filterChatRows(view, 'running')), ['vue'], `${name} (${organize})`)
    }
    const home = buildChatsView({ ...input, groups }).folders.find((folder) => folder.projectName === 'home')
    assert.deepEqual({ ...home.counts, total: home.total }, { needsYou: 0, running: 0, unread: 1, total: 4 }, `${name}: a folder counts only the chats Chats lists`)
  }
})

test('folder counts cover every chat in the folder, wherever it is listed', () => {
  const view = buildChatsView(scenario().input)
  const counts = Object.fromEntries(view.folders.map((folder) => [folder.projectName, { ...folder.counts, total: folder.total }]))
  assert.deepEqual(counts, {
    'web-app': { needsYou: 0, running: 1, unread: 1, total: 5 },
    home: { needsYou: 0, running: 0, unread: 1, total: 4 },
    'payments-api': { needsYou: 1, running: 0, unread: 0, total: 3 },
    reports: { needsYou: 1, running: 0, unread: 0, total: 2 },
    trip: { needsYou: 0, running: 0, unread: 1, total: 2 },
  })
  assert.equal(folderCountsLine({ needsYou: 1, running: 3, unread: 0 }), '1 needs you · 3 running')
  assert.equal(folderCountsLine({ needsYou: 2, running: 0, unread: 4 }), '2 need you · 4 unread')
  assert.equal(folderCountsLine({ needsYou: 0, running: 0, unread: 0 }), '')
})

test('rows say what they wait on or do and keep the unread mark', () => {
  const view = buildChatsView(scenario().input)
  const byId = new Map([...view.needsYou, ...view.unread, ...view.running, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)].map((row) => [row.threadId, row]))
  const pick = (id) => { const row = byId.get(id); return { state: row.state, detail: row.detail, kind: row.kind, title: row.title, unread: row.unread, pinned: row.pinned } }
  assert.deepEqual(pick('payments'), { state: 'needs_ok', detail: 'Run the tests after adding the cache.', kind: 'chat', title: 'Chat payments', unread: false, pinned: false })
  assert.deepEqual(pick('weekly'), { state: 'decision', detail: 'Which day should the weekly report go out?', kind: 'chat', title: 'Chat weekly', unread: false, pinned: false })
  assert.deepEqual(pick('vue'), { state: 'working', detail: 'Running wc -l', kind: 'chat', title: 'Chat vue', unread: false, pinned: true })
  assert.deepEqual(pick('release'), { state: 'finished', detail: '', kind: 'chat', title: 'Chat release', unread: true, pinned: false })
  assert.deepEqual(pick('rental'), { state: 'finished', detail: '', kind: 'chat', title: 'Chat rental', unread: true, pinned: false })
  assert.deepEqual(pick('disk'), { state: 'failed', detail: '', kind: 'chat', title: 'Chat disk', unread: false, pinned: false })
  assert.deepEqual(pick('login'), { state: 'finished', detail: '', kind: 'chat', title: 'Chat login', unread: false, pinned: false })
})

test("a row marks only what sets a chat apart: a glyph for a helper, and Codex or OpenCode in a word, never Claude", () => {
  const claude = (name) => `claude-${name}-0000-4000-8000-000000000000`
  const codex = '019b1e2f-3a4b-7c5d-8e6f-7a8b9c0d1e2f'
  assert.deepEqual(chatRowMarks({ threadId: claude('a'), kind: 'chat' }), { glyph: null, agent: null }, 'a Claude chat of his own carries no mark')
  assert.deepEqual(chatRowMarks({ threadId: claude('d'), kind: 'helper' }), { glyph: 'helper', agent: null }, 'a helper has a glyph, not the word HELPER')
  assert.deepEqual(chatRowMarks({ threadId: codex, kind: 'chat' }), { glyph: null, agent: 'Codex' }, 'Codex is an exception, so it says so')
  assert.deepEqual(chatRowMarks({ threadId: 'opencode-ses_d6d8a1', kind: 'chat' }), { glyph: null, agent: 'OpenCode' }, 'so is OpenCode')
})

test('Chats lists only live states: no Done group, and a chat at rest says when it finished or failed, never Ready for review or Done', () => {
  const view = buildChatsView(scenario().input)
  assert.deepEqual(Object.keys(view).sort(), ['folders', 'needsYou', 'pinned', 'recent', 'recentPaging', 'running', 'unread'])
  const rows = [...view.needsYou, ...view.unread, ...view.running, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)]
  assert.deepEqual([...new Set(rows.map((row) => row.state))].sort(), ['decision', 'failed', 'finished', 'needs_ok', 'working'])
  for (const row of rows) assert.doesNotMatch(chatRowLine(row, NOW).state, /Ready for review|Done/u, row.threadId)
})

test('a pinned chat that needs Jo or replies leaves Pinned for that section, and comes back once it rests', () => {
  const waiting = buildChatsView(scenario({ pendingRequests: [
    { id: 2, method: 'item/tool/requestUserInput', threadId: 'macos', receivedAtIso: minutesAgo(1), params: { questions: [{ question: 'Which laptop?' }] } },
  ] }).input)
  assert.deepEqual(ids(waiting.needsYou), ['macos', 'weekly'])
  assert.equal(waiting.needsYou[0].state, 'needs_answer')
  assert.equal(waiting.needsYou[0].pinned, true)
  assert.deepEqual(ids(waiting.pinned), [])

  const resting = buildChatsView(scenario({ threads: {
    vue: thread('vue', 'web-app', 2),
    helper1: thread('helper1', 'web-app', 1, { parentThreadId: 'vue', isInternalSubagent: true }),
  } }).input)
  assert.deepEqual(ids(resting.pinned), ['vue', 'macos'])
  assert.ok(!ids(resting.running).includes('vue'))
})

test('a chat that finishes goes to Unread, pinned or not, and back to Pinned or Recent once read', () => {
  const finished = (unread) => buildChatsView(scenario({ threads: {
    vue: thread('vue', 'web-app', 1, { unread }),
    login: thread('login', 'web-app', 2, { unread }),
    helper1: thread('helper1', 'web-app', 1, { parentThreadId: 'vue', isInternalSubagent: true }),
  } }).input)
  const before = finished(true)
  assert.deepEqual(ids(before.unread), ['vue', 'login', 'release', 'rental', 'radar'])
  assert.deepEqual(ids(before.pinned), ['macos'])
  assert.deepEqual(sessionRows(before).slice(0, 7).map((entry) => entry.row.threadId), ['payments', 'weekly', 'vue', 'login', 'release', 'rental', 'radar'])
  const read = finished(false)
  assert.deepEqual(ids(read.unread), ['release', 'rental', 'radar'])
  assert.deepEqual(ids(read.pinned), ['vue', 'macos'])
  assert.equal(read.recent[0].threadId, 'login')
})

test('needs you lists the newest first, whether a request or a decision', () => {
  const view = buildChatsView(scenario({ decisions: { weekly: { title: 'Which day?', at: minutesAgo(1) } } }).input)
  assert.deepEqual(ids(view.needsYou), ['weekly', 'payments'])
})

test('a chat still replying is Running even with a decision open; a finished one with work in the background is Running too', () => {
  const view = buildChatsView(scenario({ threads: {
    weekly: thread('weekly', 'reports', 1, { inProgress: true }),
    login: thread('login', 'web-app', 60 * 5, { hasBackgroundTasks: true }),
  } }).input)
  assert.deepEqual(ids(view.needsYou), ['payments'])
  const running = Object.fromEntries(view.running.map((row) => [row.threadId, [row.state, row.detail]]))
  assert.deepEqual(running.weekly, ['working', ''])
  assert.deepEqual(running.login, ['background', 'Background task running'])
  assert.deepEqual(chatRowLine(view.running.find((row) => row.threadId === 'weekly'), NOW), { state: 'Working', tone: 'working', detail: '' })
})

test('a parent resting while its helper works is Running, and a helper waiting on Jo is listed as a helper of its parent', () => {
  const idleParent = buildChatsView(scenario({ threads: { vue: thread('vue', 'web-app', 2) }, liveSteps: { vue: '' } }).input)
  const vue = idleParent.running.find((row) => row.threadId === 'vue')
  assert.equal(vue.detail, 'Waiting on 1 helper')

  const askingHelper = buildChatsView(scenario({ pendingRequests: [
    { id: 3, method: 'item/fileChange/requestApproval', threadId: 'helper2', receivedAtIso: minutesAgo(1), params: {} },
  ] }).input)
  const helper = askingHelper.needsYou.find((row) => row.threadId === 'helper2')
  assert.deepEqual({ kind: helper.kind, parentTitle: helper.parentTitle, title: helper.title, state: helper.state }, { kind: 'helper', parentTitle: 'Chat vue', title: 'Scan src/server', state: 'needs_ok' })
})

test('newest first lists every read chat at rest under Recent and no folders', () => {
  const view = buildChatsView({ ...scenario().input, organize: 'newest' })
  assert.deepEqual(view.folders, [])
  assert.deepEqual(ids(view.unread), ['release', 'rental', 'radar'])
  assert.deepEqual(ids(view.recent), ['newsletters', 'login', 'blog', 'disk', 'apiDocs', 'css', 'invoice', 'retry', 'packing'])
})

/**
 * Recent's Show more: 25 chats at rest across 3 folders, an hour apart (c01 newest), two of them
 * unread, plus a pinned chat, one replying and one waiting on an approval. Recent lists the 23 read.
 */
function manyChats() {
  const folderOrder = ['web-app', 'home', 'reports']
  const resting = Array.from({ length: 25 }, (_, index) => {
    const id = `c${String(index + 1).padStart(2, '0')}`
    return thread(id, folderOrder[index % 3], 60 * (index + 1), { unread: id === 'c02' || id === 'c20' })
  })
  const all = [...resting, thread('pinned', 'home', 30), thread('replying', 'web-app', 1, { inProgress: true }), thread('waiting', 'reports', 5)]
  const activity = selectNotificationActivity({
    threads: all,
    threadSources: {},
    pendingRequests: [{ id: 7, method: 'item/commandExecution/requestApproval', threadId: 'waiting', receivedAtIso: minutesAgo(4), params: { command: 'npm test' } }],
    history: [],
    dismissedActivityByThreadId: {},
  })
  return {
    restingIds: resting.filter((entry) => !entry.unread).map((entry) => entry.id),
    allIds: all.map((entry) => entry.id),
    input: {
      chats: { activity, threads: all, liveSteps: {} },
      groups: folderOrder.map((projectName) => ({ projectName, threads: all.filter((entry) => entry.projectName === projectName) })),
      pinnedThreadIds: ['pinned'],
    },
  }
}

const listedIds = (view) => [...view.needsYou, ...view.unread, ...view.running, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)].map((row) => row.threadId)

test('Recent lists the 6 newest chats at rest; each Show more lists the next 10, then the last few', () => {
  const { restingIds, input } = manyChats()
  const first = buildChatsView(input)
  assert.deepEqual(ids(first.recent), restingIds.slice(0, 6))
  assert.deepEqual(first.recentPaging, { more: 17, fewer: false })

  const once = nextRecentLimit(RECENT_CHAT_LIMIT, 'more')
  const second = buildChatsView({ ...input, recentLimit: once })
  assert.deepEqual(ids(second.recent), restingIds.slice(0, 16), 'the next 10 newest, in order')
  assert.deepEqual(second.recentPaging, { more: 7, fewer: true })

  const third = buildChatsView({ ...input, recentLimit: nextRecentLimit(once, 'more') })
  assert.deepEqual(ids(third.recent), restingIds, 'the last 7, and no Show more after them')
  assert.deepEqual(third.recentPaging, { more: 0, fewer: true })
  assert.deepEqual(third.folders.map((folder) => folder.rows.length), [0, 0, 0])
})

test('Show fewer folds Recent back to its first 6 and gives the rest back to their folders', () => {
  const { input } = manyChats()
  const expanded = nextRecentLimit(nextRecentLimit(RECENT_CHAT_LIMIT, 'more'), 'more')
  assert.equal(nextRecentLimit(expanded, 'fewer'), RECENT_CHAT_LIMIT)
  assert.deepEqual(buildChatsView({ ...input, recentLimit: nextRecentLimit(expanded, 'fewer') }), buildChatsView(input))
})

test('however far Recent goes, each chat is listed once and folder counts still cover every chat', () => {
  const { allIds, input } = manyChats()
  const everyChat = {
    'web-app': { needsYou: 0, running: 1, unread: 0, total: 10 },
    home: { needsYou: 0, running: 0, unread: 2, total: 9 },
    reports: { needsYou: 1, running: 0, unread: 0, total: 9 },
  }
  for (const recentLimit of [6, 16, 26]) {
    const view = buildChatsView({ ...input, recentLimit })
    const listed = listedIds(view)
    assert.equal(new Set(listed).size, listed.length, `Recent of ${String(recentLimit)} lists twice: ${listed.filter((id, index) => listed.indexOf(id) !== index).join(', ')}`)
    assert.deepEqual([...listed].sort(), [...allIds].sort(), `Recent of ${String(recentLimit)} leaves out a chat`)
    assert.equal(view.folders.flatMap((folder) => folder.rows).length, view.recentPaging.more, 'the chats Show more can list are the ones in folders')
    assert.deepEqual(Object.fromEntries(view.folders.map((folder) => [folder.projectName, { ...folder.counts, total: folder.total }])), everyChat)
  }
})

test("the desktop sidebar's Sessions is one short list: needs you, unread, running, pinned, then the 6 latest, whatever Recent lists", () => {
  const { restingIds, input } = manyChats()
  const shortList = (view) => sessionRows(view).map((entry) => entry.row.threadId)
  const expected = ['waiting', 'c02', 'c20', 'replying', 'pinned', ...restingIds.slice(0, 6)]
  assert.deepEqual(shortList(buildChatsView(input)), expected)
  assert.deepEqual(shortList(buildChatsView({ ...input, recentLimit: nextRecentLimit(RECENT_CHAT_LIMIT, 'more') })), expected, 'Show more under Recent leaves it short')
  assert.deepEqual(shortList(buildChatsView({ ...input, organize: 'newest' })), expected, 'newest first, which lists every chat under Recent, too')
  assert.deepEqual(sessionRows(buildChatsView(input)).map((entry) => entry.pinnedIndex), [null, null, null, null, 0, null, null, null, null, null, null], 'only a pinned chat can be dragged among the pinned')
  const { input: twoPinned } = scenario({ input: { pinnedThreadIds: ['macos', 'login'] } })
  assert.deepEqual(sessionRows(buildChatsView(twoPinned)).filter((entry) => entry.pinnedIndex !== null).map((entry) => [entry.row.threadId, entry.pinnedIndex]), [['macos', 0], ['login', 1]])
})

test('newest first lists every read chat at rest under Recent, with no Show more or Show fewer', () => {
  const { restingIds, input } = manyChats()
  const view = buildChatsView({ ...input, organize: 'newest', recentLimit: nextRecentLimit(RECENT_CHAT_LIMIT, 'more') })
  assert.deepEqual(ids(view.recent), restingIds)
  assert.deepEqual(view.recentPaging, { more: 0, fewer: false })
})

test('filters keep the chats replying now, or the unread ones newest first with those read meanwhile', () => {
  const view = buildChatsView(scenario().input)
  assert.deepEqual(ids(filterChatRows(view, 'running')), ['vue'])
  assert.deepEqual(ids(filterChatRows(view, 'unread')), ['release', 'rental', 'radar'])
  assert.deepEqual(ids(filterChatRows(view, 'unread', new Set(['login']))), ['release', 'rental', 'login', 'radar'])
})

test('the line under a title uses Duet words with the time', () => {
  const at = minutesAgo(125)
  assert.deepEqual(chatRowLine({ state: 'needs_ok', detail: 'npm test', at }, NOW), { state: 'Needs input', tone: 'attention', detail: 'npm test' }, 'one word for an OK and an answer, as a task and its channel say it')
  assert.deepEqual(chatRowLine({ state: 'needs_answer', detail: 'Which day?', at }, NOW), { state: 'Needs input', tone: 'attention', detail: 'Which day?' })
  assert.deepEqual(chatRowLine({ state: 'decision', detail: 'Which car?', at }, NOW), { state: 'Needs input', tone: 'attention', detail: 'Which car?' })
  assert.deepEqual(chatRowLine({ state: 'working', detail: 'Running wc -l', at }, NOW), { state: 'Running wc -l', tone: 'working', detail: '' })
  assert.deepEqual(chatRowLine({ state: 'finished', detail: '', at }, NOW), { state: 'Finished 2 h ago', tone: 'quiet', detail: '' })
  assert.deepEqual(chatRowLine({ state: 'failed', detail: '', at }, NOW), { state: 'Failed 2 h ago', tone: 'danger', detail: '' })
  assert.deepEqual(chatRowLine({ state: 'finished', detail: '', at: minutesAgo(60 * 30) }, NOW), { state: 'Finished yesterday', tone: 'quiet', detail: '' })
  assert.deepEqual(
    [0.5, 12, 59, 60, 23 * 60 + 59, 24 * 60, 47 * 60, 48 * 60, 6 * 24 * 60].map((minutes) => formatTimeAgo(minutesAgo(minutes), NOW)),
    ['just now', '12 min ago', '59 min ago', '1 h ago', '23 h ago', 'yesterday', 'yesterday', '2 days ago', '6 days ago'],
  )
  assert.equal(formatTimeAgo(minutesAgo(10 * 24 * 60), NOW), 'on 2 Dec')
  assert.equal(formatTimeAgo('not a date', NOW), '')
})

test('reordering the pinned chats on show keeps the hidden ones where they were', () => {
  assert.deepEqual(mergeSubsetOrder(['a', 'b', 'c', 'd', 'e'], ['d', 'b', 'e']), ['a', 'd', 'c', 'b', 'e'])
  assert.deepEqual(mergeSubsetOrder(['a', 'b'], []), ['a', 'b'])
})

const { archivedChat, archiveUndoOffer, undoArchivePins } = await loadModule('../src/components/sidebar/archiveUndo.ts')
const { applyPinnedThreadIntent } = await loadModule('../src/utils/pinnedThreads.ts')

test('a chat archived with a swipe offers Undo, which brings it back pinned where it was', () => {
  const pinned = ['claude-a', 'claude-b', 'claude-c']
  const notPinned = archivedChat(1, 'claude-x', '  Draft the   December budget ', pinned)
  assert.deepEqual(archiveUndoOffer(notPinned), { id: 'archive:1', message: 'Archived “Draft the December budget”' })
  assert.equal(archiveUndoOffer(archivedChat(2, 'claude-y', '', pinned)).message, 'Chat archived')
  assert.notEqual(archiveUndoOffer(archivedChat(3, 'claude-x', 'Same', pinned)).id, archiveUndoOffer(archivedChat(4, 'claude-x', 'Same', pinned)).id, 'a second archive starts its own offer')
  assert.equal(archiveUndoOffer(null), null)
  assert.equal(undoArchivePins(notPinned, pinned), null, 'a chat that was not pinned comes back unpinned')

  // Undo pins it again as the server allows: PATCH adds a pin, a PUT may only reorder.
  const after = (archived, today) => {
    const steps = undoArchivePins(archived, today)
    const patched = applyPinnedThreadIntent(today, steps.pin)
    return { steps, order: steps.order ?? patched, sameMembers: steps.order === null || [...steps.order].sort().join() === [...patched].sort().join() }
  }
  const middle = archivedChat(5, 'claude-b', 'B', pinned)
  assert.deepEqual(after(middle, ['claude-a', 'claude-c']), { steps: { pin: { threadId: 'claude-b', pinned: true, beforeThreadId: 'claude-c' }, order: null }, order: ['claude-a', 'claude-b', 'claude-c'], sameMembers: true })
  const last = archivedChat(6, 'claude-c', 'C', pinned)
  const lastBack = after(last, ['claude-a', 'claude-b'])
  assert.deepEqual([lastBack.order, lastBack.sameMembers], [['claude-a', 'claude-b', 'claude-c'], true], 'the last comes back last: pinned, then moved')
  const first = archivedChat(7, 'claude-a', 'A', pinned)
  assert.deepEqual(after(first, ['claude-c']).order, ['claude-a', 'claude-c'], 'the chat it came before was unpinned meanwhile: before the next that is still there')
  assert.deepEqual(after(archivedChat(8, 'claude-b', 'B', pinned), []).steps, { pin: { threadId: 'claude-b', pinned: true }, order: null }, 'the only pin left')
})

test("the Chats tab's dot is amber while one of his chats needs Jo or the Mac can't run chats, orange for news in his own chats", () => {
  const channels = new Set(['channel-chat'])
  const dot = (fields) => chatsTabDot({ needsYou: [], unread: [], channelThreadIds: channels, healthProblems: 0, ...fields })
  assert.equal(dot({}), null)
  assert.equal(dot({ needsYou: ['a'] }), 'attention')
  assert.equal(dot({ healthProblems: 1, unread: ['b'] }), 'attention', 'Claude signed out outweighs news')
  assert.equal(dot({ unread: ['b'] }), 'unread')
  assert.equal(dot({ unread: ['channel-chat'] }), null, "a channel's chat with news shows on the Chat tab")
  assert.equal(dot({ needsYou: ['channel-chat'] }), null, "a channel's chat waiting on Jo is not in Chats, so it shows on the Chat tab")
  assert.equal(dot({ needsYou: ['channel-chat'], unread: ['b'] }), 'unread')
})

/** The scenario's channels as the channels list has them, and one whose chat isn't made yet. */
const CHANNELS = [
  { id: 'everything', threadId: 'everything' },
  { id: 'ch_trip', threadId: 'tripChannel' },
  { id: 'ch_new', threadId: null },
]

function liveChannels(changes) {
  const { input } = scenario(changes)
  return channelActivity(CHANNELS, input.chats, input.decisions)
}

test("a channel says where it lives what its chat is doing: its step while it works, what it needs while it waits on Jo, nothing at rest", () => {
  assert.deepEqual(liveChannels(), { everything: { state: 'working', label: 'Searching the web' } }, 'Everything replying says its step; Japan trip at rest and a channel with no chat yet say nothing')
  assert.deepEqual(liveChannels({ liveSteps: { everything: '' } }).everything, { state: 'working', label: 'Working' }, 'no step known yet')
  assert.deepEqual(liveChannels({ threads: { tripChannel: thread('tripChannel', 'trip', 1, { title: 'Japan trip', hasBackgroundTasks: true }) } }).ch_trip, { state: 'working', label: 'Background task running' })

  const approval = { id: 11, method: 'item/commandExecution/requestApproval', threadId: 'tripChannel', receivedAtIso: minutesAgo(1), params: { command: 'npm test' } }
  const question = { id: 12, method: 'item/tool/requestUserInput', threadId: 'everything', receivedAtIso: minutesAgo(1), params: { questions: [{ question: 'Which inbox should I clear first?' }] } }
  assert.deepEqual(liveChannels({ pendingRequests: [approval] }).ch_trip, { state: 'needs_ok', label: 'Needs input' })
  assert.deepEqual(liveChannels({ pendingRequests: [question] }).everything, { state: 'needs_answer', label: 'Needs input' }, 'a question outweighs its reply still running')
  assert.deepEqual(liveChannels({ decisions: { tripChannel: { title: 'Which car should I book?', at: minutesAgo(1) } } }).ch_trip, { state: 'needs_answer', label: 'Needs input' }, 'an open decision once its reply has ended')
  assert.deepEqual(liveChannels({ decisions: { everything: { title: 'Which card should I pay first?', at: minutesAgo(1) } } }).everything, { state: 'working', label: 'Searching the web' }, 'a decision posted mid-reply waits until the reply ends')

  // A channel resting while its helper works is at work, as the parent of a helper is in Chats.
  const threads = [thread('everything', 'home', 3, { title: 'Everything' }), thread('reader', 'home', 1, { title: 'Read the inbox', inProgress: true, parentThreadId: 'everything', isInternalSubagent: true })]
  const activity = selectNotificationActivity({ threads, threadSources: { reader: { isInternalSubagent: true, parentThreadId: 'everything' } }, pendingRequests: [], history: [], dismissedActivityByThreadId: {} })
  assert.deepEqual(channelActivity(CHANNELS, { activity, threads, liveSteps: {} }), { everything: { state: 'working', label: 'Waiting on 1 helper' } })
})

test("the Chat tab's dot is amber while a channel needs Jo, orange while the channel it opens has news, blue while a channel works, and none on the Chat tab", () => {
  const working = { state: 'working', label: 'Searching Gmail' }
  const asking = { state: 'needs_ok', label: 'Needs input' }
  const dot = (fields) => chatTabDot({ activity: {}, currentUnread: false, onChatTab: false, ...fields })
  assert.equal(dot({}), null)
  assert.equal(dot({ activity: { everything: working } }), 'working', 'Everything checking the mail while Jo is in Chats')
  assert.equal(dot({ activity: { everything: working, ch_trip: asking } }), 'attention', 'a channel waiting on Jo outweighs one at work')
  assert.equal(dot({ activity: { ch_trip: { state: 'needs_answer', label: 'Needs input' } }, currentUnread: true }), 'attention', 'and news')
  assert.equal(dot({ currentUnread: true }), 'unread')
  assert.equal(dot({ activity: { ch_trip: working }, currentUnread: true }), 'unread', 'news is for Jo to read; work elsewhere needs nothing from him')
  for (const fields of [{ activity: { everything: working } }, { activity: { ch_trip: asking } }, { currentUnread: true }]) {
    assert.equal(dot({ ...fields, onChatTab: true }), null, "on the Chat tab its channel says its own state, and the drawer the others'")
  }
})

test("a started task's own chat is never listed: it lives in its task, whatever it is doing; a chat that works on a task here is Jo's own and stays", () => {
  const taskChats = taskChatIds([
    { threadId: 'payments' },
    { threadId: 'newsletters' },
    { threadId: 'weekly' },
    { threadId: 'vue', runHere: true },
  ])
  assert.deepEqual([...taskChats].sort(), ['newsletters', 'payments', 'weekly'], 'worked on here, a chat is no task\'s own')
  const { threads, input } = scenario({ input: { taskThreadIds: [...taskChats] }, decisions: { weekly: { title: 'Which day should the weekly report go out?', at: minutesAgo(29) } } })
  const view = buildChatsView(input)
  const listed = [...view.needsYou, ...view.unread, ...view.running, ...view.pinned, ...view.recent, ...view.folders.flatMap((folder) => folder.rows)].map((row) => row.threadId)
  assert.deepEqual(listed.filter((id) => taskChats.has(id)), [], 'not while it needs Jo (payments), has a decision open (weekly) or rests (newsletters)')
  assert.ok(listed.includes('vue'), 'the chat working on a task here stays, pinned and running')
  assert.deepEqual([...listed].sort(), Object.keys(threads).filter((id) => !['everything', 'tripChannel', 'helper1', 'helper2', ...taskChats].includes(id)).sort())
  assert.equal(chatsTabDot({ needsYou: ['payments'], unread: ['newsletters'], channelThreadIds: new Set([...taskChats, 'everything']), healthProblems: 0 }), null, "a task's chat never marks the Chats tab: its task marks Tasks")
})

test("a link to a started task's own chat lands on the task, whose page holds the conversation; any other chat opens as itself", () => {
  const todos = [{ id: 'td-cars', threadId: 'claude-cars' }, { id: 'td-here', threadId: 'claude-jos-chat', runHere: true }]
  assert.deepEqual(taskLandingForChat('claude-cars', todos), { name: 'task', params: { todoId: 'td-cars' } })
  assert.equal(taskLandingForChat('claude-jos-chat', todos), null, 'worked on here: the chat is Jo\'s own')
  assert.equal(taskLandingForChat('claude-other', todos), null)
  const app = readFileSync(fileURLToPath(new URL('../src/App.vue', import.meta.url)), 'utf8')
  assert.match(app, /name === 'thread' \? taskLandingForChat\(/u, '#/thread/<id> is redirected')
  assert.match(app, /note: 'Its conversation goes to Archive'/u, 'the ⋯ says where its conversation goes')
  assert.doesNotMatch(app, /label: 'Open chat'/u, 'and has no chat to open apart: the page shows it')
})
