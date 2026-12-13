import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  ScheduleStore,
  ScheduleRequestError,
  MAX_SETTLED_RUNS,
  parseNewSchedule,
  applySchedulePatch,
  applySettingsPatch,
  addSchedule,
  applyDefaultOnce,
  removeSchedules,
  claimRun,
  latestClaims,
  pruneRuns,
  emptySchedulesState,
  snapshotOf,
} = await loadModule('../src/server/schedules.ts')

const SINGAPORE = 'Asia/Singapore'
/** 08:30 on Monday 14 Dec 2026 in Singapore. */
const NOW = new Date('2026-12-14T00:30:00.000Z')
const context = { timeZone: SINGAPORE, now: NOW }
const DAILY = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' }
const TASK = { kind: 'task', todoId: 'todo-1' }
const CHECK_IN = { kind: 'checkIn', channelId: 'ch_0123456789ab' }

async function tempStore(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-schedules-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'codexui-schedules.json')
  return { directory, path, store: new ScheduleStore({ stateFilePath: path }) }
}

/** A settled run of a schedule, for an occurrence `hour` hours into 2026. */
function settledRun(scheduleId, hour, fields = {}) {
  const occurrenceIso = new Date(Date.parse('2026-01-01T00:00:00.000Z') + hour * 3_600_000).toISOString()
  return {
    id: `run_${scheduleId}_${String(hour)}`,
    scheduleId,
    occurrenceIso,
    trigger: 'schedule',
    number: 1,
    status: 'finished',
    reason: '',
    threadId: null,
    turnId: null,
    delivery: null,
    deadlineIso: occurrenceIso,
    createdAtIso: occurrenceIso,
    startedAtIso: occurrenceIso,
    finishedAtIso: occurrenceIso,
    ...fields,
  }
}

test('with no file the state is empty, chat offers off; a change is written atomically, mode 600', async (t) => {
  const { store, path, directory } = await tempStore(t)
  assert.deepEqual(snapshotOf(await store.read()), { settings: { chatOffers: false }, schedules: [], runs: [] })
  assert.equal(await store.change(() => null), null, 'a change that changes nothing saves nothing')
  assert.deepEqual(await readdir(directory), [])

  const schedule = parseNewSchedule({ owner: TASK, rule: DAILY }, context)
  await store.change((state) => ({ state: addSchedule(state, schedule), result: null }))
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(directory), ['codexui-schedules.json'], 'no temporary file is left behind')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual([saved.version, Object.keys(saved)], [1, ['version', 'settings', 'schedules', 'runs', 'daily', 'defaultsApplied']])
  assert.deepEqual((await store.read()).schedules, [schedule])
})

test('a new schedule: its rule is checked and takes effect now; task repeats start on, check-ins off', () => {
  const repeat = parseNewSchedule({ owner: { kind: 'task', todoId: ' todo-1 ' }, rule: { kind: 'repeat', rrule: 'rrule:freq=daily;byhour=9;byminute=0' } }, context)
  assert.match(repeat.id, /^sch_[0-9a-f]{12}$/u)
  assert.deepEqual({ ...repeat, id: '' }, {
    id: '',
    owner: TASK,
    rule: DAILY,
    ruleStartIso: NOW.toISOString(),
    enabled: true,
    enabledAtIso: NOW.toISOString(),
    chat: 'same',
    prompt: null,
    effort: null,
    notify: 'always',
    atQuietHoursEnd: false,
    createdAtIso: NOW.toISOString(),
    updatedAtIso: NOW.toISOString(),
  })
  assert.equal(parseNewSchedule({ owner: CHECK_IN, rule: DAILY }, context).enabled, false, 'check-ins start switched off')
  assert.equal(parseNewSchedule({ owner: CHECK_IN, rule: DAILY, atQuietHoursEnd: true }, context).atQuietHoursEnd, true, 'a check-in may come when quiet hours end')
  const fresh = parseNewSchedule({ owner: TASK, rule: DAILY, chat: 'fresh', effort: 'low', prompt: '  Check the boards.  ', notify: 'failure', enabled: false }, context)
  assert.deepEqual([fresh.chat, fresh.effort, fresh.prompt, fresh.notify, fresh.enabled], ['fresh', 'low', 'Check the boards.', 'failure', false])
})

