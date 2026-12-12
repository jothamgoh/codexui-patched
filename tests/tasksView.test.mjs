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
  EVERYTHING_SCOPE,
  runningTasksFor,
  searchTasks,
  taskLiveState,
  taskRowsByTodoId,
  todoChannelId,
  todoInScope,
} = await loadModule('../src/utils/tasksView.ts')
const { chatStatusReader, selectNotificationActivity } = await loadModule('../src/utils/notificationActivity.ts')

const NOW = Date.UTC(2026, 11, 12, 4, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
/** Noon on the day `offset` days from NOW, on this machine's calendar, as due dates are kept. */
const dayAt = (offset) => { const now = new Date(NOW); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12).toISOString() }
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

/** How each chat is doing, as the app reads it from its chats, requests and live steps. */
function chatStatusFor({ threads = [], pendingRequests = [], liveSteps = {}, doneAtByThreadId = {}, latestByThreadId = {} } = {}) {
  const activity = selectNotificationActivity({ threads, pendingRequests, history: [], dismissedActivityByThreadId: {} })
  return chatStatusReader({ activity, threads, liveSteps, doneAtByThreadId, latestByThreadId })
}

function tasksFor(input, options = {}) {
  return buildTasks({
    todos: input.todos ?? [],
    cards: input.cards ?? [],
    openedCardIds: input.openedCardIds,
    answeringCardIds: input.answeringCardIds,
    chatStatus: input.chatStatus ?? chatStatusFor(input),
    chatTitle: (threadId) => input.threads?.find((entry) => entry.id === threadId)?.title ?? '',
    scope: options.scope ?? EVERYTHING_SCOPE,
    filter: options.filter ?? 'all',
    now: NOW,
  })
}

const group = (view, id) => view.groups.find((entry) => entry.id === id)
const titles = (view, id) => group(view, id)?.rows.map((row) => row.title) ?? []
const rowFor = (view, title) => view.groups.flatMap((entry) => entry.rows).find((row) => row.title === title)

test('Tasks groups run Needs you, Suggested, Working, Ready for review, To do, Resolved, with every kind of row', () => {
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

  assert.deepEqual(view.groups.map((entry) => entry.id), ['needs_you', 'suggested', 'working', 'ready', 'todo', 'resolved'])
  assert.deepEqual(titles(view, 'needs_you'), ['Pick a plan', 'Which day?'], 'a started task waiting on Jo and an open decision, newest first')
  assert.deepEqual(titles(view, 'suggested'), ['Clean up the Mac mini'])
  assert.deepEqual(titles(view, 'working'), ['Run the tests'])
  assert.deepEqual(titles(view, 'ready'), ['Unsubscribe list', 'Write the report', 'Rain on Saturday'], 'started tasks that finished, reviews and FYIs, newest first')
  assert.deepEqual(titles(view, 'todo'), ['Renew the domain'])
  assert.deepEqual(titles(view, 'resolved'), ['Draft the plan', 'Which room?'], 'ticked-off tasks and answered cards, newest first')

  const line = (title) => { const row = rowFor(view, title); return [row.state, row.stateLabel, row.update] }
  assert.deepEqual(line('Run the tests'), ['working', 'Working', 'Running npm test'], 'a working task says its step')
  assert.deepEqual(line('Pick a plan'), ['needs_answer', 'Answer needed', 'Team or Enterprise?'])
  assert.deepEqual(line('Write the report'), ['ready', 'Ready for review', 'Report written.'])
  assert.deepEqual(line('Clean up the Mac mini'), ['todo', 'Suggested', ''])
  assert.deepEqual(line('Which day?'), ['needs_answer', 'Decision', 'Monday, so the week starts with it.'])
  assert.deepEqual(line('Unsubscribe list'), ['ready', 'Review', 'What review asks'])
  assert.deepEqual(line('Rain on Saturday'), ['finished', 'FYI', 'What fyi asks'])
  assert.deepEqual(line('Which room?'), ['done', 'You chose: Twin', ''])
  assert.equal(rowFor(view, 'Which day?').context, 'Weekly report', 'a card names the chat that posted it')
  assert.deepEqual(rowFor(view, 'Which day?').card.options.map((option) => option.label), ['Monday', 'Friday'], 'a decision is answered from its row')
  assert.equal(rowFor(view, 'Renew the domain').todo.due.label, 'Tomorrow')
  assert.equal(rowFor(view, 'Run the tests').todo.started, true)
})

