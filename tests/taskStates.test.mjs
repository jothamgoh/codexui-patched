import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  TASK_GROUPS,
  TASK_GROUP_LABELS,
  TASK_STATES,
  TASK_STATE_GLYPHS,
  TASK_STATE_LABELS,
  TASK_STATE_MEANINGS,
  TASK_STATE_ORDER,
  TASK_STATE_TONES,
  TASK_STATE_WORDS,
  canPutOff,
  cardState,
  chatStateWords,
  needsYou,
  notYetBackLine,
  taskGroup,
  taskState,
} = await loadModule('../src/utils/taskStates.ts')
const { INBOX_NEED_LABELS } = await loadModule('../src/utils/inbox.ts')
const { INBOX_STATE_LABELS } = await loadModule('../src/utils/notificationActivity.ts')

/** Mon 14 Dec 2026, 9:00 AM in Singapore. */
const NOW = Date.parse('2026-12-14T09:00:00+08:00')
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
const minutesFromNow = (minutes) => new Date(NOW + minutes * 60_000).toISOString()

function todo(overrides = {}) {
  return {
    completedAtIso: null,
    threadId: null,
    suggestedByThreadId: null,
    updatedAtIso: minutesAgo(60),
    updates: [],
    ...overrides,
  }
}

const started = (overrides = {}) => todo({ threadId: 'claude-task', suggestedByThreadId: 'claude-everything', ...overrides })
const state = (item, chat = null, context = {}) => taskState(item, chat, { now: NOW, ...context })

test('every state comes from the facts that make it, and only those', () => {
  const cases = [
    ['todo', todo(), null, {}, "Jo's own: added by him, no chat"],
    ['todo', todo({ suggestedByThreadId: 'claude-everything', userDoes: true }), null, {}, 'a chat wrote it down for him (userDoes), or he kept an idea'],
    ['suggested', todo({ suggestedByThreadId: 'claude-everything' }), null, {}, "a chat's idea, not started"],
    ['queued', todo({ suggestedByThreadId: 'claude-everything', queued: { byThreadId: 'claude-everything', reason: null } }), null, {}, 'a chat starts it itself'],
    ['working', started(), 'working', {}, 'its chat is at work'],
    ['working', started({ updatedAtIso: minutesAgo(1) }), 'unknown', {}, 'just started: nobody has heard from its chat yet'],
    ['working', started({ runHere: true }), 'working', {}, 'worked on here, while the chat that works on it is at work'],
    ['paused', started(), 'paused', {}, 'its chat stopped at a usage limit'],
    ['needs_input', started(), 'asking', {}, "its chat waits for Jo's OK or answer"],
    ['needs_input', started(), 'resting', { question: true }, 'its chat asked with a decision card'],
    ['failed', started(), 'failed', {}, 'its reply ended in an error'],
    ['failed', todo({ completedAtIso: minutesAgo(30) }), null, { repeat: { failed: true } }, "a repeat's last run failed"],
    ['ready', started({ readyAtIso: minutesAgo(5) }), 'resting', {}, 'its chat finished with something to see'],
    ['ready', started({ runHere: true, readyAtIso: minutesAgo(5) }), null, {}, 'worked on here, finished for review'],
    ['idle', started(), 'resting', {}, 'its chat at rest with nothing new'],
    ['idle', started(), 'unknown', {}, 'a chat nobody has heard from, started a while ago'],
    ['not_yet', todo({ snoozedUntilIso: minutesFromNow(60) }), null, {}, 'Jo put it off'],
    ['repeating', todo({ completedAtIso: minutesAgo(30) }), null, { repeat: { failed: false } }, 'a repeat between runs'],
    ['done', todo({ completedAtIso: minutesAgo(30) }), null, {}, 'ticked off'],
  ]
  for (const [expected, item, chat, context, why] of cases) assert.equal(state(item, chat, context), expected, why)
  const seen = new Set([...cases.map(([expected]) => expected), cardState({ kind: 'fyi', status: 'open', snoozedUntilIso: '' }, NOW)])
  assert.deepEqual([...TASK_STATES].filter((value) => !seen.has(value)), [], 'every state, Note included, has a case')
})

