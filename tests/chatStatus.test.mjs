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

const { chatStatusReader, inboxLatestUpdate, readLiveStep, selectNotificationActivity } = await loadModule('../src/utils/notificationActivity.ts')

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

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

/** How each chat is doing, as Chats and a started task's row read it. */
function statusOf(input, extra = {}) {
  const activity = selectNotificationActivity({ history: [], dismissedActivityByThreadId: {}, ...input })
  return chatStatusReader({ activity, threads: input.threads, ...extra })
}

/** Claude Code's raw error when the API is overloaded, as an older push history stored it. */
const OVERLOADED = `API Error: 529 ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}`

test('the latest update is live state, then the outcome, then the preview, never just the title', () => {
  assert.equal(inboxLatestUpdate({ live: 'Which cutoff?', outcome: 'Done earlier.', preview: 'first prompt' }), 'Which cutoff?')
  assert.equal(inboxLatestUpdate({ live: '  ', outcome: 'Shipped  the\nfix.', preview: 'first prompt' }), 'Shipped the fix.')
  assert.equal(inboxLatestUpdate({ outcome: '', preview: 'first prompt' }), 'first prompt')
  assert.equal(inboxLatestUpdate({}), '')
  assert.equal(inboxLatestUpdate({ preview: 'Fix the  login bug', title: 'Fix the login bug' }), '')
  assert.equal(inboxLatestUpdate({ outcome: 'Fixed it.', preview: 'Fix the login bug', title: 'Fix the login bug' }), 'Fixed it.')
  assert.equal(inboxLatestUpdate({ outcome: 'Codex finished responding', preview: 'Fix the login bug' }), 'Fix the login bug', "the server's no-text stand-in is no outcome")
  assert.equal(inboxLatestUpdate({ outcome: 'Turn failed', preview: '' }), '')
})

test('a live notification names the step a reply is on', () => {
  const started = (item, threadId = 'chat') => readLiveStep({ method: 'item/started', params: { threadId, turnId: 't', item } })
  assert.deepEqual(readLiveStep({ method: 'turn/started', params: { threadId: 'chat', turn: { id: 't' } } }), { threadId: 'chat', step: 'Thinking' })
  assert.deepEqual(readLiveStep({ method: 'turn/completed', params: { threadId: 'chat', turn: { id: 't' } } }), { threadId: 'chat', step: '' }, 'a finished turn clears the step')
  assert.equal(started({ type: 'commandExecution', command: "/bin/zsh -lc 'cd app && npm test | tail -5'" }).step, 'Running npm test')
  assert.equal(started({ type: 'commandExecution', command: '' }).step, 'Running a command')
  assert.match(started({ type: 'commandExecution', command: `node ${'x'.repeat(80)}` }).step, /^Running node x+…$/u, 'a long command is cut short')
  assert.equal(started({ type: 'fileChange', changes: [{ path: '/work/app/src/App.vue', kind: 'update' }] }).step, 'Editing App.vue')
  assert.equal(started({ type: 'webSearch', query: 'https://x.test', action: { type: 'openPage', url: 'https://x.test' } }).step, 'Reading a page')
  assert.equal(started({ type: 'mcpToolCall', server: 'src/utils/time.ts', tool: 'Read file' }).step, 'Reading time.ts', "Claude's Read tool")
  assert.equal(started({ type: 'mcpToolCall', server: 'gmail', tool: 'search_threads' }).step, 'Using gmail')
  assert.equal(started({ type: 'agentMessage', text: '' }).step, 'Writing a reply')
  assert.equal(started({ type: 'userMessage' }), null, 'an item that is not a step keeps the last one')
  assert.equal(readLiveStep({ method: 'turn/started', params: {} }), null, 'no chat, no step')
})

