import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import test from 'node:test'
import { build } from 'esbuild'

/** The module's bundled code as a data: URL, so a worker can load it too. */
async function bundleUrl(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
}

const RULES_URL = await bundleUrl('../src/server/scheduleRules.ts')
const loadModule = () => import(RULES_URL)

const {
  CHECK_IN_GRACE_MS,
  ScheduleRuleError,
  TASK_GRACE_MS,
  checkNewRule,
  dueOccurrence,
  fromFloating,
  nextOccurrenceIso,
  toFloating,
} = await loadModule()

const SINGAPORE = 'Asia/Singapore'
const NEW_YORK = 'America/New_York'
const HOUR = 60 * 60 * 1000
const daily0845 = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }
/** Started the day before, at 07:00 in Singapore. */
const singaporeFrame = { timeZone: SINGAPORE, startIso: '2026-12-10T23:00:00.000Z' }
/** 08:45 in Singapore on 12 Dec 2026. */
const OCCURRENCE = '2026-12-12T00:45:00.000Z'
const after = (iso, ms) => new Date(Date.parse(iso) + ms)

test('dueOccurrence: an occurrence late by less than the grace runs; one late by the grace or more is missed', () => {
  const rows = [
    // [label, now, lastClaimed, grace, expected]
    ['on time', after(OCCURRENCE, 0), '2026-12-11T00:45:00.000Z', TASK_GRACE_MS, { kind: 'run', occurrenceIso: OCCURRENCE, deadlineIso: '2026-12-12T04:45:00.000Z' }],
    ['a task 3 h 59 m late', after(OCCURRENCE, 4 * HOUR - 60_000), '2026-12-11T00:45:00.000Z', TASK_GRACE_MS, { kind: 'run', occurrenceIso: OCCURRENCE, deadlineIso: '2026-12-12T04:45:00.000Z' }],
    ['a task 4 h late', after(OCCURRENCE, 4 * HOUR), '2026-12-11T00:45:00.000Z', TASK_GRACE_MS, { kind: 'missed', occurrenceIso: OCCURRENCE }],
    ['a check-in 1 h 59 m late', after(OCCURRENCE, 2 * HOUR - 60_000), null, CHECK_IN_GRACE_MS, { kind: 'run', occurrenceIso: OCCURRENCE, deadlineIso: '2026-12-12T02:45:00.000Z' }],
    ['a check-in 2 h late', after(OCCURRENCE, 2 * HOUR), null, CHECK_IN_GRACE_MS, { kind: 'missed', occurrenceIso: OCCURRENCE }],
    ['already claimed', after(OCCURRENCE, HOUR), OCCURRENCE, TASK_GRACE_MS, { kind: 'none', nextIso: '2026-12-13T00:45:00.000Z' }],
    ['a minute early', after(OCCURRENCE, -60_000), '2026-12-11T00:45:00.000Z', TASK_GRACE_MS, { kind: 'none', nextIso: OCCURRENCE }],
  ]
  for (const [label, now, lastClaimed, grace, expected] of rows) {
    assert.deepEqual(dueOccurrence(daily0845, now, lastClaimed, grace, singaporeFrame), expected, label)
  }
})

test('dueOccurrence: a server that was off for days runs the newest occurrence once, or records one miss', () => {
  const threeDaysBefore = '2026-12-09T00:45:00.000Z'
  const frame = { timeZone: SINGAPORE, startIso: '2026-12-01T00:00:00.000Z' }
  assert.deepEqual(dueOccurrence(daily0845, after(OCCURRENCE, HOUR), threeDaysBefore, TASK_GRACE_MS, frame), { kind: 'run', occurrenceIso: OCCURRENCE, deadlineIso: '2026-12-12T04:45:00.000Z' })
  assert.deepEqual(dueOccurrence(daily0845, after(OCCURRENCE, 10 * HOUR), threeDaysBefore, TASK_GRACE_MS, frame), { kind: 'missed', occurrenceIso: OCCURRENCE })
  // Once that miss is recorded, nothing is due until the next morning.
  assert.deepEqual(dueOccurrence(daily0845, after(OCCURRENCE, 10 * HOUR), OCCURRENCE, TASK_GRACE_MS, frame), { kind: 'none', nextIso: '2026-12-13T00:45:00.000Z' })
})

