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
  buildTasks,
  cardInScope,
  channelDots,
  DUE_SOON_DAYS,
  EVERYTHING_SCOPE,
  openTaskFolds,
  resolvedByDay,
  restingRepeatLine,
  runningTasksFor,
  searchTasks,
  taskDoneByLabel,
  taskLiveState,
  taskRowsByTodoId,
  tasksDot,
  tasksNeedingYou,
  todoChannelId,
  todoInScope,
  todoRowFacts,
  queuedLine,
  laterByMonth,
  seenKey,
  tasksCalm,
} = await loadModule('../src/utils/tasksView.ts')
const { chatStatusReader, selectNotificationActivity } = await loadModule('../src/utils/notificationActivity.ts')

const NOW = Date.UTC(2026, 11, 12, 4, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
/** Noon on the day `offset` days from NOW, on this machine's calendar, as due dates are kept. */
const dayAt = (offset) => { const now = new Date(NOW); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12).toISOString() }
const SINGAPORE = 'Asia/Singapore'
const TRIP = 'ch_000000a1b2c3'
const WORK = 'ch_000000d4e5f6'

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

function todo(id, overrides = {}) {
  return {
    id,
    text: `Task ${id}`,
    note: null,
    createdAtIso: minutesAgo(60),
    updatedAtIso: minutesAgo(60),
    completedAtIso: null,
    threadId: null,
    cwd: null,
    dueAtIso: null,
    suggestedByThreadId: null,
    channelId: null,
    follow: false,
    steps: [],
    updates: [],
    resources: [],
    ...overrides,
  }
}

function card(id, overrides = {}) {
  return {
    id,
    kind: 'decision',
    priority: 'normal',
    title: `Card ${id}`,
    summary: `What ${id} asks`,
    recommendation: '',
    options: [],
    evidence: [],
    threadId: 'poster',
    threadTitle: 'Posted from poster',
    cwd: '/work/demo-app',
    createdAtIso: minutesAgo(20),
    updatedAtIso: minutesAgo(20),
    status: 'open',
    snoozedUntilIso: '',
    ...overrides,
  }
}

function answered(id, overrides = {}, resolution = {}, delivery = { state: 'delivered', deliveredAtIso: minutesAgo(4) }) {
  const { status: _status, snoozedUntilIso: _snoozed, ...fields } = card(id, overrides)
  return { ...fields, status: 'resolved', resolution: { verdict: 'approve', choice: '', comment: '', resolvedAtIso: minutesAgo(5), ...resolution }, delivery }
}

/** A card the chat that posted it closed, saying why. */
function closed(id, overrides = {}, reason = 'You answered in chat', closedAtIso = minutesAgo(2)) {
  const { status: _status, snoozedUntilIso: _snoozed, ...fields } = card(id, overrides)
  return { ...fields, updatedAtIso: closedAtIso, status: 'closed', closedAtIso, reason }
}

/** How each chat is doing, as the app reads it from its chats, requests, push history and live steps. */
function chatStatusFor({ threads = [], pendingRequests = [], history = [], liveSteps = {}, latestByThreadId = {} } = {}) {
  const activity = selectNotificationActivity({ threads, pendingRequests, history, dismissedActivityByThreadId: {} })
  return chatStatusReader({ activity, threads, liveSteps, latestByThreadId })
}

function tasksFor(input, options = {}) {
  return buildTasks({
    todos: input.todos ?? [],
    cards: input.cards ?? [],
    openedCardIds: input.openedCardIds,
    seenKeys: input.seenKeys,
    answeringCardIds: input.answeringCardIds,
    chatStatus: input.chatStatus ?? chatStatusFor(input),
    chatTitle: (threadId) => input.threads?.find((entry) => entry.id === threadId)?.title ?? '',
    channels: input.channels,
    repeats: input.repeats,
    timeZone: SINGAPORE,
    scope: options.scope ?? EVERYTHING_SCOPE,
    now: options.now ?? NOW,
  })
}

/** Every open row's title, top to bottom, whatever its group. */
const openTitles = (view) => view.groups.flatMap((group) => group.rows.map((row) => row.title))
const resolvedTitles = (view) => view.resolved.map((row) => row.title)
/** Each group, top to bottom, with its rows' titles. */
const groupTitles = (view) => view.groups.map((group) => [group.id, group.rows.map((row) => row.title)])
const rowFor = (view, title) => [...view.groups.flatMap((group) => group.rows), ...view.resolved].find((row) => row.title === title)
const daysAgo = (days) => new Date(NOW - days * 24 * 3600_000).toISOString()
/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'; NOW is noon on Sat 12 Dec there. */
const sgtIso = (wall) => new Date(`${wall}+08:00`).toISOString()
/** A task's repeat (schedulesView.repeatTimings): when it runs, its next run, and its last run, failure and result. */
const timing = (when, nextWall, lastWall = null, failure = null, resultWall = null) => ({ when, nextAtIso: sgtIso(nextWall), lastRunAtIso: lastWall ? sgtIso(lastWall) : null, lastResultAtIso: resultWall ? sgtIso(resultWall) : null, failure })