test('a started task whose chat was marked done is resolved until it is ticked off', () => {
  const view = tasksFor({
    threads: [thread('c', { updatedAtIso: minutesAgo(30) })],
    todos: [todo('t', { text: 'Ship it', threadId: 'c' })],
    doneAtByThreadId: { c: minutesAgo(10) },
  })
  assert.deepEqual(titles(view, 'resolved'), ['Ship it'])
  assert.deepEqual(titles(view, 'ready'), [])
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
  assert.deepEqual(titles(view, 'todo'), ['Task overdue', 'Task tomorrow', 'Task next-week', 'Task undated-new', 'Task undated-old'])
  assert.deepEqual(rowFor(view, 'Task overdue').todo.due, { label: 'Overdue', overdue: true, inDays: -2 })
})

test('Today leaves out to-dos due after today and what was resolved before today; All shows them', () => {
  const input = {
    todos: [
      todo('today', { dueAtIso: dayAt(0) }),
      todo('overdue', { dueAtIso: dayAt(-1) }),
      todo('undated'),
      todo('later', { dueAtIso: dayAt(3) }),
      todo('ticked-now', { completedAtIso: new Date(NOW - 60_000).toISOString() }),
      todo('ticked-long-ago', { completedAtIso: new Date(NOW - 3 * 24 * 3600_000).toISOString() }),
    ],
  }
  const today = tasksFor(input, { filter: 'today' })
  assert.deepEqual(titles(today, 'todo'), ['Task overdue', 'Task today', 'Task undated'])
  assert.deepEqual(titles(today, 'resolved'), ['Task ticked-now'])
  assert.equal(today.hiddenToday, 2, '"2 more in All"')
  const all = tasksFor(input, { filter: 'all' })
  assert.deepEqual(titles(all, 'todo'), ['Task overdue', 'Task today', 'Task later', 'Task undated'])
  assert.deepEqual(titles(all, 'resolved'), ['Task ticked-now', 'Task ticked-long-ago'])
  assert.equal(all.hiddenToday, 0)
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
  const all = everything.groups.flatMap((entry) => entry.rows.map((row) => row.title)).sort()
  assert.deepEqual(all, ['Book the rental car', 'Buy snow chains', 'Renew the domain', 'Ship the cache', 'Which car?', 'Which day?', 'Which lodge?'])

  const trip = tasksFor(input, { scope: tripScope })
  const tripTitles = trip.groups.flatMap((entry) => entry.rows.map((row) => row.title)).sort()
  assert.deepEqual(tripTitles, ['Book the rental car', 'Buy snow chains', 'Which car?', 'Which lodge?'])

  const work = tasksFor(input, { scope: { channelId: WORK, channelThreadId: null } })
  assert.deepEqual(work.groups.flatMap((entry) => entry.rows.map((row) => row.title)), ['Ship the cache'], 'a channel without a chat yet shows its tasks alone')

  assert.equal(todoChannelId({ channelId: null }), 'everything')
  assert.equal(todoChannelId({}), 'everything', 'a to-do from before channels belongs to Everything')
  assert.equal(todoInScope({ channelId: TRIP }, EVERYTHING_SCOPE), true)
  assert.equal(todoInScope({ channelId: null }, tripScope), false, 'Everything-only tasks stay out of a channel')
  assert.equal(cardInScope({ threadId: 'other' }, tripScope, new Set(['rental-chat'])), false)
})