test('dueOccurrence: hourly rules get 30 minutes, whatever the grace', () => {
  const hourly = { kind: 'repeat', rrule: 'FREQ=HOURLY;BYMINUTE=0' }
  const ten = '2026-12-12T02:00:00.000Z'
  assert.deepEqual(dueOccurrence(hourly, after(ten, 29 * 60_000), '2026-12-12T01:00:00.000Z', TASK_GRACE_MS, singaporeFrame), { kind: 'run', occurrenceIso: ten, deadlineIso: '2026-12-12T02:30:00.000Z' })
  assert.deepEqual(dueOccurrence(hourly, after(ten, 30 * 60_000), '2026-12-12T01:00:00.000Z', TASK_GRACE_MS, singaporeFrame), { kind: 'missed', occurrenceIso: ten })
  // Three unclaimed hours: only the newest one runs.
  assert.deepEqual(dueOccurrence(hourly, after(ten, 10 * 60_000), '2026-12-11T23:00:00.000Z', TASK_GRACE_MS, singaporeFrame), { kind: 'run', occurrenceIso: ten, deadlineIso: '2026-12-12T02:30:00.000Z' })
})

test('dueOccurrence: COUNT=1 and once rules run once, then never again', () => {
  const frame = { timeZone: SINGAPORE, startIso: '2026-12-12T00:00:00.000Z' }
  const nine = '2026-12-12T01:00:00.000Z'
  for (const rule of [{ kind: 'repeat', rrule: 'FREQ=DAILY;COUNT=1;BYHOUR=9;BYMINUTE=0' }, { kind: 'once', atIso: nine }]) {
    const label = JSON.stringify(rule)
    assert.deepEqual(dueOccurrence(rule, after(nine, -HOUR / 2), null, TASK_GRACE_MS, frame), { kind: 'none', nextIso: nine }, label)
    assert.deepEqual(dueOccurrence(rule, new Date(nine), null, TASK_GRACE_MS, frame), { kind: 'run', occurrenceIso: nine, deadlineIso: '2026-12-12T05:00:00.000Z' }, label)
    assert.deepEqual(dueOccurrence(rule, after(nine, 5 * HOUR), null, TASK_GRACE_MS, frame), { kind: 'missed', occurrenceIso: nine }, label)
    assert.deepEqual(dueOccurrence(rule, after(nine, 30 * 24 * HOUR), nine, TASK_GRACE_MS, frame), { kind: 'none', nextIso: null }, label)
  }
})

test('dueOccurrence: a rule starts on the minute after its start, so a new schedule does not fire at once', () => {
  const rule = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=45' }
  // Made at 08:45:30: the first run is the next morning, on the whole minute.
  const frame = { timeZone: SINGAPORE, startIso: '2026-12-12T00:45:30.000Z' }
  assert.deepEqual(dueOccurrence(rule, new Date('2026-12-12T00:45:40.000Z'), null, TASK_GRACE_MS, frame), { kind: 'none', nextIso: '2026-12-13T00:45:00.000Z' })
})

