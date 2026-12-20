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
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { summarizeShellCommand, describeFinishedCommand } = await loadModule('../src/api/toolCallPresentation.ts')
const { buildFoldedConversation, fileChangesLabel, foldChangesIntoWorkLog, liveActivityLabel, recoveredFailureIds, segmentSummary, stepGroupTitle, withoutSilentNoteReplies, workLogShows, workStepFor } = await loadModule('../src/components/content/chat/workLog.ts')
const { normalizeThreadMessagesV2 } = await loadModule('../src/api/normalizers/v2.ts')

const user = (id, turnId, text = 'Fix the finance job') => ({ id, role: 'user', text, messageType: 'userMessage', turnId, turnIndex: 0 })
const say = (id, turnId, text, phase) => ({ id, role: 'assistant', text, messageType: 'agentMessage', turnId, turnIndex: 0, ...(phase ? { phase } : {}) })
const command = (id, turnId, overrides = {}) => ({
  id, role: 'system', text: 'ls', messageType: 'commandExecution', turnId, turnIndex: 0,
  commandExecution: { command: 'ls ~/Library/LaunchAgents', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0, ...overrides },
})
const tool = (id, turnId, toolCall) => ({
  id, role: 'system', text: '', messageType: 'mcpToolCall', turnId, turnIndex: 0,
  toolCall: { kind: 'mcp', detail: '', status: 'completed', progress: '', ...toolCall },
})
const worked = (turnId, text = 'Worked for 1m 5s') => ({ id: `turn-summary:${turnId}`, role: 'system', text, messageType: 'worked', turnId, turnIndex: 0 })

function conversation(messages, overrides = {}) {
  return buildFoldedConversation({
    messages,
    shownIds: null,
    isTurnInProgress: false,
    pendingQuestionMessageIds: new Set(),
    answeredApprovals: [],
    ...overrides,
  })
}

test('labels a command without a description by its program and target, with paths cut to the file name', () => {
  assert.equal(summarizeShellCommand(`/bin/zsh -lc "rg -n 'handleClick' src"`), 'rg handleClick')
  assert.equal(summarizeShellCommand(`bash -lc 'sed -n 1,200p src/components/content/ThreadConversation.vue'`), 'sed ThreadConversation.vue')
  assert.equal(summarizeShellCommand(`/bin/zsh -lc 'npm run build && npm test'`), 'npm run build')
  assert.equal(summarizeShellCommand('cd ~/workspace/repos/automation && git status --short | head -20'), 'git status')
  assert.equal(summarizeShellCommand('git -C /repo status'), 'git status')
  assert.equal(summarizeShellCommand('cat ~/Library/LaunchAgents/com.example.sync.plist; echo ----'), 'cat com.example.sync.plist')
  assert.equal(summarizeShellCommand("python3 - <<'EOF'\nprint(1)\nEOF"), 'python3 script')
  assert.equal(summarizeShellCommand('FOO=1 sudo launchctl bootout gui/501 x'), 'launchctl bootout')
  assert.equal(summarizeShellCommand('cd ~/x 2>/dev/null || { echo NO_DIR; exit; }; grep -rIl token .'), 'grep token')
  assert.equal(summarizeShellCommand('   '), 'Command')
})

test('puts the leading verb of a finished command description in the past tense, and only known verbs', () => {
  assert.equal(describeFinishedCommand('List launchd jobs and crontab, search for finance job'), 'Listed launchd jobs and crontab, search for finance job')
  assert.equal(describeFinishedCommand('Show finance job plists'), 'Showed finance job plists')
  assert.equal(describeFinishedCommand('Count .vue files in each components dir'), 'Counted .vue files in each components dir')
  assert.equal(describeFinishedCommand('Locate src/components directories'), 'Located src/components directories')
  assert.equal(describeFinishedCommand('Stop the token process'), 'Stopped the token process')
  assert.equal(describeFinishedCommand('Copy the plist'), 'Copied the plist')
  assert.equal(describeFinishedCommand('Run tests'), 'Ran tests')
  assert.equal(describeFinishedCommand('Git status of the repo'), 'Git status of the repo', 'a noun is left alone')
})

const minute = 60_000
const T0 = Date.UTC(2026, 11, 11, 13, 40)
/** A browser or computer-use call as a Claude chat's history records it, `at` minutes in. */
const mcpItem = (id, server, tool, args, at, { status = 'completed', took = 0.3 } = {}) => ({
  type: 'mcpToolCall', id, server, tool, arguments: args, status,
  result: status === 'completed' ? { content: [{ type: 'text', text: 'ok' }] } : null, error: null,
  startedAtMs: T0 + at * minute, ...(status === 'completed' ? { completedAtMs: T0 + (at + took) * minute } : {}),
})
const historyOf = (items, status = 'completed') => normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [{ id: 't1', status, items: [
  { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Compare the rental cars' }] },
  ...items,
] }] } })

test('a run in the browser reads as Duet words it, with what each step did and how long the run took', () => {
  const messages = historyOf([
    { type: 'agentMessage', id: 'n1', text: "I'm checking who supplies the Fit.", phase: 'commentary' },
    mcpItem('b1', 'claude-in-chrome', 'tabs_context_mcp', {}, 0),
    mcpItem('b2', 'claude-in-chrome', 'navigate', { url: 'https://www.trip.com/carhire/nagano-station', tabId: 1 }, 0.4),
    mcpItem('b3', 'claude-in-chrome', 'computer', { action: 'screenshot', tabId: 1 }, 1),
    mcpItem('b4', 'claude-in-chrome', 'get_page_text', { tabId: 1 }, 1.5),
    mcpItem('b5', 'claude-in-chrome', 'find', { query: 'Fit price for 23 to 30 Jan', tabId: 1 }, 2.4),
    mcpItem('b6', 'agent-browser', 'browser_navigate', { url: 'https://www.booking.com/cars/city/jp/nagano.html' }, 3.2),
    { type: 'agentMessage', id: 'a1', text: 'The JR Fit is the one.', phase: 'final_answer' },
  ])
  assert.equal(messages[2].startedAtMs, T0, 'the history keeps when a call started')
  const steps = messages.map(workStepFor).filter(Boolean)
  assert.deepEqual(steps.map((step) => `${step.category}: ${step.label}`), [
    'browser: Checked the open tabs',
    'browser: Opened trip.com',
    'browser: Took a screenshot',
    'browser: Read the page',
    'browser: Looked for “Fit price for 23 to 30 Jan”',
    'browser: Opened booking.com',
  ])
  assert.equal(stepGroupTitle('browser', steps), 'Used the browser · 4 mins', 'from the first call to the last one returning')
  assert.equal(stepGroupTitle('browser', steps.slice(0, 2)), 'Used the browser · 42 secs')
  assert.equal(stepGroupTitle('browser', steps.slice(1, 2)), 'Opened trip.com', 'one step says what it did')

  const { rows, runs } = conversation([...messages.slice(0, -1), worked('t1', 'Worked for 4m 0s'), messages.at(-1)])
  const [part] = runs.get(rows[1].id).parts
  assert.equal(segmentSummary(part.segment), 'Used the browser for 4m 0s · 6 steps', 'a log that mostly drove the browser says so, as briefly as Duet')
  assert.deepEqual(part.segment.entries.map((entry) => entry.kind === 'steps' ? `${entry.category} × ${entry.steps.length}` : entry.kind), ['narration', 'browser × 6'])
})