test('a new schedule is refused, saying why, when its fields do not fit', () => {
  const rows = [
    [{ owner: { kind: 'task' }, rule: DAILY }, 'owner is { kind: "task", todoId } or { kind: "checkIn", channelId }.'],
    [{ owner: TASK, rule: { kind: 'repeat', rrule: 'FREQ=MINUTELY' } }, 'Runs must be at least an hour apart.'],
    [{ owner: TASK, rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30' } }, 'The rule never runs again.'],
    [{ owner: TASK, rule: { kind: 'once', atIso: '2026-12-13T00:00:00Z' } }, 'That time has passed.'],
    [{ owner: CHECK_IN, rule: DAILY, chat: 'fresh' }, 'A check-in runs in its channel\'s chat: chat is "same".'],
    [{ owner: TASK, rule: DAILY, effort: 'low' }, 'effort is for fresh chats only: a chat that exists keeps its own.'],
    [{ owner: TASK, rule: DAILY, chat: 'fresh', effort: 'extreme' }, 'effort is one of none, minimal, low, medium, high, xhigh, max, ultra, or null.'],
    [{ owner: TASK, rule: DAILY, chat: 'sometimes' }, 'chat is "same" or "fresh".'],
    [{ owner: TASK, rule: DAILY, notify: 'sometimes' }, 'notify is one of always, failure, never.'],
    [{ owner: TASK, rule: DAILY, prompt: 'x'.repeat(4001) }, 'prompt is longer than 4000 characters.'],
    [{ owner: TASK, rule: DAILY, enabled: 'yes' }, 'enabled is true or false.'],
    [{ owner: TASK, rule: DAILY, atQuietHoursEnd: true }, 'Only a check-in comes when quiet hours end: atQuietHoursEnd is for check-ins.'],
    [{ owner: CHECK_IN, rule: DAILY, atQuietHoursEnd: 'yes' }, 'atQuietHoursEnd is true or false.'],
    ['daily at nine', 'Send the schedule as a JSON object.'],
  ]
  for (const [input, message] of rows) {
    assert.throws(() => parseNewSchedule(input, context), (error) => error instanceof ScheduleRequestError && error.status === 400 && error.message === message, message)
  }
})

test("a change: a new rule takes effect then, the same rule keeps its start, switching on counts from then", () => {
  const schedule = parseNewSchedule({ owner: TASK, rule: DAILY, enabled: false }, context)
  const later = { timeZone: SINGAPORE, now: new Date('2026-12-15T02:00:00.000Z') }
  const laterIso = later.now.toISOString()
  assert.equal(applySchedulePatch(schedule, { rule: { kind: 'repeat', rrule: 'freq=daily;byhour=9;byminute=0' }, prompt: '' }, later), schedule, 'the same rule and an empty prompt change nothing')

  const moved = applySchedulePatch(schedule, { rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0' } }, later)
  assert.deepEqual([moved.rule.rrule, moved.ruleStartIso, moved.updatedAtIso, moved.enabledAtIso], ['FREQ=DAILY;BYHOUR=10;BYMINUTE=0', laterIso, laterIso, NOW.toISOString()])
  const on = applySchedulePatch(schedule, { enabled: true }, later)
  assert.deepEqual([on.enabled, on.enabledAtIso, on.ruleStartIso], [true, laterIso, NOW.toISOString()])
  assert.equal(applySchedulePatch(on, { enabled: true }, { ...later, now: new Date('2026-12-16T00:00:00.000Z') }), on, 'switching on what is on changes nothing')

  assert.throws(() => applySchedulePatch(schedule, { owner: { kind: 'task', todoId: 'todo-2' } }, later), (error) => error.message === "A schedule's owner can't change.")
  assert.equal(applySchedulePatch(schedule, { owner: TASK }, later), schedule)
  assert.throws(() => applySchedulePatch(schedule, { effort: 'high' }, later), /fresh chats only/u)
  assert.equal(applySchedulePatch(schedule, { chat: 'fresh', effort: 'high' }, later).effort, 'high')
  // A one-time schedule whose time has passed can still change: its rule is not checked again.
  const once = parseNewSchedule({ owner: TASK, rule: { kind: 'once', atIso: '2026-12-14T01:00:00.000Z' } }, context)
  assert.equal(applySchedulePatch(once, { notify: 'never' }, later).notify, 'never')
})

test('an owner has one schedule; deleting a schedule deletes its runs; a claim is made once per occurrence', () => {
  const first = parseNewSchedule({ owner: TASK, rule: DAILY }, context)
  const other = parseNewSchedule({ owner: { kind: 'task', todoId: 'todo-2' }, rule: DAILY }, context)
  let state = addSchedule(addSchedule(emptySchedulesState(), first), other)
  assert.throws(() => addSchedule(state, parseNewSchedule({ owner: TASK, rule: DAILY }, context)), (error) => error.status === 409 && error.message === `This task already has a schedule, ${first.id}: change that one.`)

  const draft = { scheduleId: first.id, occurrenceIso: '2026-12-14T01:00:00.000Z', trigger: 'schedule', status: 'waiting', reason: '', deadlineIso: '2026-12-14T05:00:00.000Z' }
  const claimed = claimRun(state, draft, NOW.toISOString())
  assert.match(claimed.result.id, /^run_[0-9a-f]{12}$/u)
  assert.deepEqual([claimed.result.status, claimed.result.finishedAtIso, claimed.result.createdAtIso], ['waiting', null, NOW.toISOString()])
  assert.equal(claimRun(claimed.state, { ...draft, status: 'skipped', reason: 'again' }, NOW.toISOString()), null, 'the occurrence is claimed already')
  assert.equal(claimRun(claimed.state, { ...draft, status: 'missed', occurrenceIso: '2026-12-15T01:00:00.000Z' }, NOW.toISOString()).result.finishedAtIso, NOW.toISOString(), 'a missed run is settled at once')

  state = claimRun(claimed.state, { ...draft, scheduleId: other.id }, NOW.toISOString()).state
  const removed = removeSchedules(state, new Set([first.id]))
  assert.deepEqual([removed.schedules.map((schedule) => schedule.id), removed.runs.map((run) => run.scheduleId)], [[other.id], [other.id]])
})

test('a one-time default is added once and marked; turning it off later sticks, and a schedule set before is kept', async (t) => {
  const { store } = await tempStore(t)
  const brief = parseNewSchedule({ owner: CHECK_IN, rule: DAILY, enabled: true, atQuietHoursEnd: true }, context)
  const added = await store.change((state) => applyDefaultOnce(state, 'morningBrief', brief))
  assert.deepEqual([added.result, added.state.defaultsApplied], [brief, ['morningBrief']], 'added, switched on, and marked')

  // The user switches it off; the default is not applied again, at the next start or any other.
  await store.change((state) => ({ state: { ...state, schedules: state.schedules.map((entry) => applySchedulePatch(entry, { enabled: false }, context)) }, result: null }))
  assert.equal(await store.change((state) => applyDefaultOnce(state, 'morningBrief', brief)), null, 'marked: nothing changes')
  const saved = await store.read()
  assert.deepEqual([saved.schedules.length, saved.schedules[0].enabled, saved.defaultsApplied], [1, false, ['morningBrief']], 'still off, after a read from the file')

  // A check-in the user set before the default came stays as it was; the default is marked all the same.
  const mine = parseNewSchedule({ owner: CHECK_IN, rule: DAILY }, context)
  const kept = applyDefaultOnce(addSchedule(emptySchedulesState(), mine), 'morningBrief', brief)
  assert.deepEqual([kept.result, kept.state.schedules, kept.state.defaultsApplied], [null, [mine], ['morningBrief']])
  assert.deepEqual(snapshotOf(kept.state), { settings: { chatOffers: false }, schedules: [mine], runs: [] }, 'pages never see the marks')
})

test("each claim is numbered after its schedule's last, missed and skipped ones too, and the count outlives pruning", () => {
  const first = parseNewSchedule({ owner: TASK, rule: DAILY }, context)
  const other = parseNewSchedule({ owner: { kind: 'task', todoId: 'todo-2' }, rule: DAILY }, context)
  let state = addSchedule(addSchedule(emptySchedulesState(), first), other)
  const draft = (scheduleId, day, status) => ({ scheduleId, occurrenceIso: `2026-12-${String(14 + day)}T01:00:00.000Z`, trigger: 'schedule', status, reason: '', deadlineIso: `2026-12-${String(14 + day)}T05:00:00.000Z` })
  const numbers = []
  for (const [scheduleId, day, status] of [[first.id, 0, 'waiting'], [first.id, 1, 'missed'], [other.id, 0, 'waiting'], [first.id, 2, 'skipped']]) {
    const claimed = claimRun(state, draft(scheduleId, day, status), NOW.toISOString())
    state = claimed.state
    numbers.push(claimed.result.number)
  }
  assert.deepEqual(numbers, [1, 2, 1, 3])

  // Pruning leaves a schedule its latest claim at least: the next one carries on from there.
  const pruned = { ...state, runs: [settledRun(first.id, 5, { number: 41 })] }
  assert.equal(claimRun(pruned, draft(first.id, 3, 'waiting'), NOW.toISOString()).result.number, 42)
  assert.equal(pruneRuns([settledRun(first.id, 5, { number: 41 }), ...Array.from({ length: MAX_SETTLED_RUNS + 5 }, (_, hour) => settledRun(other.id, 10 + hour))])[0].number, 41)
})

test("pruning keeps open runs, the newest settled ones, and each schedule's latest claims", () => {
  const busy = Array.from({ length: MAX_SETTLED_RUNS + 50 }, (_, hour) => settledRun('busy', 1000 + hour))
  const open = settledRun('busy', 999, { id: 'run_open', status: 'waiting', delivery: { state: 'waiting', attempts: 0, lastError: '' }, finishedAtIso: null })
  // A schedule that ran once, long before the busy one's runs, and one whose latest run was by hand.
  const quiet = settledRun('quiet', 1)
  const ruled = settledRun('mixed', 2)
  const byHand = settledRun('mixed', 3, { id: 'run_by_hand', trigger: 'manual' })
  const kept = pruneRuns([quiet, ruled, byHand, open, ...busy])
  assert.deepEqual(kept.map((run) => run.id), [quiet.id, ruled.id, byHand.id, open.id, ...busy.slice(-MAX_SETTLED_RUNS).map((run) => run.id)])
  assert.deepEqual(latestClaims(kept, 'mixed'), { lastIso: byHand.occurrenceIso, ruleIso: ruled.occurrenceIso })
  assert.deepEqual(latestClaims(kept, 'none'), { lastIso: null, ruleIso: null })
})

test('a damaged file is never overwritten; an entry that no longer reads is dropped, not the file', async (t) => {
  const { store, path } = await tempStore(t)
  await writeFile(path, '{ not json')
  await assert.rejects(store.read(), /codexui-schedules\.json is not valid schedule state/u)
  await assert.rejects(store.change(() => ({ state: emptySchedulesState(), result: null })), /not valid schedule state/u)
  assert.equal(await readFile(path, 'utf8'), '{ not json')

  const schedule = parseNewSchedule({ owner: TASK, rule: DAILY }, context)
  const run = settledRun(schedule.id, 5)
  await writeFile(path, JSON.stringify({ version: 1, settings: { chatOffers: 'yes' }, schedules: [{ id: 'broken' }, schedule, { ...schedule, notify: 'later' }], runs: [{ id: 'no-schedule' }, run], daily: { date: '2026-12-14', runs: 3, alerted: true } }))
  const state = await store.read()
  assert.deepEqual(state.schedules, [schedule], 'a broken entry is dropped and an id read once')
  assert.deepEqual(state.runs, [run])
  assert.deepEqual([state.settings, state.daily], [{ chatOffers: false }, { date: '2026-12-14', runs: 3, alerted: true }])
})

test('settings: chat offers switch with true or false only', () => {
  assert.deepEqual(applySettingsPatch({ chatOffers: false }, { chatOffers: true }), { chatOffers: true })
  assert.deepEqual(applySettingsPatch({ chatOffers: true }, {}), { chatOffers: true })
  assert.throws(() => applySettingsPatch({ chatOffers: false }, { chatOffers: 'on' }), (error) => error instanceof ScheduleRequestError && error.message === 'chatOffers is true or false.')
})
