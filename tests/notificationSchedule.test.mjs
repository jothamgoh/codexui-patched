import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Bundled to a file under output/ so external packages (markdown-it) resolve from node_modules.
const bundleDir = fileURLToPath(new URL('../output/test-bundles/', import.meta.url))
async function loadModule(path) {
  const outfile = join(bundleDir, `${path.split('/').at(-1).replace(/\.ts$/u, '')}-schedule-${process.pid}.mjs`)
  await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    outfile,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    packages: 'external',
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    await rm(outfile, { force: true })
  }
}

const {
  DEFAULT_NOTIFICATION_SCHEDULE, applySchedulePatch, briefDue, isQuietAt, readStoredSchedule, ScheduleInputError, zonedClock,
} = await loadModule('../src/server/notificationSchedule.ts')
const { composeAwaySummary, composeMorningBrief, isCoveredByBrief } = await loadModule('../src/server/notificationDigests.ts')
const { inboxCounts } = await loadModule('../src/server/notificationScheduler.ts')

const SINGAPORE = 'Asia/Singapore'
/** 08:00 in Singapore on Sunday 13 December 2026. */
const MORNING = Date.parse('2026-12-13T08:00:00+08:00')
const sgt = (time, day = '2026-12-13') => Date.parse(`${day}T${time.length === 5 ? `${time}:00` : time}+08:00`)
const clockAt = (at, zone = SINGAPORE) => zonedClock(at, zone)

let todoCount = 0
function todo(text, dueAtIso, extra = {}) {
  todoCount += 1
  return {
    id: `todo-${todoCount}`,
    text,
    note: null,
    createdAtIso: new Date(MORNING - todoCount * 60_000).toISOString(),
    updatedAtIso: new Date(MORNING - todoCount * 60_000).toISOString(),
    completedAtIso: null,
    threadId: null,
    cwd: null,
    dueAtIso,
    ...extra,
  }
}

const brief = (inputs, now = MORNING, timeZone = SINGAPORE) =>
  composeMorningBrief({ todos: [], needsYou: 0, unread: 0, ...inputs, now, timeZone })
const spoken = (push) => `${push.title} · ${push.body}`

// --- The brief's text ----------------------------------------------------------------

test('the brief names the to-dos due today, then the chats that need you and what is unread', () => {
  const push = brief({
    todos: [
      todo('Check backups', '2026-12-13T17:00:00+08:00'),
      todo('Renew the JetKVM warranty', '2026-12-13T09:00:00+08:00'),
    ],
    needsYou: 1,
    unread: 5,
  })
  assert.equal(spoken(push), 'Good morning · 2 to-dos due today: Renew the JetKVM warranty, Check backups · 1 chat needs you · 5 unread')
  assert.equal(push.url, '/#/?activity=todos', 'to-dos lead, so it opens the To do group')
  assert.equal(push.tag, 'codexui-morning-brief')
})

test('overdue to-dos count, are said to be overdue, and lead the names', () => {
  const todos = [
    todo('Check backups', '2026-12-13T17:00:00+08:00'),
    todo('Pay the invoice', '2026-12-11T12:00:00+08:00'),
    todo('Renew the JetKVM warranty', '2026-12-13T09:00:00+08:00'),
  ]
  assert.equal(brief({ todos }).body, '2 to-dos due today, 1 overdue: Pay the invoice, Renew the JetKVM warranty, Check backups')
  assert.equal(brief({ todos: [todos[1]] }).body, '1 to-do overdue: Pay the invoice')
  assert.equal(brief({ todos: [todos[0]] }).body, '1 to-do due today: Check backups')
})

test('done, undated and later to-dos are left out, and only the lines that apply are kept', () => {
  const todos = [
    todo('Ticked off', '2026-12-13T09:00:00+08:00', { completedAtIso: new Date(MORNING - 1000).toISOString() }),
    todo('Someday', null),
    todo('Tomorrow', '2026-12-14T09:00:00+08:00'),
  ]
  assert.equal(brief({ todos, unread: 5 }).body, '5 unread')
  assert.equal(brief({ todos, unread: 5 }).url, '/#/?activity=all', 'without to-dos it opens the inbox at the top')
  assert.equal(brief({ needsYou: 2 }).body, '2 chats need you')
  assert.equal(brief({ needsYou: 1, unread: 1 }).body, '1 chat needs you · 1 unread')
})

test('with nothing to say there is no brief', () => {
  assert.equal(brief({}), null)
  assert.equal(brief({ todos: [todo('Tomorrow', '2026-12-14T09:00:00+08:00'), todo('Someday', null)] }), null)
})

