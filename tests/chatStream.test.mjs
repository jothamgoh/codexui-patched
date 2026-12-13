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

const { normalizeThreadMessagesV2 } = await loadModule('../src/api/normalizers/v2.ts')
const { claudePlanFromMessages, codexPlan, isPlanCurrent, planPillLabel, planProgress } = await loadModule('../src/components/content/chat/plan.ts')
const { firstNewRowId, formatStreamTime, timeLabelsByRowId, turnTimesFrom } = await loadModule('../src/components/content/chat/streamMarks.ts')
const { checkInGreetings } = await loadModule('../src/components/content/chat/dayGreeting.ts')
const { taskNoteText } = await loadModule('../src/utils/taskNotes.ts')
const { readCodexPlanUpdate } = await loadModule('../src/utils/conversationMessages.ts')

const at = (iso) => Date.parse(iso)
const seconds = (iso) => Math.floor(Date.parse(iso) / 1000)

function threadWith(turns) {
  return { thread: { id: 't', cwd: '/w', turns } }
}

const planCall = (id, args, status = 'completed', text = '') => ({
  type: 'mcpToolCall', id, server: '3 of 5 done', tool: 'Update plan', arguments: args, status,
  result: status === 'completed' ? { content: [{ type: 'text', text }] } : null, error: null,
})

test('messages carry their turn start and end times from the history', () => {
  const messages = normalizeThreadMessagesV2(threadWith([
    { id: 'a', status: 'completed', startedAt: seconds('2026-12-11T10:00:00Z'), completedAt: seconds('2026-12-11T10:05:00Z'), items: [
      { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'Hi' }] },
      { type: 'agentMessage', id: 'r', text: 'Hello.' },
    ] },
    { id: 'b', status: 'inProgress', startedAt: seconds('2026-12-11T12:00:00Z'), completedAt: null, items: [
      { type: 'userMessage', id: 'u2', content: [{ type: 'text', text: 'More' }] },
    ] },
  ]))
  assert.deepEqual(messages.map((m) => [m.id, m.turnStartedAtMs, m.turnCompletedAtMs]), [
    ['u', at('2026-12-11T10:00:00Z'), at('2026-12-11T10:05:00Z')],
    ['r', at('2026-12-11T10:00:00Z'), at('2026-12-11T10:05:00Z')],
    ['u2', at('2026-12-11T12:00:00Z'), undefined],
  ])
})

test('TodoWrite becomes a plan with the current step and its progress', () => {
  const messages = normalizeThreadMessagesV2(threadWith([{ id: 'a', status: 'completed', items: [
    planCall('p1', { todos: [{ content: 'Read the reports', status: 'pending', activeForm: 'Reading the reports' }] }),
    planCall('p2', { todos: [
      { content: 'Read the reports', status: 'completed', activeForm: 'Reading the reports' },
      { content: 'Find the cause', status: 'in_progress', activeForm: 'Finding the cause' },
      { content: 'Fix it', status: 'pending', activeForm: 'Fixing it' },
    ] }),
  ] }]))
  const plan = claudePlanFromMessages(messages)
  assert.deepEqual(plan.steps.map((step) => [step.text, step.status]), [
    ['Read the reports', 'completed'], ['Find the cause', 'inProgress'], ['Fix it', 'pending'],
  ])
  assert.equal(plan.turnId, 'a')
  assert.deepEqual(planProgress(plan), { current: plan.steps[1], number: 2, total: 3, done: 1 })
  assert.equal(planPillLabel(plan), 'Step 2 of 3 · Finding the cause')
})