test('a chat waiting on Jo says what it waits on; one at work says the step it is on', () => {
  const status = statusOf({
    threads: [
      thread('approve', { inProgress: true, updatedAtIso: minutesAgo(3) }),
      thread('ask', { inProgress: true }),
      thread('build', { inProgress: true, updatedAtIso: minutesAgo(1) }),
      thread('background', { hasBackgroundTasks: true }),
    ],
    pendingRequests: [
      { id: 1, method: 'item/commandExecution/requestApproval', threadId: 'approve', receivedAtIso: minutesAgo(3) },
      { id: 2, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(2), params: { threadId: 'ask', questions: [{ id: 'q', question: 'Which cutoff should I use?' }] } },
    ],
  }, { liveSteps: { build: 'Running npm test' } })
  assert.deepEqual(status('approve', ''), { state: 'needs_ok', update: '', unread: false, at: minutesAgo(3), requestId: 1 })
  assert.deepEqual([status('ask', '').state, status('ask', '').update], ['needs_answer', 'Which cutoff should I use?'])
  assert.deepEqual([status('build', '').state, status('build', '').update], ['working', 'Running npm test'])
  assert.deepEqual([status('background', '').state, status('background', '').update], ['working', 'Background task running'])
})

test("a finished chat's line is its newest reply: the server's unless the push history is newer, then one looked up, never its first prompt", () => {
  const status = statusOf({
    threads: [
      thread('fresh', { updatedAtIso: minutesAgo(5) }),
      thread('stale', { updatedAtIso: minutesAgo(6) }),
      thread('elsewhere', { updatedAtIso: minutesAgo(8) }),
      thread('unknown', { updatedAtIso: minutesAgo(9), unread: true }),
    ],
    history: [
      historyItem('h-fresh', 'fresh', { body: 'Old push text.', completedAt: minutesAgo(30) }),
      historyItem('h-stale', 'stale', { body: 'Newer push text.', completedAt: minutesAgo(6) }),
    ],
  }, {
    latestByThreadId: {
      fresh: { body: 'The **newest** reply.', completedAt: minutesAgo(5) },
      stale: { body: 'An older reply.', completedAt: minutesAgo(40) },
    },
    lookedUpOutcomes: { elsewhere: { body: '**Shipped** the `fix`.', completedAt: minutesAgo(8) } },
  })
  assert.equal(status('fresh', '').update, 'The newest reply.')
  assert.equal(status('stale', '').update, 'Newer push text.')
  assert.deepEqual([status('elsewhere', '').update, status('elsewhere', '').lookupThreadId], ['Shipped the fix.', 'elsewhere'], 'flattened, and it keeps asking so its list stays steady')
  assert.deepEqual([status('unknown', '').update, status('unknown', '').lookupThreadId, status('unknown', '').unread], ['', 'unknown', true], 'no line until a reply is known')
  assert.equal(status('fresh', '').lookupThreadId, undefined, 'a chat with an outcome asks for no lookup')
})

test('a chat whose reply failed says so in plain words; one the list does not know has started', () => {
  const status = statusOf({
    threads: [thread('broke', { unread: true, updatedAtIso: minutesAgo(4.99) })],
    history: [historyItem('h-broke', 'broke', { status: 'failed', body: OVERLOADED, readAt: null, completedAt: minutesAgo(5) })],
  })
  assert.deepEqual([status('broke', '').state, status('broke', '').update], ['failed', 'Claude was too busy to answer (error 529). Try again in a minute.'], 'even when its own time lands just after the failure')
  assert.equal(status('gone', '').state, 'started')
})

test('a chat has only live states: needs you, working, or at rest with a dot while it has news; never Ready for review or Done', () => {
  const status = statusOf({
    threads: [
      thread('news', { unread: true, updatedAtIso: minutesAgo(5) }),
      thread('read', { updatedAtIso: minutesAgo(50) }),
      thread('broke', { unread: true, updatedAtIso: minutesAgo(9) }),
      thread('busy', { inProgress: true }),
      thread('asks', { inProgress: true }),
    ],
    history: [
      historyItem('h-read', 'read', { completedAt: minutesAgo(50) }),
      historyItem('h-broke', 'broke', { status: 'failed', body: 'Turn failed', readAt: null, completedAt: minutesAgo(9) }),
    ],
    pendingRequests: [{ id: 3, method: 'item/commandExecution/requestApproval', threadId: 'asks', receivedAtIso: minutesAgo(1) }],
  })
  const states = Object.fromEntries(['news', 'read', 'broke', 'busy', 'asks'].map((id) => [id, [status(id, '').state, status(id, '').unread]]))
  assert.deepEqual(states, {
    news: ['finished', true],
    read: ['finished', false],
    broke: ['failed', true],
    busy: ['working', false],
    asks: ['needs_ok', false],
  }, 'a finished chat Jo has read rests with no dot; nothing is left for him to mark done')
})
