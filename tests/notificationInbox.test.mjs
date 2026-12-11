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

const {
  buildInbox,
  inboxLatestUpdate,
  readLiveStep,
  searchInbox,
  selectNotificationActivity,
  selectPinnedActivity,
} = await loadModule('../src/utils/notificationActivity.ts')

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
/** Older than the two days a read chat waits in Ready for review. */
const DAYS_AGO = 3 * 24 * 60

function thread(id, overrides = {}) {
  return {
    id,
    title: `Chat ${id}`,
    projectName: 'demo-app',
    cwd: '/work/demo-app',
    hasWorktree: false,
    createdAtIso: minutesAgo(600),
    updatedAtIso: minutesAgo(30),
    preview: `First prompt of ${id}`,
    unread: false,
    inProgress: false,
    ...overrides,
  }
}

function historyItem(id, threadId, overrides = {}) {
  return { id, threadId, turnId: `turn-${id}`, status: 'completed', title: `History ${id}`, body: `Outcome of ${threadId}`, completedAt: minutesAgo(20), readAt: minutesAgo(10), ...overrides }
}

function inboxFor(input, options = {}) {
  const activity = selectNotificationActivity({ boardAttention: [], history: [], dismissedActivityByThreadId: {}, ...input })
  const pinnedThreads = (input.pinnedThreadIds ?? []).map((id) => input.threads.find((row) => row.id === id)).filter(Boolean)
  return buildInbox({
    activity,
    filter: options.filter ?? 'all',
    threads: input.threads,
    boardActivity: input.boardActivity,
    boardAttention: input.boardAttention ?? [],
    pinned: selectPinnedActivity(activity, pinnedThreads),
    liveSteps: options.liveSteps,
    earlierLimit: options.earlierLimit ?? 10,
    now: NOW,
    doneAtByThreadId: input.doneAtByThreadId,
    todos: input.todos,
    latestByThreadId: input.latestByThreadId,
    lookedUpOutcomes: input.lookedUpOutcomes,
  })
}

const section = (sections, id) => sections.find((entry) => entry.id === id)
const titles = (sections, id) => section(sections, id)?.rows.map((row) => row.title) ?? []
const rowFor = (sections, title) => sections.flatMap((entry) => entry.rows).find((row) => row.title === title)

test('the latest update is live state, then the outcome, then the preview', () => {
  assert.equal(inboxLatestUpdate({ live: 'Which cutoff?', outcome: 'Done earlier.', preview: 'first prompt' }), 'Which cutoff?')
  assert.equal(inboxLatestUpdate({ live: '  ', outcome: 'Shipped  the\nfix.', preview: 'first prompt' }), 'Shipped the fix.')
  assert.equal(inboxLatestUpdate({ outcome: '', preview: 'first prompt' }), 'first prompt')
  assert.equal(inboxLatestUpdate({}), '')
})

test('the latest update never just repeats the title', () => {
  assert.equal(inboxLatestUpdate({ preview: 'Fix the  login bug', title: 'Fix the login bug' }), '')
  assert.equal(inboxLatestUpdate({ outcome: 'Fixed it.', preview: 'Fix the login bug', title: 'Fix the login bug' }), 'Fixed it.')
  const sections = inboxFor({ threads: [thread('untitled', { title: '', preview: 'Summarise my inbox', inProgress: true })] })
  const row = section(sections, 'working').rows[0]
  assert.deepEqual([row.title, row.update], ['Summarise my inbox', ''], 'an untitled chat is named after its preview, so the line stays empty')
})

test("the server's no-text stand-ins never count as an outcome", () => {
  assert.equal(inboxLatestUpdate({ outcome: 'Codex finished responding', preview: 'Fix the login bug' }), 'Fix the login bug')
  assert.equal(inboxLatestUpdate({ outcome: 'Turn failed', preview: '' }), '')
})