test('TaskCreate and TaskUpdate build the plan task by task', () => {
  const messages = normalizeThreadMessagesV2(threadWith([{ id: 'a', status: 'completed', items: [
    planCall('c1', { subject: 'Write the launcher', activeForm: 'Writing the launcher' }, 'completed', 'Task #1 created successfully: Write the launcher'),
    planCall('c2', { subject: 'Test it' }, 'completed', 'Task #2 created successfully: Test it'),
    planCall('c3', { subject: 'Drop this' }, 'completed', 'Task #3 created successfully: Drop this'),
    planCall('u1', { taskId: '1', status: 'completed' }),
    planCall('u2', { taskId: '2', status: 'in_progress' }),
    planCall('u3', { taskId: '3', status: 'deleted' }),
  ] }]))
  const plan = claudePlanFromMessages(messages)
  assert.deepEqual(plan.steps.map((step) => [step.text, step.status]), [['Write the launcher', 'completed'], ['Test it', 'inProgress']])
  assert.equal(planPillLabel(plan), 'Step 2 of 2 · Test it')
})

test('a chat without plan tool calls has no plan, and a finished old plan is not current', () => {
  assert.equal(claudePlanFromMessages([{ id: 'x', role: 'assistant', text: 'Hi' }]), null)
  const done = { steps: [{ text: 'A', activeText: '', status: 'completed' }], explanation: '', turnId: 'old' }
  assert.equal(isPlanCurrent(done, 'live'), false)
  assert.equal(isPlanCurrent(done, 'old'), true)
  assert.equal(planPillLabel(done), 'Done · A')
  assert.equal(planPillLabel({ ...done, steps: [...done.steps, { text: 'B', activeText: '', status: 'completed' }] }), 'All 2 steps done')
})

test('Codex plan updates are read from turn/plan/updated', () => {
  const update = readCodexPlanUpdate({ threadId: 't1', turnId: 'turn-9', explanation: 'Tests first', plan: [
    { step: 'Write the test', status: 'completed' }, { step: 'Fix the bug', status: 'inProgress' }, { step: '  ', status: 'pending' },
  ] }, '2026-12-12T01:00:00.000Z')
  assert.equal(update.threadId, 't1')
  const plan = codexPlan(update)
  assert.deepEqual(plan.steps.map((step) => step.status), ['completed', 'inProgress'])
  assert.equal(plan.explanation, 'Tests first')
  assert.equal(readCodexPlanUpdate({ threadId: 't1' }), null)
})

test('to-do tool calls from Codex and Claude carry what they did', () => {
  const messages = normalizeThreadMessagesV2(threadWith([{ id: 'a', status: 'completed', items: [
    { type: 'dynamicToolCall', id: 'd1', tool: 'todo_update', arguments: { action: 'add', text: 'Review the ideas doc', dueAtIso: '2026-12-13T01:00:00.000Z' }, status: 'completed', contentItems: [{ type: 'inputText', text: 'Added.' }], success: true },
    { type: 'mcpToolCall', id: 'm1', server: 'codexui', tool: 'todo_update', arguments: { action: 'list' }, status: 'completed', result: { content: [{ type: 'text', text: 'You have 3 open to-dos.' }] }, error: null },
    { type: 'mcpToolCall', id: 'm2', server: 'codexui', tool: 'todo_update', arguments: { action: 'complete', todoId: 'td-1' }, status: 'failed', result: null, error: { message: 'No such to-do' } },
    { type: 'mcpToolCall', id: 'm3', server: 'other', tool: 'todo_update', arguments: {}, status: 'completed', result: null, error: null },
    { type: 'mcpToolCall', id: 'm4', server: 'codexui', tool: 'todo_update', arguments: { action: 'add', text: 'Book the rental car', note: 'Your stay starts 23 Jan.' }, status: 'completed', result: { content: [{ type: 'text', text: 'Added to the user\'s to-dos: "Book the rental car". To-do id: td-9. Its task page is #/?todo=td-9; link it in your reply as [Book the rental car](#/?todo=td-9)' }] }, error: null },
    { type: 'dynamicToolCall', id: 'd2', tool: 'todo_update', arguments: { action: 'add', text: 'Older server' }, status: 'completed', contentItems: [{ type: 'inputText', text: 'Added to the user\'s to-dos: "Older server". To-do id: td-8' }], success: true },
  ] }]))
  const byId = Object.fromEntries(messages.map((m) => [m.id, m]))
  assert.deepEqual(
    [byId.d1.todoTool.action, byId.d1.todoTool.text, byId.d1.todoTool.dueAtIso, byId.d1.todoTool.status],
    ['add', 'Review the ideas doc', '2026-12-13T01:00:00.000Z', 'completed'],
  )
  assert.equal(byId.m1.todoTool.count, 3)
  assert.deepEqual([byId.m2.todoTool.status, byId.m2.todoTool.todoId, byId.m2.todoTool.resultText], ['failed', 'td-1', 'No such to-do'])
  assert.equal(byId.m3.todoTool, undefined)
  assert.deepEqual([byId.m4.todoTool.todoId, byId.m4.todoTool.note], ['td-9', 'Your stay starts 23 Jan.'], 'an add names its to-do by the link it answers with')
  assert.equal(byId.d2.todoTool.todoId, 'td-8', 'or by the id older servers gave')
  assert.equal(byId.d1.todoTool.todoId, '', 'an answer without either names none')
})

