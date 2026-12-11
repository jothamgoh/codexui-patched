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
  selectNotificationActivity,
  selectPinnedActivity,
} = await loadModule('../src/utils/notificationActivity.ts')

const minutesAgo = (minutes) => new Date(Date.UTC(2026, 11, 12, 12, 0, 0) - minutes * 60_000).toISOString()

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

test('the inbox groups run Needs you, Working, Ready for review, Pinned, Earlier', () => {
  const threads = [
    thread('approve', { title: 'Approve migration', inProgress: true, updatedAtIso: minutesAgo(3) }),
    thread('ask', { title: 'Pick a cutoff', inProgress: true, updatedAtIso: minutesAgo(2) }),
    thread('build', { title: 'Nightly build', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('fresh', { title: 'Fresh result', unread: true, updatedAtIso: minutesAgo(12) }),
    thread('pinned', { title: 'Pinned chat', updatedAtIso: minutesAgo(200) }),
    thread('old', { title: 'Old chat', updatedAtIso: minutesAgo(300) }),
  ]
  const sections = inboxFor({
    threads,
    pinnedThreadIds: ['pinned'],
    pendingRequests: [
      { id: 1, method: 'item/commandExecution/requestApproval', threadId: 'approve', receivedAtIso: minutesAgo(3), params: { threadId: 'approve', reason: 'Run the migration on staging.' } },
      { id: 2, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(2), params: { threadId: 'ask', questions: [{ id: 'q', question: 'Which cutoff should I use?' }] } },
    ],
  }, { liveSteps: { build: 'Running npm test' } })

  assert.deepEqual(sections.map((entry) => entry.id), ['needs_you', 'working', 'ready', 'pinned', 'earlier'])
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
  assert.deepEqual([old.state, old.stateLabel, old.unread], ['done', 'Done', false])
  assert.ok(old.item, 'a finished row has row actions')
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
  assert.equal(rowFor(sections, 'No outcome').update, 'First prompt of quiet', 'the preview is the last resort')
  assert.equal(rowFor(sections, 'Placeholder outcome').update, 'First prompt of placeholder')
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

test('an unread notification is ready for review, not Earlier, until its chat is read', () => {
  const threads = [thread('news', { title: 'Has news', updatedAtIso: minutesAgo(5) }), thread('seen', { title: 'Seen in chat', updatedAtIso: minutesAgo(6) })]
  const history = [
    historyItem('h-news', 'news', { readAt: null, completedAt: minutesAgo(5) }),
    historyItem('h-seen', 'seen', { readAt: null, completedAt: minutesAgo(6) }),
  ]
  const sections = inboxFor({ threads, history, readAtByThreadId: { seen: minutesAgo(1) } })
  assert.deepEqual(titles(sections, 'ready'), ['Has news'])
  assert.deepEqual(titles(sections, 'earlier'), ['Seen in chat'], 'read in its chat after it finished, so it is read')
  assert.equal(rowFor(sections, 'Seen in chat').unread, false)
})

test('Earlier shows read activity up to its limit and counts the rest', () => {
  const threads = Array.from({ length: 8 }, (_, index) => thread(`t${index}`, { title: `Chat ${index}`, updatedAtIso: minutesAgo(100 + index) }))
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