test('due dates are calendar days in the schedule zone', () => {
  // 07:30 on the 13th in Singapore is still the 12th in London.
  const todos = [todo('Early call', '2026-12-12T23:30:00Z')]
  assert.equal(brief({ todos }).body, '1 to-do due today: Early call')
  assert.equal(brief({ todos }, Date.parse('2026-12-13T08:00:00Z'), 'Europe/London').body, '1 to-do overdue: Early call')
})

test('a long brief names fewer to-dos but keeps every count, within the push length', () => {
  const todos = Array.from({ length: 9 }, (_, index) => todo(`A fairly long to-do about thing number ${index + 1} that keeps going`, '2026-12-13T09:00:00+08:00'))
  const push = brief({ todos, needsYou: 3, unread: 12 })
  assert.ok(push.body.length <= 180, `${push.body.length} characters`)
  assert.match(push.body, /^9 to-dos due today: A fairly long to-do about thing number 1 that k…, .* and \d more · 3 chats need you · 12 unread$/u)
})

// --- When the brief goes out ------------------------------------------------------------

const schedule = (morningBrief = {}) => ({ ...DEFAULT_NOTIFICATION_SCHEDULE, morningBrief: { ...DEFAULT_NOTIFICATION_SCHEDULE.morningBrief, ...morningBrief } })
const due = ({ at, previous, lastBriefDate = null, settings = schedule(), zone = SINGAPORE }) => briefDue({
  schedule: { ...settings, timeZone: zone },
  lastBriefDate,
  now: clockAt(at, zone),
  previous: previous === null || previous === undefined ? null : clockAt(previous, zone),
})

test('the brief is due when the clock reaches 08:00 in Singapore, not a minute before', () => {
  assert.equal(due({ at: sgt('07:59'), previous: sgt('07:58') }), false)
  assert.equal(due({ at: sgt('08:00'), previous: sgt('07:59') }), true)
  assert.equal(due({ at: sgt('08:00:30'), previous: sgt('07:59:30') }), true, 'a check half a minute late')
  assert.equal(due({ at: Date.parse('2026-12-13T00:00:00Z'), previous: Date.parse('2026-12-12T23:59:00Z') }), true, '08:00 SGT is midnight UTC')
})

test('a server that starts after 08:00 sends it once, until noon', () => {
  assert.equal(due({ at: sgt('09:30'), previous: null }), true)
  assert.equal(due({ at: sgt('11:59'), previous: null }), true)
  assert.equal(due({ at: sgt('12:00'), previous: null }), false, 'from noon it waits for tomorrow')
  assert.equal(due({ at: sgt('07:30'), previous: null }), false)
})

test('a Mac that slept through 08:00 sends it on waking, until noon', () => {
  assert.equal(due({ at: sgt('09:15'), previous: sgt('07:00') }), true)
  assert.equal(due({ at: sgt('12:30'), previous: sgt('07:00') }), false)
  assert.equal(due({ at: sgt('08:10'), previous: sgt('23:00', '2026-12-12') }), true, 'asleep since last night')
})

test('once a day: not again after it went out, and again the next morning', () => {
  assert.equal(due({ at: sgt('08:00'), previous: sgt('07:59'), lastBriefDate: '2026-12-13' }), false)
  assert.equal(due({ at: sgt('09:30'), previous: null, lastBriefDate: '2026-12-13' }), false, 'a restart does not repeat it')
  assert.equal(due({ at: sgt('08:00', '2026-12-14'), previous: sgt('07:59', '2026-12-14'), lastBriefDate: '2026-12-13' }), true)
})

test('turning it on, or moving it to a time already past, waits for the next day', () => {
  assert.equal(due({ at: sgt('10:00'), previous: sgt('09:59') }), false)
  assert.equal(due({ at: sgt('10:00'), previous: sgt('09:59'), settings: schedule({ time: '09:30' }) }), false)
  assert.equal(due({ at: sgt('09:30'), previous: sgt('09:29'), settings: schedule({ time: '09:30' }) }), true, 'a later time today still goes out today')
  assert.equal(due({ at: sgt('08:00'), previous: sgt('07:59'), settings: schedule({ enabled: false }) }), false)
})