test('Needs input is one word for an OK and a question; To do, Suggested and Repeating say theirs with a glyph', () => {
  assert.equal(TASK_STATE_LABELS.needs_input, 'Needs input')
  assert.equal(state(started(), 'asking'), state(started(), 'resting', { question: true }), 'an OK and a decision card read the same')
  assert.deepEqual(TASK_STATES.filter((value) => TASK_STATE_LABELS[value] === ''), ['todo', 'suggested', 'repeating'])
  assert.deepEqual(
    Object.fromEntries(TASK_STATES.map((value) => [value, [TASK_STATE_TONES[value], TASK_STATE_GLYPHS[value]]])),
    {
      todo: ['quiet', 'box'], suggested: ['quiet', 'bulb'], queued: ['quiet', 'hourglass'], working: ['working', 'ring'],
      paused: ['quiet', 'paused'], needs_input: ['attention', 'half'], failed: ['danger', 'alert'], ready: ['ready', 'gap'],
      idle: ['quiet', 'dotted'], not_yet: ['quiet', 'clock'], repeating: ['quiet', 'repeat'], done: ['quiet', 'check'], note: ['quiet', 'circle'],
    },
  )
  assert.deepEqual(['decision', 'review', 'fyi'].map((kind) => INBOX_NEED_LABELS[kind]), [cardState({ kind: 'decision', status: 'open' }, NOW), cardState({ kind: 'review', status: 'open' }, NOW), cardState({ kind: 'fyi', status: 'open' }, NOW)].map((value) => TASK_STATE_LABELS[value]), 'a card says what its row on Tasks says')
  assert.deepEqual([INBOX_STATE_LABELS.needs_ok, INBOX_STATE_LABELS.needs_answer], ['Needs input', 'Needs input'], 'a chat waiting on Jo, in Chats and the channels drawer, says the same word')
  for (const value of TASK_STATES) {
    assert.match(TASK_STATE_WORDS[value], /^[a-z][a-z ,']*$/u, `${value}: chats read lower-case words`)
    assert.ok(TASK_STATE_MEANINGS[value], `${value}: what it means, for chats`)
  }
})

test('the chat decides a started task in order: an OK or a question, at work, a decision card, paused, failed, then a result, just started, Idle', () => {
  assert.equal(state(started({ readyAtIso: minutesAgo(5) }), 'asking', { question: true }), 'needs_input', 'an OK beats everything')
  assert.equal(state(started(), 'working', { question: true }), 'working', 'a chat at work is working, whatever card it left open')
  assert.equal(state(started(), 'paused', { question: true }), 'needs_input', 'an open decision card beats a pause')
  assert.equal(state(started({ readyAtIso: minutesAgo(5) }), 'failed'), 'failed', 'an error beats a result')
  assert.equal(state(started({ readyAtIso: minutesAgo(5) }), 'paused'), 'paused')
  assert.equal(state(started({ readyAtIso: minutesAgo(5), updatedAtIso: minutesAgo(1) }), 'unknown'), 'ready', 'a result beats "just started"')
  assert.equal(state(started({ headline: { text: 'Comparing cars', atIso: minutesAgo(1) }, updatedAtIso: minutesAgo(1) }), 'unknown'), 'idle', 'a chat that wrote a line is no longer just started')
})

test("a task worked on here takes the live state of the chat that works on it, but a result it finished waits for review whatever that chat does, and that chat's decision cards aren't its question", () => {
  const here = (overrides = {}) => started({ runHere: true, threadId: 'claude-coding-chat', suggestedByThreadId: 'claude-coding-chat', ...overrides })
  assert.deepEqual(['asking', 'working', 'paused', 'failed', 'resting'].map((chat) => state(here(), chat)), ['needs_input', 'working', 'paused', 'failed', 'idle'], 'a project worked on for days says Idle while nothing runs, never Working')
  assert.equal(state(here({ updatedAtIso: minutesAgo(1) }), 'unknown'), 'working', 'just taken on, its chat not heard from yet')
  assert.equal(state(here(), 'unknown'), 'idle', 'its chat not known, a while after')
  for (const chat of ['asking', 'working', 'paused', 'failed', 'resting', 'unknown']) {
    assert.equal(state(here({ readyAtIso: minutesAgo(5) }), chat), 'ready', `${chat}: what it finished waits for review, whatever else that chat does next`)
  }
  assert.equal(state(here(), 'resting', { question: true }), 'idle', "that chat's open decision card may be about anything else it does")
  assert.equal(state(here({ snoozedUntilIso: minutesFromNow(60) }), 'resting'), 'not_yet', 'resting, it can be put off as any idle task can')
  assert.equal(state(here({ completedAtIso: minutesAgo(1) }), 'working'), 'done')
})

test('Not yet puts off only what waits on Jo, until its time, and then the task is back as it was', () => {
  const later = { snoozedUntilIso: minutesFromNow(90) }
  const past = { snoozedUntilIso: minutesAgo(5) }
  for (const [item, chat, context, back] of [
    [todo(later), null, {}, 'todo'],
    [todo({ ...later, suggestedByThreadId: 'claude-everything' }), null, {}, 'suggested'],
    [started(later), 'asking', {}, 'needs_input'],
    [started(later), 'resting', { question: true }, 'needs_input'],
    [started(later), 'failed', {}, 'failed'],
    [started({ ...later, readyAtIso: minutesAgo(5) }), 'resting', {}, 'ready'],
    [started(later), 'resting', {}, 'idle'],
  ]) {
    assert.equal(state(item, chat, context), 'not_yet', `${back} put off`)
    assert.equal(state({ ...item, ...past }, chat, context), back, `${back}, its time come`)
  }
  assert.equal(state(started(later), 'working'), 'working', 'a task at work is never put off')
  assert.equal(state(started(later), 'paused'), 'paused')
  assert.equal(state(todo({ ...later, suggestedByThreadId: 'x', queued: { byThreadId: 'x', reason: null } })), 'queued')
  assert.equal(state(todo({ ...later, completedAtIso: minutesAgo(1) }), null, { repeat: { failed: false } }), 'repeating')
  assert.equal(state(todo({ ...later, completedAtIso: minutesAgo(1) })), 'done', 'done is done, put off or not')
  assert.deepEqual(TASK_STATES.filter(canPutOff), ['todo', 'suggested', 'needs_input', 'failed', 'ready', 'idle', 'note'])
})

test('a repeat rests in Repeating between runs, shows a live run in its state, and a failed last run as Failed', () => {
  const repeat = { repeat: { failed: false } }
  assert.equal(state(todo({ completedAtIso: minutesAgo(10) }), null, repeat), 'repeating', 'its result cleared')
  assert.equal(state(todo(), null, repeat), 'repeating', 'before its first run')
  assert.equal(state(started(), 'resting', repeat), 'repeating', 'a run with nothing new')
  assert.equal(state(started(), 'working', repeat), 'working', 'a run at work')
  assert.equal(state(started({ readyAtIso: minutesAgo(3) }), 'resting', repeat), 'ready', "a run's result waits for review")
  assert.equal(state(started(), 'asking', repeat), 'needs_input')
  assert.equal(state(started(), 'resting', { repeat: { failed: true } }), 'failed', 'a last run that failed needs Jo')
})

test('a card is Needs input, Ready for review or a Note while open, Not yet while snoozed, Failed when its answer could not reach its chat, Done once answered or closed', () => {
  const open = (kind, snoozedUntilIso = '') => ({ kind, status: 'open', snoozedUntilIso })
  assert.equal(cardState(open('decision'), NOW), 'needs_input')
  assert.equal(cardState(open('review'), NOW), 'ready')
  assert.equal(cardState(open('fyi'), NOW), 'note')
  assert.equal(cardState(open('decision', minutesFromNow(60)), NOW), 'not_yet')
  assert.equal(cardState(open('decision', minutesAgo(1)), NOW), 'needs_input', 'its snooze is over')
  assert.equal(cardState({ kind: 'decision', status: 'resolved', delivery: { state: 'failed' } }, NOW), 'failed')
  assert.equal(cardState({ kind: 'decision', status: 'resolved', delivery: { state: 'delivered' } }, NOW), 'done')
  assert.equal(cardState({ kind: 'review', status: 'closed' }, NOW), 'done')
})

test('each state has its group in the list order; To do waits in Later when due over a week out, unless added today', () => {
  assert.deepEqual([...TASK_GROUPS], ['needs_input', 'ready', 'todo', 'in_progress', 'suggested', 'later', 'repeating', 'resolved'])
  assert.deepEqual(TASK_GROUPS.map((group) => TASK_GROUP_LABELS[group]), ['Needs input', 'Ready for review', 'To do', 'In progress', 'Suggested', 'Later', 'Repeating', 'Resolved'])
  assert.deepEqual(Object.fromEntries(TASK_STATES.map((value) => [value, taskGroup(value)])), {
    todo: 'todo', suggested: 'suggested', queued: 'in_progress', working: 'in_progress', paused: 'in_progress',
    needs_input: 'needs_input', failed: 'needs_input', ready: 'ready', idle: 'in_progress', not_yet: 'later',
    repeating: 'repeating', done: 'resolved', note: 'ready',
  }, 'Idle stays In progress whatever its age; ideas stay in Suggested whatever their date')
  assert.equal(taskGroup('todo', { dueInDays: 9, addedToday: false }), 'later', 'due in 9 days, added yesterday')
  assert.equal(taskGroup('todo', { dueInDays: 9, addedToday: true }), 'todo', 'due in 9 days, added today')
  assert.equal(taskGroup('todo', { dueInDays: 7 }), 'todo', 'due within a week')
  assert.equal(taskGroup('todo', { dueInDays: -2 }), 'todo', 'overdue')
  assert.equal(taskGroup('todo', {}), 'todo', 'undated')
  assert.equal(taskGroup('suggested', { dueInDays: 30 }), 'suggested')
  assert.deepEqual(TASK_STATE_ORDER.filter((value) => ['working', 'paused', 'queued', 'idle'].includes(value)), ['working', 'paused', 'queued', 'idle'], 'In progress runs Working, Paused, Queued, then Idle')
  assert.ok(TASK_STATE_ORDER.indexOf('failed') > TASK_STATE_ORDER.indexOf('needs_input'), 'Failed after the questions')
  assert.ok(TASK_STATE_ORDER.indexOf('note') > TASK_STATE_ORDER.indexOf('ready'), 'Notes after the results')
  assert.deepEqual(TASK_STATES.filter(needsYou), ['needs_input', 'failed'])
})

test('every mix of stored facts and chat news gives exactly one state, in exactly one group', () => {
  const chats = [null, 'asking', 'working', 'paused', 'failed', 'resting', 'unknown']
  const runs = [
    {},
    { threadId: 'claude-task' },
    { threadId: 'claude-task', runHere: true },
    { queued: { byThreadId: 'claude-everything', reason: 'after the builders finish' } },
  ]
  const owners = [{}, { suggestedByThreadId: 'claude-everything' }, { suggestedByThreadId: 'claude-everything', userDoes: true }]
  const flags = [{}, { completedAtIso: minutesAgo(9) }, { readyAtIso: minutesAgo(9) }, { snoozedUntilIso: minutesFromNow(30) }, { snoozedUntilIso: minutesAgo(30) }, { updatedAtIso: minutesAgo(1) }]
  let mixes = 0
  for (const run of runs) for (const owner of owners) for (const flag of flags) for (const chat of chats) for (const question of [false, true]) for (const repeat of [null, { failed: false }, { failed: true }]) {
    const item = todo({ ...run, ...owner, ...flag })
    const value = state(item, chat, { question, repeat })
    assert.ok(TASK_STATES.includes(value), `${JSON.stringify({ item, chat, question, repeat })} has a state`)
    for (const dueInDays of [null, 3, 30]) assert.ok(TASK_GROUPS.includes(taskGroup(value, { dueInDays, addedToday: false })), `${value} has a group`)
    if (value === 'done') assert.ok(item.completedAtIso && !repeat, 'Done only when ticked off and not repeating')
    if (value === 'not_yet') assert.ok(Date.parse(item.snoozedUntilIso) > NOW, 'Not yet only before its time')
    if (value === 'queued') assert.ok(item.queued && !item.completedAtIso)
    mixes += 1
  }
  assert.equal(mixes, 4 * 3 * 6 * 7 * 2 * 3)
})

test('chats read the same words, with when a put-off task comes back; rows say "Back" and when', () => {
  assert.equal(chatStateWords('needs_input'), 'needs input')
  assert.equal(chatStateWords('ready'), 'ready for review')
  assert.equal(chatStateWords('not_yet', { snoozedUntilIso: '2026-12-21T01:00:00.000Z', timeZone: 'Asia/Singapore' }), 'not yet, back Mon 21 Dec, 9:00 AM')
  assert.equal(notYetBackLine('2026-12-21T01:00:00.000Z', NOW, 'Asia/Singapore'), 'Back Mon 21 Dec, 9:00 AM')
  assert.equal(notYetBackLine('2026-12-14T10:00:00.000Z', NOW, 'Asia/Singapore'), 'Back today 6:00 PM')
  assert.equal(notYetBackLine('2026-12-15T01:00:00.000Z', NOW, 'Asia/Singapore'), 'Back tomorrow 9:00 AM')
})

test("the server tells chats the app's state words: todo_update list, the channels tool, the check-ins and the follower all read taskStates.ts, and keep no state list of their own", () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  for (const file of ['src/server/todoTool.ts', 'src/server/channelsTool.ts', 'src/server/checkIns.ts', 'src/server/taskFollower.ts']) {
    const source = readFileSync(`${root}${file}`, 'utf8')
    assert.match(source, /from '\.\.\/utils\/taskStates'/u, `${file} reads the states from taskStates.ts`)
    assert.doesNotMatch(source, /'waiting on the user'|'working here'|'not started'|'finished, nothing waiting/u, `${file} keeps no words of its own for a task's state`)
  }
})