test('computer use reads its titles, in the past tense once done, and the live pill says what it is doing', () => {
  const cua = (id, title, at, options) => mcpItem(id, 'cua repl', 'js', { title, code: 'await app.snapshot()' }, at, options)
  const messages = historyOf([
    cua('c1', 'Opening the Watch app', 0),
    cua('c2', 'Checking the pairing screen', 1),
    cua('c3', 'Closing the app', 2.5),
    { type: 'commandExecution', id: 'x1', command: 'ls', description: 'List the logs', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0 },
  ])
  const steps = messages.map(workStepFor).filter(Boolean)
  assert.deepEqual(steps.map((step) => step.label), ['Opened the Watch app', 'Checked the pairing screen', 'Closed the app', 'Listed the logs'])
  assert.equal(stepGroupTitle('computer', steps.slice(0, 3)), 'Used the computer · 3 mins')
  const { rows, runs } = conversation(messages)
  assert.equal(segmentSummary(runs.get(rows[1].id).parts[0].segment), 'Used the computer · 4 steps', 'three of four steps drove the computer')

  const running = historyOf([cua('c1', 'Opening the Watch app', 0), cua('c2', 'Checking the pairing screen', 1, { status: 'inProgress' })], 'inProgress')
  assert.equal(liveActivityLabel(running.slice(1), 'Running command'), 'Checking the pairing screen')
  const browsing = historyOf([mcpItem('b1', 'claude-in-chrome', 'navigate', { url: 'https://www.moneysmart.sg/travel-insurance' }, 0, { status: 'inProgress' })], 'inProgress')
  assert.equal(liveActivityLabel(browsing.slice(1), 'Running command'), 'Opening moneysmart.sg')
})

test('other tools say what they did, and a call without timing gives no duration', () => {
  const messages = historyOf([
    mcpItem('m1', 'github', 'get_pull_request', {}, 0),
    { ...mcpItem('b1', 'playwright', 'browser_click', { element: 'Select' }, 1), startedAtMs: undefined },
    { ...mcpItem('b2', 'playwright', 'browser_snapshot', {}, 2), completedAtMs: undefined },
  ])
  const steps = messages.map(workStepFor).filter(Boolean)
  assert.deepEqual(steps.map((step) => `${step.category}: ${step.label}`), ['tool: Checked GitHub', 'browser: Clicked on the page', 'browser: Read the page'])
  assert.equal(stepGroupTitle('browser', steps.slice(1)), 'Used the browser')
})

const { toolUseItem } = await loadModule('../src/server/claudeTranscript.ts')
/** Claude chats' tool calls as their history records them: each tool use with its result. */
const claudeHistory = (calls, status = 'completed') => normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [{ id: 't1', status, items: [
  { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'What do I need to do on Saturday?' }] },
  ...calls.map(([name, input, outcome], index) => toolUseItem({ id: `c${String(index)}`, name, input }, '/w', status === 'completed' ? outcome ?? { text: 'ok', isError: false, structured: null } : null)),
  ...(status === 'completed' ? [{ type: 'agentMessage', id: 'a1', text: 'Saturday has three things.', phase: 'final_answer' }] : []),
] }] } })

test("a connector's and Claude's own tools read as what they did, never as the tool's or its server's name", () => {
  const calls = [
    ['mcp__claude_ai_Gmail__search_threads', { query: 'is:unread newer_than:7d' }],
    ['mcp__claude_ai_Gmail__get_thread', { threadId: '18c3' }],
    ['mcp__claude_ai_Google_Calendar__list_events', { timeMin: '2026-12-19' }],
    ['mcp__claude_ai_Google_Calendar__create_event', { summary: 'Haircut' }],
    ['mcp__claude_ai_Atlassian__getJiraIssue', { issueIdOrKey: 'OPS-12' }],
    ['mcp__claude_ai_Slack__slack_send_message', { channel: 'C1', text: 'Done' }],
    ['mcp__acme_internal__lookup_v2', { id: 'x' }],
    ['Skill', { skill: 'pstack:unslop' }],
    ['SendMessage', { to: 'researcher', message: 'Check the prices' }],
    ['BashOutput', { bash_id: 'bash_1' }],
    ['TeamCreate', { name: 'trip' }],
  ]
  const done = claudeHistory(calls).map(workStepFor).filter(Boolean)
  assert.deepEqual(done.map((step) => `${step.category}: ${step.label}`), [
    'tool: Searched Gmail',
    'tool: Checked Gmail',
    'tool: Checked Google Calendar',
    'tool: Added an event to Google Calendar',
    'tool: Checked Jira',
    'tool: Sent a message in Slack',
    'tool: Used a tool',
    'tool: Used the unslop skill',
    'tool: Messaged a helper',
    'read: Checked on a command',
    'tool: Used a tool',
  ], 'a known service by its name and what the tool did there; a server whose name is an identifier, or a tool with no words of its own, as "Used a tool"')
  const running = claudeHistory(calls.slice(0, 3), 'inProgress').map(workStepFor).filter(Boolean)
  assert.deepEqual(running.map((step) => step.label), ['Searching Gmail', 'Checking Gmail', 'Checking Google Calendar'])
  assert.equal(liveActivityLabel(claudeHistory(calls.slice(0, 1), 'inProgress'), 'Thinking'), 'Searching Gmail', 'the live pill says what the step says')
  for (const step of done) assert.doesNotMatch(step.label, /claude ai|_|Sendmessage|Teamcreate|lookup|acme/iu, `${step.label}: no tool or server name`)
})

test('the retired automation_update is left out of the work log, even when it failed', () => {
  const retired = 'Retired: set a repeat on a task with todo_update repeat, or start one now with todo_update start.'
  const messages = claudeHistory([
    ['mcp__claude_ai_Gmail__search_threads', { query: 'is:unread' }],
    ['mcp__codexui__automation_update', { mode: 'create', name: 'Saturday errands' }, { text: retired, isError: true, structured: null }],
  ])
  assert.equal(workStepFor(messages.find((message) => message.id === 'c1')), null, 'no step')
  const { rows, runs } = conversation(messages)
  const parts = runs.get(rows[1].id).parts
  assert.deepEqual(parts.map((part) => part.kind), ['segment'], 'no failure pill for it')
  assert.deepEqual(parts[0].segment.entries.flatMap((entry) => entry.kind === 'steps' ? entry.steps.map((step) => step.label) : []), ['Searched Gmail'])
  assert.equal(parts[0].segment.steps, 1, 'nor does it count as a step')
  assert.equal(liveActivityLabel(claudeHistory([['mcp__codexui__automation_update', {}]], 'inProgress'), 'Thinking'), 'Thinking it through', 'nor is it what the reply is doing')
})

test("Everything's channels tool reads as what it did, never by its name", () => {
  const messages = historyOf([
    mcpItem('c1', 'codexui', 'channels', { action: 'list' }, 0),
    mcpItem('c2', 'codexui', 'channels', { action: 'read', channel: 'holiday plans', limit: 3 }, 1),
    mcpItem('c3', 'codexui', 'channels', { action: 'message', channel: 'holiday plans', message: 'Check the ryokan.' }, 2),
  ])
  const steps = messages.map(workStepFor).filter(Boolean)
  assert.deepEqual(steps.map((step) => step.label), ['Checked your channels', 'Read holiday plans', 'Messaged holiday plans'])
  const running = historyOf([mcpItem('c1', 'codexui', 'channels', { action: 'read', channel: 'work' }, 0, { status: 'inProgress' })], 'inProgress')
  assert.equal(workStepFor(running[1]).label, 'Reading work')
})

test('keeps the Bash description on commands read from history', () => {
  const [message] = normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [{ id: 't1', status: 'completed', items: [
    { type: 'commandExecution', id: 'c1', command: 'ls', description: 'List files', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0 },
  ] }] } })
  assert.equal(message.commandExecution.description, 'List files')
  const [codex] = normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [{ id: 't1', status: 'completed', items: [
    { type: 'commandExecution', id: 'c2', command: 'ls', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0 },
  ] }] } })
  assert.equal('description' in codex.commandExecution, false)
})