test('a live notification names the step a reply is on', () => {
  const started = (item, threadId = 'chat') => readLiveStep({ method: 'item/started', params: { threadId, turnId: 't', item } })
  assert.deepEqual(readLiveStep({ method: 'turn/started', params: { threadId: 'chat', turn: { id: 't' } } }), { threadId: 'chat', step: 'Thinking' })
  assert.deepEqual(readLiveStep({ method: 'turn/completed', params: { threadId: 'chat', turn: { id: 't' } } }), { threadId: 'chat', step: '' }, 'a finished turn clears the step')
  assert.equal(started({ type: 'commandExecution', command: "/bin/zsh -lc 'cd app && npm test | tail -5'" }).step, 'Running npm test')
  assert.equal(started({ type: 'commandExecution', command: 'git status --short' }).step, 'Running git status --short')
  assert.equal(started({ type: 'commandExecution', command: '' }).step, 'Running a command')
  assert.match(started({ type: 'commandExecution', command: `node ${'x'.repeat(80)}` }).step, /^Running node x+…$/u, 'a long command is cut short')
  assert.equal(started({ type: 'fileChange', changes: [{ path: '/work/app/src/App.vue', kind: 'update' }] }).step, 'Editing App.vue')
  assert.equal(started({ type: 'fileChange', changes: [] }).step, 'Editing files')
  assert.equal(started({ type: 'webSearch', query: 'vue', action: { type: 'search', query: 'vue' } }).step, 'Searching the web')
  assert.equal(started({ type: 'webSearch', query: 'https://x.test', action: { type: 'openPage', url: 'https://x.test' } }).step, 'Reading a page')
  assert.equal(started({ type: 'mcpToolCall', server: 'src/utils/time.ts', tool: 'Read file' }).step, 'Reading time.ts', "Claude's Read tool")
  assert.equal(started({ type: 'mcpToolCall', server: 'gmail', tool: 'search_threads' }).step, 'Using gmail')
  assert.equal(started({ type: 'reasoning' }).step, 'Thinking')
  assert.equal(started({ type: 'agentMessage', text: '' }).step, 'Writing a reply')
  assert.equal(started({ type: 'userMessage' }), null, 'an item that is not a step keeps the last one')
  assert.equal(readLiveStep({ method: 'item/agentMessage/delta', params: { threadId: 'chat', delta: 'Hi' } }), null)
  assert.equal(readLiveStep({ method: 'turn/started', params: {} }), null, 'no chat, no step')
})

test('each pinned chat gets one kind, checked in order', () => {
  const threads = [
    thread('waiting', { inProgress: true, unread: true }),
    thread('running', { inProgress: true }),
    thread('background', { hasBackgroundTasks: true }),
    thread('lead', {}),
    thread('helper', { parentThreadId: 'lead', isInternalSubagent: true, inProgress: true }),
    thread('failed', { unread: true }),
    thread('unread', { unread: true }),
    thread('idle', {}),
  ]
  const activity = selectNotificationActivity({
    threads,
    boardAttention: [],
    pendingRequests: [{ id: 1, method: 'item/commandExecution/requestApproval', threadId: 'waiting', receivedAtIso: minutesAgo(2) }],
    history: [historyItem('h-failed', 'failed', { status: 'failed', completedAt: minutesAgo(40) })],
    dismissedActivityByThreadId: {},
  })
  const pinned = selectPinnedActivity(activity, threads.filter((row) => row.id !== 'helper'))
  assert.deepEqual(Object.fromEntries(pinned.map((row) => [row.thread.id, row.kind])), {
    waiting: 'waiting',
    running: 'running',
    background: 'background',
    lead: 'running',
    failed: 'attention',
    unread: 'unread',
    idle: 'idle',
  })
  assert.equal(pinned.find((row) => row.thread.id === 'failed').activityAt, minutesAgo(40), 'an attention row is dated by its notification')
  assert.equal(pinned.find((row) => row.thread.id === 'idle').activityAt, minutesAgo(30))
})