test('inbox_post calls from Codex and Claude name the card they posted', () => {
  const posted = 'Posted to the user\'s inbox as ibx_3f9a0c1d2e4b. Their answer will arrive later as a message in this chat starting with [Inbox].'
  const messages = normalizeThreadMessagesV2(threadWith([{ id: 'a', status: 'completed', items: [
    { type: 'dynamicToolCall', id: 'd1', tool: 'inbox_post', arguments: { kind: 'decision', title: 'Which cache?', summary: 'Two options.' }, status: 'completed', contentItems: [{ type: 'inputText', text: posted }], success: true },
    { type: 'mcpToolCall', id: 'm1', server: 'codexui', tool: 'inbox_post', arguments: { kind: 'Review', title: 'Login form' }, status: 'completed', result: { content: [{ type: 'text', text: posted }] }, error: null },
    { type: 'mcpToolCall', id: 'm2', server: 'codexui', tool: 'inbox_post', arguments: { kind: 'fyi', title: 'Bad call' }, status: 'failed', result: null, error: { message: 'summary is required.' } },
    { type: 'dynamicToolCall', id: 'd2', tool: 'inbox_post', arguments: '{"kind":"fyi","title":"Still posting"}', status: 'inProgress', contentItems: [], success: null },
    { type: 'mcpToolCall', id: 'm3', server: 'elsewhere', tool: 'inbox_post', arguments: {}, status: 'completed', result: null, error: null },
  ] }]))
  const byId = Object.fromEntries(messages.map((m) => [m.id, m]))
  assert.deepEqual(byId.d1.inboxPost, { action: 'post', cardId: 'ibx_3f9a0c1d2e4b', kind: 'decision', title: 'Which cache?', status: 'completed', resultText: posted })
  assert.equal(byId.d1.role, 'system')
  assert.deepEqual([byId.m1.inboxPost.cardId, byId.m1.inboxPost.kind], ['ibx_3f9a0c1d2e4b', 'review'])
  assert.deepEqual([byId.m2.inboxPost.status, byId.m2.inboxPost.cardId, byId.m2.inboxPost.resultText], ['failed', '', 'summary is required.'])
  assert.deepEqual([byId.d2.inboxPost.status, byId.d2.inboxPost.title, byId.d2.inboxPost.cardId], ['inProgress', 'Still posting', ''])
  assert.equal(byId.m3.inboxPost, undefined, 'only CodexUI’s own tool')
})