test('folds the work between a message and its final answer into a log split at failures and questions', () => {
  const asked = { id: 'q1', role: 'system', text: '', messageType: 'askedQuestions', turnId: 't1', turnIndex: 0,
    askedQuestions: { status: 'answered', questions: [{ header: 'Setup token', question: 'Make one?', answer: 'Yes' }] } }
  const messages = [
    user('u1', 't1'),
    say('n1', 't1', "I'll start by finding the job.", 'commentary'),
    command('c1', 't1', { description: 'List launchd jobs' }),
    command('c2', 't1'),
    command('c3', 't1', { status: 'failed', exitCode: 1, description: 'Update the plist' }),
    say('n2', 't1', 'That failed; trying again.', 'commentary'),
    tool('r1', 't1', { label: 'Read file', detail: 'src/App.vue' }),
    asked,
    say('n3', 't1', 'Done.', 'commentary'),
    worked('t1'),
    say('a1', 't1', 'The job retries overnight now.', 'final_answer'),
    { id: 't1:turn-diff', role: 'system', text: '', messageType: 'turnDiff', turnId: 't1', turnIndex: 0, reviewChanges: { fileCount: 1 } },
  ]
  const { rows, runs } = conversation(messages)
  assert.deepEqual(rows.map((row) => row.messageType === 'workLog' ? 'work' : row.id), ['u1', 'work', 'a1', 't1:turn-diff'])
  const run = runs.get(rows[1].id)
  assert.deepEqual(run.parts.map((part) => part.kind === 'pill' ? `pill:${part.pill.kind}` : segmentSummary(part.segment)), [
    'Worked for 1m 5s · 2 steps · 1 reply',
    'pill:failure',
    '1 step · 1 reply',
    'pill:question',
    '1 reply',
  ])
  const [first] = run.parts
  assert.deepEqual(first.segment.entries.map((entry) => entry.kind), ['narration', 'steps'])
  assert.equal(stepGroupTitle('command', first.segment.entries[1].steps), 'Ran 2 commands')
  assert.equal(first.segment.entries[1].steps[0].label, 'Listed launchd jobs')
  assert.equal(run.parts[3].pill.topic, 'Setup token')
  assert.equal(run.live, false)
})

test('keeps a turn that is still working in its log until its final answer arrives', () => {
  const messages = [
    user('u1', 't1'),
    say('n1', 't1', 'Looking at the job.'),
    command('c1', 't1', { status: 'inProgress', exitCode: null, description: 'List launchd jobs' }),
  ]
  const live = conversation(messages, { isTurnInProgress: true })
  assert.deepEqual(live.rows.map((row) => row.messageType === 'workLog' ? 'work' : row.id), ['u1', 'work'])
  assert.equal(live.runs.get(live.rows[1].id).live, true)
  // A turn stopped mid-step keeps everything in its log; one stopped after talking shows what it said last.
  const stoppedMidStep = conversation(messages)
  assert.deepEqual(stoppedMidStep.rows.map((row) => row.messageType === 'workLog' ? 'work' : row.id), ['u1', 'work'])
  const stoppedAfterTalk = conversation([messages[0], messages[2], messages[1]])
  assert.deepEqual(stoppedAfterTalk.rows.map((row) => row.messageType === 'workLog' ? 'work' : row.id), ['u1', 'work', 'n1'])
})

test('shows a failure as a pill only when the page shows it, and never shows steps the page hides on their own', () => {
  const messages = [
    user('u1', 't1'),
    tool('x1', 't1', { label: 'Search threads', status: 'failed', statusLabel: 'Connection issue', tone: 'warning' }),
    command('c1', 't1', { status: 'failed', exitCode: 2 }),
    say('a1', 't1', 'Done.', 'final_answer'),
    { id: 't1:turn-diff', role: 'system', text: '', messageType: 'turnDiff', turnId: 't1', turnIndex: 0, reviewChanges: { fileCount: 0 } },
  ]
  const shown = new Set(['u1', 'a1'])
  const { rows, runs } = conversation(messages, { shownIds: shown })
  assert.deepEqual(rows.map((row) => row.messageType === 'workLog' ? 'work' : row.id), ['u1', 'work', 'a1'])
  const parts = runs.get(rows[1].id).parts
  assert.deepEqual(parts.map((part) => part.kind), ['segment'], 'an unshown failure stays inside the log')
  assert.equal(parts[0].segment.steps, 2)
})

test('places an answered approval before the command it allowed, or after the conversation when nothing matches', () => {
  const messages = [user('u1', 't1'), command('c1', 't1'), command('c2', 't1'), say('a1', 't1', 'Done.', 'final_answer')]
  const approval = { key: 'r1', threadId: 'th', turnId: 't1', itemId: 'c2', subject: 'npm test', decision: 'accept' }
  const stray = { ...approval, key: 'r2', turnId: 't9', itemId: 'missing' }
  const result = conversation(messages, { answeredApprovals: [approval, stray] })
  const parts = result.runs.get(result.rows[1].id).parts
  assert.deepEqual(parts.map((part) => part.kind === 'pill' ? part.pill.kind : 'segment'), ['approval', 'segment'])
  assert.deepEqual(result.unplacedApprovals.map((item) => item.key), ['r2'])
})

test('leaves waiting questions to their cards and folds answered ones into the log as pills', () => {
  const question = (id) => ({ id, role: 'assistant', text: 'Which day?', messageType: 'agentMessage', turnId: 't1', turnIndex: 0, asyncQuestions: [{ id: `${id}:q`, title: 'Which day?', options: ['Mon', 'Tue'] }] })
  const messages = [user('u1', 't1'), question('w1'), question('d1'), say('a1', 't1', 'Done.', 'final_answer')]
  const { rows, runs } = conversation(messages, { pendingQuestionMessageIds: new Set(['w1']) })
  const parts = runs.get(rows[1].id).parts
  assert.deepEqual(parts.map((part) => part.kind === 'pill' ? `${part.pill.kind}:${part.pill.message.id}` : 'segment'), ['question:d1'])
  assert.equal(rows.some((row) => row.id === 'w1'), false)
})

test('names the newest running step in the live activity pill', () => {
  const running = command('c1', 't1', { status: 'inProgress', exitCode: null, description: 'Count .vue files' })
  assert.equal(liveActivityLabel([running], 'Running command'), 'Counting .vue files', "Claude's description, as the Chats list says it")
  assert.equal(liveActivityLabel([command('c2', 't1', { status: 'inProgress', exitCode: null, command: "/bin/zsh -lc 'npm test'" })], ''), 'Running a command', 'never the command itself')
  assert.equal(liveActivityLabel([command('c4', 't1', { status: 'inProgress', exitCode: null, command: 'for run in 1 2 3; do npm test; done' })], ''), 'Running a command', 'the loop seen live as "Running: for run in 1 2 3"')
  assert.equal(liveActivityLabel([tool('r1', 't1', { label: 'Read file', detail: 'src/components/App.vue', status: 'inProgress' })], ''), 'Reading App.vue')
  assert.equal(liveActivityLabel([{ id: 'w', role: 'system', text: '', messageType: 'webSearch', toolCall: { kind: 'web', label: 'Web search', detail: 'vue 3', status: 'inProgress', progress: '' } }], ''), 'Searching the web')
  const helper = (id) => ({ id, role: 'system', text: '', messageType: 'subAgentActivity', subAgentActivity: { threadId: null, name: 'Explore', status: 'active', statusLabel: 'Started working', task: 'Audit' } })
  assert.equal(liveActivityLabel([helper('h1'), helper('h2')], 'Thinking'), 'Waiting for 2 helpers')
  assert.equal(liveActivityLabel([command('c3', 't1')], 'Thinking'), 'Thinking it through')
  assert.equal(liveActivityLabel([], ''), 'Thinking it through')
})

test('describes read, search, web and plan steps by what they did', () => {
  assert.equal(workStepFor(tool('r', 't', { label: 'Read file', detail: '~/x/src/App.vue' })).label, 'Read App.vue')
  assert.equal(workStepFor(tool('s', 't', { label: 'Search files', detail: 'TODO in src' })).label, 'Searched for TODO in src')
  assert.equal(workStepFor(tool('p', 't', { label: 'Update plan', detail: '2 of 5 done' })).label, 'Updated the plan · 2 of 5 done')
  assert.equal(workStepFor({ id: 'w', role: 'system', text: '', toolCall: { kind: 'web', label: 'Web search', detail: 'https://www.example.com/a', status: 'completed', progress: '' } }).label, 'Read example.com')
  assert.equal(workStepFor(command('c', 't', { status: 'completed', exitCode: 1 })).status, 'failed')
  assert.equal(workStepFor(command('c', 't', { status: 'declined', exitCode: null })).status, 'declined')
})

const { quickRepliesForRequest, quickRepliesForAsync } = await loadModule('../src/components/content/chat/quickReplies.ts')
const question = (overrides = {}) => ({
  id: 'q0', header: 'Group size', question: 'How many people are coming?', isOther: true, isSecret: false, multiSelect: false,
  options: [{ label: '4 to 6 (Recommended)', description: '', preview: '' }, { label: '7 to 10', description: 'One long table', preview: '' }],
  ...overrides,
})

