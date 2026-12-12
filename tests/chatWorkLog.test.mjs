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
const { buildFoldedConversation, liveActivityLabel, recoveredFailureIds, segmentSummary, stepGroupTitle, workStepFor } = await loadModule('../src/components/content/chat/workLog.ts')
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
  assert.equal(liveActivityLabel([running], 'Running command'), 'Running: Count .vue files')
  assert.equal(liveActivityLabel([command('c2', 't1', { status: 'inProgress', exitCode: null, command: "/bin/zsh -lc 'npm test'" })], ''), 'Running: npm test')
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
  const card = { id: 'ib1', role: 'system', text: 'Which cache?', messageType: 'dynamicToolCall', turnId: 't1', turnIndex: 0, inboxPost: { cardId: 'ibx_1', kind: 'decision', title: 'Which cache?', status: 'completed', resultText: '' } }
  const result = conversation([user('u1', 't1'), command('c1', 't1'), card, command('c2', 't1'), say('a1', 't1', 'I asked you in the inbox.', 'final_answer')])
  assert.deepEqual(result.rows.map((row) => row.id), ['u1', 'work:c1', 'a1', 'ib1'])
})

const todoCall = (id, turnId, action, status, resultText = '') => ({
  id, role: 'system', text: '', messageType: 'mcpToolCall', turnId, turnIndex: 0,
  todoTool: { action, text: 'Test a sharper positioning', note: '', dueAtIso: null, todoId: '', status, count: null, resultText },
})
const cardCall = (id, turnId, status, resultText = '') => ({
  id, role: 'system', text: '', messageType: 'dynamicToolCall', turnId, turnIndex: 0,
  inboxPost: { cardId: status === 'completed' ? 'ibx_1' : '', kind: 'review', title: 'Report', status, resultText },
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
  assert.deepEqual({ label: retried.label, status: retried.status, error: retried.message.toolCall.description }, { label: 'Retried a to-do update', status: 'failed', error: tooLong })

  const unfixed = conversation([user('u1', 't1'), todoCall('td1', 't1', 'complete', 'failed', 'No to-do has the id x.'), say('a1', 't1', 'I could not find it.', 'final_answer')])
  assert.deepEqual(rowIds(unfixed), ['u1', 'a1', 'td1'], 'a failure nothing recovered from stays a row after the reply')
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
  assert.equal(loggedSteps(result)[2].label, 'Retried a card for your inbox')
})

test('plan updates do not show as work log steps', () => {
  const plan = { ...tool('p1', 't1', { label: 'Update plan', detail: '2 of 5 done' }), planUpdate: { kind: 'replace', steps: [] } }
  const result = conversation([user('u1', 't1'), command('c1', 't1'), plan, say('a1', 't1', 'Done.', 'final_answer')])
  const steps = result.runs.get('work:c1').parts.flatMap((part) => part.kind === 'segment' ? part.segment.entries : [])
  assert.deepEqual(steps.flatMap((entry) => entry.kind === 'steps' ? entry.steps.map((step) => step.id) : []), ['c1'])
})