test('inbox_post calls that close a card name the card they close, as Codex and Claude make them', () => {
  const closed = 'Closed ibx_3f9a0c1d2e4b (“Which cache?”). No alert goes out, and no answer will come.'
  const messages = normalizeThreadMessagesV2(threadWith([{ id: 'a', status: 'completed', items: [
    { type: 'dynamicToolCall', id: 'd1', tool: 'inbox_post', arguments: { closeItemId: 'ibx_3f9a0c1d2e4b', closeReason: 'You answered in chat' }, status: 'completed', contentItems: [{ type: 'inputText', text: closed }], success: true },
    { type: 'mcpToolCall', id: 'm1', server: 'codexui', tool: 'inbox_post', arguments: '{"closeItemId":"ibx_3f9a0c1d2e4b","closeReason":"You answered in chat"}', status: 'inProgress', result: null, error: null },
    { type: 'mcpToolCall', id: 'm2', server: 'codexui', tool: 'inbox_post', arguments: { closeItemId: 'ibx_000000000000', closeReason: 'x' }, status: 'failed', result: null, error: { message: 'No card has the id ibx_000000000000.' } },
  ] }]))
  const byId = Object.fromEntries(messages.map((m) => [m.id, m]))
  assert.deepEqual(byId.d1.inboxPost, { action: 'close', cardId: 'ibx_3f9a0c1d2e4b', kind: '', title: '', status: 'completed', resultText: closed })
  assert.deepEqual([byId.m1.inboxPost.action, byId.m1.inboxPost.cardId, byId.m1.inboxPost.status], ['close', 'ibx_3f9a0c1d2e4b', 'inProgress'], 'its card, while it runs')
  assert.deepEqual([byId.m2.inboxPost.action, byId.m2.inboxPost.cardId, byId.m2.inboxPost.resultText], ['close', '', 'No card has the id ibx_000000000000.'], 'a close that failed names no card')
})

const row = (id, turnId, role = 'assistant') => ({ id, role, text: id, turnId })

test('time labels mark the first turn, a new day and a pause of over an hour', () => {
  const times = new Map([
    ['a', { startedAtMs: at('2026-12-10T09:00:00+08:00'), completedAtMs: at('2026-12-10T09:10:00+08:00') }],
    ['b', { startedAtMs: at('2026-12-11T10:14:00+08:00'), completedAtMs: at('2026-12-11T10:20:00+08:00') }],
    ['c', { startedAtMs: at('2026-12-11T10:50:00+08:00'), completedAtMs: at('2026-12-11T11:00:00+08:00') }],
    ['d', { startedAtMs: at('2026-12-11T18:48:00+08:00'), completedAtMs: null }],
  ])
  const rows = [row('u-a', 'a', 'user'), row('r-a', 'a'), row('u-b', 'b', 'user'), row('r-b', 'b'), row('u-c', 'c', 'user'), row('u-d', 'd', 'user'), row('r-d', 'd')]
  const now = at('2026-12-11T20:00:00+08:00')
  const labels = timeLabelsByRowId(rows, times, now)
  assert.deepEqual([...labels.keys()], ['u-a', 'u-b', 'u-d'])
  assert.equal(labels.get('u-b'), formatStreamTime(at('2026-12-11T10:14:00+08:00'), now))
})

test("stream times read like Duet, in WRITING.md's day and time", () => {
  const now = new Date(2026, 11, 11, 20, 0).getTime()
  assert.equal(formatStreamTime(new Date(2026, 11, 11, 18, 48).getTime(), now), 'Today 6:48 PM')
  assert.equal(formatStreamTime(new Date(2026, 11, 10, 10, 14).getTime(), now), 'Yesterday 10:14 AM')
  assert.equal(formatStreamTime(new Date(2026, 11, 8, 0, 5).getTime(), now), 'Tue 12:05 AM')
  assert.equal(formatStreamTime(new Date(2026, 11, 1, 9, 5).getTime(), now), 'Tue 1 Dec, 9:05 AM')
  assert.equal(formatStreamTime(new Date(2025, 11, 8, 9, 5).getTime(), now), 'Mon 8 Dec 2025, 9:05 AM')
})