test('offers quick-reply chips only for one question with a few short options', () => {
  const chips = quickRepliesForRequest([question()])
  assert.deepEqual(chips.options.map((option) => [option.label, option.value, option.detail]), [
    ['4 to 6', '4 to 6 (Recommended)', ''],
    ['7 to 10', '7 to 10', 'One long table'],
  ])
  assert.equal(chips.text, 'How many people are coming?')
  assert.equal(chips.allowOther, true)
  assert.equal(quickRepliesForRequest([question(), question({ id: 'q1' })]), null, 'two questions keep the card')
  assert.equal(quickRepliesForRequest([question({ multiSelect: true })]), null)
  assert.equal(quickRepliesForRequest([question({ isSecret: true })]), null)
  assert.equal(quickRepliesForRequest([question({ options: [] })]), null, 'a free-text question keeps the card')
  const five = Array.from({ length: 5 }, (_, index) => ({ label: `Option ${index}`, description: '', preview: '' }))
  assert.equal(quickRepliesForRequest([question({ options: five })]), null)
  assert.equal(quickRepliesForRequest([question({ options: [{ label: 'A much longer option label than a chip should hold', description: '', preview: '' }] })]), null)
  assert.equal(quickRepliesForRequest([question({ options: [{ label: 'Plan A', description: '', preview: '<div>mockup</div>' }] })]), null, 'previews need the card')
  assert.deepEqual(quickRepliesForAsync([{ id: 'a', title: 'Which window?', options: ['Tonight', 'Sunday'] }]).options.map((option) => option.value), ['Tonight', 'Sunday'])
  assert.equal(quickRepliesForAsync([{ id: 'a', title: 'Why?', options: [] }]), null)
})

test('to-do tool calls stay out of work logs and follow their turn\'s reply', () => {
  const todo = (id, turnId, action) => ({ id, role: 'system', text: '', messageType: 'mcpToolCall', turnId, turnIndex: 0, todoTool: { action, text: 'Read the notes', dueAtIso: null, todoId: '', status: 'completed', count: null, resultText: '' } })
  const result = conversation([
    user('u1', 't1'),
    command('c1', 't1'),
    todo('td1', 't1', 'add'),
    command('c2', 't1'),
    say('a1', 't1', 'Both are on your list.', 'final_answer'),
    { id: 't1:turn-diff', role: 'system', text: '', messageType: 'turnDiff', turnId: 't1', turnIndex: 0, reviewChanges: { files: [], additions: 0, deletions: 0 } },
  ])
  assert.deepEqual(result.rows.map((row) => row.id), ['u1', 'work:c1', 'a1', 'td1', 't1:turn-diff'])
  const steps = result.runs.get('work:c1').parts.flatMap((part) => part.kind === 'segment' ? part.segment.entries : [])
  assert.deepEqual(steps.flatMap((entry) => entry.kind === 'steps' ? entry.steps.map((step) => step.id) : []), ['c1', 'c2'])
})

test('inbox cards a chat posted follow their turn\'s reply, like to-do calls', () => {
  const card = { id: 'ib1', role: 'system', text: 'Which cache?', messageType: 'dynamicToolCall', turnId: 't1', turnIndex: 0, inboxPost: { action: 'post', cardId: 'ibx_1', kind: 'decision', title: 'Which cache?', status: 'completed', resultText: '' } }
  const result = conversation([user('u1', 't1'), command('c1', 't1'), card, command('c2', 't1'), say('a1', 't1', 'I asked you in the inbox.', 'final_answer')])
  assert.deepEqual(result.rows.map((row) => row.id), ['u1', 'work:c1', 'a1', 'ib1'])
})

const todoCall = (id, turnId, action, status, resultText = '') => ({
  id, role: 'system', text: '', messageType: 'mcpToolCall', turnId, turnIndex: 0,
  todoTool: { action, text: 'Test a sharper positioning', note: '', dueAtIso: null, todoId: '', status, count: null, resultText },
})
const cardCall = (id, turnId, status, resultText = '') => ({
  id, role: 'system', text: '', messageType: 'dynamicToolCall', turnId, turnIndex: 0,
  inboxPost: { action: 'post', cardId: status === 'completed' ? 'ibx_1' : '', kind: 'review', title: 'Report', status, resultText },
})
const rowIds = (result) => result.rows.map((row) => row.messageType === 'workLog' ? 'work' : row.id)
const loggedSteps = (result) => [...result.runs.values()].flatMap((run) => run.parts)
  .flatMap((part) => part.kind === 'segment' ? part.segment.entries : [])
  .flatMap((entry) => entry.kind === 'steps' ? entry.steps : [])

test('a to-do call that failed and then worked in the same reply folds into the work log; one nothing fixed stays a row', () => {
  const tooLong = 'steps[0] is longer than 200 characters.'
  const fixed = conversation([
    user('u1', 't1'),
    command('c1', 't1'),
    todoCall('td1', 't1', 'add', 'failed', tooLong),
    todoCall('td2', 't1', 'add', 'completed'),
    say('a1', 't1', 'I added a suggested task.', 'final_answer'),
  ])
  assert.deepEqual(rowIds(fixed), ['u1', 'work', 'a1', 'td2'], 'only the call that worked shows as a row')
  const retried = loggedSteps(fixed).find((step) => step.id === 'td1')
  assert.deepEqual({ label: retried.label, status: retried.status, error: retried.message.toolCall.description }, { label: 'Retried a task update', status: 'failed', error: tooLong })

  const unfixed = conversation([user('u1', 't1'), todoCall('td1', 't1', 'complete', 'failed', 'No to-do has the id x.'), say('a1', 't1', 'I could not find it.', 'final_answer')])
  assert.deepEqual(rowIds(unfixed), ['u1', 'work', 'a1'], "a failure nothing recovered from is part of the chat's work")
  const [pill] = [...unfixed.runs.values()].flatMap((run) => run.parts).filter((part) => part.kind === 'pill')
  assert.deepEqual([pill.pill.kind, pill.pill.step.label, pill.pill.step.message.toolCall.description], ['failure', 'Couldn’t finish the task', 'No to-do has the id x.'], 'but it stays in sight, as any failed step does')

  const unfixedAdd = conversation([user('u1', 't1'), todoCall('td1', 't1', 'add', 'failed', 'No task was added or started: this chat is working on "X".'), say('a1', 't1', 'Noted it in the task.', 'final_answer')])
  assert.deepEqual(rowIds(unfixedAdd), ['u1', 'work', 'a1'], 'an add the guard refused leaves no row')
})

