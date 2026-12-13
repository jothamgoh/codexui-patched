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
  REVIEW_WINDOW_MS,
  arrivedTodoIds,
  dateInputValue,
  dueChoiceFor,
  dueFromChoice,
  dueFromDateInput,
  finishedChatState,
  isMarkedDone,
  matchesSearch,
  chatResourceDetail,
  isSuggestedTodo,
  sortOpenTodos,
  TASK_BRIEF_LIFECYCLE,
  taskTimeLabel,
  todoBriefParts,
  todoChatMessage,
  todoDue,
  todoLinkState,
  todoResources,
  weekendChoiceLabel,
} = await loadModule('../src/utils/inboxTasks.ts')
const { approvalReply, choiceReply, inboxAnswerFor } = await loadModule('../src/utils/inboxAnswers.ts')

// Saturday 12 December 2026, 10:00 on this machine's clock: due dates are local calendar days.
const NOW = new Date(2026, 11, 12, 10, 0, 0).getTime()
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
const localNoon = (month, day, year = 2026) => new Date(year, month, day, 12).toISOString()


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

test('a chat is done while nothing happened after it was marked done, to the second', () => {
  assert.equal(isMarkedDone(undefined, minutesAgo(5)), false, 'never marked')
  assert.equal(isMarkedDone(minutesAgo(1), minutesAgo(5)), true)
  assert.equal(isMarkedDone('2026-12-12T02:00:00.900Z', '2026-12-12T02:00:00.100Z'), true, 'the same second counts as before')
  assert.equal(isMarkedDone(minutesAgo(5), minutesAgo(1)), false, 'newer activity makes it live again')
  assert.equal(isMarkedDone('not a time', minutesAgo(5)), false)
  assert.equal(isMarkedDone(minutesAgo(5), ''), true, 'a chat without an activity time keeps its mark')
})

test('a finished chat is ready for review for two days unless marked done, then it is Earlier', () => {
  const state = (overrides) => finishedChatState({ unread: false, activityAt: minutesAgo(30), now: NOW, ...overrides })
  assert.equal(state({}), 'ready')
  assert.equal(state({ activityAt: new Date(NOW - REVIEW_WINDOW_MS - 60_000).toISOString() }), 'finished')
  assert.equal(state({ activityAt: minutesAgo(5 * 24 * 60), unread: true }), 'ready', 'unread news is ready at any age')
  assert.equal(state({ doneAt: minutesAgo(10) }), 'done')
  assert.equal(state({ doneAt: minutesAgo(10), unread: true }), 'done', 'done wins over unread')
})

test('a due date reads Today, Tomorrow, a short date, or Overdue', () => {
  const now = new Date(NOW)
  assert.deepEqual(todoDue(new Date(2026, 11, 12, 8).toISOString(), now), { label: 'Today', overdue: false, inDays: 0 }, 'earlier today is still today')
  assert.equal(todoDue(localNoon(11, 13), now).label, 'Tomorrow')
  assert.equal(todoDue(localNoon(11, 14), now).label, 'Mon 14 Dec')
  assert.equal(todoDue(localNoon(0, 5, 2027), now).label, 'Tue 5 Jan 2027', 'another year names it')
  assert.deepEqual(todoDue(localNoon(11, 11), now), { label: 'Overdue', overdue: true, inDays: -1 })
  assert.equal(todoDue(null, now), null)
  assert.equal(todoDue('soon', now), null)
})

test('quick dates land at local noon on the right day', () => {
  const saturday = new Date(NOW)
  assert.equal(dueFromChoice('today', saturday), localNoon(11, 12))
  assert.equal(dueFromChoice('tomorrow', saturday), localNoon(11, 13))
  assert.equal(dueFromChoice('weekend', saturday), localNoon(11, 19), 'from Saturday, the weekend chip means the next one')
  assert.equal(weekendChoiceLabel(saturday), 'Next weekend')
  const wednesday = new Date(2026, 11, 9, 18)
  assert.equal(dueFromChoice('weekend', wednesday), localNoon(11, 12))
  assert.equal(weekendChoiceLabel(wednesday), 'This weekend')
  assert.equal(dueFromChoice('weekend', new Date(2026, 11, 13, 9)), localNoon(11, 19), 'Sunday too')
  assert.equal(dueFromChoice('tomorrow', new Date(2026, 11, 31, 23)), localNoon(0, 1, 2027))
  assert.equal(dueFromChoice('none', saturday), null)
})

