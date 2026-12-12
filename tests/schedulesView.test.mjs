import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, as the page's bundle does. */
async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  repeatFormOf, repeatRequestOf, checkInFormOf, checkInRuleOf, runViews, latestRun, repeatTimings, weekDayAt, dayClockWords, daysFromToday, nextRunWords,
} = await loadModules('../src/utils/schedulesView.ts', '../src/utils/scheduleParts.ts')

const SINGAPORE = 'Asia/Singapore'
/** An instant from a wall-clock time in Singapore, such as '2026-12-14T09:00:00'. */
const sgt = (wall) => Date.parse(`${wall}+08:00`)
const sgtIso = (wall) => new Date(sgt(wall)).toISOString()
const repeat = (rrule) => ({ kind: 'repeat', rrule })
/** Noon on Sat 12 Dec in Singapore. */
const NOW = sgt('2026-12-12T12:00:00')

test("a task's repeat shows as the page's choices and goes back as todo_update repeat takes it", () => {
  const cases = [
    ['FREQ=DAILY;BYHOUR=8;BYMINUTE=45', { every: 'day', days: ['SA'], time: '08:45', minute: 45 }, { every: 'day', at: '08:45' }],
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', { every: 'weekday', days: ['MO', 'TU', 'WE', 'TH', 'FR'], time: '09:00', minute: 0 }, { every: 'weekday', at: '09:00' }],
    ['FREQ=WEEKLY;BYDAY=TH,MO;BYHOUR=21;BYMINUTE=0', { every: 'week', days: ['MO', 'TH'], time: '21:00', minute: 0 }, { every: 'week', at: '21:00', on: 'mo, th' }],
    ['FREQ=HOURLY;BYMINUTE=30', { every: 'hour', days: ['SA'], time: '09:00', minute: 30 }, { every: 'hour', at: ':30' }],
  ]
  for (const [rrule, form, sent] of cases) {
    assert.deepEqual(repeatFormOf(repeat(rrule), 'SA'), form, rrule)
    assert.deepEqual(repeatRequestOf(form, 'fresh', '  List the new roles.  '), { ...sent, chat: 'fresh', prompt: 'List the new roles.' }, rrule)
  }
  assert.deepEqual(repeatFormOf(null, 'TU'), { every: 'day', days: ['TU'], time: '09:00', minute: 0 }, 'a task that does not repeat starts at every day, 9:00 AM')
  for (const rrule of ['FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0', 'FREQ=DAILY;INTERVAL=2;BYHOUR=9;BYMINUTE=0', 'FREQ=DAILY;BYHOUR=9,17;BYMINUTE=0']) {
    assert.equal(repeatFormOf(repeat(rrule), 'SA').every, null, `${rrule} is one the choices can't show`)
  }
  assert.equal(repeatFormOf(repeat('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=7;BYMINUTE=15'), 'SA').time, '07:15', 'its time stays for the time field')
  assert.equal(weekDayAt(NOW, SINGAPORE), 'SA')
  assert.equal(weekDayAt(sgt('2026-12-14T07:00:00'), SINGAPORE), 'MO', "the day on the home clock: still Sunday in London")
})