test("a chat's own task bookkeeping folds into its work log; only a task it added or started stands after the reply, as a link", () => {
  const result = conversation([
    user('u1', 't1'),
    todoCall('list', 't1', 'list', 'completed'),
    command('c1', 't1'),
    todoCall('update', 't1', 'update', 'completed', 'Updated: "Book the rental car".'),
    todoCall('ready', 't1', 'complete', 'completed', '"Book the rental car" is Ready for review on the user\'s list, with the line "Your car shortlist is ready".'),
    todoCall('closed', 't1', 'complete', 'completed', 'Marked done: "Restart the sync". It left the user\'s open tasks.'),
    todoCall('ready-now', 't1', 'complete', 'completed', 'Finished "Explain how a heat pump works" for the user to look over. Now reply with the result itself in plain words.'),
    todoCall('closed-now', 't1', 'complete', 'completed', 'Finished "Delete the heat pump note". Now reply with the result itself in plain words.'),
    todoCall('reopen', 't1', 'reopen', 'completed', 'Reopened: "Book the rental car".'),
    todoCall('repeat', 't1', 'repeat', 'completed', '"Daily todo" repeats daily at 8:45 AM, in its own chat.'),
    todoCall('message', 't1', 'message', 'completed', 'Sent to the chat of "Book the hotel".'),
    todoCall('added', 't1', 'add', 'completed', 'Added to the user\'s Tasks list as an idea for them to start: "Buy travel insurance". Its task page is #/?todo=ins-1'),
    todoCall('started', 't1', 'start', 'completed', 'Started "Book the hotel". Its task page is #/?todo=hotel-1'),
    say('a1', 't1', 'The car shortlist is ready.', 'final_answer'),
  ])
  assert.deepEqual(rowIds(result), ['u1', 'work', 'a1', 'added', 'started'], 'no "Updated this task" or "Marked this task done" rows')
  const steps = loggedSteps(result).filter((step) => step.category === 'task')
  assert.deepEqual(steps.map((step) => [step.id, step.label]), [
    ['list', 'Looked at your tasks'],
    ['update', 'Updated the task'],
    ['ready', 'Marked the task ready for review'],
    ['closed', 'Marked the task done'],
    ['ready-now', 'Marked the task ready for review'],
    ['closed-now', 'Marked the task done'],
    ['reopen', 'Reopened the task'],
    ['repeat', 'Set when the task repeats'],
    ['message', 'Sent the task a follow-up'],
  ])
  assert.equal(steps[1].message.toolCall.description, 'Updated: "Book the rental car".', "its sheet says what the tool answered")
  assert.equal(stepGroupTitle('task', steps.slice(0, 2)), 'Updated your tasks 2 times')

  const running = conversation([user('u1', 't1'), todoCall('u', 't1', 'update', 'inProgress'), todoCall('a', 't1', 'add', 'inProgress')], { isTurnInProgress: true })
  assert.deepEqual(rowIds(running), ['u1', 'work', 'a'], 'an add on its way shows where its link will be')
  const claudeCall = { ...todoCall('u', 't1', 'update', 'inProgress'), toolCall: { kind: 'mcp', label: 'todo_update', detail: 'codexui', status: 'inProgress', progress: '' } }
  assert.equal(liveActivityLabel([claudeCall], ''), 'Updating the task', 'a task step says what it does while it runs, never the tool')
})

test('only a later success of the same tool in the same reply recovers a failure, and looking up the list fixes nothing else', () => {
  const ids = (messages) => [...recoveredFailureIds(messages)].sort()
  assert.deepEqual(ids([todoCall('a', 't1', 'add', 'failed'), todoCall('b', 't1', 'add', 'completed')]), ['a'])
  assert.deepEqual(ids([todoCall('a', 't1', 'add', 'failed'), todoCall('b', 't1', 'start', 'completed')]), ['a'], 'starting the task instead counts')
  assert.deepEqual(ids([todoCall('a', 't1', 'add', 'failed'), todoCall('b', 't2', 'add', 'completed')]), [], 'a later reply is not a retry')
  assert.deepEqual(ids([todoCall('b', 't1', 'add', 'completed'), todoCall('a', 't1', 'add', 'failed')]), [], 'a success before the failure fixes nothing')
  assert.deepEqual(ids([todoCall('a', 't1', 'complete', 'failed'), todoCall('b', 't1', 'list', 'completed')]), [], 'looking up the list fixes nothing')
  assert.deepEqual(ids([todoCall('a', 't1', 'list', 'failed'), todoCall('b', 't1', 'list', 'completed')]), ['a'])
  assert.deepEqual(ids([cardCall('a', 't1', 'failed'), todoCall('b', 't1', 'add', 'completed')]), [], 'another tool fixes nothing')
  assert.deepEqual(ids([cardCall('a', 't1', 'failed'), cardCall('b', 't1', 'inProgress')]), [], 'a retry still running fixes nothing yet')
  assert.deepEqual(ids([cardCall('a', 't1', 'failed'), cardCall('b', 't1', 'completed')]), ['a'])
  assert.deepEqual(ids([
    command('c1', 't1', { command: 'npm test', status: 'failed', exitCode: 1 }),
    command('c2', 't1', { command: 'git status' }),
    command('c3', 't1', { command: 'npm test --silent', status: 'failed', exitCode: 1 }),
    command('c4', 't1', { command: 'npm test --silent' }),
  ]), ['c3'], 'a command is retried only by the same command')
})

test('an inbox card retried and a tool retried show no failure: the card folds into the log, the tool loses its pill', () => {
  const result = conversation([
    user('u1', 't1'),
    tool('w1', 't1', { label: 'Navigate', detail: 'browser', status: 'failed', statusLabel: 'Failed', tone: 'error', description: 'Timeout' }),
    tool('w2', 't1', { label: 'Navigate', detail: 'browser' }),
    cardCall('ib1', 't1', 'failed', 'evidence[0].path must be an absolute path.'),
    cardCall('ib2', 't1', 'completed'),
    tool('x1', 't1', { label: 'Screenshot', detail: 'browser', status: 'failed', statusLabel: 'Failed', tone: 'error' }),
    say('a1', 't1', 'The report is in your inbox.', 'final_answer'),
  ])
  assert.deepEqual(rowIds(result), ['u1', 'work', 'a1', 'ib2'])
  const run = [...result.runs.values()][0]
  assert.deepEqual(run.parts.map((part) => part.kind === 'pill' ? `pill:${part.pill.step.id}` : 'segment'), ['segment', 'pill:x1'], 'only the failure nothing fixed is a pill')
  assert.deepEqual(loggedSteps(result).map((step) => `${step.id}:${step.status}`), ['w1:failed', 'w2:done', 'ib1:failed'])
  assert.equal(loggedSteps(result)[2].label, 'Retried posting a card')
})

test("a chat closing its card says so in the live pill, and a close it retried folds into the log as one; a post doesn't fix a failed close", () => {
  const closing = claudeHistory([['mcp__codexui__inbox_post', { closeItemId: 'ibx_0123456789ab', closeReason: 'You answered in chat' }]], 'inProgress')
  assert.equal(liveActivityLabel(closing, 'Thinking'), 'Closing a card')
  assert.equal(closing.find((message) => message.inboxPost)?.inboxPost.action, 'close')

  const closeCall = (id, status, resultText = '') => ({ ...cardCall(id, 't1', status, resultText), inboxPost: { action: 'close', cardId: status === 'failed' ? '' : 'ibx_1', kind: '', title: '', status, resultText } })
  const retried = conversation([user('u1', 't1'), command('c1', 't1'), closeCall('x1', 'failed', 'closeReason is required.'), closeCall('x2', 'completed'), say('a1', 't1', 'Closed it.', 'final_answer')])
  assert.deepEqual(rowIds(retried), ['u1', 'work', 'a1', 'x2'], 'the close that worked stands as a row where the chat closed the card')
  assert.equal(loggedSteps(retried).find((step) => step.id === 'x1').label, 'Retried closing a card')
  assert.deepEqual([...recoveredFailureIds([closeCall('x1', 'failed'), cardCall('p1', 't1', 'completed')])], [], 'posting a card is not closing one')
})

test('where a chat condensed is one quiet row between its replies, never a work step, from every backend\'s history', async () => {
  const { quietNotesFor, CONDENSED_NOTE } = await loadModule('../src/utils/continueNotes.ts')
  const messages = normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [
    { id: 't1', status: 'completed', items: [
      { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Check my mail' }] },
      { type: 'commandExecution', id: 'c1', command: 'gws gmail list', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0 },
      { type: 'agentMessage', id: 'a1', text: 'Two bills due.' },
    ] },
    // A condense CodexUI asked for, marked twice as Claude's boundary and summary once were.
    { id: 'c-turn', status: 'completed', items: [{ type: 'contextCompaction', id: 'b1' }, { type: 'contextCompaction', id: 's1' }] },
    { id: 't2', status: 'completed', items: [
      { type: 'userMessage', id: 'u2', content: [{ type: 'text', text: 'Thanks' }] },
      { type: 'agentMessage', id: 'a2', text: 'Any time.' },
    ] },
  ] } })
  const { rows, runs } = conversation(messages)
  assert.deepEqual(rows.map((row) => row.messageType), ['userMessage', 'workLog', 'agentMessage', 'contextCompaction', 'userMessage', 'agentMessage'])
  assert.ok([...runs.values()].every((run) => JSON.stringify(run.parts).indexOf('contextCompaction') === -1), 'never a step in a work log')
  const marker = rows.find((row) => row.messageType === 'contextCompaction')
  assert.equal(marker.text, CONDENSED_NOTE)
  assert.equal(quietNotesFor(rows).notes.get(marker.id), 'Earlier messages condensed')
  assert.ok(!rows.some((row) => row.text === '/compact'))

  // Mid-reply, between two steps, it still stands on its own and splits the log.
  const midReply = conversation([user('u1', 't1'), command('c1', 't1'), { id: 'k1', role: 'system', text: CONDENSED_NOTE, messageType: 'contextCompaction', turnId: 't1', turnIndex: 0 }, command('c2', 't1'), say('a1', 't1', 'Done.')])
  assert.deepEqual(midReply.rows.map((row) => row.messageType), ['userMessage', 'workLog', 'contextCompaction', 'workLog', 'agentMessage'])
})