test('the New line goes above the first reply that came after the last read', () => {
  const times = new Map([
    ['a', { startedAtMs: at('2026-12-11T10:00:00Z'), completedAtMs: at('2026-12-11T10:05:00Z') }],
    ['b', { startedAtMs: at('2026-12-11T11:00:00Z'), completedAtMs: at('2026-12-11T11:30:00Z') }],
    ['c', { startedAtMs: at('2026-12-11T12:00:00Z'), completedAtMs: null }],
  ])
  const rows = [row('u-a', 'a', 'user'), row('r-a', 'a'), row('u-b', 'b', 'user'), row('w-b', 'b'), row('r-b', 'b'), row('u-c', 'c', 'user'), row('r-c', 'c')]
  assert.equal(firstNewRowId(rows, times, '2026-12-11T10:05:00.000Z'), 'w-b')
  // Read while turn b was running: what it did after is new, Jo's own message is not.
  assert.equal(firstNewRowId(rows, times, '2026-12-11T11:10:00.000Z'), 'w-b')
  assert.equal(firstNewRowId(rows, times, '2026-12-11T11:30:00.000Z'), 'r-c')
  // Unread without a read time: the newest reply.
  assert.equal(firstNewRowId(rows, times, null), 'r-c')
  assert.equal(firstNewRowId(rows.slice(0, 2), times, '2026-12-11T10:05:00.000Z'), null)
})

test('turn times come from the first message of each turn that has them', () => {
  const times = turnTimesFrom([
    { id: 'live', role: 'assistant', text: '', turnId: 'a' },
    { id: 'm', role: 'assistant', text: '', turnId: 'a', turnStartedAtMs: 5, turnCompletedAtMs: 9 },
  ])
  assert.deepEqual(times.get('a'), { startedAtMs: 5, completedAtMs: 9 })
})

test('a long press on message text is left to the browser, so phones can select text natively', async () => {
  const { readFile } = await import('node:fs/promises')
  const conversation = await readFile(new URL('../src/components/content/ThreadConversation.vue', import.meta.url), 'utf8')
  const menu = await readFile(new URL('../src/components/content/chat/useMessageMenu.ts', import.meta.url), 'utf8')
  const tap = await readFile(new URL('../src/components/content/chat/useMessageTap.ts', import.meta.url), 'utf8')
  // Round 1's long-press menu disabled selection on phones; these are the ways it did so.
  assert.doesNotMatch(conversation, /user-select:\s*none|touch-callout:\s*none/u)
  assert.doesNotMatch(conversation, /@contextmenu|@click\.capture|messageMenu\.onPointer/u)
  assert.doesNotMatch(menu, /setTimeout\([^)]*LONG_PRESS|onContextMenu|pointerdown/iu)
  // The tap that opens a message's actions only watches: it acts on the click a tap sends, never on a press.
  assert.doesNotMatch(tap, /preventDefault|stopPropagation|setTimeout|contextmenu|user-select|touch-callout|passive: false/iu)
})

test('Reply quotes a long message only up to a word boundary', async () => {
  const { replyQuote } = await loadModule('../src/components/content/chat/useMessageMenu.ts')
  assert.equal(replyQuote('  Short answer.  '), 'Short answer.')
  const long = replyQuote(`${'word '.repeat(400)}end`)
  assert.ok(long.length <= 1201)
  assert.match(long, /word…$/u)
})