test('Tasks run Needs input, Ready for review, To do, In progress, then Suggested, with Resolved apart, and every kind of row says its state', () => {
  const threads = [
    thread('run', { title: 'Run chat', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('ask', { title: 'Ask chat', inProgress: true, updatedAtIso: minutesAgo(2) }),
    thread('fin', { title: 'Finished chat', updatedAtIso: minutesAgo(15) }),
    thread('poster', { title: 'Weekly report' }),
  ]
  const view = tasksFor({
    threads,
    pendingRequests: [{ id: 9, method: 'item/tool/requestUserInput', threadId: 'ask', receivedAtIso: minutesAgo(2), params: { threadId: 'ask', questions: [{ id: 'q', question: 'Team or Enterprise?' }] } }],
    liveSteps: { run: 'Running npm test' },
    latestByThreadId: { fin: { body: 'Report written.', completedAt: minutesAgo(15) } },
    todos: [
      todo('t-run', { text: 'Run the tests', threadId: 'run' }),
      todo('t-ask', { text: 'Pick a plan', threadId: 'ask' }),
      todo('t-fin', { text: 'Write the report', threadId: 'fin' }),
      todo('t-idea', { text: 'Clean up the Mac mini', suggestedByThreadId: 'poster', note: 'Friday’s review left steps you can do.' }),
      todo('t-own', { text: 'Renew the domain', dueAtIso: dayAt(1) }),
      todo('t-done', { text: 'Draft the plan', completedAtIso: minutesAgo(3) }),
    ],
    cards: [
      card('decide', { title: 'Which day?', options: ['Monday', 'Friday'], recommendation: 'Monday, so the week starts with it.' }),
      card('review', { kind: 'review', title: 'Unsubscribe list', createdAtIso: minutesAgo(8) }),
      card('fyi', { kind: 'fyi', title: 'Rain on Saturday', createdAtIso: minutesAgo(40) }),
      answered('old', { title: 'Which room?' }, { verdict: 'choose', choice: 'Twin' }),
    ],
  })

  assert.deepEqual(groupTitles(view), [
    ['needs_input', ['Pick a plan', 'Which day?']],
    ['ready', ['Unsubscribe list', 'Rain on Saturday']],
    ['todo', ['Renew the domain']],
    ['in_progress', ['Run the tests', 'Write the report']],
    ['suggested', ['Clean up the Mac mini']],
  ], 'what waits on Jo first: what Claude asked him (a task, a decision), then results (the note last), then his own to-dos; then what Claude is on, Working before Idle; ideas under them; newest first within each')
  assert.deepEqual(resolvedTitles(view), ['Draft the plan', 'Which room?'], 'ticked-off tasks and answered cards, newest first')
  assert.equal(tasksNeedingYou(view), 2)

  const line = (title) => { const row = rowFor(view, title); return [row.state, row.stateLabel, row.update] }
  assert.deepEqual(line('Run the tests'), ['working', 'Working', ''], "a working task never says its chat's tool step")
  assert.deepEqual(line('Pick a plan'), ['needs_input', 'Needs input', 'Team or Enterprise?'])
  assert.deepEqual(line('Write the report'), ['idle', 'Idle', 'Report written.'], 'its chat finished without flagging a result: Idle, with its last reply')
  assert.deepEqual(line('Clean up the Mac mini'), ['suggested', '', 'Friday’s review left steps you can do.'], 'an idea says why it matters, with no state word')
  assert.deepEqual(line('Draft the plan'), ['done', 'Done', ''], 'a to-do done before who did it was kept names nobody')
  assert.deepEqual(line('Which day?'), ['needs_input', 'Needs input', 'Monday, so the week starts with it.'])
  assert.deepEqual(line('Unsubscribe list'), ['ready', 'Ready for review', 'What review asks'])
  assert.deepEqual(line('Rain on Saturday'), ['note', 'No reply needed', 'What fyi asks'])
  assert.deepEqual(line('Which room?'), ['done', 'You chose: Twin', ''])
  assert.equal(rowFor(view, 'Which day?').context, 'Weekly report', 'a card names the chat that posted it')
  assert.deepEqual(rowFor(view, 'Which day?').card.options.map((option) => option.label), ['Monday', 'Friday'], 'a decision is answered from its row')
  assert.equal(rowFor(view, 'Renew the domain').todo.due.label, 'Tomorrow')
  assert.equal(rowFor(view, 'Run the tests').todo.started, true)
})

test("Idle: opening a result leaves it Ready for review; Jo's reply puts it to work, and an answer that flags nothing new leaves it Idle, last in the list", () => {
  const result = { text: 'The JR Fit at Iiyama is cheapest, S$419 for the week', atIso: minutesAgo(30) }
  const base = todo('rental', { text: 'Book the Nagano rental car', threadId: 'rental-chat', suggestedByThreadId: 'c' })
  const others = [todo('own', { text: 'Renew the domain' }), todo('idea', { text: 'Compare ski passes', suggestedByThreadId: 'c' })]
  const stateOf = (todos, chat, seenKeys) => {
    const view = tasksFor({ threads: [thread('rental-chat', chat)], todos: [...todos, ...others], seenKeys })
    const row = rowFor(view, 'Book the Nagano rental car')
    return { line: row ? [row.state, row.stateLabel, row.update, row.unread] : null, order: openTitles(view), groups: groupTitles(view) }
  }

  // A result Jo hasn't opened on this device, then has: Ready for review either way, only its dot goes.
  const ready = { ...base, readyAtIso: minutesAgo(30), headline: result }
  assert.deepEqual(stateOf([ready], { updatedAtIso: minutesAgo(30) }).line, ['ready', 'Ready for review', result.text, true], 'a result has its dot until opened here, whatever its chat says')
  assert.deepEqual(stateOf([ready], { updatedAtIso: minutesAgo(30), unread: true }, new Set([seenKey('todo', 'rental', 'ready', ready.readyAtIso)])).line, ['ready', 'Ready for review', result.text, false], 'opening it is not reviewing it: Duet keeps opened results Ready, without the dot')
  assert.equal(stateOf([{ ...ready, readyAtIso: minutesAgo(2) }], { updatedAtIso: minutesAgo(2) }, new Set([seenKey('todo', 'rental', 'ready', ready.readyAtIso)])).line[3], true, 'a new result has a new dot')

  // Jo replies: the lifecycle clears the line and the wait for review, and the chat works.
  assert.deepEqual(stateOf([base], { updatedAtIso: minutesAgo(1), inProgress: true }).line, ['working', 'Working', '', false])

  // The chat answers without flagging a new result: its reply's first sentence is the line.
  const answered = { ...base, headline: { text: 'The Toyota is S$29 more, with the same snow tyres.', atIso: minutesAgo(1) } }
  const idle = stateOf([answered], { updatedAtIso: minutesAgo(1), unread: true })
  assert.deepEqual(idle.line, ['idle', 'Idle', 'The Toyota is S$29 more, with the same snow tyres.', true], 'not Working, not blank: Idle with its line, and a dot until Jo reads the answer')
  assert.deepEqual(idle.order, ['Renew the domain', 'Book the Nagano rental car', 'Compare ski passes'], 'it needs nothing from Jo, so it comes after his own to-dos; the idea waits under them, in Suggested')

  // An Idle task stays In progress, last there, whatever its age: Later holds only what has a date.
  const inProgress = [['todo', ['Renew the domain']], ['in_progress', ['Book the Nagano rental car']], ['suggested', ['Compare ski passes']]]
  assert.deepEqual(stateOf([answered], { updatedAtIso: minutesAgo(1) }).groups, inProgress)
  assert.deepEqual(stateOf([answered], { updatedAtIso: minutesAgo(60 * 30) }).groups, inProgress, 'a day on, still In progress, never in Later')

  // A new result flagged again: Ready for review.
  assert.equal(stateOf([{ ...answered, readyAtIso: minutesAgo(0) }], { updatedAtIso: minutesAgo(0) }).line[0], 'ready')
})

test('a task started a moment ago, whose chat the page does not list yet, says "Working · Just started"; later, Idle', () => {
  const started = todo('t', { text: 'Research Nagano', threadId: 'claude-new', updatedAtIso: minutesAgo(1) })
  const row = (fields, threads = []) => rowFor(tasksFor({ threads, todos: [{ ...started, ...fields }] }), 'Research Nagano')
  assert.deepEqual([row({}).state, row({}).stateLabel, row({}).update], ['working', 'Working', 'Just started'])
  assert.deepEqual([row({ updatedAtIso: minutesAgo(5) }).state, row({ updatedAtIso: minutesAgo(5) }).stateLabel], ['idle', 'Idle'], 'a chat still unknown minutes later runs nothing')
  assert.equal(row({ headline: { text: 'Reading Nagano ski guides', atIso: minutesAgo(1) } }).state, 'idle', 'a chat that wrote a line is not just starting')
  assert.deepEqual([row({}, [thread('claude-new', { inProgress: true })]).state, row({}, [thread('claude-new', { inProgress: true })]).update], ['working', ''], 'once the page knows the chat, its own state')
})

test("an idea from mail shows a mail glyph in place of the lightbulb; every idea and Jo's own jotted to-do offers Start", () => {
  const gmail = { text: 'Read in Gmail on 13 Dec', source: 'Gmail', atIso: minutesAgo(60), link: null }
  const view = tasksFor({
    threads: [thread('x', { inProgress: true })],
    todos: [
      todo('bill', { text: 'Pay a mobile bill by 17 Dec', suggestedByThreadId: 'c', updates: [gmail] }),
      todo('bank', { text: 'Check the card statement', suggestedByThreadId: 'c', resources: [{ label: 'Statement', detail: null, link: { kind: 'url', target: 'https://mail.google.com/mail/u/0/#inbox/18c3f' } }] }),
      todo('mail', { text: 'Answer the landlord', suggestedByThreadId: 'c', resources: [{ label: 'Bill mail from 10 Dec', detail: 'Email', link: { kind: 'url', target: 'https://example.com/bill' } }] }),
      todo('idea', { text: 'Try a mail-merge for the cards', suggestedByThreadId: 'c', updates: [{ text: 'Mail merge saves an hour (chat, 13 Dec)', source: 'Mail merge guide', atIso: minutesAgo(9), link: { kind: 'url', target: 'https://example.com/mail' } }] }),
      todo('yours', { text: 'Sign the lease', suggestedByThreadId: 'c', userDoes: true, updates: [gmail] }),
      todo('mine', { text: 'Renew the domain' }),
      todo('busy', { text: 'Book the car', threadId: 'x', suggestedByThreadId: 'c', updates: [gmail] }),
      todo('waits', { text: 'Book the lodge', suggestedByThreadId: 'c', queued: { byThreadId: 'c', reason: null } }),
    ],
  })
  const facts = (title) => { const row = rowFor(view, title); return [row.todo.source, row.todo.startable] }
  assert.deepEqual(facts('Pay a mobile bill by 17 Dec'), ['mail', true], 'an update whose source is Gmail')
  assert.deepEqual(facts('Check the card statement'), ['mail', true], 'a link that opens a mail app')
  assert.deepEqual(facts('Answer the landlord'), ['mail', true], "a resource whose second line says it's an email")
  assert.deepEqual(facts('Try a mail-merge for the cards'), [null, true], 'a word that only contains "mail" is no mail')
  assert.deepEqual(facts('Sign the lease'), [null, false], 'one a chat wrote down for Jo is his to do: no Start, and no idea glyph')
  assert.deepEqual(facts('Renew the domain'), [null, true], 'his own jotted to-do starts too')
  assert.deepEqual(facts('Book the car'), [null, false], 'started: its state glyph, no Start')
  assert.deepEqual(facts('Book the lodge'), [null, false], 'queued: the chat that queued it starts it')
})

test('a started task whose chat finished with nothing flagged is Idle, open until it is ticked off', () => {
  const view = tasksFor({
    threads: [thread('c', { updatedAtIso: minutesAgo(30) })],
    todos: [todo('t', { text: 'Ship it', threadId: 'c' })],
  })
  assert.deepEqual(openTitles(view), ['Ship it'])
  assert.deepEqual(resolvedTitles(view), [])
  assert.deepEqual([rowFor(view, 'Ship it').state, rowFor(view, 'Ship it').stateLabel], ['idle', 'Idle'], 'Ready for review needs a result its chat flagged')
  assert.equal(rowFor(view, 'Ship it').todo.item.completedAtIso, null, 'still open: a tick finishes it')
})

test('To do leads with overdue, then the soonest due, then the newest undated', () => {
  const view = tasksFor({
    todos: [
      todo('undated-old', { createdAtIso: minutesAgo(300) }),
      todo('next-week', { dueAtIso: dayAt(6) }),
      todo('overdue', { dueAtIso: dayAt(-2) }),
      todo('undated-new', { createdAtIso: minutesAgo(5) }),
      todo('tomorrow', { dueAtIso: dayAt(1) }),
    ],
  })
  assert.deepEqual(openTitles(view), ['Task overdue', 'Task tomorrow', 'Task next-week', 'Task undated-new', 'Task undated-old'])
  assert.deepEqual(rowFor(view, 'Task overdue').todo.due, { label: 'Overdue', overdue: true, inDays: -2 })
})

test('one list, no modes: Needs input, Ready for review, his to-dos due within a week, In progress whatever its age, Suggested the ideas; Later his to-dos due further out; Repeating the repeats between runs', () => {
  const threads = [
    thread('car-chat', { title: 'Nagano rental cars' }),
    thread('news-chat', { updatedAtIso: minutesAgo(60) }),
    thread('errands-chat', { updatedAtIso: minutesAgo(60 * 20) }),
  ]
  const added = (days) => ({ createdAtIso: days === 0 ? minutesAgo(20) : daysAgo(days) })
  /** A to-do a chat wrote down for Jo, as Everything adds his trip's to-dos. */
  const his = (id, text, due, days) => todo(id, { text, dueAtIso: dayAt(due), suggestedByThreadId: 'everything-chat', userDoes: true, ...added(days) })
  const view = tasksFor({
    threads,
    todos: [
      his('passport', 'Renew the passport', 7, 3),
      his('insurance', 'Buy travel insurance for the Japan ski trip', 10, 0),
      his('rental', 'Book the Nagano rental car', 12, 0),
      his('nex', 'Book the Narita Express tickets', 16, 2),
      his('yen', 'Change S$800 into yen', 24, 1.25),
      his('lessons', 'Pay for the ski lessons in Madarao', 34, 4),
      his('skis', 'Pack the ski gear', 40, 0),
      his('hotel', 'Keep or cancel DDD Hotel Tokyo', 46, 2),
      todo('itinerary', { text: 'Draft the itinerary', threadId: 'everything-chat', runHere: true, suggestedByThreadId: 'everything-chat', headline: { text: 'Drafting day one in Madarao', atIso: minutesAgo(3) } }),
      todo('news', { text: 'Find newsletters you no longer read', threadId: 'news-chat', suggestedByThreadId: 'everything-chat', readyAtIso: minutesAgo(60), headline: { text: 'Your unsubscribe reply to Citibank is ready to send', atIso: minutesAgo(60) } }),
      todo('passes', { text: 'Compare ski passes', suggestedByThreadId: 'everything-chat', ...added(3) }),
      todo('errands', { text: 'Plan Saturday’s errands', threadId: 'errands-chat', suggestedByThreadId: 'everything-chat', headline: { text: 'Your six-item list for Saturday is ready', atIso: minutesAgo(60 * 20) } }),
      todo('radar', { text: 'Job radar daily summary', suggestedByThreadId: 'everything-chat' }),
      todo('domain', { text: 'Renew the domain', completedAtIso: minutesAgo(60), completedBy: { kind: 'user' } }),
    ],
    cards: [
      card('car', { title: 'Which car should I book for 23 to 30 Jan?', threadId: 'car-chat', createdAtIso: minutesAgo(25) }),
      card('lessons', { title: 'Morning or afternoon ski lessons?', threadId: 'car-chat', createdAtIso: minutesAgo(120) }),
      closed('movers', { title: 'Which day should the movers come?' }, 'You answered in chat', minutesAgo(30)),
    ],
    repeats: new Map([['radar', timing('daily at 8:45 AM', '2026-12-13T08:45:00')]]),
  })

  assert.deepEqual(groupTitles(view), [
    ['needs_input', ['Which car should I book for 23 to 30 Jan?', 'Morning or afternoon ski lessons?']],
    ['ready', ['Find newsletters you no longer read']],
    ['todo', ['Renew the passport', 'Buy travel insurance for the Japan ski trip', 'Book the Nagano rental car', 'Pack the ski gear']],
    ['in_progress', ['Draft the itinerary', 'Plan Saturday’s errands']],
    ['suggested', ['Compare ski passes']],
    ['later', ['Book the Narita Express tickets', 'Change S$800 into yen', 'Pay for the ski lessons in Madarao', 'Keep or cancel DDD Hotel Tokyo']],
    ['repeating', ['Job radar daily summary']],
  ], "Jo's to-dos by due date: due within a week, or added today whenever due; yesterday's Idle task stays In progress; the idea under them, in Suggested, never pushing his own work down; the rest of his to-dos wait in Later")
  assert.deepEqual(resolvedTitles(view), ['Which day should the movers come?', 'Renew the domain'], 'Resolved closes the list, with the card its chat closed')
  assert.deepEqual(rowFor(view, 'Keep or cancel DDD Hotel Tokyo').todo.due, { label: 'Wed 27 Jan 2027', overdue: false, inDays: 46 }, 'a row in Later still shows when it is due')
  assert.deepEqual([tasksNeedingYou(view), tasksDot(view)], [2, 'attention'], 'the two questions put the attention dot on Tasks')
})

test('DUE_SOON_DAYS draws the line: a to-do due in a week is in To do; one due later, added before today, waits in Later; overdue and undated ones are in To do, and Resolved keeps what was resolved on any day', () => {
  const before = daysAgo(3)
  const view = tasksFor({
    todos: [
      todo('today', { dueAtIso: dayAt(0), createdAtIso: before }),
      todo('overdue', { dueAtIso: dayAt(-1), createdAtIso: before }),
      todo('undated', { createdAtIso: before }),
      todo('a-week-out', { dueAtIso: dayAt(DUE_SOON_DAYS), createdAtIso: before }),
      todo('a-day-more', { dueAtIso: dayAt(DUE_SOON_DAYS + 1), createdAtIso: before }),
      todo('next-month', { dueAtIso: dayAt(40), createdAtIso: before }),
      todo('ticked-now', { completedAtIso: new Date(NOW - 60_000).toISOString() }),
      todo('ticked-long-ago', { completedAtIso: daysAgo(3) }),
    ],
  })
  assert.equal(DUE_SOON_DAYS, 7)
  assert.deepEqual(groupTitles(view), [
    ['todo', ['Task overdue', 'Task today', 'Task a-week-out', 'Task undated']],
    ['later', ['Task a-day-more', 'Task next-month']],
  ], 'a deadline stays in sight for a week before its day; past that, soonest first in Later')
  assert.deepEqual(resolvedTitles(view), ['Task ticked-now', 'Task ticked-long-ago'], 'no Today to hide older ones behind')
})

test("a to-do a chat added today is in To do whenever it's due, so Jo sees what was just added; the next day, one due more than a week out moves to Later", () => {
  const input = {
    todos: [
      todo('rental', { text: 'Book the Nagano rental car', dueAtIso: dayAt(8), suggestedByThreadId: 'everything-chat', userDoes: true, createdAtIso: minutesAgo(5) }),
      todo('hotel', { text: 'Keep or cancel DDD Hotel Tokyo', dueAtIso: dayAt(46), suggestedByThreadId: 'everything-chat', userDoes: true, createdAtIso: minutesAgo(5) }),
      todo('older', { text: 'Renew the passport', dueAtIso: dayAt(8), createdAtIso: daysAgo(2) }),
    ],
  }
  assert.deepEqual(groupTitles(tasksFor(input)), [
    ['todo', ['Book the Nagano rental car', 'Keep or cancel DDD Hotel Tokyo']],
    ['later', ['Renew the passport']],
  ], 'added today, so in To do, in due order; the older one due in 8 days waits in Later')
  assert.deepEqual(groupTitles(tasksFor(input, { now: NOW + 24 * 3600_000 })), [
    ['todo', ['Book the Nagano rental car', 'Renew the passport']],
    ['later', ['Keep or cancel DDD Hotel Tokyo']],
  ], 'a day on, both due in a week are in To do, and the hotel, added yesterday, waits in Later')
})

test('search looks through every group, folded ones too, and keeps each match in its group', () => {
  const view = tasksFor({
    todos: [
      todo('insurance', { text: 'Buy travel insurance', dueAtIso: dayAt(3) }),
      todo('yen', { text: 'Change S$800 into yen', dueAtIso: dayAt(24), createdAtIso: daysAgo(2) }),
      todo('radar', { text: 'Job radar daily summary', suggestedByThreadId: 'everything-chat', note: 'New roles each morning.' }),
      todo('coins', { text: 'Find the old yen coins', completedAtIso: daysAgo(2) }),
    ],
    repeats: new Map([['radar', timing('daily at 8:45 AM', '2026-12-13T08:45:00')]]),
  })
  assert.deepEqual(groupTitles(view), [['todo', ['Buy travel insurance']], ['later', ['Change S$800 into yen']], ['repeating', ['Job radar daily summary']]])
  const yen = searchTasks(view, 'yen')
  assert.deepEqual([groupTitles(yen), resolvedTitles(yen)], [[['later', ['Change S$800 into yen']]], ['Find the old yen coins']], 'a match in Later stays in Later, which the screen shows unfolded')
  assert.deepEqual(groupTitles(searchTasks(view, 'each morning')), [['repeating', ['Job radar daily summary']]], 'and in Repeating, by its note')
})

test("the Tasks tab's dot still means something needs you; an Idle task's reply Jo hasn't read marks it as news", () => {
  const threads = [thread('errands-chat', { updatedAtIso: minutesAgo(60 * 30), unread: true })]
  const errands = todo('errands', { text: 'Plan Saturday’s errands', threadId: 'errands-chat', suggestedByThreadId: 'everything-chat', headline: { text: 'Your six-item list for Saturday is ready', atIso: minutesAgo(60 * 30) } })
  const news = tasksFor({ threads, todos: [errands] })
  assert.deepEqual([groupTitles(news), tasksDot(news)], [[['in_progress', ['Plan Saturday’s errands']]], 'unread'])
  const asking = tasksFor({ threads, todos: [errands], cards: [card('car', { title: 'Which car should I book?' })] })
  assert.deepEqual([tasksNeedingYou(asking), tasksDot(asking)], [1, 'attention'], 'a question waiting on Jo outranks news')
  assert.equal(tasksDot(tasksFor({ threads: [thread('errands-chat', { updatedAtIso: minutesAgo(60 * 30) })], todos: [errands, todo('later', { dueAtIso: dayAt(30), createdAtIso: daysAgo(3) })] })), null, 'nothing waiting and nothing new: no dot, whatever Later holds')
})

test('each group stays open or folded as Jo left it on this device: the five that matter now start open, Later, Repeating and Resolved folded; the old Important fold carries over', () => {
  const fresh = { needs_input: true, ready: true, todo: true, in_progress: true, suggested: true, later: false, repeating: false, resolved: false }
  assert.deepEqual(openTaskFolds(null), fresh)
  assert.deepEqual(openTaskFolds('{"later":true,"important":false,"suggested":false}'), { needs_input: false, ready: false, todo: false, in_progress: false, suggested: false, later: true, repeating: false, resolved: false }, 'a device that folded Important opens with the four groups that replace it folded; the rest as he left them')
  assert.deepEqual(openTaskFolds('{"important":false,"ready":true}'), { ...fresh, needs_input: false, todo: false, in_progress: false }, 'a group he set since wins over the old Important')
  assert.deepEqual(openTaskFolds('{"later":"yes","holiday-plans":true}'), fresh, 'a value that is not true or false, or a name that is no group, changes nothing')
  assert.deepEqual([openTaskFolds('{"later":tr'), openTaskFolds('[true]'), openTaskFolds('null')], [fresh, fresh, fresh], 'unreadable storage starts every group as on a new device')
})

test('Everything shows every task; a channel shows its own tasks and the cards its chat and its tasks posted', () => {
  const tripScope = { channelId: TRIP, channelThreadId: 'trip-chat' }
  const input = {
    todos: [
      todo('rental', { text: 'Book the rental car', channelId: TRIP, threadId: 'rental-chat' }),
      todo('chains', { text: 'Buy snow chains', channelId: TRIP }),
      todo('domain', { text: 'Renew the domain', channelId: null }),
      todo('cache', { text: 'Ship the cache', channelId: WORK }),
    ],
    cards: [
      card('from-channel', { title: 'Which lodge?', threadId: 'trip-chat' }),
      card('from-task', { title: 'Which car?', threadId: 'rental-chat' }),
      card('elsewhere', { title: 'Which day?', threadId: 'weekly' }),
    ],
    threads: [thread('rental-chat', { title: 'Rental chat' })],
  }
  const everything = tasksFor(input)
  const all = openTitles(everything).sort()
  assert.deepEqual(all, ['Book the rental car', 'Buy snow chains', 'Renew the domain', 'Ship the cache', 'Which day?', 'Which lodge?'], "the task's question is its row's, not a row of its own")
  assert.deepEqual([rowFor(everything, 'Book the rental car').state, rowFor(everything, 'Book the rental car').update], ['needs_input', 'Which car?'])

  const trip = tasksFor(input, { scope: tripScope })
  const tripTitles = openTitles(trip).sort()
  assert.deepEqual(tripTitles, ['Book the rental car', 'Buy snow chains', 'Which lodge?'])

  const work = tasksFor(input, { scope: { channelId: WORK, channelThreadId: null } })
  assert.deepEqual(groupTitles(work), [['todo', ['Ship the cache']]], 'a channel without a chat yet shows its tasks alone')

  assert.equal(todoChannelId({ channelId: null }), 'everything')
  assert.equal(todoChannelId({}), 'everything', 'a to-do from before channels belongs to Everything')
  assert.equal(todoInScope({ channelId: TRIP }, EVERYTHING_SCOPE), true)
  assert.equal(todoInScope({ channelId: null }, tripScope), false, 'Everything-only tasks stay out of a channel')
  assert.equal(cardInScope({ threadId: 'other' }, tripScope, new Set(['rental-chat'])), false)
})

test('urgent and high cards lead their group; snoozed cards wait in Later as Not yet, and come back with a dot; unopened ones are unread', () => {
  const view = tasksFor({
    cards: [
      card('normal', { title: 'Normal decision', createdAtIso: minutesAgo(2) }),
      card('urgent', { title: 'Urgent decision', priority: 'urgent', createdAtIso: minutesAgo(50) }),
      card('snoozed', { title: 'Snoozed decision', snoozedUntilIso: new Date(NOW + 3600_000).toISOString() }),
      card('woke', { title: 'Woken decision', snoozedUntilIso: new Date(NOW - 60_000).toISOString(), createdAtIso: minutesAgo(10) }),
      card('seen', { kind: 'review', title: 'Seen review' }),
      card('new', { kind: 'review', title: 'New review' }),
    ],
    openedCardIds: new Set(['seen']),
  })
  assert.deepEqual(groupTitles(view), [
    ['needs_input', ['Urgent decision', 'Normal decision', 'Woken decision']],
    ['ready', ['Seen review', 'New review']],
    ['later', ['Snoozed decision']],
  ])
  assert.equal(rowFor(view, 'Urgent decision').stateLabel, 'Urgent: needs input')
  assert.equal(rowFor(view, 'Seen review').unread, false)
  assert.equal(rowFor(view, 'New review').unread, true)
  const snoozed = rowFor(view, 'Snoozed decision')
  assert.deepEqual([snoozed.state, snoozed.stateLabel, snoozed.unread, snoozed.card.options], ['not_yet', 'Not yet', false, []], 'put off: nothing to answer from its row until it comes back')
  assert.match(snoozed.update, /^Back today \d{1,2}:\d{2} [AP]M$/u)
  assert.equal(tasksNeedingYou(view), 3, 'a card put off waits on nobody')
  const back = seenKey('card', 'woke', 'back', new Date(NOW - 60_000).toISOString())
  const opened = tasksFor({ cards: [card('woke', { title: 'Woken decision', snoozedUntilIso: new Date(NOW - 60_000).toISOString() })], openedCardIds: new Set(['woke']) })
  assert.equal(rowFor(opened, 'Woken decision').unread, true, 'back from Not yet: a dot until opened again, though opened before')
  assert.equal(rowFor(tasksFor({ cards: [card('woke', { title: 'Woken decision', snoozedUntilIso: new Date(NOW - 60_000).toISOString() })], openedCardIds: new Set(['woke']), seenKeys: new Set([back]) }), 'Woken decision').unread, false)
})

test('a card being answered leaves at once; an answer that could not reach its chat asks for a retry', () => {
  const view = tasksFor({
    cards: [
      card('answering', { title: 'On its way' }),
      answered('failed', { title: 'Could not deliver' }, {}, { state: 'failed', attempts: 3, lastError: 'The chat is busy.' }),
    ],
    answeringCardIds: new Set(['answering']),
  })
  assert.deepEqual(openTitles(view), ['Could not deliver'])
  const failed = rowFor(view, 'Could not deliver')
  assert.deepEqual([failed.state, failed.update], ['failed', 'The chat is busy.'])
  assert.equal(tasksNeedingYou(view), 1, 'it needs Jo to retry')
  assert.deepEqual(resolvedTitles(view), [], 'an undelivered answer is not resolved yet')
})

test('search looks through every group: titles, lines, chats, notes and card summaries', () => {
  const view = tasksFor({
    todos: [todo('call', { text: 'Call the bakery', note: 'About the cafe order' }), todo('passport', { text: 'Renew passport', completedAtIso: minutesAgo(2) })],
    cards: [card('menu', { title: 'Pick a menu', summary: 'The café wants the order by Friday.' })],
  })
  const found = searchTasks(view, '  CAFE ')
  assert.deepEqual([openTitles(found), resolvedTitles(found)], [['Pick a menu', 'Call the bakery'], []])
  const passport = searchTasks(view, 'passport')
  assert.deepEqual([openTitles(passport), resolvedTitles(passport), passport.groups], [[], ['Renew passport'], []], 'resolved tasks are found too; groups with no match go')
  assert.equal(searchTasks(view, '  '), view)
})

test('a chat that follows tasks ends its feed with the ones at work, and names their state now', () => {
  const threads = [
    thread('rental-chat', { inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('cache-chat', { inProgress: true, updatedAtIso: minutesAgo(2) }),
    thread('done-chat', { updatedAtIso: minutesAgo(5) }),
  ]
  const todos = [
    todo('rental', { text: 'Book the rental car', threadId: 'rental-chat', suggestedByThreadId: 'everything-chat', follow: true, headline: { text: 'Comparing winter cars for 23 to 30 Jan', atIso: minutesAgo(1) } }),
    todo('cache', { text: 'Ship the cache', threadId: 'cache-chat', channelId: WORK }),
    todo('quiet', { text: 'Write it up', threadId: 'done-chat', suggestedByThreadId: 'everything-chat', follow: true }),
    todo('unfollowed', { text: 'Not followed', threadId: 'cache-chat', suggestedByThreadId: 'everything-chat', follow: false }),
  ]
  const rows = taskRowsByTodoId(todos, chatStatusFor({ threads, liveSteps: { 'rental-chat': 'Reading a page' } }), NOW)
  assert.deepEqual(runningTasksFor('everything-chat', 'everything', todos, rows).map((row) => [row.title, row.update]), [['Book the rental car', 'Comparing winter cars for 23 to 30 Jan']],
    'followed and at work; a finished one or one nobody follows is not live here')
  assert.deepEqual(runningTasksFor('work-chat', WORK, todos, rows).map((row) => row.title), ['Ship the cache'], 'a channel holds its own tasks')
  assert.deepEqual(runningTasksFor('rental-chat', null, todos, rows), [], 'a task never follows itself')
  assert.deepEqual(taskLiveState(rows.get('quiet')), { label: 'Idle', tone: 'quiet' })
  assert.deepEqual(taskLiveState(rows.get('rental')), { label: 'Working', tone: 'working' })
})

const CHANNELS = [
  { id: 'everything', threadId: 'everything-chat' },
  { id: WORK, threadId: 'work-chat' },
  { id: TRIP, threadId: 'trip-chat' },
]

test('in every channel, Idle comes last in In progress and the suggestions wait in their own group; within each place the most recently updated comes first', () => {
  const threads = [thread('busy', { inProgress: true, updatedAtIso: minutesAgo(9) }), thread('fresh', { updatedAtIso: minutesAgo(50) })]
  const view = tasksFor({
    threads,
    todos: [
      todo('idea-old', { text: 'Old idea, just updated', suggestedByThreadId: 'trip-chat', channelId: TRIP, createdAtIso: minutesAgo(900), updatedAtIso: minutesAgo(1) }),
      todo('idea-new', { text: 'New idea', suggestedByThreadId: 'trip-chat', channelId: TRIP, createdAtIso: minutesAgo(30), updatedAtIso: minutesAgo(30) }),
      todo('own', { text: 'Buy snow chains', channelId: TRIP }),
      todo('busy', { text: 'Book the car', threadId: 'busy', suggestedByThreadId: 'trip-chat', channelId: TRIP }),
      todo('fresh', { text: 'Compare passes', threadId: 'fresh', suggestedByThreadId: 'trip-chat', channelId: TRIP }),
    ],
    cards: [card('which', { title: 'Which lodge?', threadId: 'trip-chat', createdAtIso: minutesAgo(70) })],
    channels: CHANNELS,
  }, { scope: { channelId: TRIP, channelThreadId: 'trip-chat' } })
  assert.deepEqual(groupTitles(view), [['needs_input', ['Which lodge?']], ['todo', ['Buy snow chains']], ['in_progress', ['Book the car', 'Compare passes']], ['suggested', ['Old idea, just updated', 'New idea']]],
    "one list, no channel header: needs input, Jo's own, then what Claude is on, Working before Idle; the suggestions under them, the one updated last first")
  assert.deepEqual(view.groups.find((group) => group.id === 'in_progress').rows.at(-1).state, 'idle')
})

test("Everything shows one list in attention order, as Duet's All channels: each row from another channel tagged with it, cards with the channel of the chat that posted them", () => {
  const view = tasksFor({
    threads: [thread('rental-chat', { inProgress: true }), thread('cache-chat')],
    todos: [
      todo('rental', { text: 'Book the rental car', channelId: TRIP, threadId: 'rental-chat', suggestedByThreadId: 'trip-chat' }),
      todo('chains', { text: 'Buy snow chains', channelId: TRIP }),
      todo('passes', { text: 'Compare ski passes', channelId: TRIP, suggestedByThreadId: 'trip-chat' }),
      todo('domain', { text: 'Renew the domain' }),
      todo('cache', { text: 'Ship the cache', channelId: WORK, threadId: 'cache-chat' }),
      todo('orphan', { text: 'From a channel that is gone', channelId: 'ch_gone00000000' }),
    ],
    cards: [
      card('lodge', { title: 'Which lodge?', threadId: 'trip-chat' }),
      card('car', { kind: 'review', title: 'Car booked: sign off', threadId: 'rental-chat' }),
      card('weekly', { kind: 'fyi', title: 'Weekly report', threadId: 'some-chat' }),
    ],
    channels: CHANNELS,
  })
  assert.deepEqual(groupTitles(view), [
    ['needs_input', ['Which lodge?']],
    ['ready', ['Car booked: sign off', 'Weekly report']],
    ['todo', ['Buy snow chains', 'Renew the domain', 'From a channel that is gone']],
    ['in_progress', ['Book the rental car', 'Ship the cache']],
    ['suggested', ['Compare ski passes']],
  ], 'no channel headers: needs input, ready (the note last), own to-dos, then working and Idle, whatever the channel; ideas under them, in Suggested')
  const tags = Object.fromEntries(view.groups.flatMap((group) => group.rows).map((row) => [row.title, row.channelId ?? null]))
  assert.deepEqual(tags, {
    'Which lodge?': TRIP,
    'Book the rental car': TRIP,
    'Car booked: sign off': TRIP,
    'Weekly report': null,
    'Renew the domain': null,
    'Buy snow chains': TRIP,
    'From a channel that is gone': null,
    'Compare ski passes': TRIP,
    'Ship the cache': WORK,
  }, "Everything's own rows, and a gone channel's, carry no tag; a card is tagged with the channel of the chat, or the task's chat, that posted it")
  assert.deepEqual([rowFor(view, 'Which lodge?').context, rowFor(view, 'Car booked: sign off').context], ['', 'Chat rental-chat'], "a card from the channel's own chat leaves the channel to its tag; one from a task's chat still names it")
  const inTrip = tasksFor({ threads: [thread('rental-chat', { inProgress: true })], todos: [todo('rental', { text: 'Book the rental car', channelId: TRIP, threadId: 'rental-chat' })], channels: CHANNELS }, { scope: { channelId: TRIP, channelThreadId: 'trip-chat' } })
  assert.equal(rowFor(inTrip, 'Book the rental car').channelId, undefined, "a channel's own list tags nothing")
  const resolved = tasksFor({ todos: [todo('done', { text: 'Packed the skis', channelId: TRIP, completedAtIso: minutesAgo(5) })], channels: CHANNELS })
  assert.equal(rowFor(resolved, 'Packed the skis').channelId, TRIP, 'Resolved rows are tagged too')
})

test("a started task whose chat failed stays in view as needing Jo, on top, until its chat works again", () => {
  const threads = [thread('broken', { updatedAtIso: minutesAgo(40) }), thread('fine', { updatedAtIso: minutesAgo(5) })]
  const history = [{ id: 'broken:t1', threadId: 'broken', turnId: 't1', status: 'failed', title: 'Book the car failed', body: 'Claude is overloaded.', completedAt: minutesAgo(40), readAt: null }]
  const input = {
    threads,
    history,
    todos: [todo('broken', { text: 'Book the car', threadId: 'broken', suggestedByThreadId: 'c' }), todo('fine', { text: 'Compare passes', threadId: 'fine', suggestedByThreadId: 'c' })],
  }
  const view = tasksFor(input)
  assert.deepEqual(openTitles(view), ['Book the car', 'Compare passes'], 'above a finished one, even though it failed longer ago')
  assert.deepEqual([rowFor(view, 'Book the car').state, rowFor(view, 'Book the car').stateLabel, rowFor(view, 'Book the car').update], ['failed', 'Failed', 'Claude is overloaded.'])
  assert.equal(tasksNeedingYou(view), 1, 'it puts the attention dot on Tasks')
  const again = tasksFor({ ...input, threads: [thread('broken', { inProgress: true, updatedAtIso: minutesAgo(1) }), threads[1]] })
  assert.deepEqual([rowFor(again, 'Book the car').state, tasksNeedingYou(again)], ['working', 0])
})

test("a done task's row says Done by you when the user ticked it off, else Done; its page names the chat", () => {
  const threads = [thread('everything-chat', { title: 'Everything' })]
  const view = tasksFor({
    threads,
    todos: [
      todo('own-chat', { text: 'Booked by its chat', threadId: 'task-chat', completedAtIso: minutesAgo(2), completedBy: { kind: 'chat', threadId: 'task-chat' } }),
      todo('user', { text: 'Ticked by Jo', completedAtIso: minutesAgo(3), completedBy: { kind: 'user' } }),
      todo('coordinator', { text: 'Closed by Everything', threadId: 'task-2', completedAtIso: minutesAgo(4), completedBy: { kind: 'chat', threadId: 'everything-chat' } }),
      todo('unknown', { text: 'Closed by a chat nobody knows', completedAtIso: minutesAgo(5), completedBy: { kind: 'chat', threadId: 'gone-chat' } }),
    ],
  })
  assert.deepEqual(view.resolved.map((row) => [row.title, row.stateLabel, row.at]), [
    ['Booked by its chat', 'Done', minutesAgo(2)],
    ['Ticked by Jo', 'Done by you', minutesAgo(3)],
    ['Closed by Everything', 'Done', minutesAgo(4)],
    ['Closed by a chat nobody knows', 'Done', minutesAgo(5)],
  ], 'rows name no chat')
  const title = (threadId) => threads.find((entry) => entry.id === threadId)?.title ?? ''
  assert.deepEqual(view.resolved.map((row) => taskDoneByLabel(row.todo.item, title)), ['Done by the task’s chat', 'Done by you', 'Done by Everything', 'Done by another chat'], 'the page says who')
  assert.equal(taskDoneByLabel({ threadId: null }, () => ''), 'Done', 'nobody recorded')
})

test('Resolved by day, newest first: Today, Yesterday, then the date', () => {
  const now = new Date(NOW)
  const at = (days, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour).toISOString()
  const rows = [['a', at(0, 9)], ['b', at(0, 1)], ['c', at(1, 22)], ['d', at(3, 12)]].map(([title, resolvedAt]) => ({ title, resolvedAt }))
  const days = resolvedByDay(rows, NOW)
  const third = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3)
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][third.getDay()]
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][third.getMonth()]
  assert.deepEqual(days.map((day) => [day.label, day.rows.map((row) => row.title)]), [
    ['Today', ['a', 'b']],
    ['Yesterday', ['c']],
    [`${weekday} ${String(third.getDate())} ${month}`, ['d']],
  ])
})

test('every row says where its task is in one line for the user, naming no chat: an idea, queued, in its own chat, worked on in a chat, or done', () => {
  const threads = [
    thread('everything-chat', { title: 'Everything', inProgress: false }),
    thread('own-chat', { title: 'Rental chat', inProgress: true, updatedAtIso: minutesAgo(2) }),
  ]
  const view = tasksFor({
    threads,
    liveSteps: { 'own-chat': 'Reading a page' },
    todos: [
      todo('idea', { text: 'Compare ski passes', note: 'Madarao’s  3-day pass\n is S$40 cheaper before 20 Dec.', suggestedByThreadId: 'everything-chat', updatedAtIso: minutesAgo(1) }),
      todo('queued', { text: 'Book the lodge', suggestedByThreadId: 'everything-chat', queued: { byThreadId: 'everything-chat', reason: 'after the car is booked' }, updatedAtIso: minutesAgo(3) }),
      todo('queued-plain', { text: 'Book the train', suggestedByThreadId: 'everything-chat', queued: { byThreadId: 'gone-chat', reason: null }, updatedAtIso: minutesAgo(4) }),
      todo('own-chat', { text: 'Book the rental car', threadId: 'own-chat', suggestedByThreadId: 'everything-chat', updates: [{ text: 'Stay booked for 23 to 30 Jan (mail, 2 Dec)', source: null, atIso: minutesAgo(90), link: null }, { text: 'Iiyama has the most 4WDs (Tabirai, 13 Dec)', source: null, atIso: minutesAgo(9), link: null }] }),
      todo('here', { text: 'Draft the itinerary', threadId: 'everything-chat', runHere: true, suggestedByThreadId: 'everything-chat', updatedAtIso: minutesAgo(5), headline: { text: 'Drafting day one in Madarao', atIso: minutesAgo(5) } }),
      todo('mine', { text: 'Buy snow chains' }),
      todo('here-done', { text: 'Picked the dates', threadId: 'everything-chat', runHere: true, completedAtIso: minutesAgo(6), completedBy: { kind: 'chat', threadId: 'everything-chat' } }),
    ],
  })
  const line = (title) => { const row = rowFor(view, title); return [row.todo.stage, row.stateLabel, row.update, row.todo.startable] }
  assert.deepEqual(line('Compare ski passes'), ['suggested', '', 'Madarao’s 3-day pass is S$40 cheaper before 20 Dec.', true], 'an idea: its lightbulb and why, no "Suggested · waiting for you to start", and a Start pill')
  assert.deepEqual(line('Book the lodge'), ['queued', 'Queued', 'Starts after the car is booked', false], 'no Start: the chat that queued it starts it')
  assert.deepEqual(line('Book the train'), ['queued', 'Queued', 'Starts once the current work is done', false])
  assert.deepEqual(line('Book the rental car'), ['chat', 'Working', 'Iiyama has the most 4WDs (Tabirai, 13 Dec)', false], 'working: its latest update, never the step its chat\'s tool is on')
  assert.deepEqual(line('Draft the itinerary'), ['here', 'Idle', 'Drafting day one in Madarao', false], 'Idle with its line, as the chat that took it on is at rest now')
  assert.deepEqual(line('Buy snow chains'), ['todo', '', '', true], 'Jo’s own to-do he jotted down offers Start too; its tick box says what it is')
  assert.deepEqual(line('Picked the dates'), ['done', 'Done', '', false], 'done by a chat: just Done')
  assert.deepEqual(openTitles(view), ['Buy snow chains', 'Book the rental car', 'Book the lodge', 'Book the train', 'Draft the itinerary', 'Compare ski passes'],
    'Jo’s own to-dos; then In progress: working, then queued, then idle (in its chat or here); suggestions last')
  assert.equal(rowFor(view, 'Draft the itinerary').state, 'idle')
})

test("a task a chat works on here follows that chat: Working while it replies, Needs input with its question, Paused, Failed with its error, and Idle with its own line at rest, never that chat's last reply", () => {
  const todos = [todo('here', { text: 'Draft the itinerary', threadId: 'main-chat', runHere: true, suggestedByThreadId: 'main-chat', headline: { text: 'Drafting day one in Madarao', atIso: minutesAgo(30) } })]
  const row = (input) => {
    const found = rowFor(tasksFor({ todos, ...input }), 'Draft the itinerary')
    return [found.state, found.stateLabel, found.update, found.unread, found.lookupThreadId ?? null]
  }
  assert.deepEqual(row({ threads: [thread('main-chat', { inProgress: true, updatedAtIso: minutesAgo(1) })], liveSteps: { 'main-chat': 'Running the test suite' } }),
    ['working', 'Working', 'Drafting day one in Madarao', false, null], "at work: its line, never the chat's step")
  assert.deepEqual(row({ threads: [thread('main-chat', { unread: true })], latestByThreadId: { 'main-chat': { body: 'Saturday looks dry in Madarao.', completedAt: minutesAgo(2) } } }),
    ['idle', 'Idle', 'Drafting day one in Madarao', false, null], "at rest: its own line; that chat's last reply and its dot are about more than this task")
  assert.deepEqual(row({ threads: [thread('main-chat')], pendingRequests: [{ id: 1, method: 'item/tool/requestUserInput', threadId: 'main-chat', receivedAtIso: minutesAgo(1), params: { threadId: 'main-chat', questions: [{ id: 'q', question: 'Should day one start in Nagano?' }] } }] }).slice(0, 3),
    ['needs_input', 'Needs input', 'Should day one start in Nagano?'], 'waiting on the user: what that chat asks')
  assert.deepEqual(row({ threads: [thread('main-chat', { needsLimitContinuation: true })] }).slice(0, 3), ['paused', 'Paused', 'Resumes when usage is back'])
  const history = [{ id: 'main-chat:t1', threadId: 'main-chat', turnId: 't1', status: 'failed', title: 'Main failed', body: 'Claude is overloaded.', completedAt: minutesAgo(3), readAt: null }]
  assert.deepEqual(row({ threads: [thread('main-chat')], history }), ['failed', 'Failed', 'Claude is overloaded.', false, null], "its last reply failed: what went wrong, without that chat's dot")
  assert.deepEqual(row({ threads: [thread('main-chat')], history: [{ ...history[0], body: '' }] }), ['failed', 'Failed', 'Drafting day one in Madarao', false, null], "an error with no words: its own line, never that chat's last reply looked up")
  assert.deepEqual(row({ threads: [] }).slice(0, 2), ['idle', 'Idle'], 'its chat not loaded, and nobody has heard from it for a while')
  assert.deepEqual(row({ threads: [thread('main-chat', { inProgress: true })], todos: [{ ...todos[0], readyAtIso: minutesAgo(5), headline: { text: 'Your itinerary is ready', atIso: minutesAgo(5) } }] }).slice(0, 3),
    ['ready', 'Ready for review', 'Your itinerary is ready'], 'what it finished waits for review, whatever that chat does next')
})

// ── Repeating ───────────────────────────────────────────────────────────────

test('a repeating task rests in Repeating, its own group, between runs; a live run keeps it In progress, never in both', () => {
  const threads = [
    thread('radar-run', { title: 'Job radar, run 4', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('plants-chat', { title: 'Water the plants', updatedAtIso: minutesAgo(15) }),
  ]
  const view = tasksFor({
    threads,
    liveSteps: { 'radar-run': 'Reading the job boards' },
    latestByThreadId: { 'plants-chat': { body: 'Watered all six; the fern needs a bigger pot.', completedAt: minutesAgo(15) } },
    todos: [
      todo('radar', { text: 'Job radar', threadId: 'radar-run', suggestedByThreadId: 'everything-chat', headline: { text: 'Reading 3 job boards', atIso: minutesAgo(1) } }),
      todo('plants', { text: 'Water the plants', threadId: 'plants-chat', suggestedByThreadId: 'everything-chat' }),
      todo('inbox', { text: 'Tidy the inbox', completedAtIso: minutesAgo(200), completedBy: { kind: 'chat', threadId: 'inbox-run' }, threadId: 'inbox-run' }),
      todo('report', { text: 'Weekly report', suggestedByThreadId: 'everything-chat' }),
      todo('own', { text: 'Renew the domain' }),
      todo('idea', { text: 'Clean up the Mac mini', suggestedByThreadId: 'everything-chat' }),
      todo('done', { text: 'Draft the plan', completedAtIso: minutesAgo(3) }),
    ],
    repeats: new Map([
      ['radar', timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T11:59:00')],
      ['plants', timing('daily at 11:00 AM', '2026-12-13T11:00:00', '2026-12-12T11:00:00')],
      ['inbox', timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00')],
      ['report', timing('every Monday at 9:00 AM', '2026-12-14T09:00:00')],
    ]),
  })

  assert.deepEqual(groupTitles(view), [
    ['todo', ['Renew the domain']],
    ['in_progress', ['Job radar']],
    ['suggested', ['Clean up the Mac mini']],
    ['repeating', ['Tidy the inbox', 'Water the plants', 'Weekly report']],
  ], 'a live run is In progress; between runs each repeat waits in Repeating, soonest next run first')
  assert.deepEqual(['Tidy the inbox', 'Water the plants', 'Weekly report'].map((title) => [rowFor(view, title).state, rowFor(view, title).unread]), [['repeating', false], ['repeating', false], ['repeating', false]], 'Repeating is a state of its own, and lights no dot')
  assert.deepEqual(resolvedTitles(view), ['Draft the plan'], 'a done task that repeats waits for its next run instead of resolving')
  const all = [...view.groups.flatMap((group) => group.rows), ...view.resolved].map((row) => row.key)
  assert.equal(new Set(all).size, all.length, 'no task has two rows')

  const line = (title) => { const row = rowFor(view, title); return [row.stateLabel, row.update, row.todo.repeat] }
  assert.deepEqual(line('Tidy the inbox'), ['', 'Next run tomorrow 8:45 AM', { when: 'daily at 8:45 AM', next: 'tomorrow', nextRun: 'Next run tomorrow 8:45 AM', resting: true, failed: null }], 'never ran with a result: only when it runs next, once, not its schedule as well')
  assert.deepEqual(line('Weekly report'), ['', 'Next run Mon 9:00 AM', { when: 'every Monday at 9:00 AM', next: 'Mon', nextRun: 'Next run Mon 9:00 AM', resting: true, failed: null }], 'an idea that repeats is started by its first run')
  assert.deepEqual(line('Job radar'), ['Working', 'Reading 3 job boards', { when: 'daily at 8:45 AM', next: 'tomorrow', nextRun: 'Next run tomorrow 8:45 AM', resting: false, failed: null }], 'a live run is its chat\'s row, marked as a repeat')
  assert.deepEqual([rowFor(view, 'Water the plants').stateLabel, rowFor(view, 'Water the plants').todo.repeat.resting], ['', true], 'a run that ended flagging nothing new is Idle: it rests in Repeating, not in Ready for review')
  const inbox = rowFor(view, 'Tidy the inbox')
  assert.deepEqual([inbox.at, inbox.resolvedAt, inbox.todo.startable, inbox.todo.due], ['', undefined, false, null], 'no time: nothing has come back yet')
  assert.equal(rowFor(view, 'Weekly report').todo.startable, false, 'its runs start it')
  assert.equal(rowFor(view, 'Renew the domain').todo.repeat, undefined)
  assert.deepEqual(groupTitles(searchTasks(view, 'repeats every monday')), [['repeating', ['Weekly report']]], 'search finds a repeat that never ran by when it runs, in Repeating')
})

test('a repeating task whose last run failed comes up in Needs input as Failed, saying why, in place of its next run', () => {
  const view = tasksFor({
    threads: [],
    todos: [
      todo('radar', { text: 'Job radar daily summary', completedAtIso: minutesAgo(60 * 24), completedBy: { kind: 'chat', threadId: 'radar-run' }, threadId: 'radar-run' }),
      todo('plants', { text: 'Water the plants' }),
    ],
    repeats: new Map([
      ['radar', timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00', "Claude isn't signed in on this computer. Sign in under Accounts, then try again.")],
      ['plants', timing('daily at 6:00 PM', '2026-12-12T18:00:00')],
    ]),
  })
  const radar = rowFor(view, 'Job radar daily summary')
  assert.deepEqual([radar.stateLabel, radar.update, radar.at, radar.todo.repeat.failed], [
    'Last run failed',
    "Claude isn't signed in on this computer. Sign in under Accounts, then try again.",
    sgtIso('2026-12-12T08:45:00'),
    "Claude isn't signed in on this computer. Sign in under Accounts, then try again.",
  ], 'the row says, in plain words, that its last run failed and why, when it failed, and not its schedule')
  assert.deepEqual(groupTitles(view), [['needs_input', ['Job radar daily summary']], ['repeating', ['Water the plants']]], 'a failed run needs Jo, so it leaves the folded Repeating group for Needs input')
  assert.deepEqual([radar.state, tasksNeedingYou(view), tasksDot(view)], ['failed', 1, 'attention'])
  assert.deepEqual(resolvedTitles(view), [], 'not resolved: done by its last good run, it waits for its next')
  assert.equal(rowFor(view, 'Water the plants').todo.repeat.nextRun, 'Next run today 6:00 PM', 'a repeat whose runs went fine says when it runs next')
})

test("Repeating holds every repeat between runs, soonest next run first, whether it runs today or in two weeks", () => {
  const input = {
    todos: [
      todo('shipped', { text: 'Ship the build', suggestedByThreadId: 'everything-chat' }),
      todo('tonight', { text: 'Back up the photos', completedAtIso: minutesAgo(60 * 24 * 3) }),
      todo('ran', { text: 'Check the job boards', completedAtIso: minutesAgo(200) }),
      todo('weekly', { text: 'Pay the cleaner', completedAtIso: minutesAgo(60 * 24 * 6) }),
    ],
    repeats: new Map([
      ['shipped', timing('by the rule FREQ=WEEKLY;INTERVAL=2;BYDAY=FR;BYHOUR=18;BYMINUTE=0', '2026-12-25T18:00:00', '2026-12-11T18:00:00')],
      ['tonight', timing('every Saturday at 9:00 PM', '2026-12-12T21:00:00', '2026-12-05T21:00:00')],
      ['ran', timing('every weekday at 8:45 AM', '2026-12-14T08:45:00', '2026-12-12T08:45:00')],
      ['weekly', timing('every Wednesday at 10:00 AM', '2026-12-16T10:00:00', '2026-12-09T10:00:00')],
    ]),
  }
  const all = tasksFor(input)
  assert.deepEqual(groupTitles(all), [['repeating', ['Back up the photos', 'Check the job boards', 'Pay the cleaner', 'Ship the build']]], 'soonest next run first, all of them in Repeating, none in Important')
  assert.deepEqual(resolvedTitles(all), [], 'a repeat done by its last run waits for its next, not in Resolved')
  const next = (title) => rowFor(all, title).todo.repeat.nextRun
  assert.equal(next('Back up the photos'), 'Next run today 9:00 PM')
  assert.equal(next('Pay the cleaner'), 'Next run Wed 10:00 AM', 'within the week, its day')
  assert.equal(next('Ship the build'), 'Next run Fri 25 Dec, 6:00 PM', 'a week or more away, with its date')
  assert.equal(next('Check the job boards'), 'Next run Mon 8:45 AM')
})

test("a repeating task's page says its schedule under its title between runs, while its row says its last run's line; nothing while a run is live", () => {
  const input = {
    threads: [thread('radar-run', { inProgress: true, updatedAtIso: minutesAgo(1) })],
    todos: [
      todo('radar', { text: 'Job radar', threadId: 'radar-run', suggestedByThreadId: 'everything-chat' }),
      todo('report', { text: 'Weekly report', suggestedByThreadId: 'everything-chat' }),
      todo('inbox', { text: 'Tidy the inbox', completedAtIso: minutesAgo(200), headline: { text: 'Archived 41 newsletters', atIso: minutesAgo(201) } }),
    ],
    repeats: new Map([
      ['radar', timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T11:59:00')],
      ['report', timing('every Monday at 9:00 AM', '2026-12-14T09:00:00')],
      ['inbox', timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00', 'it stopped with an error.')],
    ]),
  }
  const view = tasksFor(input)
  const rows = taskRowsByTodoId(input.todos, chatStatusFor(input), NOW)
  const page = (id) => restingRepeatLine(input.todos.find((entry) => entry.id === id), rows.get(id), input.repeats.get(id), NOW, SINGAPORE)
  assert.deepEqual(page('report'), { label: 'Repeats every Monday at 9:00 AM', update: 'next Mon' }, 'not "Not started": its runs start it')
  assert.deepEqual(page('inbox'), { label: 'Repeats daily at 8:45 AM', update: 'last run failed: it stopped with an error.' })
  assert.deepEqual([rowFor(view, 'Tidy the inbox').stateLabel, rowFor(view, 'Tidy the inbox').update], ['Last run failed', 'It stopped with an error.'], 'its row: that its last run failed, in place of its older line, and not its schedule')
  assert.equal(page('radar'), null, 'a live run: the page says its chat\'s state')
})

test("a task's repeat that is switched off, or never runs again, leaves its row as it was", () => {
  const view = tasksFor({
    todos: [todo('off', { text: 'Water the plants', completedAtIso: minutesAgo(5) }), todo('open', { text: 'Renew the domain' })],
    repeats: new Map(),
  })
  assert.deepEqual([openTitles(view), resolvedTitles(view)], [['Renew the domain'], ['Water the plants']])
})


// ── One line for the user ──────────────────────────────────────────────────

test("every state's row says one line for the user: its chat's line where it fits, else what the state says, never a chat's name or a tool's step", () => {
  const headline = (text) => ({ text, atIso: minutesAgo(2) })
  const update = (text) => ({ text, source: null, atIso: minutesAgo(9), link: null })
  const chat = (state, fields = {}) => ({ state, update: '', unread: false, at: minutesAgo(3), ...fields })
  const facts = (overrides, status = null, question = null) => {
    const row = todoRowFacts(todo('t', overrides), status, question, NOW)
    return [row.state, row.stateLabel, row.update]
  }

  // Not started.
  assert.deepEqual(facts({ suggestedByThreadId: 'c', note: 'Income’s online discount\n runs until Mon 14 Dec at 9 AM.' }), ['suggested', '', 'Income’s online discount runs until Mon 14 Dec at 9 AM.'], 'an idea: its why')
  assert.deepEqual(facts({ suggestedByThreadId: 'c', note: 'Why', headline: headline('The deal ends tomorrow') }), ['suggested', '', 'The deal ends tomorrow'], "an idea: its chat's line leads")
  assert.deepEqual(facts({ suggestedByThreadId: 'c', note: 'Madarao’s English lessons fill up by mid-January. Once you start, I’ll compare the two schools and leave the booking to you.' }), ['suggested', '', 'Madarao’s English lessons fill up by mid-January.'], 'an idea: why, leaving what the chat will do to its page')
  assert.deepEqual(facts({ note: 'S$7.90' }), ['todo', '', ''], "the user's own to-do: the row adds its due date and note, and its tick box says what it is")
  assert.deepEqual(facts({ suggestedByThreadId: 'c', userDoes: true, headline: headline('The form is in your Downloads folder') }), ['todo', '', 'The form is in your Downloads folder'], 'one a chat wrote down for them is theirs, with its line')
  assert.deepEqual(facts({ suggestedByThreadId: 'c', queued: { byThreadId: 'everything-chat', reason: 'after the current builders finish' } }), ['queued', 'Queued', 'Starts after the current builders finish'], 'queued: why it waits, not which chat starts it')
  const putOff = facts({ suggestedByThreadId: 'c', snoozedUntilIso: new Date(NOW + 3 * 3600_000).toISOString() })
  assert.deepEqual(putOff.slice(0, 2), ['not_yet', 'Not yet'], 'put off: Not yet, whatever it was')
  assert.match(putOff[2], /^Back today \d{1,2}:\d{2} [AP]M$/u, 'and when it comes back')

  // Started in a chat of its own.
  assert.deepEqual(facts({ threadId: 'x' }, chat('working', { update: 'Running npm test' })), ['working', 'Working', ''], 'working with nothing to say: no tool words')
  assert.deepEqual(facts({ threadId: 'x', updates: [update('Iiyama has the most 4WDs (Tabirai, 13 Dec)')] }, chat('working', { update: 'Running npm test' })), ['working', 'Working', 'Iiyama has the most 4WDs (Tabirai, 13 Dec)'], 'working: its latest update')
  assert.deepEqual(facts({ threadId: 'x', updates: [update('An older fact')], headline: headline('Comparing winter rental cars for 23 to 30 Jan') }, chat('working')), ['working', 'Working', 'Comparing winter rental cars for 23 to 30 Jan'], 'working: its line first')
  assert.deepEqual(facts({ threadId: 'x', headline: headline('Comparing cars') }, chat('needs_answer', { update: 'Which car should I book for 23 to 30 Jan?' })), ['needs_input', 'Needs input', 'Which car should I book for 23 to 30 Jan?'], 'needs input: the exact question')
  assert.deepEqual(facts({ threadId: 'x' }, chat('needs_ok', { update: 'Run git push origin main?' })), ['needs_input', 'Needs input', 'Run git push origin main?'], 'needs input: the exact approval, in the same word')
  assert.deepEqual(facts({ threadId: 'x' }, chat('finished', { update: 'Earlier reply.' }), { title: 'Which car should I book for 23 to 30 Jan?', at: minutesAgo(1), unread: true }), ['needs_input', 'Needs input', 'Which car should I book for 23 to 30 Jan?'], 'needs input: its open decision card')
  assert.deepEqual(facts({ threadId: 'x', headline: headline('Comparing cars') }, chat('paused', { resumesAtIso: new Date(NOW + 90 * 60_000).toISOString() })).slice(0, 2), ['paused', 'Paused'], 'its chat stopped at a usage limit')
  assert.match(facts({ threadId: 'x' }, chat('paused', { resumesAtIso: new Date(NOW + 90 * 60_000).toISOString() }))[2], /^Resumes \d{1,2}:\d{2} [AP]M$/u, 'paused: when the limit resets')
  assert.deepEqual(facts({ threadId: 'x' }, chat('paused')), ['paused', 'Paused', 'Resumes when usage is back'], 'paused, with no reset time known')
  assert.deepEqual(facts({ threadId: 'x' }, chat('working'), { title: 'Which car?', at: minutesAgo(1), unread: true })[0], 'working', 'a chat still replying is working, as its header says')
  assert.deepEqual(facts({ threadId: 'x', headline: headline('Booking the car') }, chat('failed', { update: 'Claude was too busy to answer (error 529).' })), ['failed', 'Failed', 'Claude was too busy to answer (error 529).'], 'failed: what went wrong')
  assert.deepEqual(facts({ threadId: 'x', readyAtIso: minutesAgo(4), headline: headline('Your unsubscribe reply to Citibank is ready to send') }, chat('finished', { update: '## Newsletters' })), ['ready', 'Ready for review', 'Your unsubscribe reply to Citibank is ready to send'], "ready for review: what's ready")
  assert.deepEqual(facts({ threadId: 'x', readyAtIso: minutesAgo(4) }, chat('finished', { update: 'Your list for Saturday is ready.' })), ['ready', 'Ready for review', 'Your list for Saturday is ready.'], "ready for review with no line: its chat's last reply")
  assert.deepEqual(facts({ threadId: 'x', headline: headline('Six new roles came in overnight.') }, chat('finished', { update: 'Job radar Mon 14 Dec Six new roles came in overnight.' })), ['idle', 'Idle', 'Six new roles came in overnight.'], "idle: a reply's first plain sentence, kept as its line, over the flattened reply with its heading")
  assert.deepEqual(facts({ threadId: 'x' }, chat('finished', { update: 'The dentist opens at 9 AM.' })), ['idle', 'Idle', 'The dentist opens at 9 AM.'], "idle with no line: its chat's last reply")
  assert.deepEqual(facts({ threadId: 'x', headline: headline('Still here') }, null), ['idle', 'Idle', 'Still here'], 'a chat not loaded yet, which runs nothing')

  // Worked on in a chat that took it on itself.
  assert.deepEqual(facts({ threadId: 'main', runHere: true, headline: headline('Drafting day one') }, chat('finished', { update: 'Saturday looks dry.' })), ['idle', 'Idle', 'Drafting day one'], 'at rest with the chat it is worked on in: its own line')
  assert.deepEqual(facts({ threadId: 'main', runHere: true, headline: headline('Drafting day one') }, chat('working', { update: 'Running npm test' })), ['working', 'Working', 'Drafting day one'], 'that chat at work')
  assert.deepEqual(facts({ threadId: 'main', runHere: true, readyAtIso: minutesAgo(1), headline: headline('Your itinerary is ready') }, chat('working')), ['ready', 'Ready for review', 'Your itinerary is ready'], 'finished here with a result')

  // Over.
  assert.deepEqual(facts({ completedAtIso: minutesAgo(1), completedBy: { kind: 'user' } }), ['done', 'Done by you', ''])
  assert.deepEqual(facts({ completedAtIso: minutesAgo(1), completedBy: { kind: 'user' }, headline: headline('Your unsubscribe reply to Citibank is ready to send') }), ['done', 'Done by you', 'Your unsubscribe reply to Citibank is ready to send'], "Duet's \"Resolved · <line>\": the line it ended with")
  assert.deepEqual(facts({ completedAtIso: minutesAgo(1), completedBy: { kind: 'chat', threadId: 'everything-chat' }, headline: headline('Restarted the service') }), ['done', 'Done', 'Restarted the service'], 'a chore its chat closed')
  assert.deepEqual(facts({ threadId: 'x' }, chat('finished', { update: 'Booked the car.' })), ['idle', 'Idle', 'Booked the car.'], 'its chat at rest with nothing flagged leaves it Idle for the user, never Done')

  assert.equal(queuedLine(null), 'Starts once the current work is done')
  assert.equal(queuedLine('  once the lodge   is booked. '), 'Starts once the lodge is booked')
  assert.equal(queuedLine('waiting for your go-ahead'), 'Waiting for your go-ahead')
})

test('finished work with a result waits on the list as Ready for review until the user clears it; a chore its chat closed is Resolved at once', () => {
  const threads = [thread('news-chat', { updatedAtIso: minutesAgo(30) }), thread('restart-chat', { updatedAtIso: minutesAgo(20) })]
  const input = {
    threads,
    todos: [
      todo('news', { text: 'Find newsletters you no longer read', threadId: 'news-chat', suggestedByThreadId: 'c', readyAtIso: minutesAgo(30), headline: { text: 'Your unsubscribe reply to Citibank is ready to send', atIso: minutesAgo(30) } }),
      todo('restart', { text: 'Restart the health sync', threadId: 'restart-chat', suggestedByThreadId: 'c', completedAtIso: minutesAgo(20), completedBy: { kind: 'chat', threadId: 'restart-chat' } }),
    ],
  }
  const view = tasksFor(input)
  assert.deepEqual([openTitles(view), resolvedTitles(view)], [['Find newsletters you no longer read'], ['Restart the health sync']])
  const ready = rowFor(view, 'Find newsletters you no longer read')
  assert.deepEqual([ready.state, ready.stateLabel, ready.update, ready.at], ['ready', 'Ready for review', 'Your unsubscribe reply to Citibank is ready to send', minutesAgo(30)])
  assert.deepEqual([rowFor(view, 'Restart the health sync').stateLabel, rowFor(view, 'Restart the health sync').update], ['Done', ''])

  const cleared = tasksFor({ ...input, todos: [{ ...input.todos[0], readyAtIso: undefined, completedAtIso: minutesAgo(1), completedBy: { kind: 'user' } }, input.todos[1]] })
  assert.deepEqual([openTitles(cleared), resolvedTitles(cleared)], [[], ['Find newsletters you no longer read', 'Restart the health sync']])
  assert.deepEqual([rowFor(cleared, 'Find newsletters you no longer read').stateLabel, rowFor(cleared, 'Find newsletters you no longer read').update], ['Done by you', 'Your unsubscribe reply to Citibank is ready to send'])
})

test("a repeating task's row shows its latest run's result: Ready for review while new, then quiet with its line and when it came", () => {
  const radarTiming = new Map([['radar', timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00', null, '2026-12-12T08:47:00')]])
  const base = todo('radar', { text: 'Job radar daily summary', threadId: 'radar-chat', suggestedByThreadId: 'c', headline: { text: 'Your job list for Sat 12 Dec: 2 roles worth applying to', atIso: minutesAgo(180) } })
  const threads = [thread('radar-chat', { updatedAtIso: minutesAgo(180) })]

  const fresh = tasksFor({ threads, todos: [{ ...base, readyAtIso: minutesAgo(180) }], repeats: radarTiming })
  const ready = rowFor(fresh, 'Job radar daily summary')
  assert.deepEqual([ready.state, ready.stateLabel, ready.update, ready.todo.repeat.resting], ['ready', 'Ready for review', 'Your job list for Sat 12 Dec: 2 roles worth applying to', false], 'a new result: Ready for review, with a small repeat mark')
  assert.deepEqual(openTitles(fresh), ['Job radar daily summary'])

  const quiet = tasksFor({ threads, todos: [{ ...base, completedAtIso: minutesAgo(60), completedBy: { kind: 'user' } }], repeats: radarTiming })
  const resting = rowFor(quiet, 'Job radar daily summary')
  assert.deepEqual([resting.stateLabel, resting.update, resting.at, resting.todo.repeat.resting], ['', 'Your job list for Sat 12 Dec: 2 roles worth applying to', sgtIso('2026-12-12T08:47:00'), true], 'cleared: quiet, one line with its result, and its time is when the result came')
  assert.deepEqual(resolvedTitles(quiet), [], 'it rests in Repeating rather than resolving')

  const nothingNew = tasksFor({ threads, todos: [{ ...base, headline: { text: 'No new roles today', atIso: minutesAgo(170) }, completedAtIso: minutesAgo(170), completedBy: { kind: 'chat', threadId: 'radar-chat' } }], repeats: radarTiming })
  assert.equal(rowFor(nothingNew, 'Job radar daily summary').update, 'No new roles today', 'a run with nothing new rests with a line saying so')
})

test("between runs a repeating task's row says one thing: its latest result, that its last run failed, or before any result, when it runs next", () => {
  const radar = (fields = {}) => todo('radar', { text: 'Job radar daily summary', threadId: 'radar-chat', suggestedByThreadId: 'c', completedAtIso: minutesAgo(30), completedBy: { kind: 'user' }, ...fields })
  const shown = (todoFields, repeatTiming) => {
    const row = rowFor(tasksFor({ threads: [thread('radar-chat', { updatedAtIso: minutesAgo(60) })], todos: [radar(todoFields)], repeats: new Map([['radar', repeatTiming]]) }), 'Job radar daily summary')
    return [row.stateLabel, row.update, row.at]
  }
  const line = { text: 'Three new roles match your list, led by a staff designer job at Grab', atIso: minutesAgo(40) }

  assert.deepEqual(shown({ headline: line }, timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00', null, '2026-12-12T08:47:00')),
    ['', line.text, sgtIso('2026-12-12T08:47:00')], 'its latest result, and when it came')
  assert.deepEqual(shown({ headline: line }, timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00', 'it stopped with an error.', '2026-12-11T08:47:00')),
    ['Last run failed', 'It stopped with an error.', sgtIso('2026-12-12T08:45:00')], 'a failed last run says so, in place of the result before it')
  assert.deepEqual(shown({ headline: { text: 'Repeats daily at 8:45 AM', atIso: minutesAgo(60) } }, timing('daily at 8:45 AM', '2026-12-13T08:45:00')),
    ['', 'Next run tomorrow 8:45 AM', ''], 'no run has finished: when it runs next, never a line from before its first run, and no time')
  assert.deepEqual(shown({ headline: line }, timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00')),
    ['', 'Next run tomorrow 8:45 AM', ''], 'its last run was missed or skipped and none ever finished: still when it runs next')
  assert.deepEqual(shown({}, timing('daily at 8:45 AM', '2026-12-13T08:45:00', '2026-12-12T08:45:00', null, '2026-12-12T08:47:00')),
    ['', 'Next run tomorrow 8:45 AM', ''], 'a run that left no line: when it runs next')
})

test("a started task's open question is its row's: its chat's newest decision card, folded in, never a second row", () => {
  const threads = [thread('rental-chat', { updatedAtIso: minutesAgo(30) }), thread('main-chat', { title: 'Everything' }), thread('busy-chat', { inProgress: true })]
  const view = tasksFor({
    threads,
    todos: [
      todo('rental', { text: 'Book the Nagano rental car', threadId: 'rental-chat', suggestedByThreadId: 'c' }),
      todo('here', { text: 'Draft the itinerary', threadId: 'main-chat', runHere: true, suggestedByThreadId: 'main-chat' }),
      todo('busy', { text: 'Compare ski passes', threadId: 'busy-chat', suggestedByThreadId: 'c' }),
    ],
    cards: [
      card('older', { title: 'JR Fit or Toyota?', threadId: 'rental-chat', createdAtIso: minutesAgo(25) }),
      card('newer', { title: 'Which car should I book for 23 to 30 Jan?', threadId: 'rental-chat', createdAtIso: minutesAgo(5) }),
      card('lodge', { title: 'Which lodge?', threadId: 'main-chat' }),
      card('passes', { title: 'Weekday or weekend passes?', threadId: 'busy-chat' }),
      card('sign', { kind: 'review', title: 'Car booking: sign off', threadId: 'rental-chat' }),
    ],
    openedCardIds: new Set(['older']),
  })
  const rental = rowFor(view, 'Book the Nagano rental car')
  assert.deepEqual([rental.state, rental.stateLabel, rental.update, rental.unread], ['needs_input', 'Needs input', 'Which car should I book for 23 to 30 Jan?', true])
  assert.equal(rowFor(view, 'Which car should I book for 23 to 30 Jan?'), undefined, 'no second row for it')
  assert.ok(rowFor(view, 'JR Fit or Toyota?'), 'an older question it still waits on keeps its own row, so nothing to answer goes missing')
  assert.ok(rowFor(view, 'Which lodge?'), "a chat working on a task here asks about more than it: its card keeps its row")
  assert.deepEqual([rowFor(view, 'Compare ski passes').state, Boolean(rowFor(view, 'Weekday or weekend passes?'))], ['working', false], 'a chat still replying is working; its question waits in its row')
  assert.ok(rowFor(view, 'Car booking: sign off'), 'a review card keeps its own row')
  assert.equal(tasksNeedingYou(view), 3, "the task, its older question and the other chat's decision")

  const rows = taskRowsByTodoId(view.groups.flatMap((group) => group.rows).flatMap((row) => row.todo ? [row.todo.item] : []), chatStatusFor({ threads }), NOW, [card('newer', { title: 'Which car should I book for 23 to 30 Jan?', threadId: 'rental-chat' })])
  assert.equal(rows.get('rental').update, 'Which car should I book for 23 to 30 Jan?', 'its page and its chat say the same')
})

test('a card its chat closed leaves what needs Jo and shows under Resolved, quietly, as "Closed by <chat> · <why>"', () => {
  const threads = [thread('rental-chat', { title: 'Book the Nagano rental car' }), thread('main-chat', { title: 'Everything' })]
  const todos = [todo('rental', { text: 'Book the Nagano rental car', threadId: 'rental-chat', suggestedByThreadId: 'main-chat' })]
  const question = { title: 'Which car should I book for 23 to 30 Jan?', threadId: 'rental-chat' }
  const asking = tasksFor({ threads, todos, cards: [card('car', question), card('next', { title: 'Which change next?', threadId: 'main-chat' })] })
  assert.deepEqual([rowFor(asking, 'Book the Nagano rental car').state, tasksNeedingYou(asking)], ['needs_input', 2], 'while open, both need Jo')

  const view = tasksFor({ threads, todos, cards: [closed('car', question), closed('next', { title: 'Which change next?', threadId: 'main-chat' }, 'No longer needed: you chose in chat', minutesAgo(1))] })
  assert.deepEqual(openTitles(view), ['Book the Nagano rental car'])
  assert.notEqual(rowFor(view, 'Book the Nagano rental car').state, 'needs_input', "the task no longer asks its chat's closed question")
  assert.equal(tasksNeedingYou(view), 0, "the Tasks tab's dot has nothing to count")
  assert.deepEqual(view.resolved.map((row) => [row.title, row.state, row.stateLabel, row.context, row.update, row.unread, row.at, row.resolvedAt]), [
    ['Which change next?', 'done', 'Closed by Everything', '', 'No longer needed: you chose in chat', false, minutesAgo(1), minutesAgo(1)],
    ['Which car should I book for 23 to 30 Jan?', 'done', 'Closed by Book the Nagano rental car', '', 'You answered in chat', false, minutesAgo(2), minutesAgo(2)],
  ], 'newest first, each naming the chat that closed it, and why')
  assert.equal(rowFor(tasksFor({ cards: [closed('gone', { threadId: 'gone-chat', threadTitle: '' })] }), 'Card gone').stateLabel, 'Closed by its chat', 'a chat with no name')
  assert.equal(rowFor(tasksFor({ cards: [closed('old', { threadId: 'old-chat', threadTitle: 'Holiday plans' })] }), 'Card old').stateLabel, 'Closed by Holiday plans', 'a chat the page no longer lists, by the name it had')
  assert.deepEqual(resolvedTitles(tasksFor({ threads, todos, cards: [closed('car', question, 'You answered in chat', minutesAgo(60 * 30))] })), ['Which car should I book for 23 to 30 Jan?'], 'one closed before today still shows under Resolved')
})

test("each channel's dot in the drawer: needs you over news, and Everything marked only for what is its own", () => {
  const channels = [
    { id: 'everything', name: 'Everything', icon: 'layers', color: 'orange', purpose: '', cwd: '/w', threadId: 'main-chat', createdAtIso: '', updatedAtIso: '' },
    { id: TRIP, name: 'Trip', icon: 'plane', color: 'pink', purpose: 'Japan', cwd: '/w', threadId: 'trip-chat', createdAtIso: '', updatedAtIso: '' },
    { id: WORK, name: 'Work', icon: 'briefcase', color: 'grey', purpose: '', cwd: '/w', threadId: 'work-chat', createdAtIso: '', updatedAtIso: '' },
  ]
  const input = (overrides = {}) => ({
    todos: [todo('car', { text: 'Book the car', channelId: TRIP, threadId: 'car-chat' }), todo('bill', { text: 'Pay the bill' })],
    cards: [card('pick', { threadId: 'car-chat', title: 'Which car?' })],
    openedCardIds: new Set(['pick']),
    chatStatus: chatStatusFor({}),
    chatTitle: () => '',
    now: NOW,
    ...overrides,
  })
  assert.deepEqual(channelDots(input(), channels, new Set()), { [TRIP]: 'attention' }, "the car's open question needs Jo in Trip; Everything isn't marked for it again")
  assert.deepEqual(channelDots(input(), channels, new Set(['work-chat', 'trip-chat'])), { [TRIP]: 'attention', [WORK]: 'unread' }, "a chat with news marks its channel, unless something there needs Jo")
  assert.deepEqual(channelDots(input({ cards: [card('rain', { kind: 'fyi', threadId: 'main-chat', title: 'Rain on Saturday' })], openedCardIds: new Set() }), channels, new Set()), { everything: 'unread' }, "an unread note of Everything's own marks Everything")
  assert.deepEqual(channelDots(input({ cards: [], todos: [] }), channels, new Set()), {})

  // A task whose own chat waits on Jo marks its channel alone, not Everything as well.
  const asking = chatStatusFor({
    threads: [thread('car-chat', { title: 'Book the car', inProgress: true })],
    pendingRequests: [{ id: 7, method: 'item/tool/requestUserInput', threadId: 'car-chat', receivedAtIso: minutesAgo(1), params: { threadId: 'car-chat', questions: [{ id: 'q', question: 'JR Fit or Toyota?' }] } }],
  })
  assert.deepEqual(channelDots(input({ cards: [], chatStatus: asking }), channels, new Set()), { [TRIP]: 'attention' })
})

test("a checklist's row says how far it has got and its next item, and it sits in To do or Later by when that item is due", () => {
  const item = (text, offset = null, status = 'todo') => ({ text, status, ...(offset === null ? {} : { dueAtIso: dayAt(offset) }) })
  const yesterday = minutesAgo(60 * 24)
  const japan = todo('japan', { text: 'Get ready for Japan', userDoes: true, suggestedByThreadId: 'everything', createdAtIso: yesterday, steps: [item('Check the flight time', 8, 'done'), item('Book the car', 8), item('Book the train', 11)] })
  const soon = todo('soon', { text: 'Sort out presents', createdAtIso: yesterday, steps: [item('Wrap everything', 12), item("Order Ethan's Lego", 3)] })
  const far = todo('far', { text: "Plan Mum's dinner", createdAtIso: yesterday, steps: [item('Book the room', 35), item('Order the cake', 49)] })
  const idea = todo('idea', { text: 'Compare insurance', suggestedByThreadId: 'everything', createdAtIso: yesterday, steps: [item('Compare Income and AIG', 2)] })
  const view = tasksFor({ todos: [japan, soon, far, idea] })
  const groupOf = (id) => view.groups.find((group) => group.rows.some((row) => row.key === `todo:${id}`))?.id
  const rowOf = (id) => view.groups.flatMap((group) => group.rows).find((row) => row.key === `todo:${id}`)
  assert.deepEqual(rowOf('japan').todo.checklist, { done: 1, total: 3, next: { text: 'Book the car', due: { label: 'Sun 20 Dec', overdue: false, inDays: 8 } } })
  assert.equal(rowOf('japan').todo.due.label, 'Sun 20 Dec', 'the row is due when its next item is')
  assert.equal(groupOf('soon'), 'todo', 'its earliest open item is due in 3 days, whatever its place')
  assert.equal(rowOf('soon').todo.checklist.next.text, "Order Ethan's Lego")
  assert.equal(groupOf('far'), 'later', 'its earliest open item is 5 weeks out')
  assert.equal(groupOf('japan'), 'later', 'its next item is 8 days out')
  assert.equal(rowOf('idea').todo.checklist, undefined, "an idea's steps are no checklist")

  // Ticking the item due in 3 days leaves one 12 days out: the row waits in Later until it nears.
  const ticked = { ...soon, steps: [soon.steps[0], { ...soon.steps[1], status: 'done' }] }
  assert.equal(tasksFor({ todos: [ticked] }).groups[0].id, 'later')
  // Every item ticked: the to-do stays open for Jo to close, with nothing next.
  const allDone = { ...japan, steps: japan.steps.map((step) => ({ ...step, status: 'done' })) }
  const doneRow = tasksFor({ todos: [allDone] }).groups[0]
  assert.deepEqual([doneRow.id, doneRow.rows[0].todo.checklist], ['todo', { done: 3, total: 3, next: null }])
})

test("a search finds a checklist by one of its items' words", () => {
  const japan = todo('japan', { text: 'Get ready for Japan', userDoes: true, steps: [{ text: 'Book the Nagano rental car', status: 'todo' }] })
  const found = searchTasks(tasksFor({ todos: [japan, todo('other', { text: 'Pay the bill' })] }), 'rental car')
  assert.deepEqual(found.groups.flatMap((group) => group.rows.map((row) => row.key)), ['todo:japan'])
})

test("Suggested sits between In progress and Later, open on a new device: a chat's idea waits there whenever it's due, and work Jo asked for stays above", () => {
  const view = tasksFor({
    todos: [
      todo('idea-soon', { text: 'Compare travel insurance', suggestedByThreadId: 'everything-chat', dueAtIso: dayAt(1) }),
      todo('idea', { text: 'Unsubscribe from newsletters', suggestedByThreadId: 'everything-chat' }),
      todo('queued', { text: 'Draft the itinerary', suggestedByThreadId: 'everything-chat', queued: { byThreadId: 'everything-chat', reason: 'after the bookings' } }),
      todo('own', { text: 'Pay the bill', dueAtIso: dayAt(2) }),
      todo('far', { text: 'Book the dinner', dueAtIso: dayAt(30), createdAtIso: daysAgo(2) }),
    ],
  })
  assert.deepEqual(groupTitles(view), [
    ['todo', ['Pay the bill']],
    ['in_progress', ['Draft the itinerary']],
    ['suggested', ['Compare travel insurance', 'Unsubscribe from newsletters']],
    ['later', ['Book the dinner']],
  ])
  assert.equal(openTaskFolds(null).suggested, true)
})

// ── Task states on the list (taskStates.ts) ─────────────────────────────────

test('In progress runs Working, Paused, Queued, then Idle, whatever their age', () => {
  const view = tasksFor({
    threads: [
      thread('busy', { inProgress: true, updatedAtIso: minutesAgo(30) }),
      thread('limit', { needsLimitContinuation: true, updatedAtIso: minutesAgo(2) }),
      thread('rest', { updatedAtIso: minutesAgo(1) }),
    ],
    todos: [
      todo('idle', { text: 'Idle task', threadId: 'rest', suggestedByThreadId: 'c' }),
      todo('queued', { text: 'Queued task', suggestedByThreadId: 'c', queued: { byThreadId: 'c', reason: null }, updatedAtIso: minutesAgo(1) }),
      todo('paused', { text: 'Paused task', threadId: 'limit', suggestedByThreadId: 'c' }),
      todo('working', { text: 'Working task', threadId: 'busy', suggestedByThreadId: 'c' }),
    ],
  })
  assert.deepEqual(groupTitles(view), [['in_progress', ['Working task', 'Paused task', 'Queued task', 'Idle task']]])
  assert.deepEqual([rowFor(view, 'Paused task').state, rowFor(view, 'Paused task').update], ['paused', 'Resumes when usage is back'])
  assert.deepEqual([tasksNeedingYou(view), tasksDot(view)], [0, null], 'none of them waits on Jo, and none lights the tab')
})

test("Later holds only what has a date, soonest first, under month labels: Jo's to-dos due over a week out and anything put off with Not yet", () => {
  const now = Date.parse('2026-12-14T01:00:00.000Z')
  const at = (iso) => new Date(iso).toISOString()
  const view = tasksFor({
    threads: [thread('news-chat', { updatedAtIso: minutesAgo(60) })],
    todos: [
      todo('google', { text: 'Set the Google Search AI-training setting', userDoes: true, dueAtIso: at('2027-01-11T12:00:00Z'), createdAtIso: daysAgo(3) }),
      todo('nex', { text: 'Book N’EX', userDoes: true, dueAtIso: at('2026-12-23T01:00:00Z'), createdAtIso: daysAgo(3) }),
      todo('march', { text: 'Renew the car insurance', userDoes: true, dueAtIso: at('2027-03-02T01:00:00Z'), createdAtIso: daysAgo(3) }),
      todo('news', { text: 'Find newsletters you no longer read', suggestedByThreadId: 'c', snoozedUntilIso: at('2026-12-21T01:00:00Z') }),
      todo('result', { text: 'Show more chats under Recent', threadId: 'news-chat', suggestedByThreadId: 'c', readyAtIso: minutesAgo(60), snoozedUntilIso: at('2026-12-15T01:00:00Z') }),
      todo('idea', { text: 'Compare ski passes', suggestedByThreadId: 'c', dueAtIso: at('2027-01-20T01:00:00Z') }),
    ],
    cards: [card('card', { title: 'Which lodge?', snoozedUntilIso: at('2026-12-31T01:00:00Z') })],
  }, { now })
  assert.deepEqual(groupTitles(view), [
    ['suggested', ['Compare ski passes']],
    ['later', ['Show more chats under Recent', 'Find newsletters you no longer read', 'Book N’EX', 'Which lodge?', 'Set the Google Search AI-training setting', 'Renew the car insurance']],
  ], 'an idea stays in Suggested whatever its date; a result put off waits too, and nothing in Later waits on Jo now')
  const later = view.groups.find((group) => group.id === 'later').rows
  assert.deepEqual(laterByMonth(later, now).map((month) => [month.label, month.rows.length]), [['December', 4], ['January', 1], ['March 2027', 1]], 'the year only past the next two months')
  assert.deepEqual([rowFor(view, 'Find newsletters you no longer read').state, rowFor(view, 'Find newsletters you no longer read').stateLabel, rowFor(view, 'Find newsletters you no longer read').todo.startable], ['not_yet', 'Not yet', false], 'put off, an idea waits quietly, with no Start on its row')
  assert.equal(rowFor(view, 'Book N’EX').state, 'todo', 'a to-do far off is still To do, in Later')
  assert.deepEqual([tasksNeedingYou(view), tasksDot(view)], [0, null], 'nothing put off, nor far off, lights the tab')

  // Its time comes: back in the state it had, with a dot until Jo opens it.
  const back = tasksFor({ threads: [thread('news-chat', { updatedAtIso: minutesAgo(60) })], todos: [todo('result', { text: 'Show more chats under Recent', threadId: 'news-chat', suggestedByThreadId: 'c', readyAtIso: minutesAgo(60), snoozedUntilIso: minutesAgo(5) })], seenKeys: new Set([seenKey('todo', 'result', 'ready', minutesAgo(60))]) })
  assert.deepEqual([groupTitles(back), rowFor(back, 'Show more chats under Recent').unread, tasksDot(back)], [[['ready', ['Show more chats under Recent']]], true, 'unread'])
  const opened = tasksFor({ threads: [thread('news-chat', { updatedAtIso: minutesAgo(60) })], todos: [todo('result', { text: 'Show more chats under Recent', threadId: 'news-chat', suggestedByThreadId: 'c', readyAtIso: minutesAgo(60), snoozedUntilIso: minutesAgo(5) })], seenKeys: new Set([seenKey('todo', 'result', 'ready', minutesAgo(60)), seenKey('todo', 'result', 'back', minutesAgo(5))]) })
  assert.equal(rowFor(opened, 'Show more chats under Recent').unread, false, 'opened: no dot, still Ready for review')
})

test('"Nothing needs you now" when nothing Needs input or is Ready for review and no to-do is overdue or due today', () => {
  const calm = (input) => tasksCalm(tasksFor(input))
  assert.equal(calm({ todos: [todo('soon', { dueAtIso: dayAt(3) }), todo('idea', { suggestedByThreadId: 'c' }), todo('undated')] }), true, 'to-dos due later this week, undated ones and ideas can wait')
  assert.equal(calm({ todos: [todo('today', { dueAtIso: dayAt(0) })] }), false, 'due today')
  assert.equal(calm({ todos: [todo('late', { dueAtIso: dayAt(-1) })] }), false, 'overdue')
  assert.equal(calm({ cards: [card('ask')] }), false, 'a question')
  assert.equal(calm({ cards: [card('fyi', { kind: 'fyi' })] }), false, 'a result or note to look at')
  assert.equal(calm({ threads: [thread('busy', { inProgress: true })], todos: [todo('w', { threadId: 'busy' })] }), true, 'Claude at work needs nothing from Jo')
})

test("§5's dots: amber for what needs input, orange for news until opened here, nothing for work in progress, to-dos, ideas, Later or Repeating", () => {
  const dot = (input) => tasksDot(tasksFor(input))
  const ready = todo('r', { threadId: 'done-chat', suggestedByThreadId: 'c', readyAtIso: minutesAgo(9) })
  assert.equal(dot({ threads: [thread('done-chat')], todos: [ready] }), 'unread', 'a result until opened on this device')
  assert.equal(dot({ threads: [thread('done-chat')], todos: [ready], seenKeys: new Set([seenKey('todo', 'r', 'ready', ready.readyAtIso)]) }), null, 'opened: its dot goes')
  assert.equal(dot({ todos: [todo('h', { threadId: 'main', runHere: true, readyAtIso: minutesAgo(3) })] }), 'unread', 'a result worked on here gets its dot too')
  assert.equal(dot({ threads: [thread('idle-chat', { unread: true })], todos: [todo('i', { threadId: 'idle-chat' })] }), 'unread', "an Idle task's unread reply")
  assert.equal(dot({ threads: [thread('idle-chat')], todos: [todo('i', { threadId: 'idle-chat' })] }), null)
  assert.equal(dot({ threads: [thread('busy', { inProgress: true })], todos: [todo('w', { threadId: 'busy' })] }), null, 'Working: the Chat tab shows it')
  assert.equal(dot({ todos: [todo('late', { dueAtIso: dayAt(-3) }), todo('idea', { suggestedByThreadId: 'c' })] }), null, 'a to-do, even overdue, and an idea')
  assert.equal(dot({ todos: [todo('off', { suggestedByThreadId: 'c', snoozedUntilIso: new Date(NOW + 3600_000).toISOString() })], cards: [card('off', { snoozedUntilIso: new Date(NOW + 3600_000).toISOString() })] }), null, 'put off, before its time, whatever it was')
  assert.equal(dot({ todos: [todo('back', { snoozedUntilIso: minutesAgo(1) })] }), 'unread', 'back from Not yet')
  assert.equal(dot({ cards: [card('ask', { snoozedUntilIso: new Date(NOW + 3600_000).toISOString() }), card('now')] }), 'attention', 'amber beats orange')
})

test('a dismissed idea is done, under Resolved, as Dismissed; a search finds what Jo wrote in his comments', () => {
  const view = tasksFor({
    todos: [
      todo('gone', { text: 'Compare ski passes', suggestedByThreadId: 'c', completedAtIso: minutesAgo(2), completedBy: { kind: 'user' }, dismissed: true }),
      todo('noted', { text: 'Book the lodge', suggestedByThreadId: 'c', comments: [{ text: "Only Madarao, I'm not going to Nozawa", atIso: minutesAgo(5) }] }),
    ],
  })
  assert.deepEqual(view.resolved.map((row) => [row.title, row.state, row.stateLabel]), [['Compare ski passes', 'done', 'Dismissed']])
  assert.equal(taskDoneByLabel(view.resolved[0].todo.item, () => ''), 'Dismissed', 'its page says so too')
  assert.deepEqual(openTitles(searchTasks(view, 'nozawa')), ['Book the lodge'])
})