test('plan updates do not show as work log steps', () => {
  const plan = { ...tool('p1', 't1', { label: 'Update plan', detail: '2 of 5 done' }), planUpdate: { kind: 'replace', steps: [] } }
  const result = conversation([user('u1', 't1'), command('c1', 't1'), plan, say('a1', 't1', 'Done.', 'final_answer')])
  const steps = result.runs.get('work:c1').parts.flatMap((part) => part.kind === 'segment' ? part.segment.entries : [])
  assert.deepEqual(steps.flatMap((entry) => entry.kind === 'steps' ? entry.steps.map((step) => step.id) : []), ['c1'])
})

test('loading a tool is plumbing: no step, no count, and never its "select:mcp__…" query', () => {
  const load = tool('l1', 't1', { label: 'Load tools', detail: 'select:mcp__codexui__todo_update,mcp__codexui__inbox_post' })
  const result = conversation([user('u1', 't1'), load, command('c1', 't1'), say('a1', 't1', 'Done.', 'final_answer')])
  const run = result.runs.get('work:c1')
  const steps = run.parts.flatMap((part) => part.kind === 'segment' ? part.segment.entries : []).flatMap((entry) => entry.kind === 'steps' ? entry.steps : [])
  assert.deepEqual(steps.map((step) => step.id), ['c1'])
  assert.equal(segmentSummary(run.parts[0].segment), '1 step')
  assert.equal(workStepFor(load), null)
  assert.equal(liveActivityLabel([{ ...load, toolCall: { ...load.toolCall, status: 'inProgress' } }], ''), 'Thinking it through', 'the live pill never names it either')
})

const { placeRequests, isApprovalRequest } = await loadModule('../src/components/content/chat/pinnedRequests.ts')

test("a started task pins its chat's approvals and questions above the reply bar, oldest first; other requests and other chats keep the feed", () => {
  const request = (id, method, minutesAgo) => ({ id, method, threadId: 'claude-task', turnId: 't', itemId: `i${String(id)}`, receivedAtIso: new Date(Date.UTC(2026, 11, 12, 12, 0) - minutesAgo * 60_000).toISOString(), params: {} })
  const question = request(2, 'item/tool/requestUserInput', 2)
  const command = request(1, 'item/commandExecution/requestApproval', 3)
  const files = request(4, 'item/fileChange/requestApproval', 1)
  const toolCall = request(3, 'item/tool/call', 5)
  const requests = [question, toolCall, files, command]

  const pinned = placeRequests(requests, true)
  assert.deepEqual(pinned.pinned.map((entry) => entry.id), [1, 2, 4], 'the approval it waits on longest first, then the question, then the newer approval')
  assert.deepEqual(pinned.feed.map((entry) => entry.id), [3], 'a tool call stays at the end of the feed')
  assert.deepEqual(placeRequests(requests, false), { pinned: [], feed: requests }, 'other chats pin nothing')
  assert.deepEqual(placeRequests([], true), { pinned: [], feed: [] })
  assert.deepEqual(requests.map((entry) => isApprovalRequest(entry)), [false, false, true, true])
  assert.equal(isApprovalRequest({ method: 'item/permissions/requestApproval' }), true)
})

const changesCard = (turnId, files) => ({
  id: `${turnId}:turn-diff`, role: 'system', text: '', messageType: 'turnDiff', turnId, turnIndex: 0,
  reviewChanges: { files: files.map(([path, kind, additions = 3]) => ({ path, kind, additions, deletions: 0, lines: [], totalLines: additions, isTruncated: false })), fileCount: files.length, additions: 3, deletions: 0, changeCount: files.length, patchBatches: [] },
})

test("a folded changes card becomes one step at the end of its turn's work log, and leaves the feed", () => {
  const folded = conversation([
    user('u1', 't1', 'Explain how a heat pump works'),
    tool('read', 't1', { label: 'Read file', detail: '/w/notes.md' }),
    command('c1', 't1'),
    say('a1', 't1', 'Here is how a heat pump works.', 'final_answer'),
    changesCard('t1', [['/w/heat-pump.md', 'add']]),
    worked('t1', 'Worked for 4s'),
  ])
  assert.deepEqual(folded.rows.map((row) => row.id), ['u1', 'work:read', 'a1', 't1:turn-diff'])
  const after = foldChangesIntoWorkLog(folded, new Set(['t1:turn-diff']))
  assert.deepEqual(after.rows.map((row) => row.id), ['u1', 'work:read', 'a1'], 'no changes card under the reply')
  const [segment] = after.runs.get('work:read').parts.map((part) => part.segment)
  assert.equal(segmentSummary(segment), 'Worked for 4s · 3 steps')
  const step = segment.entries.at(-1).steps[0]
  assert.deepEqual([step.category, step.label, step.status], ['edit', 'Created heat-pump.md', 'done'])
  assert.equal(step.message.text, '/w/heat-pump.md: added, +3 −0', 'its sheet lists the files it changed')
  assert.deepEqual(folded.rows.map((row) => row.id), ['u1', 'work:read', 'a1', 't1:turn-diff'], 'the conversation it was given is left as it was')
  assert.equal(foldChangesIntoWorkLog(folded, new Set()), folded)
})

test("a folded changes card whose turn did no other work gets a work log of its own, before the turn's reply", () => {
  const folded = conversation([
    user('u1', 't1', 'Write it down'),
    say('a1', 't1', 'Written.', 'final_answer'),
    changesCard('t1', [['/w/heat-pump.md', 'add'], ['/w/more.md', 'add']]),
  ])
  const after = foldChangesIntoWorkLog(folded, new Set(['t1:turn-diff']))
  assert.deepEqual(after.rows.map((row) => row.id), ['u1', 'work:t1:turn-diff', 'a1'])
  assert.equal(stepGroupTitle('edit', after.runs.get('work:t1:turn-diff').parts[0].segment.entries[0].steps), 'Created 2 files')
  assert.equal(fileChangesLabel({ files: [{ path: 'a/notes.md', kind: 'update' }], fileCount: 1 }), 'Edited notes.md')
})

test('a reply to [Task] notes that wrote nothing leaves the feed, and a note with a task\'s reply stays as its card; a bare done note leaves with it; a reply that wrote, posted a card, failed or still runs stays', () => {
  const head = '[Task] “Write a two-line haiku about tea”'
  const notes = (id, turnId, text = `${head} finished a reply (task td1, chat claude-t1):\nYour tea haiku is saved in tea-haiku.md.`) => user(id, turnId, text)
  const folded = conversation([
    notes('n1', 'silent'), todoCall('l1', 'silent', 'list', 'completed'),
    notes('n2', 'bare', `${head} was marked done (task td1).`),
    notes('n3', 'answered'), say('a3', 'answered', 'Your tea haiku is ready.', 'final_answer'),
    notes('n4', 'carded'), cardCall('p4', 'carded', 'completed'),
    user('n5', 'mixed', `[Inbox] Approved your review “The haiku” (card ibx_1).\n\n${head} was marked done (task td1).`),
    notes('n6', 'failing'), todoCall('f6', 'failing', 'update', 'failed', 'No to-do has the id x.'),
    user('u7', 'asked', 'Write me a haiku'),
    notes('n8', 'live'), todoCall('l8', 'live', 'list', 'inProgress'),
  ], { isTurnInProgress: true })
  const shown = withoutSilentNoteReplies(folded, 'live')
  assert.deepEqual(rowIds(shown), ['n1', 'n3', 'a3', 'n4', 'p4', 'n5', 'n6', 'work', 'u7', 'n8', 'work'], 'the result stays as its card; the done note and the silent reply\'s work leave')
  assert.equal(withoutSilentNoteReplies(conversation([user('u1', 't1'), say('a1', 't1', 'Done.', 'final_answer')]), null).rows.length, 2, 'any other turn is left as it was')
})