test('Singapore keeps one offset all year; New York rules keep their wall-clock time across daylight saving', () => {
  const sgt = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' }
  for (const [now, next] of [['2026-03-07T12:00:00.000Z', '2026-03-08T01:00:00.000Z'], ['2026-07-07T12:00:00.000Z', '2026-07-08T01:00:00.000Z']]) {
    assert.equal(dueOccurrence(sgt, new Date(now), now, TASK_GRACE_MS, { timeZone: SINGAPORE, startIso: '2026-01-01T00:00:00.000Z' }).nextIso, next)
  }
  const frame = { timeZone: NEW_YORK, startIso: '2026-01-01T00:00:00.000Z' }
  const nineEachDay = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' }
  const nextAfter = (iso) => dueOccurrence(nineEachDay, new Date(iso), iso, TASK_GRACE_MS, frame).nextIso
  assert.equal(nextAfter('2026-03-07T15:00:00.000Z'), '2026-03-08T13:00:00.000Z', '09:00 EDT, the morning clocks go forward')
  assert.equal(nextAfter('2026-03-06T15:00:00.000Z'), '2026-03-07T14:00:00.000Z', '09:00 EST, the day before')
  assert.equal(nextAfter('2026-10-31T14:00:00.000Z'), '2026-11-01T14:00:00.000Z', '09:00 EST, the morning clocks go back')
  // 02:30 does not exist on 8 Mar: it moves forward to 03:30 EDT. 01:30 happens twice on 1 Nov: the first one.
  assert.equal(dueOccurrence({ kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=30' }, new Date('2026-03-08T05:00:00.000Z'), '2026-03-08T05:00:00.000Z', TASK_GRACE_MS, frame).nextIso, '2026-03-08T07:30:00.000Z')
  assert.equal(dueOccurrence({ kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=1;BYMINUTE=30' }, new Date('2026-11-01T04:00:00.000Z'), '2026-11-01T04:00:00.000Z', TASK_GRACE_MS, frame).nextIso, '2026-11-01T05:30:00.000Z')
  // Floating times round-trip outside the changes.
  const instant = new Date('2026-07-04T16:00:00.000Z')
  assert.equal(toFloating(instant, NEW_YORK).toISOString(), '2026-07-04T12:00:00.000Z')
  assert.equal(fromFloating(toFloating(instant, NEW_YORK), NEW_YORK).toISOString(), instant.toISOString())
})

test('checkNewRule rejects rules that run less than an hour apart, and rules it cannot read', () => {
  const now = new Date('2026-12-12T01:00:00.000Z')
  const rejected = [
    ['FREQ=MINUTELY', 'Runs must be at least an hour apart.'],
    ['FREQ=MINUTELY;INTERVAL=30', 'Runs must be at least an hour apart.'],
    ['FREQ=SECONDLY', 'Runs must be at least an hour apart.'],
    ['FREQ=HOURLY;BYMINUTE=0,30', 'Runs must be at least an hour apart.'],
    ['FREQ=DAILY;BYHOUR=9;BYMINUTE=0,15', 'Runs must be at least an hour apart.'],
    ['FREQ=WEEKLY;BYDAY=MO;BYHOUR=9,10;BYMINUTE=0,59', 'Runs must be at least an hour apart.'],
    ['FREQ=DAILY;UNTIL=20200101T000000Z', 'The rule never runs again.'],
    ['BYHOUR=9', 'The RRULE needs a FREQ, such as FREQ=DAILY.'],
    ['FREQ=DAILY\nDTSTART:20200101T000000Z', 'A repeat needs an RRULE such as FREQ=DAILY;BYHOUR=9;BYMINUTE=0.'],
    ['', 'A repeat needs an RRULE such as FREQ=DAILY;BYHOUR=9;BYMINUTE=0.'],
  ]
  for (const [rrule, message] of rejected) {
    assert.throws(() => checkNewRule({ kind: 'repeat', rrule }, SINGAPORE, now), (error) => error instanceof ScheduleRuleError && error.message === message, rrule)
  }
  assert.throws(() => checkNewRule({ kind: 'repeat', rrule: 'FREQ=DAILY;FOO=1' }, SINGAPORE, now), /does not parse/u)
  assert.throws(() => checkNewRule({ kind: 'once', atIso: '2026-12-12T00:59:00.000Z' }, SINGAPORE, now), /passed/u)
  assert.throws(() => checkNewRule({ kind: 'once', atIso: 'tomorrow' }, SINGAPORE, now), /date and time/u)
  assert.throws(() => checkNewRule({ kind: 'cron', rrule: 'FREQ=DAILY' }, SINGAPORE, now), /kind/u)
})

test('checkNewRule accepts hourly and slower rules, normalized; stored legacy jobs still run every minute', () => {
  const now = new Date('2026-12-12T01:00:00.000Z')
  for (const [input, rrule] of [
    ['FREQ=HOURLY', 'FREQ=HOURLY'],
    ['rrule:freq=hourly;byminute=15', 'FREQ=HOURLY;BYMINUTE=15'],
    ['FREQ=MINUTELY;INTERVAL=60', 'FREQ=MINUTELY;INTERVAL=60'],
    ['FREQ=DAILY;BYHOUR=9,10;BYMINUTE=0', 'FREQ=DAILY;BYHOUR=9,10;BYMINUTE=0'],
    ['FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=8;BYMINUTE=45', 'FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=8;BYMINUTE=45'],
    ['FREQ=DAILY;COUNT=1;BYHOUR=9;BYMINUTE=0', 'FREQ=DAILY;COUNT=1;BYHOUR=9;BYMINUTE=0'],
  ]) {
    assert.deepEqual(checkNewRule({ kind: 'repeat', rrule: input }, SINGAPORE, now), { kind: 'repeat', rrule }, input)
  }
  assert.deepEqual(checkNewRule({ kind: 'once', atIso: '2026-12-24T09:00:00+08:00' }, SINGAPORE, now), { kind: 'once', atIso: '2026-12-24T01:00:00.000Z' })
  // The legacy path never applies the minimum.
  assert.equal(nextOccurrenceIso('FREQ=MINUTELY;INTERVAL=5', new Date('2026-12-12T01:02:00.000Z'), '2026-12-12T01:00:00.000Z', SINGAPORE), '2026-12-12T01:05:00.000Z')
})

// ── Searches that end ───────────────────────────────────────────────────

/**
 * Runs one call of the module in a worker and answers what it returned or threw, or 'hung' when it
 * had not answered after `ms`: rrule loops for ever on some rules, which would stop the test runner.
 */
function inWorker(call, args, ms = 5_000) {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    import(workerData.url).then((rules) => {
      try {
        parentPort.postMessage({ value: rules[workerData.call](...workerData.args.map((arg) => arg && arg.$date ? new Date(arg.$date) : arg)) })
      } catch (error) {
        parentPort.postMessage({ threw: error.message, ruleError: error instanceof rules.ScheduleRuleError })
      }
    })
  `, { eval: true, workerData: { url: RULES_URL, call, args: args.map((arg) => arg instanceof Date ? { $date: arg.toISOString() } : arg) } })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      void worker.terminate()
      resolve('hung')
    }, ms)
    worker.once('message', (message) => {
      clearTimeout(timer)
      void worker.terminate()
      resolve(message)
    })
    worker.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

test('checkNewRule refuses, without hanging, rules whose time rrule would search for ever', async () => {
  // 01:00 in Singapore: an odd hour.
  const now = new Date('2026-12-11T17:00:00.000Z')
  const rows = [
    ['FREQ=HOURLY;INTERVAL=2;BYHOUR=10', 'Every 2 hours from 01:00, the rule never reaches BYHOUR=10.'],
    ['FREQ=HOURLY;BYHOUR=24', 'BYHOUR takes whole numbers from 0 to 23.'],
    ['FREQ=DAILY;BYHOUR=9;BYMINUTE=60', 'BYMINUTE takes whole numbers from 0 to 59.'],
    ['FREQ=MINUTELY;INTERVAL=120;BYMINUTE=30', 'Set BYHOUR, BYMINUTE and BYSECOND on FREQ=HOURLY or a longer FREQ, such as FREQ=HOURLY;BYMINUTE=30.'],
    ['FREQ=MINUTELY;INTERVAL=120;BYHOUR=9', 'Set BYHOUR, BYMINUTE and BYSECOND on FREQ=HOURLY or a longer FREQ, such as FREQ=HOURLY;BYMINUTE=30.'],
  ]
  for (const [rrule, message] of rows) {
    assert.deepEqual(await inWorker('checkNewRule', [{ kind: 'repeat', rrule }, SINGAPORE, now]), { threw: message, ruleError: true }, rrule)
  }
  // From an odd hour, every other hour reaches 09:00 and 23:00.
  assert.deepEqual(checkNewRule({ kind: 'repeat', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=9,23;BYMINUTE=0' }, SINGAPORE, now), { kind: 'repeat', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=9,23;BYMINUTE=0' })
})

test('dueOccurrence throws rather than hangs on a stored rule whose start never reaches its BYHOUR', async () => {
  const rule = { kind: 'repeat', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=9;BYMINUTE=0' }
  // Made at 01:00 in Singapore it reaches 09:00; read on Tokyo's clock it starts at 02:00 and never does.
  const startIso = '2026-12-11T17:00:00.000Z'
  const now = new Date('2026-12-12T03:00:00.000Z')
  assert.deepEqual(await inWorker('dueOccurrence', [rule, now, null, TASK_GRACE_MS, { timeZone: SINGAPORE, startIso }]), {
    value: { kind: 'run', occurrenceIso: '2026-12-12T01:00:00.000Z', deadlineIso: '2026-12-12T05:00:00.000Z' },
  })
  assert.deepEqual(await inWorker('dueOccurrence', [rule, now, null, TASK_GRACE_MS, { timeZone: 'Asia/Tokyo', startIso }]), {
    threw: 'Every 2 hours from 02:00, the rule never reaches BYHOUR=9.',
    ruleError: true,
  })
})

test('checkNewRule answers quickly for rules that never run, which rrule would search to the year 9999', () => {
  const now = new Date('2026-12-12T01:00:00.000Z')
  for (const rrule of [
    'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=WEEKLY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=DAILY;INTERVAL=2;BYMONTH=4;BYMONTHDAY=31',
    'FREQ=DAILY;INTERVAL=7;BYDAY=FR',
    'FREQ=HOURLY;INTERVAL=168;BYDAY=FR',
    'FREQ=MINUTELY;INTERVAL=90;BYMONTH=2;BYMONTHDAY=30',
  ]) {
    const started = performance.now()
    assert.throws(() => checkNewRule({ kind: 'repeat', rrule }, SINGAPORE, now), (error) => error instanceof ScheduleRuleError && error.message === 'The rule never runs again.', rrule)
    assert.ok(performance.now() - started < 400, `${rrule} took ${(performance.now() - started).toFixed(0)} ms`)
  }
  // Rules that run rarely are still checked quickly, and taken.
  for (const rrule of ['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYHOUR=9;BYMINUTE=0', 'FREQ=YEARLY;INTERVAL=10;BYMONTH=1;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0', 'FREQ=DAILY;INTERVAL=7;BYDAY=SA;BYHOUR=9;BYMINUTE=0']) {
    const started = performance.now()
    assert.equal(checkNewRule({ kind: 'repeat', rrule }, SINGAPORE, now).rrule, rrule)
    assert.ok(performance.now() - started < 400, `${rrule} took ${(performance.now() - started).toFixed(0)} ms`)
  }
})

test('dueOccurrence from an anchor, the last claimed occurrence, gives what a search from the start gives', () => {
  const rules = [
    'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    'FREQ=DAILY',
    'FREQ=HOURLY;INTERVAL=3',
    'FREQ=HOURLY;INTERVAL=5;BYMINUTE=15',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;BYHOUR=8;BYMINUTE=30',
    'FREQ=MONTHLY;BYMONTHDAY=31;BYHOUR=7;BYMINUTE=0',
    'FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1;BYHOUR=18;BYMINUTE=0',
    'FREQ=DAILY;INTERVAL=2;BYHOUR=2;BYMINUTE=30',
    'FREQ=MINUTELY;INTERVAL=90',
    'FREQ=DAILY;COUNT=40;BYHOUR=9;BYMINUTE=0',
  ]
  // Late enough in the year to cross both of New York's daylight-saving changes.
  const nows = ['2025-03-09T12:00:00.000Z', '2025-06-17T03:20:00.000Z', '2025-11-02T09:10:00.000Z', '2025-12-30T23:59:00.000Z']
  let compared = 0
  for (const timeZone of [SINGAPORE, NEW_YORK]) {
    const frame = { timeZone, startIso: '2025-01-05T13:17:20.000Z' }
    for (const rrule of rules) {
      const rule = { kind: 'repeat', rrule }
      for (const nowIso of nows) {
        // The occurrence the scheduler last claimed: the newest by now, as a search from the start finds it.
        const claimed = dueOccurrence(rule, new Date(nowIso), null, TASK_GRACE_MS, frame)
        if (claimed.kind === 'none') continue
        for (const laterMs of [0, 20 * 60_000, 3 * HOUR, 26 * HOUR, 40 * 24 * HOUR]) {
          const later = after(nowIso, laterMs)
          const fromStart = dueOccurrence(rule, later, claimed.occurrenceIso, TASK_GRACE_MS, frame)
          const fromAnchor = dueOccurrence(rule, later, claimed.occurrenceIso, TASK_GRACE_MS, { ...frame, anchorIso: claimed.occurrenceIso })
          assert.deepEqual(fromAnchor, fromStart, `${timeZone} ${rrule} claimed ${claimed.occurrenceIso}, at ${later.toISOString()}`)
          compared += 1
        }
      }
    }
  }
  // A rule that takes its time of day from its start, 02:30 in New York: on 9 Mar that time does not
  // exist and the run moves to 03:30. Searching from that run would move every later run to 03:30.
  const frame = { timeZone: NEW_YORK, startIso: '2025-01-05T07:30:00.000Z' }
  const rule = { kind: 'repeat', rrule: 'FREQ=DAILY' }
  const claimed = dueOccurrence(rule, new Date('2025-03-09T08:00:00.000Z'), null, TASK_GRACE_MS, frame)
  assert.equal(claimed.occurrenceIso, '2025-03-09T07:30:00.000Z', '03:30 EDT')
  for (const laterMs of [HOUR, 22 * HOUR, 23 * HOUR, 48 * HOUR]) {
    const later = after('2025-03-09T08:00:00.000Z', laterMs)
    const fromStart = dueOccurrence(rule, later, claimed.occurrenceIso, TASK_GRACE_MS, frame)
    assert.deepEqual(dueOccurrence(rule, later, claimed.occurrenceIso, TASK_GRACE_MS, { ...frame, anchorIso: claimed.occurrenceIso }), fromStart, later.toISOString())
    compared += 1
  }
  assert.equal(dueOccurrence(rule, after('2025-03-09T08:00:00.000Z', HOUR), claimed.occurrenceIso, TASK_GRACE_MS, { ...frame, anchorIso: claimed.occurrenceIso }).nextIso, '2025-03-10T06:30:00.000Z', '02:30 EDT the next day')
  assert.ok(compared > 300, `compared ${String(compared)}`)
})

test('a due check from the last claim stays quick for a five-year-old hourly rule', () => {
  const rule = { kind: 'repeat', rrule: 'FREQ=HOURLY;BYMINUTE=0' }
  const frame = { timeZone: SINGAPORE, startIso: '2021-12-12T00:00:00.000Z' }
  const claimedIso = '2026-12-12T01:00:00.000Z'
  const now = new Date('2026-12-12T01:30:00.000Z')
  const expected = { kind: 'none', nextIso: '2026-12-12T02:00:00.000Z' }
  let started = performance.now()
  assert.deepEqual(dueOccurrence(rule, now, claimedIso, TASK_GRACE_MS, frame), expected)
  const fromStartMs = performance.now() - started
  started = performance.now()
  for (let index = 0; index < 20; index += 1) assert.deepEqual(dueOccurrence(rule, now, claimedIso, TASK_GRACE_MS, { ...frame, anchorIso: claimedIso }), expected)
  const fromAnchorMs = (performance.now() - started) / 20
  assert.ok(fromAnchorMs < 10 && fromAnchorMs * 5 < fromStartMs, `from the anchor ${fromAnchorMs.toFixed(2)} ms, from the start ${fromStartMs.toFixed(1)} ms`)
})