test('the inbox groups run To do, Needs you, Working, Ready for review, Pinned, Earlier, Done', () => {
  const threads = [
    thread('approve', { title: 'Approve migration', inProgress: true, updatedAtIso: minutesAgo(3) }),
    thread('ask', { title: 'Pick a cutoff', inProgress: true, updatedAtIso: minutesAgo(2) }),
    thread('build', { title: 'Nightly build', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('fresh', { title: 'Fresh result', unread: true, updatedAtIso: minutesAgo(12) }),
    thread('pinned', { title: 'Pinned chat', updatedAtIso: minutesAgo(200) }),
    thread('old', { title: 'Old chat', updatedAtIso: minutesAgo(DAYS_AGO) }),
  ]
  const sections = inboxFor({
    threads,
    pinnedThreadIds: ['pinned'],
    pendingRequests: [
      { id: 1, method: 'item/commandExecution/requestApproval', threadId: 'approve', receivedAtIso: minutesAgo(3), params: { threadId: 'approve', reason: 'Run the migration on staging.' } },
      { id: 2, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(2), params: { threadId: 'ask', questions: [{ id: 'q', question: 'Which cutoff should I use?' }] } },
    ],
  }, { liveSteps: { build: 'Running npm test' } })

  assert.deepEqual(sections.map((entry) => entry.id), ['todo', 'needs_you', 'working', 'ready', 'pinned', 'earlier', 'done'])
  assert.deepEqual(titles(sections, 'needs_you'), ['Approve migration', 'Pick a cutoff'])
  assert.deepEqual(titles(sections, 'working'), ['Nightly build'])
  assert.deepEqual(titles(sections, 'ready'), ['Fresh result'])
  assert.deepEqual(titles(sections, 'pinned'), ['Pinned chat'])
  assert.deepEqual(titles(sections, 'earlier'), ['Old chat'])

  const approve = rowFor(sections, 'Approve migration')
  assert.deepEqual([approve.state, approve.stateLabel, approve.update], ['needs_ok', 'Needs your OK', 'Run the migration on staging.'])
  const ask = rowFor(sections, 'Pick a cutoff')
  assert.deepEqual([ask.state, ask.stateLabel, ask.update], ['needs_answer', 'Answer needed', 'Which cutoff should I use?'])
  const build = rowFor(sections, 'Nightly build')
  assert.deepEqual([build.state, build.stateLabel, build.update], ['working', 'Working', 'Running npm test'])
  assert.equal(build.item, undefined, 'a live row has no row actions')
  const fresh = rowFor(sections, 'Fresh result')
  assert.deepEqual([fresh.state, fresh.stateLabel, fresh.unread], ['ready', 'Ready for review', true])
  const old = rowFor(sections, 'Old chat')
  assert.deepEqual([old.state, old.stateLabel, old.unread], ['finished', 'Finished', false], 'never marked done, and past the review window')
  assert.ok(old.item, 'a finished row has row actions')
  assert.equal(approve.requestId, 1, 'a Needs-you row knows the request it can answer')
})

test('a chat with an outcome shows it on every row instead of its first prompt', () => {
  const threads = [
    thread('pinned', { title: 'Pinned chat' }),
    thread('unread', { title: 'Unread chat', unread: true, updatedAtIso: minutesAgo(5) }),
    thread('read', { title: 'Read chat', updatedAtIso: minutesAgo(15) }),
    thread('quiet', { title: 'No outcome', updatedAtIso: minutesAgo(16) }),
    thread('placeholder', { title: 'Placeholder outcome', updatedAtIso: minutesAgo(17) }),
  ]
  const history = [
    historyItem('h-pinned', 'pinned', { body: 'Pinned **outcome**.' }),
    // Older than the chat's last activity, so the chat row wins Recent, but its text is still the outcome.
    historyItem('h-unread-old', 'unread', { body: 'Older outcome.', completedAt: minutesAgo(60) }),
    historyItem('h-unread', 'unread', { body: 'Newest outcome.', completedAt: minutesAgo(50) }),
    historyItem('h-read', 'read', { body: 'Read outcome.', completedAt: minutesAgo(15) }),
    historyItem('h-placeholder', 'placeholder', { body: 'Codex finished responding', completedAt: minutesAgo(17) }),
  ]
  const sections = inboxFor({ threads, history, pinnedThreadIds: ['pinned'] })
  assert.equal(rowFor(sections, 'Pinned chat').update, 'Pinned outcome.', 'markdown is flattened')
  assert.equal(rowFor(sections, 'Unread chat').update, 'Newest outcome.')
  assert.equal(rowFor(sections, 'Read chat').update, 'Read outcome.')
  assert.equal(rowFor(sections, 'No outcome').update, '', 'a finished chat with no known reply shows no line, not its first prompt')
  assert.equal(rowFor(sections, 'Placeholder outcome').update, '', 'nor does one whose reply had no text')
})

test('working rows say what the reply is doing, or what it waits on', () => {
  const threads = [
    thread('stepping', { title: 'Has a step', inProgress: true }),
    thread('fresh-turn', { title: 'No step yet', inProgress: true }),
    thread('background', { title: 'Background job', hasBackgroundTasks: true }),
    thread('lead', { title: 'Lead chat' }),
    thread('helper', { title: 'Helper', parentThreadId: 'lead', isInternalSubagent: true, inProgress: true }),
  ]
  const history = [historyItem('h-fresh', 'fresh-turn', { body: 'Last reply.' }), historyItem('h-bg', 'background', { body: 'Reply text.' })]
  const sections = inboxFor({ threads, history }, { liveSteps: { stepping: 'Editing App.vue', background: 'Thinking' } })
  assert.deepEqual(titles(sections, 'working'), ['Has a step', 'No step yet', 'Background job', 'Lead chat'])
  assert.equal(rowFor(sections, 'Has a step').update, 'Editing App.vue')
  assert.equal(rowFor(sections, 'No step yet').update, 'Last reply.', 'without a live step the last outcome stands in')
  assert.equal(rowFor(sections, 'Background job').update, 'Background task running', 'a finished reply ignores a stale step')
  assert.equal(rowFor(sections, 'Lead chat').update, 'Waiting on 1 helper')
  assert.equal(rowFor(sections, 'Helper'), undefined, 'helpers are listed under their lead, not as rows')
})

test('board work stays in Working with its own state, and board questions need you', () => {
  const threads = [thread('lead-1', { title: 'Lead one', inProgress: true }), thread('lead-2', { title: 'Lead two' })]
  const boardActivity = [
    { boardId: 'b', featureId: 'f1', threadId: 'lead-1', title: 'Build search', boardName: 'Product build', status: 'running', updatedAtIso: minutesAgo(2), summary: 'Indexing pages.' },
    { boardId: 'b', featureId: 'f2', threadId: 'lead-2', title: 'Build export', boardName: 'Product build', status: 'blocked', updatedAtIso: minutesAgo(9), summary: 'Tests fail on CI.' },
    { boardId: 'b', featureId: 'f3', threadId: '', title: 'Plan billing', boardName: 'Product build', status: 'needs_input', updatedAtIso: minutesAgo(9), summary: '' },
  ]
  const boardAttention = [{ questionId: 'q1', boardId: 'b', featureId: 'f3', title: 'Pick a plan', prompt: 'Monthly or yearly?', createdAtIso: minutesAgo(4) }]
  const sections = inboxFor({ threads, boardActivity, boardAttention }, { liveSteps: { 'lead-1': 'Running npm test' } })
  const question = rowFor(sections, 'Pick a plan')
  assert.deepEqual([question.state, question.context, question.update, question.target.kind], ['needs_answer', 'Product build', 'Monthly or yearly?', 'board_question'])
  const running = rowFor(sections, 'Build search')
  assert.deepEqual([running.state, running.context, running.update, running.target.kind], ['working', 'Product build', 'Running npm test', 'board_work'])
  const blocked = rowFor(sections, 'Build export')
  assert.deepEqual([blocked.state, blocked.stateLabel, blocked.update], ['failed', 'Blocked', 'Tests fail on CI.'])
  assert.equal(rowFor(sections, 'Approve migration'), undefined)
  assert.deepEqual(titles(sections, 'working'), ['Build search', 'Build export'])
  assert.equal(rowFor(sections, 'Lead one'), undefined, 'a board Lead is listed once, as its feature')

  const followUp = inboxFor({ threads, boardActivity: [{ ...boardActivity[0], runKind: 'follow_up' }] })
  assert.deepEqual([rowFor(followUp, 'Build search').state, rowFor(followUp, 'Build search').stateLabel], ['working', 'Conversation'], 'a Lead answering a follow-up says so, as the desktop panel did')
})

test('a chat shows once, except a pinned chat that needs you', () => {
  const threads = [
    thread('pinned-waiting', { title: 'Pinned and waiting', inProgress: true }),
    thread('lead', { title: 'Lead with unread news' }),
    thread('helper', { parentThreadId: 'lead', isInternalSubagent: true, inProgress: true }),
  ]
  const sections = inboxFor({
    threads,
    pinnedThreadIds: ['pinned-waiting'],
    pendingRequests: [{ id: 1, method: 'item/tool/requestUserInput', threadId: 'pinned-waiting', receivedAtIso: minutesAgo(1), params: { threadId: 'pinned-waiting', questions: [{ id: 'q', question: 'Ship it?' }] } }],
    history: [historyItem('h-lead', 'lead', { readAt: null, completedAt: minutesAgo(5) })],
  })
  assert.deepEqual(titles(sections, 'needs_you'), ['Pinned and waiting'])
  assert.deepEqual(titles(sections, 'pinned'), ['Pinned and waiting'])
  const pinnedRow = section(sections, 'pinned').rows[0]
  assert.deepEqual([pinnedRow.state, pinnedRow.update], ['needs_answer', 'Ship it?'])
  assert.deepEqual(titles(sections, 'working'), ['Lead with unread news'])
  assert.deepEqual(titles(sections, 'ready'), [], 'a working lead is not also ready for review')
})

test('a finished chat stays ready for review once read, until it is marked done', () => {
  const threads = [thread('news', { title: 'Has news', updatedAtIso: minutesAgo(5) }), thread('seen', { title: 'Seen in chat', updatedAtIso: minutesAgo(6) })]
  const history = [
    historyItem('h-news', 'news', { readAt: null, completedAt: minutesAgo(5) }),
    historyItem('h-seen', 'seen', { readAt: null, completedAt: minutesAgo(6) }),
  ]
  const sections = inboxFor({ threads, history, readAtByThreadId: { seen: minutesAgo(1) } })
  assert.deepEqual(titles(sections, 'ready'), ['Has news', 'Seen in chat'])
  assert.deepEqual([rowFor(sections, 'Has news').unread, rowFor(sections, 'Seen in chat').unread], [true, false], 'read in its chat after it finished, so it is read')
  assert.equal(rowFor(sections, 'Seen in chat').doneAction, 'mark_done')

  const marked = inboxFor({ threads, history, readAtByThreadId: { seen: minutesAgo(1) }, doneAtByThreadId: { seen: minutesAgo(1) } })
  assert.deepEqual(titles(marked, 'ready'), ['Has news'])
  assert.deepEqual(titles(marked, 'done'), ['Seen in chat'])
  assert.deepEqual([rowFor(marked, 'Seen in chat').state, rowFor(marked, 'Seen in chat').doneAction], ['done', 'mark_not_done'])
})

test('Earlier shows read activity up to its limit and counts the rest', () => {
  const threads = Array.from({ length: 8 }, (_, index) => thread(`t${index}`, { title: `Chat ${index}`, updatedAtIso: minutesAgo(DAYS_AGO + index) }))
  const sections = inboxFor({ threads }, { earlierLimit: 3 })
  const earlier = section(sections, 'earlier')
  assert.deepEqual(earlier.rows.map((row) => row.title), ['Chat 0', 'Chat 1', 'Chat 2'])
  assert.equal(earlier.total, 8)
})

test('a failed reply is red wherever it lands', () => {
  const threads = [thread('broke', { title: 'Broke', unread: true, updatedAtIso: minutesAgo(5) }), thread('old-break', { title: 'Old break', updatedAtIso: minutesAgo(50) })]
  const history = [
    historyItem('h-broke', 'broke', { status: 'failed', body: 'Build failed on step 3.', readAt: null, completedAt: minutesAgo(5) }),
    historyItem('h-old', 'old-break', { status: 'failed', body: 'Timed out.', completedAt: minutesAgo(50) }),
  ]
  const sections = inboxFor({ threads, history })
  assert.deepEqual([rowFor(sections, 'Broke').state, rowFor(sections, 'Broke').update], ['failed', 'Build failed on step 3.'])
  assert.deepEqual([rowFor(sections, 'Old break').state, rowFor(sections, 'Old break').stateLabel], ['failed', 'Failed'])
})

test('the Unread filter shows what needs you and everything unread, pinned chats too', () => {
  const threads = [
    thread('ask', { title: 'Asks', inProgress: true }),
    thread('pinned', { title: 'Pinned unread', unread: true, updatedAtIso: minutesAgo(4) }),
    thread('fresh', { title: 'Fresh', unread: true, updatedAtIso: minutesAgo(8) }),
    thread('old', { title: 'Old', updatedAtIso: minutesAgo(80) }),
  ]
  const sections = inboxFor({
    threads,
    pinnedThreadIds: ['pinned'],
    pendingRequests: [{ id: 1, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(1) }],
  }, { filter: 'unread' })
  assert.deepEqual(sections.map((entry) => entry.id), ['needs_you', 'ready'])
  assert.deepEqual(titles(sections, 'needs_you'), ['Asks'])
  assert.deepEqual(titles(sections, 'ready'), ['Pinned unread', 'Fresh'])
})

// --- Done chats, to-dos, latest replies and search ----------------------------------

/** Noon on the day `offset` days from NOW, on this machine's calendar, as due dates are kept. */
const dayAt = (offset) => { const now = new Date(NOW); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12).toISOString() }

function todo(id, overrides = {}) {
  return {
    id,
    text: `To-do ${id}`,
    note: null,
    createdAtIso: minutesAgo(60),
    updatedAtIso: minutesAgo(60),
    completedAtIso: null,
    threadId: null,
    cwd: null,
    dueAtIso: null,
    ...overrides,
  }
}

test('marking a chat done moves it to Done; a newer reply brings it back', () => {
  const threads = [thread('a', { title: 'Alpha', updatedAtIso: minutesAgo(30) }), thread('b', { title: 'Beta', updatedAtIso: minutesAgo(40) })]
  const open = inboxFor({ threads })
  assert.deepEqual(titles(open, 'ready'), ['Alpha', 'Beta'])
  assert.deepEqual(titles(open, 'done'), [])

  const done = inboxFor({ threads, doneAtByThreadId: { a: minutesAgo(20), b: minutesAgo(10) } })
  assert.deepEqual(titles(done, 'ready'), [])
  assert.deepEqual(titles(done, 'done'), ['Beta', 'Alpha'], 'newest done first')

  const revived = inboxFor({ threads: [thread('a', { title: 'Alpha', updatedAtIso: minutesAgo(5) }), threads[1]], doneAtByThreadId: { a: minutesAgo(20), b: minutesAgo(10) } })
  assert.deepEqual(titles(revived, 'ready'), ['Alpha'])
  assert.equal(rowFor(revived, 'Alpha').doneAction, 'mark_done')
  assert.deepEqual(titles(revived, 'done'), ['Beta'])
})

test('a running or waiting chat is live whatever its done mark says', () => {
  const threads = [thread('run', { title: 'Running', inProgress: true }), thread('ask', { title: 'Asking', inProgress: true })]
  const sections = inboxFor({
    threads,
    doneAtByThreadId: { run: minutesAgo(1), ask: minutesAgo(1) },
    pendingRequests: [{ id: 7, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(2) }],
  })
  assert.deepEqual(titles(sections, 'working'), ['Running'])
  assert.deepEqual(titles(sections, 'needs_you'), ['Asking'])
  assert.deepEqual(titles(sections, 'done'), [])
  assert.equal(rowFor(sections, 'Running').doneAction, undefined, 'a live row cannot be marked done')
})

test('a done chat leaves the Unread tab and a done pinned chat says so', () => {
  const threads = [thread('news', { title: 'News', unread: true, updatedAtIso: minutesAgo(8) }), thread('pin', { title: 'Pinned', updatedAtIso: minutesAgo(9) })]
  const doneAtByThreadId = { news: minutesAgo(2), pin: minutesAgo(2) }
  assert.deepEqual(titles(inboxFor({ threads, doneAtByThreadId }, { filter: 'unread' }), 'ready'), [])
  const pinned = section(inboxFor({ threads, pinnedThreadIds: ['pin'], doneAtByThreadId }), 'pinned').rows[0]
  assert.deepEqual([pinned.state, pinned.doneAction], ['done', 'mark_not_done'])
  const openPinned = section(inboxFor({ threads, pinnedThreadIds: ['pin'] }), 'pinned').rows[0]
  assert.deepEqual([openPinned.state, openPinned.doneAction], ['ready', 'mark_done'])
})

test('board notifications are never marked done and leave Ready once read', () => {
  const board = { id: 'pb1', kind: 'completed', boardId: 'b', featureId: 'f', threadId: '', occurredAt: minutesAgo(15) }
  const sections = inboxFor({
    threads: [],
    history: [historyItem('h-board', 'board:b:f', { projectBoard: board, completedAt: minutesAgo(15), readAt: minutesAgo(5) })],
  })
  const boardRow = section(sections, 'earlier').rows[0]
  assert.ok(boardRow, 'a read board notification is Earlier')
  assert.equal(boardRow.doneAction, undefined)
})

// --- To-dos ----------------------------------------------------------------------

test('the To do group leads with overdue, then the soonest due, then the newest undated', () => {
  const todos = [
    todo('undated-old', { createdAtIso: minutesAgo(300) }),
    todo('next-week', { dueAtIso: dayAt(6) }),
    todo('overdue', { dueAtIso: dayAt(-2) }),
    todo('undated-new', { createdAtIso: minutesAgo(5) }),
    todo('tomorrow', { dueAtIso: dayAt(1) }),
    todo('done', { completedAtIso: minutesAgo(3), dueAtIso: dayAt(-3) }),
  ]
  const sections = inboxFor({ threads: [], todos })
  assert.equal(sections[0].id, 'todo', 'To do is the first group')
  assert.deepEqual(titles(sections, 'todo'), ['To-do overdue', 'To-do tomorrow', 'To-do next-week', 'To-do undated-new', 'To-do undated-old'])
  const overdue = rowFor(sections, 'To-do overdue')
  assert.deepEqual([overdue.state, overdue.todo.due.label, overdue.todo.due.overdue, overdue.todo.started, overdue.at], ['todo', 'Overdue', true, false, ''])
  assert.deepEqual(titles(sections, 'done'), ['To-do done'], 'a ticked-off to-do folds into Done')
  assert.equal(rowFor(sections, 'To-do done').todo.due, null)
})

test('a started to-do shows its chat live and stands for it in the other groups', () => {
  const threads = [
    thread('run', { title: 'Run chat', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('ask', { title: 'Ask chat', inProgress: true, updatedAtIso: minutesAgo(2) }),
    thread('fin', { title: 'Finished chat', updatedAtIso: minutesAgo(15) }),
    thread('closed', { title: 'Closed chat', updatedAtIso: minutesAgo(25) }),
  ]
  const todos = [
    todo('t-run', { text: 'Run the tests', threadId: 'run' }),
    todo('t-ask', { text: 'Pick a plan', threadId: 'ask' }),
    todo('t-fin', { text: 'Write the report', threadId: 'fin' }),
    todo('t-closed', { text: 'Close the loop', threadId: 'closed', completedAtIso: minutesAgo(4) }),
    todo('t-lost', { text: 'Chat not loaded', threadId: 'elsewhere' }),
  ]
  const sections = inboxFor({
    threads,
    todos,
    history: [historyItem('h-fin', 'fin', { body: 'Report written.', completedAt: minutesAgo(15) })],
    pendingRequests: [{ id: 9, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(2), params: { threadId: 'ask', questions: [{ id: 'q', question: 'Team or Enterprise?' }] } }],
    doneAtByThreadId: { closed: minutesAgo(4) },
  }, { liveSteps: { run: 'Running npm test' } })

  const state = (title) => { const found = rowFor(sections, title); return [found.state, found.stateLabel, found.update] }
  assert.deepEqual(state('Run the tests'), ['working', 'Working', 'Running npm test'])
  assert.deepEqual(state('Pick a plan'), ['needs_answer', 'Answer needed', 'Team or Enterprise?'])
  assert.equal(rowFor(sections, 'Pick a plan').requestId, 9)
  assert.deepEqual(state('Write the report'), ['ready', 'Ready for review', 'Report written.'])
  assert.deepEqual(state('Chat not loaded'), ['started', 'Started', ''])
  assert.equal(rowFor(sections, 'Run the tests').todo.started, true)

  assert.deepEqual(titles(sections, 'working'), [], 'the to-do stands for its running chat')
  assert.deepEqual(titles(sections, 'ready'), [])
  assert.deepEqual(titles(sections, 'needs_you'), ['Ask chat'], 'a chat that needs you is listed there too')
  assert.deepEqual(titles(sections, 'done'), ['Close the loop'], 'a ticked-off to-do stands for its done chat')
})

test('a started to-do whose chat was marked done says Done until it is ticked off', () => {
  const sections = inboxFor({ threads: [thread('c', { updatedAtIso: minutesAgo(30) })], todos: [todo('t', { text: 'Ship it', threadId: 'c' })], doneAtByThreadId: { c: minutesAgo(10) } })
  assert.deepEqual(titles(sections, 'todo'), ['Ship it'])
  assert.equal(rowFor(sections, 'Ship it').state, 'done')
  assert.deepEqual(titles(sections, 'done'), [], 'its chat is not listed on its own')
})

test("a chat's latest reply from the server is its update line unless the push history is newer", () => {
  const threads = [
    thread('fresh', { title: 'Fresh', updatedAtIso: minutesAgo(5) }),
    thread('stale', { title: 'Stale', updatedAtIso: minutesAgo(6) }),
    thread('only', { title: 'Only latest', updatedAtIso: minutesAgo(7) }),
    thread('none', { title: 'Nothing', updatedAtIso: minutesAgo(8) }),
  ]
  const sections = inboxFor({
    threads,
    history: [
      historyItem('h-fresh', 'fresh', { body: 'Old push text.', completedAt: minutesAgo(30) }),
      historyItem('h-stale', 'stale', { body: 'Newer push text.', completedAt: minutesAgo(6) }),
    ],
    latestByThreadId: {
      fresh: { body: 'The **newest** reply.', completedAt: minutesAgo(5) },
      stale: { body: 'An older reply.', completedAt: minutesAgo(40) },
      only: { body: 'Only the server knows.', completedAt: minutesAgo(7) },
    },
  })
  assert.equal(rowFor(sections, 'Fresh').update, 'The newest reply.')
  assert.equal(rowFor(sections, 'Stale').update, 'Newer push text.')
  assert.equal(rowFor(sections, 'Only latest').update, 'Only the server knows.')
  assert.equal(rowFor(sections, 'Nothing').update, '', 'without either the line stays empty: the first prompt is not news')
})

test('a looked-up last reply fills in after live state, the latest reply and the push text, never the first prompt', () => {
  const threads = [
    thread('live', { title: 'Live chat', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('latest', { title: 'Latest reply', updatedAtIso: minutesAgo(5) }),
    thread('pushed', { title: 'Pushed', updatedAtIso: minutesAgo(6) }),
    thread('stand-in', { title: 'Stand-in', updatedAtIso: minutesAgo(7) }),
    thread('elsewhere', { title: 'Run elsewhere', updatedAtIso: minutesAgo(8) }),
    thread('unknown', { title: 'Never answered', updatedAtIso: minutesAgo(9) }),
    thread('old', { title: 'Old chat', updatedAtIso: minutesAgo(DAYS_AGO) }),
    thread('done', { title: 'Done chat', updatedAtIso: minutesAgo(30) }),
    thread('pin', { title: 'Pinned chat', updatedAtIso: minutesAgo(40) }),
    thread('todo-chat', { title: 'To-do chat', updatedAtIso: minutesAgo(50) }),
  ]
  const lookedUp = (body) => ({ body, completedAt: minutesAgo(60) })
  const lookedUpOutcomes = Object.fromEntries(['live', 'latest', 'pushed', 'stand-in', 'old', 'done', 'pin', 'todo-chat', 'lost'].map((id) => [id, lookedUp(`Looked up for ${id}.`)]))
  lookedUpOutcomes.elsewhere = lookedUp('**Shipped** the `fix`.')
  const sections = inboxFor({
    threads,
    history: [
      historyItem('h-pushed', 'pushed', { body: 'Push text.', completedAt: minutesAgo(6) }),
      historyItem('h-stand-in', 'stand-in', { body: 'Codex finished responding', completedAt: minutesAgo(7) }),
    ],
    latestByThreadId: { latest: { body: 'The latest reply.', completedAt: minutesAgo(5) } },
    lookedUpOutcomes,
    pinnedThreadIds: ['pin'],
    doneAtByThreadId: { done: minutesAgo(20) },
    todos: [todo('t1', { text: 'Write it up', threadId: 'todo-chat' }), todo('t2', { text: 'Not loaded', threadId: 'lost' })],
  }, { liveSteps: { live: 'Running npm test' } })
  const line = (title) => rowFor(sections, title).update
  assert.equal(line('Live chat'), 'Running npm test')
  assert.equal(line('Latest reply'), 'The latest reply.')
  assert.equal(line('Pushed'), 'Push text.')
  assert.equal(line('Stand-in'), 'Looked up for stand-in.', "the server's no-text stand-in is no outcome")
  assert.equal(line('Run elsewhere'), 'Shipped the fix.', 'markdown is flattened')
  assert.equal(line('Never answered'), '', 'a chat the lookup knows nothing about shows no line, not its first prompt')
  assert.deepEqual(['Old chat', 'Done chat', 'Pinned chat', 'Write it up', 'Not loaded'].map(line),
    ['Looked up for old.', 'Looked up for done.', 'Looked up for pin.', 'Looked up for todo-chat.', 'Looked up for lost.'], 'Earlier, Done, Pinned and started to-dos alike')
})

test('only finished chats with no outcome of their own ask for a lookup', () => {
  const threads = [
    thread('live', { title: 'Live chat', inProgress: true }),
    thread('waiting', { title: 'Waiting chat' }),
    thread('latest', { title: 'Latest reply', updatedAtIso: minutesAgo(5) }),
    thread('elsewhere', { title: 'Run elsewhere', updatedAtIso: minutesAgo(8) }),
    thread('old', { title: 'Old chat', updatedAtIso: minutesAgo(DAYS_AGO) }),
    thread('pin', { title: 'Pinned chat', updatedAtIso: minutesAgo(40) }),
    thread('pin-live', { title: 'Pinned live', inProgress: true }),
  ]
  const sections = inboxFor({
    threads,
    latestByThreadId: { latest: { body: 'The latest reply.', completedAt: minutesAgo(5) } },
    history: [historyItem('h-board', 'board-scope', { body: 'Feature done.', projectBoard: { id: 'pb', kind: 'completed', boardId: 'b', featureId: 'f', cardId: 'c', occurredAt: minutesAgo(3) }, completedAt: minutesAgo(3), readAt: null })],
    pendingRequests: [{ id: 4, method: 'item/tool/requestUserInput', threadId: 'waiting', receivedAtIso: minutesAgo(2), params: { threadId: 'waiting', questions: [{ id: 'q', question: 'Which one?' }] } }],
    pinnedThreadIds: ['pin', 'pin-live'],
    lookedUpOutcomes: { elsewhere: { body: 'Already looked up.', completedAt: minutesAgo(8) } },
  })
  assert.ok(rowFor(sections, 'History h-board') && rowFor(sections, 'Waiting chat') && rowFor(sections, 'Pinned live'))
  const asking = sections.flatMap((entry) => entry.rows).filter((row) => row.lookupThreadId).map((row) => [row.title, row.lookupThreadId])
  assert.deepEqual(asking, [['Run elsewhere', 'elsewhere'], ['Pinned chat', 'pin'], ['Old chat', 'old']],
    'not live, waiting, board or answered rows; a row keeps asking once answered, so its list stays steady')
})

test('a finished chat with no known reply shows no line but is still found by its first prompt', () => {
  const sections = inboxFor({
    threads: [
      thread('elsewhere', { title: 'Mac mini check', preview: 'check mac mini ram and CPU usage', updatedAtIso: minutesAgo(5) }),
      thread('old', { title: 'Old chat', preview: 'check the ram again', updatedAtIso: minutesAgo(DAYS_AGO) }),
      thread('pin', { title: 'Pinned idle', preview: 'pinned prompt', updatedAtIso: minutesAgo(40) }),
      thread('running', { title: 'Running chat', preview: 'look into the ram', inProgress: true }),
    ],
    pinnedThreadIds: ['pin'],
  })
  assert.deepEqual(['Mac mini check', 'Old chat', 'Pinned idle'].map((title) => rowFor(sections, title).update), ['', '', ''], 'Ready, Earlier and Pinned alike')
  assert.equal(rowFor(sections, 'Running chat').update, 'look into the ram', 'a live chat may still say what it was asked')
  assert.deepEqual(titles(searchInbox(sections, 'ram cpu'), 'ready'), ['Mac mini check'])
  assert.deepEqual(titles(searchInbox(sections, 'ram'), 'earlier'), ['Old chat'])
})

test('search filters every group by title, update line, and to-do text and note', () => {
  const sections = inboxFor({
    threads: [thread('cafe', { title: 'Café opening hours', updatedAtIso: minutesAgo(5) }), thread('db', { title: 'Database', updatedAtIso: minutesAgo(6) })],
    history: [historyItem('h-db', 'db', { body: 'Migrated the cafe orders table.', completedAt: minutesAgo(6) })],
    todos: [todo('t1', { text: 'Call the bakery', note: 'About the cafe order' }), todo('t2', { text: 'Renew passport' })],
  })
  const found = searchInbox(sections, '  CAFE ')
  assert.deepEqual(titles(found, 'ready'), ['Café opening hours', 'Database'])
  assert.deepEqual(titles(found, 'todo'), ['Call the bakery'])
  assert.equal(section(found, 'todo').total, 1)
  assert.deepEqual(titles(searchInbox(sections, 'cafe order'), 'ready'), ['Database'], 'every word must match')
  assert.equal(searchInbox(sections, '   '), sections, 'an empty search changes nothing')
})

// --- Answering from the inbox ------------------------------------------------------