test('a picked date round-trips through the date field, and its chip shows as chosen', () => {
  assert.equal(dueFromDateInput('2026-12-24'), localNoon(11, 24))
  assert.equal(dueFromDateInput('2026-02-30'), null, 'not a real day')
  assert.equal(dueFromDateInput(''), null)
  assert.equal(dateInputValue(localNoon(11, 24)), '2026-12-24')
  assert.equal(dateInputValue(null), '')
  const now = new Date(NOW)
  assert.equal(dueChoiceFor(null, now), 'none')
  assert.equal(dueChoiceFor(new Date(2026, 11, 12, 18).toISOString(), now), 'today')
  assert.equal(dueChoiceFor(localNoon(11, 13), now), 'tomorrow')
  assert.equal(dueChoiceFor(localNoon(11, 19), now), 'weekend')
  assert.equal(dueChoiceFor(localNoon(11, 24), now), 'picked')
})

test("a chat started from a to-do gets the to-do's text, then its note, then how its chat runs it: work Claude does for Jo", () => {
  assert.equal(todoChatMessage({ text: ' Check the backup log ', note: 'Confirm last night ran.' }), `Check the backup log\n\nConfirm last night ran.\n\n${TASK_BRIEF_LIFECYCLE}`)
  assert.equal(todoChatMessage({ text: 'Check the backup log', note: null }), `Check the backup log\n\n${TASK_BRIEF_LIFECYCLE}`)
  assert.equal(todoChatMessage({ text: 'Same', note: 'Same' }), `Same\n\n${TASK_BRIEF_LIFECYCLE}`)
  assert.deepEqual(todoBriefParts({ text: 'Research Nagano', note: null }), { shown: 'Research Nagano', told: TASK_BRIEF_LIFECYCLE }, "the page shows Jo's words; only the chat is told how to run it")
})

const REVIEW_CHAT = 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'

/** A suggested task as the Nagano example in Duet has it. */
const suggestedTask = {
  text: 'Book the Nagano rental car',
  note: "Your Madarao stay runs 23 to 30 Jan. Once you start, I'll compare winter cars and pickup points, and leave the booking to you.",
  suggestedByThreadId: REVIEW_CHAT,
  steps: ['Compare winter cars with snow tyres for 23 to 30 Jan', 'Pick the best pickup point', 'Book the car once you choose one'].map((text) => ({ text, status: 'todo' })),
  updates: [
    { text: 'Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)', source: 'Finance Tracker', atIso: '2026-12-12T00:24:00.000Z', link: { kind: 'url', target: 'https://example.com/stay' } },
    { text: 'Mac Mini review listed the car as unbooked (11 Dec)', source: 'Mac Mini session', atIso: '2026-12-12T00:24:00.000Z', link: { kind: 'chat', target: REVIEW_CHAT } },
    { text: 'Prefers an automatic', source: null, atIso: '2026-12-12T00:24:00.000Z', link: null },
  ],
  resources: [
    { label: null, detail: null, link: { kind: 'chat', target: REVIEW_CHAT } },
    { label: 'Trip plan', detail: null, link: { kind: 'file', target: '/work/trip/plan.md' } },
    { label: 'Tabirai [JP]', detail: 'Rental cars', link: { kind: 'url', target: 'https://example.com/cars' } },
  ],
}

