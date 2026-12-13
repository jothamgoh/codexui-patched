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
  assert.equal(started({ type: 'commandExecution', command: "/bin/zsh -lc 'cd app && npm test | tail -5'", description: 'Run the test suite' }).step, 'Running the test suite', "Claude's own words for the command, as it happens")
  assert.equal(started({ type: 'commandExecution', command: "/bin/zsh -lc 'cd app && npm test | tail -5'" }).step, 'Running a command', 'never the command itself')
  assert.equal(started({ type: 'commandExecution', command: '' }).step, 'Running a command')
  assert.equal(started({ type: 'fileChange', changes: [{ path: '/work/app/src/App.vue', kind: 'update' }] }).step, 'Editing App.vue')
  assert.equal(started({ type: 'webSearch', query: 'https://x.test', action: { type: 'openPage', url: 'https://x.test' } }).step, 'Reading a page')
  assert.equal(started({ type: 'mcpToolCall', server: 'src/utils/time.ts', tool: 'Read file' }).step, 'Reading time.ts', "Claude's Read tool")
  assert.equal(started({ type: 'mcpToolCall', server: 'gmail', tool: 'search_threads' }).step, 'Searching Gmail', 'what the tool does there, as its step in the work log says')
  assert.equal(started({ type: 'agentMessage', text: '' }).step, 'Writing a reply')
  assert.equal(started({ type: 'userMessage' }), null, 'an item that is not a step keeps the last one')
  assert.equal(readLiveStep({ method: 'turn/started', params: {} }), null, 'no chat, no step')
})