test('daylight saving moves the brief with the wall clock in zones that have it', () => {
  const zone = 'America/New_York'
  // 08:00 New York is 13:00 UTC in winter and 12:00 UTC once clocks go forward on 8 March 2026.
  assert.equal(due({ zone, at: Date.parse('2026-03-07T13:00:00Z'), previous: Date.parse('2026-03-07T12:59:00Z') }), true)
  assert.equal(due({ zone, at: Date.parse('2026-03-09T12:00:00Z'), previous: Date.parse('2026-03-09T11:59:00Z') }), true)
  assert.equal(due({ zone, at: Date.parse('2026-03-09T13:00:00Z'), previous: Date.parse('2026-03-09T12:59:00Z') }), false, '09:00 is an hour late')
  // 02:30 does not exist on 8 March; the brief goes out when the clock jumps past it.
  const early = schedule({ time: '02:30' })
  assert.equal(due({ zone, settings: early, at: Date.parse('2026-03-08T07:00:00Z'), previous: Date.parse('2026-03-08T06:59:00Z') }), true)
  // 01:30 happens twice on 1 November; the date it went out on keeps it to once.
  const night = schedule({ time: '01:30' })
  assert.equal(due({ zone, settings: night, at: Date.parse('2026-11-01T05:30:00Z'), previous: Date.parse('2026-11-01T05:29:00Z') }), true)
  assert.equal(due({ zone, settings: night, lastBriefDate: '2026-11-01', at: Date.parse('2026-11-01T06:30:00Z'), previous: Date.parse('2026-11-01T06:29:00Z') }), false)
})

// --- Quiet hours ----------------------------------------------------------------------------

test('quiet hours span midnight: 23:00 to 08:00', () => {
  const quiet = { enabled: true, from: '23:00', to: '08:00' }
  const at = (time) => isQuietAt(clockAt(sgt(time)).minutes, quiet)
  assert.deepEqual(['22:59', '23:00', '00:00', '03:00', '07:59', '08:00', '12:00'].map(at), [false, true, true, true, true, false, false])
})

test('quiet hours within one day, turned off, or with no length, hold nothing', () => {
  const afternoon = { enabled: true, from: '13:00', to: '15:00' }
  const at = (time, quiet) => isQuietAt(clockAt(sgt(time)).minutes, quiet)
  assert.deepEqual(['12:59', '13:00', '14:59', '15:00', '23:30'].map((time) => at(time, afternoon)), [false, true, true, false, false])
  assert.equal(at('03:00', { enabled: false, from: '23:00', to: '08:00' }), false)
  assert.equal(at('03:00', { enabled: true, from: '03:00', to: '03:00' }), false)
})

// --- Folding held pushes ----------------------------------------------------------------------

const held = (id, kind, title, atIso, extra = {}) => ({ id, kind, title, url: `/#/thread/${id}`, atIso, ...extra })

test('held pushes fold into one summary; a chat counts once, by its newest outcome', () => {
  const pushes = [
    held('a:1', 'failed', 'Deploy site', '2026-12-13T01:00:00Z', { threadId: 'a' }),
    held('a:2', 'finished', 'Deploy site', '2026-12-13T02:00:00Z', { threadId: 'a' }),
    held('b:1', 'finished', 'Agents', '2026-12-13T03:00:00Z', { threadId: 'b' }),
    held('c:1', 'finished', 'Update deps', '2026-12-13T00:30:00Z', { threadId: 'c' }),
    held('d:1', 'failed', 'Nightly export', '2026-12-13T04:00:00Z', { threadId: 'd' }),
    held('board-1', 'board', 'Feature complete', '2026-12-13T01:30:00Z'),
    held('board-2', 'board', 'Project plan ready', '2026-12-13T01:40:00Z'),
    held('codexui-claude-sign-in', 'alert', 'Claude sign-in expired', '2026-12-13T05:00:00Z'),
  ]
  const summary = composeAwaySummary(pushes, { b: 'Fix the login bug' })
  assert.equal(spoken(summary), 'While you were away · 3 chats finished: Fix the login bug, Deploy site, Update deps · 1 chat failed: Nightly export · 2 board updates · Claude sign-in expired')
  assert.equal(summary.url, '/#/?activity=all')
  assert.equal(summary.tag, 'codexui-away-summary')
})

test('one held push opens where it would have, and nothing held says nothing', () => {
  const summary = composeAwaySummary([held('a:1', 'finished', 'Deploy site', '2026-12-13T01:00:00Z', { threadId: 'a' })])
  assert.equal(spoken(summary), 'While you were away · 1 chat finished: Deploy site')
  assert.equal(summary.url, '/#/thread/a:1')
  assert.equal(composeAwaySummary([]), null)
})