test("a chat started from a suggested task gets its whole brief, its chats as in-app links", () => {
  const titles = { [REVIEW_CHAT]: 'Mac Mini [workspace] review' }
  assert.equal(todoChatMessage(suggestedTask, (threadId) => titles[threadId] ?? ''), [
    'Book the Nagano rental car',
    suggestedTask.note,
    ['Suggested steps:', '1. Compare winter cars with snow tyres for 23 to 30 Jan', '2. Pick the best pickup point', '3. Book the car once you choose one'].join('\n'),
    [
      'Decisions and updates so far:',
      '- Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec) · Finance Tracker (https://example.com/stay)',
      `- Mac Mini review listed the car as unbooked (11 Dec) · Mac Mini session ([Mac Mini \\[workspace\\] review](#/thread/${REVIEW_CHAT}))`,
      '- Prefers an automatic',
    ].join('\n'),
    ['Resources:', `- [Mac Mini \\[workspace\\] review](#/thread/${REVIEW_CHAT})`, '- Trip plan: /work/trip/plan.md', '- Tabirai [JP]: https://example.com/cars'].join('\n'),
    [
      "This task is the user's, and you run it. Each time where it stands changes, set its headline with todo_update update: one line in their words on what you're doing, what you need from them, or what's ready.",
      'Tick its steps with update as each starts and ends, a done one with a short result, and add decisions and updates as you go; your own steps, checks and follow-ups go there, not in new tasks.',
      "When the work is done, finish with todo_update complete (your own task needs no todoId) and a headline saying what's ready; a chore with nothing for them to see completes with review: false.",
      "If they must sign off on something that can't be undone, such as a draft to send or a purchase, also post a review card with inbox_post: approving it marks the task done.",
      "Reply with the result itself, as you would to someone reading on a phone: lead with it, give the real numbers and dates, and say what you didn't do and any step left for them, such as sending a draft.",
      "Never describe the Tasks list, the task's state (Working, Ready for review, Done) or clearing it.",
    ].join(' '),
  ].join('\n\n'), 'a task a chat runs ends saying how the chat finishes it, and that its replies give the result, not the list')
  assert.doesNotMatch(TASK_BRIEF_LIFECYCLE, /waits as|until the user clears|leaves their list|what's left for the user/u, 'nothing about what the list shows next, which replies echo')
  assert.match(todoChatMessage(suggestedTask), new RegExp(`- \\[chat\\]\\(#/thread/${REVIEW_CHAT}\\)`, 'u'), 'an unknown chat is still a link')
  const untitled = todoChatMessage(suggestedTask, () => `I'm going to Madarao from 23 to 30 Jan, and my notes are in trip-plan.md here`)
  assert.match(untitled, new RegExp(`- \\[I'm going to Madarao from 23 to 30 Jan, and my notes are in…\\]\\(#/thread/${REVIEW_CHAT}\\)`, 'u'), 'a chat named by its whole first message is cut short')
  assert.equal(todoChatMessage({ ...suggestedTask, suggestedByThreadId: null, steps: [], updates: [], resources: [] }), `Book the Nagano rental car\n\n${suggestedTask.note}\n\n${TASK_BRIEF_LIFECYCLE}`, "Jo's own to-do started as a chat is run to the end as any task is")
})

test('Resources lead with the chat that suggested the task, listed once', () => {
  assert.deepEqual(todoResources(suggestedTask).map((resource) => resource.link.target), [REVIEW_CHAT, '/work/trip/plan.md', 'https://example.com/cars'])
  const fromAnotherChat = todoResources({ suggestedByThreadId: 'chat-9', resources: suggestedTask.resources.slice(1) })
  assert.deepEqual(fromAnotherChat[0], { label: null, detail: null, link: { kind: 'chat', target: 'chat-9' } })
  assert.deepEqual(todoResources({ suggestedByThreadId: null, resources: [] }), [])
  assert.equal(isSuggestedTodo({ suggestedByThreadId: REVIEW_CHAT }), true)
  assert.equal(isSuggestedTodo({ suggestedByThreadId: null }), false)
  assert.equal(isSuggestedTodo({ suggestedByThreadId: REVIEW_CHAT, userDoes: true }), false, "the user's own to-do a chat wrote down is no chat's idea")
})

test("task pages say when things happened as Duet does, and name a chat's agent and day", () => {
  const now = new Date(NOW)
  assert.equal(taskTimeLabel(new Date(2026, 11, 12, 8, 24).toISOString(), now), '8:24 am')
  assert.equal(taskTimeLabel(new Date(2026, 11, 12, 0, 5).toISOString(), now), '12:05 am')
  assert.equal(taskTimeLabel(new Date(2026, 11, 11, 18, 40).toISOString(), now), 'yesterday, 6:40 pm')
  assert.equal(taskTimeLabel(new Date(2026, 11, 8, 9, 0).toISOString(), now), 'Tue, 9:00 am')
  assert.equal(taskTimeLabel(new Date(2026, 10, 30, 9, 0).toISOString(), now), '30 Nov')
  assert.equal(taskTimeLabel(new Date(2025, 11, 30, 9, 0).toISOString(), now), '30 Dec 2025')
  assert.equal(taskTimeLabel(null, now), '')
  assert.equal(chatResourceDetail(REVIEW_CHAT, new Date(2026, 11, 11, 9).toISOString(), now), 'Claude Code, 11 Dec')
  assert.equal(chatResourceDetail('019b0d3e-4c2a-7c51-9d3e-0123456789ab', new Date(2025, 0, 3, 9).toISOString(), now), 'Codex, 3 Jan 2025')
  assert.equal(chatResourceDetail('019b0d3e-4c2a-7c51-9d3e-0123456789ab', undefined, now), 'Codex')
})

test("a task link's glyph follows its to-do: open, started, done, or gone", () => {
  assert.equal(todoLinkState({ threadId: null, completedAtIso: null }), 'open')
  assert.equal(todoLinkState({ threadId: 'chat-1', completedAtIso: null }), 'started')
  assert.equal(todoLinkState({ threadId: 'chat-1', completedAtIso: minutesAgo(5) }), 'done')
  assert.equal(todoLinkState(undefined), 'missing')
})

test('to-dos that appear in a live update are the arrivals', () => {
  assert.deepEqual(arrivedTodoIds([todo('a'), todo('b')], [todo('c'), todo('a'), todo('b')]), ['c'])
  assert.deepEqual(arrivedTodoIds([todo('a')], [todo('a')]), [])
})

// --- Outcome lines and search ----------------------------------------------------

test('a command approval can be answered in place with the replies the chat sends', () => {
  const answer = inboxAnswerFor({
    id: 41,
    method: 'item/commandExecution/requestApproval',
    threadId: 'thread-1',
    params: { command: 'npm run build', reason: 'Build the app to check the change.', cwd: '/work/demo-app/', availableDecisions: ['accept', 'acceptForSession', 'decline'] },
  })
  assert.deepEqual(answer, { kind: 'approval', requestId: 41, agent: 'Codex', command: 'npm run build', reason: 'Build the app to check the change.', folder: 'demo-app', refusal: 'decline' })
  assert.deepEqual(approvalReply(answer, 'accept'), { id: 41, result: { decision: 'accept' } })
  assert.deepEqual(approvalReply(answer, 'decline'), { id: 41, result: { decision: 'decline' } })
  assert.equal(inboxAnswerFor({ id: 2, method: 'item/commandExecution/requestApproval', threadId: 'c', params: { command: 'rm -rf build', availableDecisions: ['cancel', 'accept'] } }).refusal, 'cancel')
  assert.equal(inboxAnswerFor({ id: 3, method: 'item/commandExecution/requestApproval', threadId: 'claude-x', params: { command: 'ls' } }).agent, 'Claude')
})

test('only short single questions become chips; everything else opens the chat', () => {
  const question = (questions) => inboxAnswerFor({ id: 5, method: 'item/tool/requestUserInput', threadId: 't', params: { questions } })
  const chips = question([{ id: 'q1', header: 'Plan', question: 'Which plan first?', options: [{ label: 'Team (Recommended)', description: '' }, { label: 'Enterprise', description: '' }] }])
  assert.deepEqual(chips, {
    kind: 'choice',
    requestId: 5,
    questionId: 'q1',
    question: 'Which plan first?',
    options: [{ label: 'Team', value: 'Team (Recommended)', detail: '' }, { label: 'Enterprise', value: 'Enterprise', detail: '' }],
  })
  assert.deepEqual(choiceReply(chips, 'Enterprise'), { id: 5, result: { answers: { q1: { answers: ['Enterprise'] } } } })
  assert.equal(question([{ id: 'q1', question: 'Why?', options: [] }]), null, 'a free-text question')
  assert.equal(question([{ id: 'a', question: 'One?', options: [{ label: 'Yes' }] }, { id: 'b', question: 'Two?', options: [{ label: 'No' }] }]), null, 'several questions')
  assert.equal(inboxAnswerFor({ id: 6, method: 'item/fileChange/requestApproval', threadId: 't', params: {} }), null, 'a file change opens the chat')
  assert.equal(inboxAnswerFor({ id: 7, method: 'item/commandExecution/requestApproval', threadId: 't', params: { command: '' } }), null, 'nothing to show')
  assert.equal(inboxAnswerFor({ id: 8, method: 'item/commandExecution/requestApproval', threadId: 't', params: { command: 'ls', availableDecisions: ['decline'] } }), null, 'no Allow once to offer')
})

test('dated to-dos come first, soonest due (so overdue) first, then the newest undated', () => {
  const todos = [
    todo('undated-old', { createdAtIso: minutesAgo(300) }),
    todo('next-week', { dueAtIso: localNoon(11, 18) }),
    todo('overdue', { dueAtIso: localNoon(11, 10) }),
    todo('undated-new', { createdAtIso: minutesAgo(5) }),
    todo('tomorrow-old', { dueAtIso: localNoon(11, 13), createdAtIso: minutesAgo(400) }),
    todo('tomorrow-new', { dueAtIso: localNoon(11, 13), createdAtIso: minutesAgo(40) }),
  ]
  assert.deepEqual(sortOpenTodos(todos).map((item) => item.id), ['overdue', 'tomorrow-new', 'tomorrow-old', 'next-week', 'undated-new', 'undated-old'])
})

test('a search matches every word anywhere, ignoring case, accents and spacing', () => {
  assert.equal(matchesSearch('  CAFE ', ['Café opening hours']), true)
  assert.equal(matchesSearch('cafe order', ['Migrated the cafe', 'orders table']), true, 'words may sit in different fields')
  assert.equal(matchesSearch('cafe order', ['Café opening hours']), false, 'every word must match')
  assert.equal(matchesSearch('passport', ['Renew passport', null]), true)
  assert.equal(matchesSearch('   ', ['anything']), true, 'an empty search matches everything')
})