test('a reply to [Task] notes that says only NO_REPLY, however wrapped, leaves the feed as an empty one does, and its note stays as a card; one that also posted a card keeps the card', () => {
  const note = (id, turnId) => user(id, turnId, `[Task] “Write a birthday toast” finished a reply (task td1, chat claude-t1):\nYour toast is ready.\n(The user sees this note as a card. If you have nothing to add, reply with only NO_REPLY.)`)
  const folded = conversation([
    user('u0', 'asked', 'Write me a toast'), say('a0', 'asked', 'Started it.', 'final_answer'),
    note('n1', 'plain'), say('a1', 'plain', 'NO_REPLY', 'final_answer'),
    note('n2', 'wrapped'), say('a2', 'wrapped', '**`no_reply`.**'),
    note('n3', 'checked'), say('c3', 'checked', 'Let me look at the task.', 'commentary'), todoCall('l3', 'checked', 'list', 'completed'), say('a3', 'checked', 'NO_REPLY', 'final_answer'),
    note('n4', 'carded'), cardCall('p4', 'carded', 'completed'), say('a4', 'carded', 'NO_REPLY', 'final_answer'),
    note('n5', 'said'), say('a5', 'said', 'I suggest sending it tonight, since the party is tomorrow.', 'final_answer'),
  ])
  assert.deepEqual(rowIds(withoutSilentNoteReplies(folded, null)), ['u0', 'a0', 'n1', 'n2', 'n3', 'n4', 'p4', 'n5', 'a5'], 'each result keeps its card; only the NO_REPLY replies and their work leave')
})

test('NO_REPLY never shows in any reply: not as the answer, not along the way, not while a live reply may still become it', () => {
  const done = conversation([
    user('u1', 't1', 'Anything to add?'), say('c1', 't1', '`NO_REPLY`', 'commentary'), command('x1', 't1'), say('a1', 't1', 'NO_REPLY.', 'final_answer'),
  ])
  assert.deepEqual(rowIds(withoutSilentNoteReplies(done, null)), ['u1', 'work'], 'the asking stays; the reply renders nothing')
  const narrated = [...done.runs.values()].flatMap((run) => run.parts).flatMap((part) => part.kind === 'segment' ? part.segment.entries : [])
  assert.deepEqual(narrated.filter((entry) => entry.kind === 'narration'), [], 'nor in the work log')

  const live = (text) => conversation([user('u2', 't2', 'Anything to add?'), command('x2', 't2'), say('s2', 't2', text)], { isTurnInProgress: true })
  const livePieces = (text) => [...live(text).runs.values()].flatMap((run) => run.parts)
    .flatMap((part) => part.kind === 'segment' ? part.segment.entries : []).filter((entry) => entry.kind === 'narration').map((entry) => entry.message.text)
  for (const streaming of ['N', 'NO_', 'NO_REP', '`NO_REPLY`']) assert.deepEqual(livePieces(streaming), [], streaming)
  assert.deepEqual(livePieces('No, the toast is fine.'), ['No, the toast is fine.'], 'a real reply shows once it can no longer be NO_REPLY')
})

/** One reply in a channel's chat, as its history comes back, with the time it took. */
const replyWith = (items, took = 'Worked for 6s') => [
  ...normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [{ id: 't1', status: 'completed', items: [
    { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'What is left on my list?' }] },
    ...items,
    { type: 'agentMessage', id: 'a1', text: 'Two tasks are left.', phase: 'final_answer' },
  ] }] } }),
  worked('t1', took),
]
const lines = (messages, look) => [...conversation(messages).runs.values()]
  .flatMap((run) => run.parts.filter((part) => part.kind === 'segment').map((part) => segmentSummary(part.segment, look)))

test("in a conversation, work that only kept CodexUI's books has no line; a coding chat keeps its line", () => {
  const books = [
    mcpItem('l', 'codexui', 'todo_update', { action: 'list' }, 0),
    mcpItem('u', 'codexui', 'todo_update', { action: 'update', todoId: 'td1', headline: 'Comparing cars' }, 0.1),
    mcpItem('c', 'codexui', 'channels', { action: 'list' }, 0.2),
    mcpItem('r', 'codexui', 'channels', { action: 'read', channel: 'holiday plans' }, 0.3),
    mcpItem('p', 'codexui', 'inbox_post', { kind: 'review', title: 'Read the draft' }, 0.4),
  ]
  for (const item of books) {
    const messages = replyWith([item])
    // A card it posted stands after the reply as its own row, so it was never a step.
    assert.deepEqual(lines(messages, 'conversation').filter(Boolean), [], `${item.tool} ${item.arguments.action ?? ''}`)
    assert.equal([...conversation(messages).runs.values()].some((run) => workLogShows(run, 'conversation')), false)
  }
  assert.deepEqual(lines(replyWith(books.slice(0, 4)), 'conversation'), [''], 'nor does all of it together')
  assert.deepEqual(lines(replyWith([books[0]]), 'session'), ['Worked for 6s · 1 step'], 'a coding chat says as before')
  assert.equal(workLogShows([...conversation(replyWith([books[0]])).runs.values()][0], 'session'), true)
  const retried = [
    user('u1', 't1'),
    todoCall('f1', 't1', 'add', 'failed', 'steps[0] is too long.'), todoCall('f2', 't1', 'add', 'completed'),
    cardCall('p1', 't1', 'failed', 'title is empty.'), cardCall('p2', 't1', 'completed'),
    say('a1', 't1', 'Added it.', 'final_answer'), worked('t1'),
  ]
  assert.deepEqual(lines(retried, 'session'), ['Worked for 1m 5s · 2 steps'])
  assert.deepEqual(lines(retried, 'conversation'), [''], 'a task or card call that failed before its retry worked is bookkeeping too')
})

test('in a conversation, one other step names what it did, in its own words; several read as before', () => {
  const look = mcpItem('l', 'codexui', 'todo_update', { action: 'list' }, 0)
  const gmail = mcpItem('g', 'claude_ai_Gmail', 'search_threads', { query: 'newer_than:2d' }, 0.1)
  assert.deepEqual(lines(replyWith([look, gmail]), 'conversation'), ['Searched Gmail · 6s'])
  assert.deepEqual(lines(replyWith([gmail], 'Worked for 1m 5s'), 'conversation'), ['Searched Gmail · 1m 5s'])
  assert.deepEqual(lines(replyWith([mcpItem('m', 'codexui', 'channels', { action: 'message', channel: 'holiday plans', message: 'Book it.' }, 0)]), 'conversation'), ['Messaged holiday plans · 6s'])
  assert.deepEqual(lines(replyWith([mcpItem('d', 'codexui', 'todo_update', { action: 'complete', todoId: 'td1', review: false }, 0)]), 'conversation'), ['Marked the task done · 6s'])
  const described = [user('u1', 't1'), command('c1', 't1', { description: 'Show the saved rain poem file' }), say('a1', 't1', 'It holds the three lines.', 'final_answer'), worked('t1')]
  assert.deepEqual(lines(described, 'conversation'), ['Showed the saved rain poem file · 1m 5s'])
  const bare = [user('u1', 't1'), command('c1', 't1'), say('a1', 't1', 'Done.', 'final_answer')]
  assert.deepEqual(lines(bare, 'conversation'), ['Ran a command'], "a command without Claude's words is never code on the line, and a later log has no time")
  const several = replyWith([look, gmail, mcpItem('k', 'claude_ai_Google_Calendar', 'list_events', {}, 0.2)], 'Worked for 1m 5s')
  assert.deepEqual(lines(several, 'conversation'), ['Worked for 1m 5s · 3 steps'])
  assert.deepEqual(lines(several, 'session'), ['Worked for 1m 5s · 3 steps'])
  const narrated = replyWith([{ type: 'agentMessage', id: 'n1', text: 'The JR Fit is cheapest at S$62 a day, so I noted it.', phase: 'commentary' }, look])
  assert.deepEqual(lines(narrated, 'conversation'), ['Worked for 6s · 1 step · 1 reply'], 'what the chat said along the way stays one tap away')
})

