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
  resolvedByDay,
  restingRepeatLine,
  runningTasksFor,
  searchTasks,
  taskDoneByLabel,
  taskLiveState,
  taskRowsByTodoId,
  tasksNeedingYou,
  todoChannelId,
  todoInScope,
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

/** How each chat is doing, as the app reads it from its chats, requests, push history and live steps. */
function chatStatusFor({ threads = [], pendingRequests = [], history = [], liveSteps = {}, doneAtByThreadId = {}, latestByThreadId = {} } = {}) {
  const activity = selectNotificationActivity({ threads, pendingRequests, history, dismissedActivityByThreadId: {} })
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
    channels: input.channels,
    repeats: input.repeats,
    timeZone: SINGAPORE,
    scope: options.scope ?? EVERYTHING_SCOPE,
    filter: options.filter ?? 'all',
    now: NOW,
  })
}

/** Every open row's title, top to bottom, whatever its section. */
const openTitles = (view) => view.sections.flatMap((section) => section.rows.map((row) => row.title))
const resolvedTitles = (view) => view.resolved.map((row) => row.title)
const sectionTitles = (view) => view.sections.map((section) => [section.channelId, section.rows.map((row) => row.title)])
const rowFor = (view, title) => [...view.sections.flatMap((section) => section.rows), ...view.resolved].find((row) => row.title === title)