test("a channel's check-in shows as days and a time, and goes back as a rule: daily when every day is picked", () => {
  assert.deepEqual(checkInFormOf(repeat('FREQ=DAILY;BYHOUR=8;BYMINUTE=0')), { days: ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'], time: '08:00' })
  assert.deepEqual(checkInFormOf(repeat('FREQ=WEEKLY;BYDAY=FR,MO;BYHOUR=7;BYMINUTE=30')), { days: ['MO', 'FR'], time: '07:30' })
  assert.equal(checkInFormOf(repeat('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=8;BYMINUTE=0')), null)
  assert.equal(checkInFormOf({ kind: 'once', atIso: sgtIso('2026-12-14T08:00:00') }), null)
  assert.deepEqual(checkInRuleOf({ days: ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'], time: '08:00' }), repeat('FREQ=DAILY;BYHOUR=8;BYMINUTE=0'))
  assert.deepEqual(checkInRuleOf({ days: ['FR', 'MO'], time: '07:30' }), repeat('FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=7;BYMINUTE=30'))
})

test('runs read newest first with their number, when they were due, their state in its colour, and why one went wrong', () => {
  const run = (number, wall, fields = {}) => ({
    id: `run-${String(number)}`, scheduleId: 'sch-1', occurrenceIso: sgtIso(wall), trigger: 'schedule', number, status: 'finished', reason: '',
    threadId: `claude-run-${String(number)}`, turnId: null, delivery: null, deadlineIso: sgtIso(wall), createdAtIso: sgtIso(wall), startedAtIso: sgtIso(wall), finishedAtIso: null,
    ...fields,
  })
  const runs = [
    run(1, '2026-12-01T08:45:00', { status: 'missed', reason: "CodexUI wasn't running in time to start it.", threadId: null, startedAtIso: null }),
    run(2, '2026-12-11T08:45:00'),
    run(3, '2026-12-12T08:45:00', { status: 'failed', reason: "Claude isn't signed in on this computer. Sign in under Accounts, then try again." }),
    run(4, '2026-12-12T11:58:00', { trigger: 'manual', status: 'waiting', delivery: { state: 'waiting', attempts: 0, lastError: '' }, startedAtIso: null }),
    { ...run(9, '2026-12-12T08:00:00'), scheduleId: 'sch-other' },
  ]
  const views = runViews(runs, 'sch-1', NOW, SINGAPORE)
  assert.deepEqual(views.map((view) => [view.label, view.when, view.state, view.tone, view.reason, view.manual, view.open]), [
    ['Run 4', 'Today 11:58 AM', 'Waiting for its chat', 'attention', '', true, true],
    ['Run 3', 'Today 8:45 AM', 'Failed', 'danger', "Claude isn't signed in on this computer. Sign in under Accounts, then try again.", false, false],
    ['Run 2', 'Yesterday 8:45 AM', 'Finished', 'ready', '', false, false],
    ['Run 1', 'Tue 1 Dec, 8:45 AM', 'Missed', 'quiet', "CodexUI wasn't running in time to start it.", false, false],
  ])
  assert.deepEqual(views.map((view) => view.threadId), ['claude-run-4', 'claude-run-3', 'claude-run-2', null], 'each run links its chat, once it has one')
  assert.equal(runViews(runs, 'sch-1', NOW, SINGAPORE, 2).length, 2)
  assert.equal(latestRun(runs, 'sch-1').number, 4)
  assert.equal(latestRun(runs, 'sch-none'), null)
  assert.deepEqual(runViews([{ ...runs[1], number: 0 }], 'sch-1', NOW, SINGAPORE)[0].label, 'A run', 'one from before runs were numbered')
})

test('the Tasks screen reads each switched-on repeat with a run to come, and when it last ran', () => {
  const schedule = (id, todoId, fields = {}) => ({
    id, owner: { kind: 'task', todoId }, rule: repeat('FREQ=DAILY;BYHOUR=8;BYMINUTE=45'), ruleStartIso: sgtIso('2026-12-01T00:00:00'), enabled: true,
    enabledAtIso: sgtIso('2026-12-01T00:00:00'), chat: 'same', prompt: null, effort: null, notify: 'always', createdAtIso: sgtIso('2026-12-01T00:00:00'), updatedAtIso: sgtIso('2026-12-01T00:00:00'),
    ...fields,
  })
  const snapshot = {
    settings: { chatOffers: false },
    timeZone: SINGAPORE,
    schedules: [
      schedule('sch-radar', 'td-radar'),
      schedule('sch-off', 'td-off', { enabled: false }),
      schedule('sch-done', 'td-done', { rule: repeat('FREQ=DAILY;COUNT=1;BYHOUR=9;BYMINUTE=0') }),
      { ...schedule('sch-check-in', ''), owner: { kind: 'checkIn', channelId: 'everything' } },
    ],
    runs: [{ id: 'run-1', scheduleId: 'sch-radar', occurrenceIso: sgtIso('2026-12-12T08:45:00'), trigger: 'schedule', number: 3, status: 'finished', startedAtIso: sgtIso('2026-12-12T08:46:00') }],
    nextRuns: { 'sch-radar': sgtIso('2026-12-13T08:45:00'), 'sch-check-in': sgtIso('2026-12-13T08:45:00') },
  }
  assert.deepEqual([...repeatTimings(snapshot)], [
    ['td-radar', { when: 'daily at 8:45 AM', nextAtIso: sgtIso('2026-12-13T08:45:00'), lastRunAtIso: sgtIso('2026-12-12T08:46:00'), failure: null }],
  ], 'one off, one that never runs again and a check-in are not repeating tasks')
  assert.deepEqual([...repeatTimings(null)], [])

  // Its newest run failed to start: the reason, in plain words; an older failure is forgotten once a run goes.
  const failed = (number, reason) => ({ id: `run-${String(number)}`, scheduleId: 'sch-radar', occurrenceIso: sgtIso(`2026-12-1${String(number)}T08:45:00`), trigger: 'schedule', number, status: 'failed', reason, startedAtIso: null })
  const withRuns = (runs) => repeatTimings({ ...snapshot, runs }).get('td-radar')
  assert.deepEqual(withRuns([snapshot.runs[0], failed(4, 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}')]), {
    when: 'daily at 8:45 AM', nextAtIso: sgtIso('2026-12-13T08:45:00'), lastRunAtIso: sgtIso('2026-12-14T08:45:00'), failure: 'Claude was too busy to answer (error 529). Try again in a minute.',
  })
  assert.equal(withRuns([failed(2, 'its chat could not start: Claude is not connected.'), { ...snapshot.runs[0], number: 3 }]).failure, null)
})

test('times read from where now is, on the home clock', () => {
  const at = (wall) => dayClockWords(sgtIso(wall), NOW, SINGAPORE)
  assert.deepEqual(
    [at('2026-12-12T21:00:00'), at('2026-12-13T08:45:00'), at('2026-12-11T08:45:00'), at('2026-12-14T09:00:00'), at('2026-12-18T18:00:00'), at('2026-12-19T09:00:00'), at('2026-12-05T09:00:00')],
    ['today 9:00 PM', 'tomorrow 8:45 AM', 'yesterday 8:45 AM', 'Mon 9:00 AM', 'Fri 6:00 PM', 'Sat 19 Dec, 9:00 AM', 'Sat 5 Dec, 9:00 AM'],
    'six days either side by their weekday; a week away, which would read as today, by the date',
  )
  assert.equal(dayClockWords(sgtIso('2026-12-13T07:30:00'), NOW, 'Europe/London'), 'today 11:30 PM', "London's clock: still Saturday there")
  assert.deepEqual([daysFromToday(sgtIso('2026-12-12T23:59:00'), NOW, SINGAPORE), daysFromToday(sgtIso('2026-12-13T00:00:00'), NOW, SINGAPORE)], [0, 1])
})

test("a repeat's next run says only what its rule's words don't: the day unless today, the time unless named", () => {
  const next = (wall, when) => nextRunWords(sgtIso(wall), NOW, SINGAPORE, when)
  assert.deepEqual([
    next('2026-12-13T08:45:00', 'daily at 8:45 AM'),
    next('2026-12-12T21:00:00', 'daily at 9:00 PM'),
    next('2026-12-12T12:30:00', 'every hour at :30'),
    next('2026-12-13T00:30:00', 'every hour at :30'),
    next('2026-12-14T09:00:00', 'every weekday at 9:00 AM'),
    next('2026-12-14T09:00:00', 'every Monday and Thursday at 9:00 AM'),
    next('2027-01-01T09:00:00', 'by the rule FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0'),
    next('2026-12-21T09:00:00', 'every Monday at 9:00 AM'),
  ], ['tomorrow', 'today', '12:30 PM', 'tomorrow 12:30 AM', 'Mon', 'Mon', 'Fri 1 Jan, 9:00 AM', 'Mon 21 Dec'])
})