test('urgent and high cards lead their group; snoozed cards wait; unopened ones are unread', () => {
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
  assert.deepEqual(titles(view, 'needs_you'), ['Urgent decision', 'Normal decision', 'Woken decision'])
  assert.equal(rowFor(view, 'Urgent decision').stateLabel, 'Urgent decision')
  assert.equal(rowFor(view, 'Seen review').unread, false)
  assert.equal(rowFor(view, 'New review').unread, true)
})

test('a card being answered leaves at once; an answer that could not reach its chat asks for a retry', () => {
  const view = tasksFor({
    cards: [
      card('answering', { title: 'On its way' }),
      answered('failed', { title: 'Could not deliver' }, {}, { state: 'failed', attempts: 3, lastError: 'The chat is busy.' }),
    ],
    answeringCardIds: new Set(['answering']),
  })
  assert.deepEqual(titles(view, 'needs_you'), ['Could not deliver'])
  const failed = rowFor(view, 'Could not deliver')
  assert.deepEqual([failed.state, failed.update], ['failed', 'The chat is busy.'])
  assert.deepEqual(titles(view, 'resolved'), [], 'an undelivered answer is not resolved yet')
})

test('search looks through every group: titles, lines, chats, notes and card summaries', () => {
  const view = tasksFor({
    todos: [todo('call', { text: 'Call the bakery', note: 'About the cafe order' }), todo('passport', { text: 'Renew passport', completedAtIso: minutesAgo(2) })],
    cards: [card('menu', { title: 'Pick a menu', summary: 'The café wants the order by Friday.' })],
  })
  const found = searchTasks(view.groups, '  CAFE ')
  assert.deepEqual(found.flatMap((entry) => entry.rows.map((row) => row.title)), ['Pick a menu', 'Call the bakery'])
  assert.deepEqual(searchTasks(view.groups, 'passport').flatMap((entry) => entry.rows.map((row) => row.title)), ['Renew passport'], 'resolved tasks are found too')
  assert.equal(searchTasks(view.groups, '  '), view.groups)
})

test('a chat that follows tasks ends its feed with the ones at work, and names their state now', () => {
  const threads = [
    thread('rental-chat', { inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('cache-chat', { inProgress: true, updatedAtIso: minutesAgo(2) }),
    thread('done-chat', { updatedAtIso: minutesAgo(5) }),
  ]
  const todos = [
    todo('rental', { text: 'Book the rental car', threadId: 'rental-chat', suggestedByThreadId: 'everything-chat', follow: true }),
    todo('cache', { text: 'Ship the cache', threadId: 'cache-chat', channelId: WORK }),
    todo('quiet', { text: 'Write it up', threadId: 'done-chat', suggestedByThreadId: 'everything-chat', follow: true }),
    todo('unfollowed', { text: 'Not followed', threadId: 'cache-chat', suggestedByThreadId: 'everything-chat', follow: false }),
  ]
  const rows = taskRowsByTodoId(todos, chatStatusFor({ threads, liveSteps: { 'rental-chat': 'Reading a page' } }), NOW)
  assert.deepEqual(runningTasksFor('everything-chat', 'everything', todos, rows).map((row) => [row.title, row.update]), [['Book the rental car', 'Reading a page']],
    'followed and at work; a finished one or one nobody follows is not live here')
  assert.deepEqual(runningTasksFor('work-chat', WORK, todos, rows).map((row) => row.title), ['Ship the cache'], 'a channel holds its own tasks')
  assert.deepEqual(runningTasksFor('rental-chat', null, todos, rows), [], 'a task never follows itself')
  assert.deepEqual(taskLiveState(rows.get('quiet')), { label: 'Ready for review', tone: 'ready' })
  assert.deepEqual(taskLiveState(rows.get('rental')), { label: 'Working', tone: 'working' })
})