test('Tasks run Needs you, Working, Ready for review, To do, then Suggested, with Resolved apart, and every kind of row says its state', () => {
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

  assert.deepEqual(openTitles(view), [
    'Pick a plan', 'Which day?',
    'Run the tests',
    'Unsubscribe list', 'Write the report', 'Rain on Saturday',
    'Renew the domain',
    'Clean up the Mac mini',
  ], 'needs Jo (a task waiting on him, a decision), working, ready (reviews, FYIs and finished tasks), his own to-dos, suggestions last; newest first within each')
  assert.deepEqual(resolvedTitles(view), ['Draft the plan', 'Which room?'], 'ticked-off tasks and answered cards, newest first')
  assert.deepEqual(view.sections.map((section) => section.channelId), ['everything'], 'without channels, all of it is Everything’s')
  assert.equal(tasksNeedingYou(view), 2)

  const line = (title) => { const row = rowFor(view, title); return [row.state, row.stateLabel, row.update] }
  assert.deepEqual(line('Run the tests'), ['working', 'Working', 'Running npm test'], 'a working task says its step')
  assert.deepEqual(line('Pick a plan'), ['needs_answer', 'Needs your answer', 'Team or Enterprise?'])
  assert.deepEqual(line('Write the report'), ['ready', 'Ready for review', 'Report written.'])
  assert.deepEqual(line('Clean up the Mac mini'), ['todo', 'Suggested', 'waiting for you to start'])
  assert.deepEqual(line('Draft the plan'), ['done', 'Done', 'Done'], 'a to-do done before who did it was kept names nobody')
  assert.deepEqual(line('Which day?'), ['needs_answer', 'Needs your answer', 'Monday, so the week starts with it.'])
  assert.deepEqual(line('Unsubscribe list'), ['ready', 'Ready for review', 'What review asks'])
  assert.deepEqual(line('Rain on Saturday'), ['finished', 'No reply needed', 'What fyi asks'])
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
  assert.deepEqual(resolvedTitles(view), ['Ship it'])
  assert.deepEqual(openTitles(view), [])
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
  assert.deepEqual(openTitles(today), ['Task overdue', 'Task today', 'Task undated'])
  assert.deepEqual(resolvedTitles(today), ['Task ticked-now'])
  assert.equal(today.hiddenToday, 2, '"2 more in All"')
  const all = tasksFor(input, { filter: 'all' })
  assert.deepEqual(openTitles(all), ['Task overdue', 'Task today', 'Task later', 'Task undated'])
  assert.deepEqual(resolvedTitles(all), ['Task ticked-now', 'Task ticked-long-ago'])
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
  const all = openTitles(everything).sort()
  assert.deepEqual(all, ['Book the rental car', 'Buy snow chains', 'Renew the domain', 'Ship the cache', 'Which car?', 'Which day?', 'Which lodge?'])

  const trip = tasksFor(input, { scope: tripScope })
  const tripTitles = openTitles(trip).sort()
  assert.deepEqual(tripTitles, ['Book the rental car', 'Buy snow chains', 'Which car?', 'Which lodge?'])

  const work = tasksFor(input, { scope: { channelId: WORK, channelThreadId: null } })
  assert.deepEqual(sectionTitles(work), [[WORK, ['Ship the cache']]], 'a channel without a chat yet shows its tasks alone, in one section')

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
  assert.deepEqual(openTitles(view), ['Urgent decision', 'Normal decision', 'Woken decision', 'Seen review', 'New review'])
  assert.equal(rowFor(view, 'Urgent decision').stateLabel, 'Urgent: needs your answer')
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
  assert.deepEqual([openTitles(passport), resolvedTitles(passport), passport.sections], [[], ['Renew passport'], []], 'resolved tasks are found too; sections with no match go')
  assert.equal(searchTasks(view, '  '), view)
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

const CHANNELS = [
  { id: 'everything', threadId: 'everything-chat' },
  { id: WORK, threadId: 'work-chat' },
  { id: TRIP, threadId: 'trip-chat' },
]

test('in every channel, suggestions come last; within each place the most recently updated comes first', () => {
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
  assert.deepEqual(sectionTitles(view), [[TRIP, ['Which lodge?', 'Book the car', 'Compare passes', 'Buy snow chains', 'Old idea, just updated', 'New idea']]],
    "one list, no channel header: needs you, working, ready, Jo's own, then the suggestions, the one updated last first")
  assert.deepEqual(view.sections[0].rows.slice(-2).map((row) => row.todo.started), [false, false])
})

test("Everything groups the rows by channel: its own first, then the drawer's order; cards go with the channel of the chat that posted them", () => {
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
  assert.deepEqual(sectionTitles(view), [
    ['everything', ['Weekly report', 'Renew the domain', 'From a channel that is gone']],
    [WORK, ['Ship the cache']],
    [TRIP, ['Which lodge?', 'Book the rental car', 'Car booked: sign off', 'Buy snow chains', 'Compare ski passes']],
  ], "Everything's own first, then the drawer's order; a task's card with its task; a gone channel's task in Everything; suggestions last in each")
})

test("a started task whose chat failed stays in view as needing Jo, on top, until its chat works again", () => {
  const threads = [thread('broken', { updatedAtIso: minutesAgo(40) }), thread('fine', { updatedAtIso: minutesAgo(5) })]
  const history = [{ id: 'broken:t1', threadId: 'broken', turnId: 't1', status: 'failed', title: 'Book the car failed', body: 'Claude is overloaded.', completedAt: minutesAgo(40), readAt: null }]
  const input = {
    threads,
    history,
    todos: [todo('broken', { text: 'Book the car', threadId: 'broken', suggestedByThreadId: 'c' }), todo('fine', { text: 'Compare passes', threadId: 'fine', suggestedByThreadId: 'c' })],
  }
  const view = tasksFor(input, { filter: 'today' })
  assert.deepEqual(openTitles(view), ['Book the car', 'Compare passes'], 'above a finished one, even though it failed longer ago')
  assert.deepEqual([rowFor(view, 'Book the car').state, rowFor(view, 'Book the car').stateLabel, rowFor(view, 'Book the car').update], ['failed', 'Failed', 'Claude is overloaded.'])
  assert.equal(tasksNeedingYou(view), 1, 'it puts the attention dot on Tasks')
  const again = tasksFor({ ...input, threads: [thread('broken', { inProgress: true, updatedAtIso: minutesAgo(1) }), threads[1]] })
  assert.deepEqual([rowFor(again, 'Book the car').state, tasksNeedingYou(again)], ['working', 0])
})

test("a done task's row says who ticked it off and when: its own chat, the user, or the chat that coordinates it", () => {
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
  assert.deepEqual(view.resolved.map((row) => [row.title, row.update, row.at]), [
    ['Booked by its chat', 'Done by the task’s chat', minutesAgo(2)],
    ['Ticked by Jo', 'Done by you', minutesAgo(3)],
    ['Closed by Everything', 'Done by Everything', minutesAgo(4)],
    ['Closed by a chat nobody knows', 'Done by another chat', minutesAgo(5)],
  ])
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

test('every row says where its task is: suggested for Jo to start, queued by a chat, in its own chat, worked on in a chat, or done', () => {
  const threads = [
    thread('everything-chat', { title: 'Everything', inProgress: false }),
    thread('own-chat', { title: 'Rental chat', inProgress: true, updatedAtIso: minutesAgo(2) }),
  ]
  const view = tasksFor({
    threads,
    liveSteps: { 'own-chat': 'Reading a page' },
    todos: [
      todo('idea', { text: 'Compare ski passes', suggestedByThreadId: 'everything-chat', updatedAtIso: minutesAgo(1) }),
      todo('queued', { text: 'Book the lodge', suggestedByThreadId: 'everything-chat', queued: { byThreadId: 'everything-chat', reason: 'after the car is booked' }, updatedAtIso: minutesAgo(3) }),
      todo('queued-plain', { text: 'Book the train', suggestedByThreadId: 'everything-chat', queued: { byThreadId: 'gone-chat', reason: null }, updatedAtIso: minutesAgo(4) }),
      todo('own-chat', { text: 'Book the rental car', threadId: 'own-chat', suggestedByThreadId: 'everything-chat' }),
      todo('here', { text: 'Draft the itinerary', threadId: 'everything-chat', runHere: true, suggestedByThreadId: 'everything-chat', updatedAtIso: minutesAgo(5) }),
      todo('mine', { text: 'Buy snow chains' }),
      todo('here-done', { text: 'Picked the dates', threadId: 'everything-chat', runHere: true, completedAtIso: minutesAgo(6), completedBy: { kind: 'chat', threadId: 'everything-chat' } }),
    ],
  })
  const line = (title) => { const row = rowFor(view, title); return [row.todo.stage, row.stateLabel, row.update, row.todo.startable] }
  assert.deepEqual(line('Compare ski passes'), ['suggested', 'Suggested', 'waiting for you to start', false])
  assert.deepEqual(line('Book the lodge'), ['queued', 'Queued', 'Everything starts it · after the car is booked', false], 'no Start: the chat that queued it starts it')
  assert.deepEqual(line('Book the train'), ['queued', 'Queued', 'Its chat starts it', false])
  assert.deepEqual(line('Book the rental car'), ['chat', 'Working', 'Reading a page', false], 'its own chat’s live state')
  assert.deepEqual(line('Draft the itinerary'), ['here', 'Working', 'in Everything', false], 'Working in the chat that took it on, though that chat is idle now')
  assert.deepEqual(line('Buy snow chains'), ['todo', 'To do', '', true], 'only Jo’s own to-dos offer Start on their row')
  assert.deepEqual(line('Picked the dates'), ['done', 'Done', 'Done by Everything', false], 'done by the chat that worked on it, by name')
  assert.deepEqual(openTitles(view), ['Book the rental car', 'Draft the itinerary', 'Book the lodge', 'Book the train', 'Buy snow chains', 'Compare ski passes'],
    'working (in its chat or here), then queued, right after; Jo’s own to-dos; suggestions last')
  assert.equal(rowFor(view, 'Draft the itinerary').state, 'working')
})

test("a task a chat works on here stays Working whatever that chat's replies do, and only ticking it ends that", () => {
  const todos = [todo('here', { text: 'Draft the itinerary', threadId: 'main-chat', runHere: true, suggestedByThreadId: 'main-chat' })]
  for (const [threads, named] of [[[thread('main-chat', { title: 'Main' })], 'in Main'], [[thread('main-chat', { title: 'Main', inProgress: true })], 'in Main'], [[], 'in its chat']]) {
    const view = tasksFor({ threads, todos, pendingRequests: [] })
    assert.deepEqual([rowFor(view, 'Draft the itinerary').state, rowFor(view, 'Draft the itinerary').update], ['working', named])
  }
  const waitingChat = tasksFor({ threads: [thread('main-chat')], todos, pendingRequests: [{ id: 1, method: 'item/tool/requestUserInput', threadId: 'main-chat', receivedAtIso: minutesAgo(1), params: { threadId: 'main-chat', questions: [{ id: 'q', question: 'Which?' }] } }] })
  assert.equal(rowFor(waitingChat, 'Draft the itinerary').state, 'working', 'a question the chat asks about something else is not this task waiting')
})

// ── Repeating ───────────────────────────────────────────────────────────────

/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'; NOW is noon on Sat 12 Dec there. */
const sgtIso = (wall) => new Date(`${wall}+08:00`).toISOString()
const timing = (when, nextWall, lastWall = null, failure = null) => ({ when, nextAtIso: sgtIso(nextWall), lastRunAtIso: lastWall ? sgtIso(lastWall) : null, failure })

test('a repeating task waits in Repeating between runs, after Ready for review and before To do; a live run keeps it in its chat\'s group, never in both', () => {
  const threads = [
    thread('radar-run', { title: 'Job radar, run 4', inProgress: true, updatedAtIso: minutesAgo(1) }),
    thread('plants-chat', { title: 'Water the plants', updatedAtIso: minutesAgo(15) }),
  ]
  const view = tasksFor({
    threads,
    liveSteps: { 'radar-run': 'Reading the job boards' },
    latestByThreadId: { 'plants-chat': { body: 'Watered all six; the fern needs a bigger pot.', completedAt: minutesAgo(15) } },
    todos: [
      todo('radar', { text: 'Job radar', threadId: 'radar-run', suggestedByThreadId: 'everything-chat' }),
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

  assert.deepEqual(openTitles(view), [
    'Job radar',
    'Water the plants',
    'Tidy the inbox', 'Weekly report',
    'Renew the domain',
    'Clean up the Mac mini',
  ], 'working, ready for review, then what repeats, soonest next run first, then to-dos and suggestions')
  assert.deepEqual(resolvedTitles(view), ['Draft the plan'], 'a done task that repeats waits for its next run instead of resolving')
  const all = [...view.sections.flatMap((section) => section.rows), ...view.resolved].map((row) => row.key)
  assert.equal(new Set(all).size, all.length, 'no task has two rows')

  const line = (title) => { const row = rowFor(view, title); return [row.stateLabel, row.update, row.todo.repeat] }
  assert.deepEqual(line('Tidy the inbox'), ['Repeats daily at 8:45 AM', 'next tomorrow', { when: 'daily at 8:45 AM', next: 'tomorrow', resting: true, failed: null }], 'the time its rule says is not said twice')
  assert.deepEqual(line('Weekly report'), ['Repeats every Monday at 9:00 AM', 'next Mon', { when: 'every Monday at 9:00 AM', next: 'Mon', resting: true, failed: null }], 'a suggestion that repeats is started by its first run')
  assert.deepEqual(line('Job radar'), ['Working', 'Reading the job boards', { when: 'daily at 8:45 AM', next: 'tomorrow', resting: false, failed: null }], 'a live run is its chat\'s row, marked as a repeat')
  assert.deepEqual(line('Water the plants').slice(0, 2), ['Ready for review', 'Watered all six; the fern needs a bigger pot.'])
  const inbox = rowFor(view, 'Tidy the inbox')
  assert.deepEqual([inbox.at, inbox.resolvedAt, inbox.todo.startable, inbox.todo.due], [sgtIso('2026-12-12T08:45:00'), undefined, false, null], 'its time is its last run')
  assert.equal(rowFor(view, 'Weekly report').todo.startable, false, 'its runs start it')
  assert.equal(rowFor(view, 'Renew the domain').todo.repeat, undefined)
  assert.equal(searchTasks(view, 'repeats every monday').sections[0].rows[0].title, 'Weekly report', 'search finds a repeat by when it runs')
})

test('a repeating task whose last run failed waits in Repeating saying why, in place of its next run', () => {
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
  assert.deepEqual([radar.stateLabel, radar.update, radar.todo.repeat.failed], [
    'Repeats daily at 8:45 AM',
    "last run failed: Claude isn't signed in on this computer. Sign in under Accounts, then try again.",
    "Claude isn't signed in on this computer. Sign in under Accounts, then try again.",
  ])
  assert.deepEqual(openTitles(view), ['Water the plants', 'Job radar daily summary'], 'still in Repeating, by its next run')
  assert.deepEqual(resolvedTitles(view), [], 'not resolved: done by its last good run, it waits for its next')
  assert.equal(rowFor(view, 'Water the plants').update, 'next today', 'a repeat whose runs went fine says when it runs next')
})

test("a repeating task whose chat was marked done waits in Repeating; Today shows repeats that run or ran today", () => {
  const input = {
    threads: [thread('c', { updatedAtIso: minutesAgo(30) })],
    doneAtByThreadId: { c: minutesAgo(10) },
    todos: [
      todo('shipped', { text: 'Ship the build', threadId: 'c', suggestedByThreadId: 'everything-chat' }),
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
  assert.deepEqual(openTitles(all), ['Back up the photos', 'Check the job boards', 'Pay the cleaner', 'Ship the build'], 'soonest next run first')
  assert.deepEqual(resolvedTitles(all), [], 'a chat marked done between runs is not resolved while its task repeats')
  assert.equal(rowFor(all, 'Back up the photos').update, 'next today')
  assert.equal(rowFor(all, 'Pay the cleaner').update, 'next Wed', 'within the week, its day')
  assert.equal(rowFor(all, 'Ship the build').update, 'next Fri 25 Dec, 6:00 PM', 'a week or more away, with its date, and the time a rule its words cannot say runs at')
  assert.equal(rowFor(all, 'Check the job boards').update, 'next Mon')

  const today = tasksFor(input, { filter: 'today' })
  assert.deepEqual(openTitles(today), ['Back up the photos', 'Check the job boards'], 'runs later today, ran this morning')
  assert.equal(today.hiddenToday, 2, '"2 more in All"')
})

test("a repeating task's page says under its title what its row in Repeating says; nothing while a run is live", () => {
  const input = {
    threads: [thread('radar-run', { inProgress: true, updatedAtIso: minutesAgo(1) })],
    todos: [
      todo('radar', { text: 'Job radar', threadId: 'radar-run', suggestedByThreadId: 'everything-chat' }),
      todo('report', { text: 'Weekly report', suggestedByThreadId: 'everything-chat' }),
      todo('inbox', { text: 'Tidy the inbox', completedAtIso: minutesAgo(200) }),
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
  for (const [id, title] of [['report', 'Weekly report'], ['inbox', 'Tidy the inbox']]) {
    const row = rowFor(view, title)
    assert.deepEqual(page(id), { label: row.stateLabel, update: row.update }, title)
  }
  assert.deepEqual(page('report'), { label: 'Repeats every Monday at 9:00 AM', update: 'next Mon' }, 'not "Suggested · waiting for you to start": its runs start it')
  assert.equal(page('radar'), null, 'a live run: the page says its chat\'s state')
})

test("a task's repeat that is switched off, or never runs again, leaves its row as it was", () => {
  const view = tasksFor({
    todos: [todo('off', { text: 'Water the plants', completedAtIso: minutesAgo(5) }), todo('open', { text: 'Renew the domain' })],
    repeats: new Map(),
  })
  assert.deepEqual([openTitles(view), resolvedTitles(view)], [['Renew the domain'], ['Water the plants']])
})

