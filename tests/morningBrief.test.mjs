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
  briefDaysOf, clockLabel, daysFor, daysWords, greetingForHour, hourIn, isQuietTime, quietHoursEnd, quietHoursWords, ruleAtTime, ruleTime,
} = await loadModule('../src/utils/morningBrief.ts')

const NIGHT = { enabled: true, from: '23:00', to: '08:00' }
const rule = (rrule) => ({ kind: 'repeat', rrule })

test('the brief comes when quiet hours end, at 8:00 AM while they are off', () => {
  assert.equal(quietHoursEnd(NIGHT), '08:00')
  assert.equal(quietHoursEnd({ ...NIGHT, to: '06:30' }), '06:30')
  assert.equal(quietHoursEnd({ ...NIGHT, enabled: false, to: '06:30' }), '08:00')
  assert.equal(quietHoursEnd(null), '08:00')
  assert.deepEqual([quietHoursWords(NIGHT), quietHoursWords({ ...NIGHT, enabled: false })], ['11:00 PM to 8:00 AM', 'Off'])
  assert.deepEqual([clockLabel('08:00'), clockLabel('23:45'), clockLabel('8')], ['8:00 AM', '11:45 PM', ''])
})

test('quiet hours across midnight hold 11 PM to 8 AM, and nothing while they are off', () => {
  assert.deepEqual(['22:59', '23:00', '03:00', '07:59', '08:00'].map((time) => isQuietTime(time, NIGHT)), [false, true, true, true, false])
  assert.equal(isQuietTime('03:00', { ...NIGHT, enabled: false }), false)
  assert.equal(isQuietTime('13:00', { enabled: true, from: '12:00', to: '14:00' }), true, 'a daytime stretch')
})

test("a rule moves to a new time on the same days; one the day choices can't show stays as it is", () => {
  assert.deepEqual(ruleAtTime(rule('FREQ=DAILY;BYHOUR=8;BYMINUTE=0'), '06:30'), rule('FREQ=DAILY;BYHOUR=6;BYMINUTE=30'))
  assert.deepEqual(ruleAtTime(rule('FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0'), '07:15'), rule('FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=7;BYMINUTE=15'))
  const monthly = rule('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0')
  assert.equal(ruleAtTime(monthly, '07:15'), monthly)
  assert.deepEqual([ruleTime(rule('FREQ=DAILY;BYHOUR=6;BYMINUTE=30')), ruleTime(monthly)], ['06:30', null])
})

test('days read as every day, weekdays or chosen days, and say so in plain words', () => {
  const all = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
  assert.deepEqual([briefDaysOf(all), briefDaysOf(['MO', 'TU', 'WE', 'TH', 'FR']), briefDaysOf(['MO', 'WE'])], ['every', 'weekdays', 'chosen'])
  assert.deepEqual(daysFor('weekdays', ['SA']), ['MO', 'TU', 'WE', 'TH', 'FR'])
  assert.deepEqual(daysFor('chosen', ['FR', 'MO']), ['MO', 'FR'], 'in week order')
  assert.deepEqual(daysFor('chosen', []), all, 'never no day at all')
  assert.deepEqual([daysWords(all), daysWords(['MO', 'TU', 'WE', 'TH', 'FR']), daysWords(['FR', 'MO', 'WE']), daysWords(['SU'])], ['Every day', 'Weekdays', 'Mon, Wed and Fri', 'Sun'])
})

test('the greeting follows the hour on the home clock', () => {
  assert.deepEqual([5, 11, 12, 17, 18, 0, 4].map(greetingForHour), ['Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening', 'Good evening'])
  const eightInSingapore = Date.parse('2026-12-14T08:00:00+08:00')
  assert.deepEqual([hourIn(eightInSingapore, 'Asia/Singapore'), hourIn(eightInSingapore, 'Europe/London')], [8, 0])
})