test('a live step names no tool and no command: "Using SendMessage" and "Running for run in 1 2 3" read as plain words', () => {
  const step = (item) => readLiveStep({ method: 'item/started', params: { threadId: 'chat', turnId: 't', item } })?.step ?? null
  // The two seen live in Chats.
  assert.equal(step({ type: 'mcpToolCall', server: '', tool: 'SendMessage' }), 'Messaging a helper', "Claude's SendMessage, which has no label of its own")
  assert.equal(step({ type: 'commandExecution', command: 'for run in 1 2 3; do npm test; done' }), 'Running a command', 'a loop without a description')

  // Every kind of tool, as it reaches readLiveStep from Claude and Codex.
  const seen = {
    "Claude's Gmail connector": [{ type: 'mcpToolCall', server: 'claude ai Gmail', tool: 'search_threads' }, 'Searching Gmail'],
    'a claude.ai connector of two words': [{ type: 'mcpToolCall', server: 'claude ai Google Calendar', tool: 'list_events' }, 'Checking Google Calendar'],
    "a connector's tool whose name says no more": [{ type: 'mcpToolCall', server: 'claude ai Canva', tool: 'brand_kit' }, 'Using Canva'],
    "CodexUI's task tool": [{ type: 'mcpToolCall', server: 'codexui', tool: 'todo_update' }, 'Updating your tasks'],
    "CodexUI's card tool": [{ type: 'mcpToolCall', server: 'codexui', tool: 'inbox_post' }, 'Posting a card'],
    'a browser server': [{ type: 'mcpToolCall', server: 'agent-browser', tool: 'browser_navigate' }, 'Using the browser'],
    "a plugin's browser server": [{ type: 'mcpToolCall', server: 'plugin browser-use browser-use', tool: 'browser_exec' }, 'Using the browser'],
    'computer use': [{ type: 'mcpToolCall', server: 'cua repl', tool: 'js' }, 'Using the computer'],
    "a plugin's product server": [{ type: 'mcpToolCall', server: 'plugin github github', tool: 'create_pull_request' }, 'Adding a pull request to GitHub'],
    "a product server's own PascalCase tool": [{ type: 'mcpToolCall', server: 'xcode', tool: 'BuildProject' }, 'Using Xcode'],
    'a server CodexUI does not know': [{ type: 'mcpToolCall', server: 'acme internal kb', tool: 'lookup_v2' }, 'Working'],
    "another of Claude's built-in tools": [{ type: 'mcpToolCall', server: 'Plan the trip team', tool: 'TeamCreate' }, 'Working'],
    'a skill': [{ type: 'mcpToolCall', server: 'pstack:unslop', tool: 'Use skill' }, 'Using the unslop skill'],
    'a slash command': [{ type: 'mcpToolCall', server: '/review', tool: 'Run command' }, 'Running a command'],
    "Claude's background shell": [{ type: 'mcpToolCall', server: 'bash_1', tool: 'Read command output' }, 'Checking on a command'],
    'a described command': [{ type: 'commandExecution', command: 'find src -name "*.vue" | wc -l', description: 'Count .vue files in src' }, 'Counting .vue files in src'],
    'a description whose verb is unknown': [{ type: 'commandExecution', command: 'rm -rf .cache', description: 'Wipe the build cache' }, 'Wipe the build cache'],
    "a Codex command that reads a file": [{ type: 'commandExecution', command: "sed -n 1,80p src/upload.test.ts", commandActions: [{ type: 'read', command: 'sed -n 1,80p src/upload.test.ts', name: 'upload.test.ts', path: 'src/upload.test.ts' }] }, 'Reading upload.test.ts'],
    'a Codex search': [{ type: 'commandExecution', command: "rg -n 'sleep\\(' src | head", commandActions: [{ type: 'search', command: "rg -n 'sleep\\(' src", query: 'sleep\\(', path: 'src' }, { type: 'unknown', command: 'head' }] }, 'Searching files'],
    'a Codex listing': [{ type: 'commandExecution', command: 'ls -la', commandActions: [{ type: 'listFiles', command: 'ls -la', path: null }] }, 'Listing files'],
  }
  for (const [what, [item, words]] of Object.entries(seen)) {
    const said = step(item)
    assert.equal(said, words, what)
    assert.doesNotMatch(said, /mcp__|__|[a-z]_[a-z]|select:|;|&&|\||\$\(|\bfor \w+ in\b|\b(?:rg|sed|ls|find|wc|rm)\b/u, `${what}: no tool name or shell text`)
    if (/^[A-Z][A-Za-z]*$|_/u.test(item.tool ?? '')) assert.ok(!said.includes(item.tool), `${what}: never the tool's own name`)
    if (item.command) assert.ok(!said.includes(item.command.split(/\s/u)[0]), `${what}: never the command`)
  }
  assert.equal(step({ type: 'mcpToolCall', server: 'select:mcp__codexui__todo_update', tool: 'Load tools' }), null, 'loading a tool keeps the step it was on')
  assert.equal(step({ type: 'mcpToolCall', server: 'codexui', tool: 'automation_update' }), null, 'so does the retired automation_update, which does nothing')
  assert.equal(step({ type: 'dynamicToolCall', tool: 'automation_update' }), null, 'in a Codex chat too')
})

test('a chat closing a card it posted says so while it runs, in Claude and Codex chats; posting one still says posting', () => {
  const step = (item) => readLiveStep({ method: 'item/started', params: { threadId: 'chat', turnId: 't', item } })?.step ?? null
  assert.equal(step({ type: 'mcpToolCall', server: 'codexui', tool: 'inbox_post', arguments: { closeItemId: 'ibx_0123456789ab', closeReason: 'You answered in chat' } }), 'Closing a card')
  assert.equal(step({ type: 'dynamicToolCall', tool: 'inbox_post', arguments: '{"closeItemId":"ibx_0123456789ab","closeReason":"You answered in chat"}' }), 'Closing a card', 'Codex may send the arguments as text')
  assert.equal(step({ type: 'mcpToolCall', server: 'codexui', tool: 'inbox_post', arguments: { kind: 'decision', title: 'Which car?', summary: 's' } }), 'Posting a card')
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
  }, { liveSteps: { build: 'Running the test suite' } })
  assert.deepEqual(status('approve', ''), { state: 'needs_ok', update: '', unread: false, at: minutesAgo(3), requestId: 1 })
  assert.deepEqual([status('ask', '').state, status('ask', '').update], ['needs_answer', 'Which cutoff should I use?'])
  assert.deepEqual([status('build', '').state, status('build', '').update], ['working', 'Running the test suite'])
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
