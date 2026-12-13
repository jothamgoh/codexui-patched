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
  arrivedTodoIds,
  dateInputValue,
  dueChoiceFor,
  dueFromChoice,
  dueFromDateInput,
  matchesSearch,
  chatResourceDetail,
  chatResourceView,
  resourcesListChat,
  isSuggestedTodo,
  checklistProgress,
  effectiveDueAtIso,
  nextChecklistItem,
  sortOpenTodos,
  stepsAreChecklist,
  TASK_BRIEF_LIFECYCLE,
  taskDueLine,
  taskTimeLabel,
  todoBriefParts,
  todoChatMessage,
  todoDue,
  todoLinkState,
  todoResources,
  weekendChoiceLabel,
} = await loadModule('../src/utils/inboxTasks.ts')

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

test("a task's page says its due date in a line only once one is set, and never once it is done", () => {
  const now = new Date(NOW)
  const line = (dueAtIso, completedAtIso = null) => taskDueLine({ dueAtIso, completedAtIso }, now)
  assert.deepEqual(line(new Date(2026, 11, 12, 8).toISOString()), { text: 'Due today', overdue: false })
  assert.deepEqual(line(localNoon(11, 13)), { text: 'Due tomorrow', overdue: false })
  assert.deepEqual(line(localNoon(11, 17)), { text: 'Due Thu 17 Dec', overdue: false })
  assert.deepEqual(line(localNoon(11, 10)), { text: 'Was due Thu 10 Dec', overdue: true }, 'past: the date it was due, never "Due Overdue"')
  assert.equal(line(null), null, 'no line, and no "Due date" chip, until one is set')
  assert.equal(line(localNoon(11, 17), minutesAgo(5)), null, 'a done task is past caring')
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

test("a chat started from a suggested task gets its whole brief, what's known first with its sources, its chats as in-app links", () => {
  const titles = { [REVIEW_CHAT]: 'Mac Mini [workspace] review' }
  assert.equal(todoChatMessage(suggestedTask, (threadId) => titles[threadId] ?? ''), [
    'Book the Nagano rental car',
    suggestedTask.note,
    [
      "What's known so far:",
      '- Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec) · Finance Tracker (https://example.com/stay)',
      `- Mac Mini review listed the car as unbooked (11 Dec) · Mac Mini session ([Mac Mini \\[workspace\\] review](#/thread/${REVIEW_CHAT}))`,
      '- Prefers an automatic',
    ].join('\n'),
    ['Suggested steps:', '1. Compare winter cars with snow tyres for 23 to 30 Jan', '2. Pick the best pickup point', '3. Book the car once you choose one'].join('\n'),
    ['Resources:', `- [Mac Mini \\[workspace\\] review](#/thread/${REVIEW_CHAT})`, '- Trip plan: /work/trip/plan.md', '- Tabirai [JP]: https://example.com/cars'].join('\n'),
    [
      "This task is the user's, and you run it. Each time where it stands changes, set its headline with todo_update update: one line in their words on what you're doing, what you need from them, or what's ready.",
      "Comments are the user's own words from the task's page; where they differ from the note or steps, follow the comments.",
      "Build on what's known so far rather than redoing it; check a fact again only when it may have changed.",
      'Tick its steps with update as each starts and ends, a done one with a short result, and add decisions and updates as you go; your own steps, checks and follow-ups go there, not in new tasks.',
      "When the work is done, finish with todo_update complete (your own task needs no todoId) and a headline saying what's ready; a chore with nothing for them to see completes with review: false.",
      "If they must sign off on something that can't be undone, such as a draft to send or a purchase, also post a review card with inbox_post: approving it marks the task done.",
      "Reply with the result itself, as you would to someone reading on a phone: lead with it, give the real numbers and dates, and say what you didn't do and any step left for them, such as sending a draft.",
      'In replies, name a file by its name alone, such as "heat-pump.md", and leave out its folder unless the user asks where it is: the files you make show as cards they can open.',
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

test('Resources show a channel as a channel, its tile and "Channel", and any other chat by its agent and day', () => {
  const now = new Date(NOW)
  const created = new Date(2026, 11, 12, 9).toISOString()
  const checkChannel = { name: 'CodexUI check', icon: 'code', color: 'blue' }
  const view = (resource, chat) => chatResourceView({ label: null, detail: null, ...resource }, { threadId: REVIEW_CHAT, title: 'CodexUI check', createdAtIso: created, channel: null, ...chat }, now)
  assert.deepEqual(view({}, { channel: checkChannel }), { title: 'CodexUI check', detail: 'Channel', channel: { icon: 'code', color: 'blue' } }, 'not "Claude Code, 12 Dec" with a speech bubble, though the chat list knows its chat')
  assert.deepEqual(view({ detail: 'Claude Code, 12 Dec' }, { title: 'Write two jobs', channel: checkChannel }), { title: 'CodexUI check', detail: 'Channel', channel: { icon: 'code', color: 'blue' } }, "a channel's name, whatever its chat is called or a chat wrote")
  assert.equal(view({ label: 'Where you asked for it' }, { channel: checkChannel }).title, 'Where you asked for it', 'a name the task was given comes first')
  assert.deepEqual(view({}, { title: 'Explore Claude Duet mobile UX' }), { title: 'Explore Claude Duet mobile UX', detail: 'Claude Code, 12 Dec', channel: null })
  assert.equal(view({}, { title: '' }).title, 'A chat')
})

test('a chat Resources list is named there alone: the page drops its "Worked on in" and "Followed by" lines', () => {
  assert.equal(resourcesListChat(suggestedTask, REVIEW_CHAT), true, 'the chat that suggested it leads Resources')
  assert.equal(resourcesListChat({ suggestedByThreadId: null, resources: [{ label: null, detail: null, link: { kind: 'chat', target: 'chat-9' } }] }, 'chat-9'), true)
  assert.equal(resourcesListChat(suggestedTask, 'chat-9'), false, 'another chat working on it here is still named')
  assert.equal(resourcesListChat({ suggestedByThreadId: null, resources: [{ label: null, detail: null, link: { kind: 'url', target: 'chat-9' } }] }, 'chat-9'), false, 'only a chat link')
})

test("task pages say when things happened as Duet does, and name a chat's agent and day", () => {
  const now = new Date(NOW)
  assert.equal(taskTimeLabel(new Date(2026, 11, 12, 8, 24).toISOString(), now), '8:24 AM')
  assert.equal(taskTimeLabel(new Date(2026, 11, 12, 0, 5).toISOString(), now), '12:05 AM')
  assert.equal(taskTimeLabel(new Date(2026, 11, 11, 18, 40).toISOString(), now), 'yesterday 6:40 PM')
  assert.equal(taskTimeLabel(new Date(2026, 11, 8, 9, 0).toISOString(), now), 'Tue 9:00 AM')
  assert.equal(taskTimeLabel(new Date(2026, 11, 13, 9, 0).toISOString(), now), 'tomorrow 9:00 AM', 'a time ahead says its day')
  assert.equal(taskTimeLabel(new Date(2026, 10, 30, 9, 0).toISOString(), now), 'Mon 30 Nov')
  assert.equal(taskTimeLabel(new Date(2025, 11, 30, 9, 0).toISOString(), now), 'Tue 30 Dec 2025')
  assert.equal(taskTimeLabel(null, now), '')
  assert.equal(chatResourceDetail(REVIEW_CHAT, new Date(2026, 11, 11, 9).toISOString(), now), 'Claude Code, 11 Dec')
  assert.equal(chatResourceDetail('019b0d3e-4c2a-7c51-9d3e-0123456789ab', new Date(2025, 0, 3, 9).toISOString(), now), 'Codex, 3 Jan 2025')
  assert.equal(chatResourceDetail('019b0d3e-4c2a-7c51-9d3e-0123456789ab', undefined, now), 'Codex')
})

test("a task link's glyph follows its to-do: open, its live state once started, done, or gone", () => {
  const started = { threadId: 'chat-1', completedAtIso: null }
  assert.equal(todoLinkState({ threadId: null, completedAtIso: null }), 'open')
  assert.equal(todoLinkState(started), 'started', 'no live state known, as outside the app')
  assert.equal(todoLinkState(started, 'ready'), 'ready', 'a task ready for review is no longer drawn as working')
  assert.equal(todoLinkState(started, 'working'), 'working')
  assert.equal(todoLinkState(started, 'needs_input'), 'needs')
  assert.equal(todoLinkState(started, 'paused'), 'idle', 'paused at a usage limit, it rests')
  assert.equal(todoLinkState(started, 'not_yet'), 'idle')
  assert.equal(todoLinkState(started, 'idle'), 'idle')
  assert.equal(todoLinkState(started, 'failed'), 'failed')
  assert.equal(todoLinkState({ threadId: 'chat-1', completedAtIso: minutesAgo(5) }, 'working'), 'done', 'done wins over a stale live state')
  assert.equal(todoLinkState({ threadId: null, completedAtIso: null }, 'working'), 'open', 'an unstarted task has no live state')
  assert.equal(todoLinkState(undefined), 'missing')
})

test('to-dos that appear in a live update are the arrivals', () => {
  assert.deepEqual(arrivedTodoIds([todo('a'), todo('b')], [todo('c'), todo('a'), todo('b')]), ['c'])
  assert.deepEqual(arrivedTodoIds([todo('a')], [todo('a')]), [])
})

// --- Outcome lines and search ----------------------------------------------------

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

test("a to-do's steps are the user's checklist while it is theirs and no chat runs it, and it is due when its next open item is", () => {
  const item = (text, dueAtIso = null, status = 'todo') => ({ text, status, ...(dueAtIso ? { dueAtIso } : {}) })
  assert.equal(stepsAreChecklist(todo('jotted', { suggestedByThreadId: null })), true, 'one the user wrote down')
  assert.equal(stepsAreChecklist(todo('theirs', { suggestedByThreadId: 'everything', userDoes: true })), true, 'one a chat wrote down for them')
  assert.equal(stepsAreChecklist(todo('idea', { suggestedByThreadId: 'everything' })), false, "an idea's steps are what its chat would do")
  assert.equal(stepsAreChecklist(todo('started', { suggestedByThreadId: null, threadId: 'claude-1' })), false, "started, they are what its chat is doing")
  assert.equal(stepsAreChecklist(todo('queued', { suggestedByThreadId: 'everything', userDoes: true, queued: { byThreadId: 'everything', reason: null } })), false, 'queued for a chat')

  const steps = [item('Check the flight time', localNoon(11, 20), 'done'), item('Pack'), item('Book the car', localNoon(11, 20)), item('Book the train', localNoon(11, 23)), item('Pay at check-in', localNoon(0, 23, 2027))]
  assert.equal(nextChecklistItem(steps)?.text, 'Book the car', 'the open item due soonest, whatever its place')
  assert.equal(nextChecklistItem([item('Milk', null, 'done'), item('Eggs'), item('Bread')])?.text, 'Eggs', 'with no dates, the first open one')
  assert.equal(nextChecklistItem([item('Milk', null, 'done'), item('Eggs', null, 'skipped')]), null, 'none open')
  assert.deepEqual(checklistProgress(steps), { done: 1, total: 5, next: steps[2] })

  const japan = todo('japan', { suggestedByThreadId: 'everything', userDoes: true, steps })
  assert.equal(effectiveDueAtIso(japan), localNoon(11, 20), 'its next item is due Sun 20 Dec')
  assert.equal(effectiveDueAtIso({ ...japan, dueAtIso: localNoon(11, 18) }), localNoon(11, 18), 'its own date comes first')
  assert.equal(effectiveDueAtIso({ ...japan, steps: steps.map((step) => ({ ...step, status: 'done' })) }), null, 'every item ticked, and no date of its own')
  assert.equal(effectiveDueAtIso(todo('idea', { suggestedByThreadId: 'everything', steps })), null, "an idea's steps have no say")
  assert.equal(effectiveDueAtIso(todo('started', { threadId: 'claude-1', steps })), null, "nor a started task's")

  const bill = todo('bill', { dueAtIso: localNoon(11, 19) })
  const later = todo('later', { dueAtIso: localNoon(11, 28) })
  assert.deepEqual(sortOpenTodos([later, japan, bill]).map((entry) => entry.id), ['bill', 'japan', 'later'], 'a checklist sorts by its next item')
})

test("a started checklist's brief tells its chat each item's date and which the user ticked", () => {
  const { shown } = todoBriefParts(todo('japan', { text: 'Get ready for Japan', steps: [{ text: 'Check the flight time', status: 'done' }, { text: 'Book the car', status: 'todo', dueAtIso: localNoon(11, 20) }, { text: 'Pack', status: 'todo' }] }))
  assert.match(shown, /\nSuggested steps:\n1\. Check the flight time \(done\)\n2\. Book the car \(due Sun 20 Dec\)\n3\. Pack$/u)
})

test("a brief carries the user's comments in their own block after what's known so far, each with its time, and the lifecycle says to follow them", () => {
  const brief = todoBriefParts({
    text: 'Compare ski passes for Madarao and Nozawa',
    note: "Madarao's 3-day pass is S$40 cheaper before 20 Dec.",
    steps: [{ text: 'Compare 3-day and 5-day passes for each resort', status: 'todo' }],
    updates: [{ text: 'Early-bird price ends 20 Dec', source: 'Gmail', atIso: '2026-12-14T00:22:00.000Z', link: null }],
    comments: [{ text: "Only Madarao, I'm not going to Nozawa", atIso: '2026-12-14T01:14:00.000Z' }, { text: 'Weekdays only', atIso: '2026-12-14T01:20:00.000Z' }],
  })
  const blocks = brief.shown.split('\n\n')
  const at = (head) => blocks.findIndex((block) => block.startsWith(head))
  assert.ok(at('Comments:') > at("What's known so far:") && at("What's known so far:") > 0, "its own block, after what's known so far")
  assert.match(blocks[at('Comments:')], /^Comments:\n- Only Madarao, I'm not going to Nozawa \([A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [AP]M\)\n- Weekdays only \(/u)
  assert.match(TASK_BRIEF_LIFECYCLE, /Comments are the user's own words from the task's page; where they differ from the note or steps, follow the comments\./u)
  assert.doesNotMatch(todoBriefParts({ text: 'Plain', note: null, comments: [] }).shown, /Comments:/u, 'none, no block')
})

test("a task typed in Tasks gets its title, its note and its steps from its chat's first reply, so its page reads as a brief", async () => {
  const { TASK_BRIEF_RETITLE } = await import(`data:text/javascript;base64,${Buffer.from((await build({ entryPoints: [fileURLToPath(new URL('../src/utils/inboxTasks.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' })).outputFiles[0].contents).toString('base64')}`)
  assert.match(TASK_BRIEF_RETITLE, /give the task a short title with todo_update update text/u)
  assert.match(TASK_BRIEF_RETITLE, /in the same call, give it a note \(why it matters and your plan, written to them\) and 2 to 5 steps/u)
})