test('the details sheet reads the outcome, changes and a tool summary from the messages, and decisions only from a task', async () => {
  const { changesFrom, firstSentences, goalFrom, modelLabel, outcomeFrom, taskUpdatesFrom, workSummaryFor } = await loadModule('../src/components/content/chat/chatDetails.ts')
  const { displayFolderPath, effortLabel } = await loadModule('../src/utils/phoneChrome.ts')
  const messages = [
    { id: 'u1', role: 'user', text: 'Fix the **finance** job.\n\n# Files mentioned by the user:\n## a.sh: /w/a.sh', turnId: 'a' },
    { id: 'n1', role: 'assistant', text: 'Looking at the logs.', phase: 'commentary', turnId: 'a' },
    { id: 'c1', role: 'system', text: 'ls', turnId: 'a', commandExecution: { command: 'ls', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0 } },
    { id: 'c2', role: 'system', text: 'ls', turnId: 'a', commandExecution: { command: 'ls -la', cwd: '/w', status: 'completed', aggregatedOutput: '', exitCode: 0 } },
    { id: 'r1', role: 'assistant', text: 'Found three outages. Fixes are ready once I see your launcher script.', phase: 'final_answer', turnId: 'a' },
    { id: 'a:turn-diff', role: 'system', text: '', messageType: 'turnDiff', turnId: 'a', reviewChanges: { files: [{ path: 'x/run.sh', additions: 5, deletions: 1 }], additions: 5, deletions: 1 } },
    { id: 'u2', role: 'user', text: 'Go ahead.', turnId: 'b' },
    { id: 'r2', role: 'assistant', text: 'The new launcher is written and tested. Installing it is yours.', phase: 'final_answer', turnId: 'b' },
    { id: 'b:turn-diff', role: 'system', text: '', messageType: 'turnDiff', turnId: 'b', reviewChanges: { files: [{ path: 'x/run.sh', additions: 2, deletions: 3 }, { path: 'y.md', additions: 1, deletions: 0 }], additions: 3, deletions: 3 } },
  ]
  const times = new Map([['a', { startedAtMs: 0, completedAtMs: 120_000 }], ['b', { startedAtMs: 200_000, completedAtMs: 260_000 }]])
  assert.equal(goalFrom(messages[0].text), 'Fix the finance job.')
  assert.equal(goalFrom('[Task] “Write a birthday toast” was marked done (task td1).\n(The user sees this note as a card. If you have nothing to add, reply with only NO_REPLY.)'), 'Task update · Write a birthday toast', 'a first message CodexUI sent, as Chats says it')
  // A reply's first sentence is no decision ("Stopped."): only what a chat noted on its task is.
  const now = new Date(2026, 11, 13, 16, 30).getTime()
  assert.deepEqual(taskUpdatesFrom([
    { text: 'You chose to install on your Mac Mini', source: null, atIso: new Date(2026, 11, 12, 19, 8).toISOString(), link: null },
    { text: '8 Dec run skipped after a session limit', source: 'Summary, 9 Dec', atIso: new Date(2026, 11, 13, 10, 16).toISOString(), link: null },
  ], now).map((update) => [update.text, update.time]), [
    ['8 Dec run skipped after a session limit · Summary, 9 Dec', '10:16 AM'],
    ['You chose to install on your Mac Mini', 'Yesterday 7:08 PM'],
  ])
  assert.deepEqual(taskUpdatesFrom([], now), [])
  assert.deepEqual(['xhigh', 'high', 'max', 'turbo'].map(effortLabel), ['Extra high', 'High', 'Max', 'Turbo'], "the composer's effort words")
  assert.equal(displayFolderPath('/Users/you/workspace/repos/gp-ai', '/Users/you'), '~/workspace/repos/gp-ai')
  assert.equal(outcomeFrom(messages, null), 'The new launcher is written and tested. Installing it is yours.')
  const quiet = [
    ...messages,
    { id: 'u3', role: 'user', text: '[Task] “Install the launcher” was marked done (task td1).', turnId: 'c' },
    { id: 'r3', role: 'assistant', text: '`NO_REPLY`', phase: 'final_answer', turnId: 'c' },
  ]
  assert.equal(outcomeFrom(quiet, null), 'The new launcher is written and tested. Installing it is yours.', 'NO_REPLY is no outcome')
  const changes = changesFrom(messages)
  assert.deepEqual(changes.files.map((file) => [file.path, file.additions, file.deletions, file.messageId]), [['x/run.sh', 7, 4, 'b:turn-diff'], ['y.md', 1, 0, 'b:turn-diff']])
  assert.deepEqual([changes.additions, changes.deletions], [8, 4])
  assert.deepEqual(workSummaryFor(messages.filter((m) => m.turnId === 'a'), times.get('a')), { kind: 'command', text: 'Ran 2 commands · 2 min' })
  assert.equal(firstSentences('One. Two. Three.', 2), 'One. Two.')
  // A dot inside a word or before a lower-case word ends no sentence, so nothing before it is lost.
  for (const [text, first] of [
    ["Write heat-pump.md in this chat's folder, to read later. Then finish.", "Write heat-pump.md in this chat's folder, to read later."],
    ['The MyRepublic bill is S$7.90, due 17 Dec. Paying it is yours.', 'The MyRepublic bill is S$7.90, due 17 Dec.'],
    ['Pick a short one, e.g. this card. It fits.', 'Pick a short one, e.g. this card.'],
    ['CodexUI v2.4 is out. It fixes the list.', 'CodexUI v2.4 is out.'],
    ['Keep `notes.md` if you want it later.', 'Keep notes.md if you want it later.'],
  ]) assert.equal(firstSentences(text), first, text)
  assert.equal(modelLabel('claude-opus-5-5'), 'Opus 5.5')
  assert.equal(modelLabel('gpt-5.2-codex'), 'gpt-5.2-codex')
})