const { readTodoToolCall } = await loadModule('../src/api/normalizers/taskTools.ts')
const { addedLines, addsCompact, canUndoAdds, undoLabel } = await loadModule('../src/components/content/chat/todoAdds.ts')

/** A completed add of the to-do tool, as the normalizer reads it. */
const addCall = (id, turnId, todoId, fields = {}) => ({
  id, role: 'system', text: '', messageType: 'mcpToolCall', turnId, turnIndex: 0,
  todoTool: { action: 'add', text: `Task ${todoId}`, note: '', dueAtIso: null, todoId, status: 'completed', count: null, resultText: `Added "Task ${todoId}". Its task page is #/?todo=${todoId}`, userDoes: true, queued: false, duplicate: false, ...fields },
})

test("what one reply added stands after it as one row carrying every add; an add that found its task open folds into the work log; starts, queued tasks and another reply's adds keep their own rows", () => {
  const result = conversation([
    user('u1', 't1'),
    addCall('add-bill', 't1', 'bill'),
    addCall('add-dup', 't1', 'sarah', { duplicate: true, resultText: '"Reply to Sarah" is open already (to-do id sarah), so nothing was added: change that one with update instead of adding another.' }),
    addCall('add-japan', 't1', 'japan', { stepCount: 8 }),
    { ...addCall('start-1', 't1', 'cars'), todoTool: { ...addCall('start-1', 't1', 'cars').todoTool, action: 'start' } },
    addCall('add-queued', 't1', 'itinerary', { queued: true, userDoes: false }),
    addCall('add-idea', 't1', 'insurance', { userDoes: false }),
    say('a1', 't1', 'I added the 2 things due this week and a Japan checklist for the rest.', 'final_answer'),
    user('u2', 't2'),
    addCall('add-milk', 't2', 'groceries', { stepCount: 4 }),
    say('a2', 't2', 'Added your 4 items.', 'final_answer'),
  ])
  assert.deepEqual(rowIds(result), ['u1', 'work', 'a1', 'add-bill', 'start-1', 'add-queued', 'u2', 'a2', 'add-milk'])
  const together = result.rows.find((row) => row.id === 'add-bill').todoTool.added
  assert.deepEqual(together.map((call) => call.todoId), ['bill', 'japan', 'insurance'], "the reply's adds, in order, on its first add's row")
  assert.deepEqual(result.rows.find((row) => row.id === 'add-milk').todoTool.added.map((call) => call.todoId), ['groceries'], 'a reply with one add carries it too, for its Undo')
  assert.equal(result.rows.find((row) => row.id === 'start-1').todoTool.added, undefined, 'a start keeps its row, with nothing to undo')
  const duplicate = loggedSteps(result).find((step) => step.id === 'add-dup')
  assert.deepEqual([duplicate.label, duplicate.status], ['Found it on your list already', 'done'], 'nothing was added, so it is part of the work')
})

test('the block says what the reply added in one line per kind, its checklists last with their items; Undo takes it back while nothing in it was touched', () => {
  const todo = (id, text, fields = {}) => ({ id, text, note: null, createdAtIso: '2026-12-13T14:33:00.000Z', updatedAtIso: '2026-12-13T14:33:00.000Z', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'everything', userDoes: true, follow: true, steps: [], updates: [], resources: [], ...fields })
  const items = (count, ticked = 0) => Array.from({ length: count }, (_, index) => ({ text: `Item ${String(index + 1)}`, status: index < ticked ? 'done' : 'todo' }))
  const call = (todoId, fields = {}) => ({ action: 'add', text: `Called ${todoId}`, note: '', dueAtIso: null, todoId, status: 'completed', count: null, resultText: '', userDoes: true, ...fields })
  const japan = { call: call('japan', { stepCount: 8 }), todo: todo('japan', 'Get ready for Japan', { steps: items(8) }) }
  const bill = { call: call('bill'), todo: todo('bill', 'Pay the MyRepublic bill') }
  const sarah = { call: call('sarah'), todo: todo('sarah', 'Reply to Sarah') }
  const idea = { call: call('insurance', { userDoes: false }), todo: todo('insurance', 'Compare travel insurance', { userDoes: undefined }) }
  const said = (lines) => lines.map((line) => `${line.lead} ${line.tasks.map((task) => `${task.title}${task.todoId ? '' : ' (gone)'}${task.items ? ` · ${String(task.items)} items` : ''}`).join(', ')}`)

  assert.deepEqual(said(addedLines([japan, bill, idea, sarah])), ['Added 3 to-dos: Pay the MyRepublic bill, Reply to Sarah, Get ready for Japan · 8 items', 'Suggested an idea: Compare travel insurance'])
  assert.deepEqual(said(addedLines([japan])), ['Added a checklist: Get ready for Japan · 8 items'])
  assert.deepEqual([addsCompact([japan, bill], true), addsCompact([japan], true), addsCompact([bill], true), addsCompact([{ ...bill, todo: null }], true), addsCompact([{ ...bill, todo: null }], false)], [true, true, false, true, false], 'several, or one checklist, as one line; one plain to-do keeps its row until it is gone')
  assert.equal(undoLabel(addedLines([japan, bill, idea, sarah])), 'Remove the 3 to-dos and the idea this reply added')

  assert.equal(canUndoAdds([japan, bill, idea]), true)
  assert.equal(canUndoAdds([{ ...japan, todo: { ...japan.todo, steps: items(8, 1) } }, bill]), false, 'an item ticked: the user is using it')
  assert.equal(canUndoAdds([japan, { ...bill, todo: { ...bill.todo, completedAtIso: '2026-12-14T01:00:00.000Z' } }]), false, 'one done')
  assert.equal(canUndoAdds([japan, { ...idea, todo: { ...idea.todo, threadId: 'claude-1' } }]), false, 'one started')
  assert.equal(canUndoAdds([{ ...japan, todo: null }, bill]), true, 'one removed already: Undo takes back the rest')

  const gone = [{ ...japan, todo: null }, { ...bill, todo: null }]
  assert.deepEqual(said(addedLines(gone)), ['Removed 2 to-dos: Called bill (gone), Called japan (gone) · 8 items'], 'taken back: said as removed, with no links')
  assert.equal(canUndoAdds(gone), false)
  assert.deepEqual(said(addedLines(gone, false)), ['Added 2 to-dos: Called bill, Called japan · 8 items'], 'before the list loads, nothing reads as gone')
})

test('an add says whom it was for, whether a chat queued it, how many items it gave, and whether it added nothing', () => {
  const item = (args, text, status = 'completed') => ({ type: 'mcpToolCall', server: 'codexui', tool: 'todo_update', status, arguments: args, result: { content: [{ type: 'text', text }] } })
  const checklist = readTodoToolCall(item({ action: 'add', text: 'Get ready for Japan', userDoes: true, steps: [{ text: 'Book the car', dueAtIso: '2026-12-20T20:00:00+08:00' }, 'Pack'] }, 'Added "Get ready for Japan" as the user\'s own to-do, with a checklist of 2 items. To-do id: japan. Its task page is #/?todo=japan'))
  assert.deepEqual([checklist.todoId, checklist.userDoes, checklist.queued, checklist.duplicate, checklist.stepCount], ['japan', true, false, false, 2])
  const queued = readTodoToolCall(item({ action: 'add', text: 'Draft the itinerary', queue: true }, 'Queued "Draft the itinerary" for you to start yourself (to-do id it1). Its task page is #/?todo=it1'))
  assert.deepEqual([queued.userDoes, queued.queued], [false, true])
  const open = readTodoToolCall(item({ action: 'add', text: 'Reply to Sarah' }, '"Reply to Sarah" is open already (to-do id sarah), so nothing was added: change that one with update instead of adding another. Its task page is #/?todo=sarah'))
  assert.equal(open.duplicate, true)
  const titled = readTodoToolCall(item({ action: 'add', text: 'Check whether the shop is open already' }, 'Added "Check whether the shop is open already" as an idea for the user to start. To-do id: shop. Its task page is #/?todo=shop'))
  assert.equal(titled.duplicate, false, 'words in a title never read as nothing added')
})