test('the brief stands for held chats and board updates, not for alerts', () => {
  assert.deepEqual(['finished', 'failed', 'board', 'alert'].map((kind) => isCoveredByBrief({ kind })), [true, true, true, false])
})

// --- Settings ----------------------------------------------------------------------------------

test('the defaults: brief on at 08:00 Singapore time, quiet hours off from 23:00 to 08:00', () => {
  assert.deepEqual(readStoredSchedule(undefined), {
    timeZone: 'Asia/Singapore',
    morningBrief: { enabled: true, time: '08:00' },
    quietHours: { enabled: false, from: '23:00', to: '08:00' },
  })
  assert.deepEqual(readStoredSchedule({ timeZone: 'Mars/Base', morningBrief: { enabled: 'yes', time: '25:00' }, quietHours: { enabled: true, from: '22:30' } }), {
    timeZone: 'Asia/Singapore',
    morningBrief: { enabled: true, time: '08:00' },
    quietHours: { enabled: true, from: '22:30', to: '08:00' },
  }, 'each damaged field falls back on its own')
})

test('a change keeps what it leaves out, and refuses what makes no sense', () => {
  const current = readStoredSchedule(undefined)
  assert.deepEqual(applySchedulePatch(current, { morningBrief: { time: '07:30:00' }, quietHours: { enabled: true } }), {
    ...current,
    morningBrief: { enabled: true, time: '07:30' },
    quietHours: { enabled: true, from: '23:00', to: '08:00' },
  })
  assert.equal(applySchedulePatch(current, { timeZone: 'US/Eastern' }).timeZone, 'America/New_York')
  for (const [body, message] of [
    [null, /JSON object/u],
    [{ morningBrief: true }, /morningBrief must be an object/u],
    [{ morningBrief: { enabled: 'on' } }, /morningBrief\.enabled must be true or false/u],
    [{ morningBrief: { time: '8am' } }, /morningBrief\.time must be a time/u],
    [{ quietHours: { from: '24:00' } }, /quietHours\.from must be a time/u],
    [{ quietHours: { from: '08:00' } }, /different start and end/u],
    [{ timeZone: 'Mars/Base' }, /IANA time zone/u],
  ]) {
    assert.throws(() => applySchedulePatch(current, body), (error) => error instanceof ScheduleInputError && message.test(error.message))
  }
})

// --- What the brief counts ---------------------------------------------------------------------

test('the brief counts what the inbox shows: chats waiting on a request, and unread chats not marked done', () => {
  const now = MORNING
  const seconds = (minutesAgo) => Math.floor((now - minutesAgo * 60_000) / 1000)
  const chat = (id, name, minutesAgo, extra = {}) => ({ id, name, preview: name, cwd: '/work/app', createdAt: seconds(minutesAgo + 60), updatedAt: seconds(minutesAgo), source: 'cli', status: { type: 'idle' }, ...extra })
  const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString()
  const historyItem = (threadId, minutesAgo) => ({ id: `${threadId}:turn`, threadId, turnId: 'turn', status: 'completed', title: threadId, body: 'Done', completedAt: iso(minutesAgo), readAt: null })
  const snapshot = {
    threadSummaries: [
      chat('waiting', 'Approve the migration', 30),
      chat('finished', 'Fix the login bug', 300),
      chat('done', 'Old report', 400),
      chat('running', 'Long build', 1, { status: { type: 'active' } }),
      chat('read', 'Read already', 500),
    ],
    extraSummaries: [],
    titles: {},
    readState: { readAtByThreadId: { read: iso(400) }, unreadThreadIds: ['finished', 'done'] },
    activeTurnThreadIds: ['running'],
    backgroundThreadIds: [],
    pendingRequests: [{ id: 3, method: 'item/commandExecution/requestApproval', params: { threadId: 'waiting' }, receivedAtIso: iso(30) }],
    history: [historyItem('finished', 300), historyItem('done', 400), historyItem('waiting', 600)],
    dismissals: [],
    boardSnapshot: null,
    workspaceRoots: { order: [], labels: {} },
    pinnedThreadIds: [],
    nowMs: now,
  }
  const counts = inboxCounts(snapshot, { done: iso(390) })
  assert.deepEqual(counts, { needsYou: 1, unread: 1 })
  const push = brief({ ...counts, todos: [todo('Renew the JetKVM warranty', '2026-12-13T12:00:00+08:00')] })
  assert.equal(spoken(push), 'Good morning · 1 to-do due today: Renew the JetKVM warranty · 1 chat needs you · 1 unread')
})