test('to-do due dates read like Duet', async () => {
  const { formatDue } = await loadModule('../src/components/content/chat/useChatTodos.ts')
  const now = new Date(2026, 11, 12, 2, 0).getTime()
  assert.equal(formatDue(new Date(2026, 11, 12, 9, 0).toISOString(), now), 'Today')
  assert.equal(formatDue(new Date(2026, 11, 13, 9, 0).toISOString(), now), 'Tomorrow')
  assert.equal(formatDue(new Date(2026, 11, 14, 9, 0).toISOString(), now), 'Mon 14 Dec')
  assert.equal(formatDue(new Date(2027, 0, 4, 9, 0).toISOString(), now), 'Mon 4 Jan 2027')
  assert.equal(formatDue(null, now), '')
})

test("a check-in's reply opens with the greeting for the hour it was due; no check-in, no greeting", () => {
  const row = (id, role, text = 'Some words.') => ({ id, role, text })
  const checkIn = (when) => `[Check-in] ${when}\nThis is the scheduled check-in for “Everything”, sent by CodexUI.`
  const note = taskNoteText({ event: 'finished', todoId: 'td-1', title: 'Book the car', chatId: 'claude-task', excerpt: 'Booked it.' })
  const rows = [
    row('u1', 'user', 'What is on today?'), row('a1', 'assistant'),
    row('u2', 'user', checkIn('Sun 13 Dec, 8:00 AM')), row('w2', 'system', ''), row('e2', 'assistant', ''), row('a2', 'assistant'), row('b2', 'assistant'),
    row('u3', 'user', 'The first message of the next day'), row('a3', 'assistant'),
    row('u4', 'user', checkIn('Mon 14 Dec, 2:30 PM')), row('a4', 'assistant'),
    row('u5', 'user', '[Check-in] how is it going?'), row('a5', 'assistant'),
    row('u6', 'user', `${note}\n\n${checkIn('Mon 14 Dec, 6:15 PM')}`), row('a6', 'assistant'),
    row('u7', 'user', checkIn('Tue 15 Dec, 12:05 AM')),
  ]
  assert.deepEqual([...checkInGreetings(rows)], [['a2', 'Good morning'], ['a4', 'Good afternoon'], ['a6', 'Good evening']])
})
