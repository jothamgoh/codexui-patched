import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/**
 * One way to write days and times (documentation/WRITING.md: "Mon 14 Dec", "9:30 AM"). Every
 * screen and message gets its words from src/utils/relativeTime.ts; this guard fails on the ways
 * code wrote them itself before: the browser's locale clock ("8:54 am", "08:00 AM", "Dec 13, 2:50
 * PM"), hour12, and AM/PM picked by hand.
 */

const root = fileURLToPath(new URL('..', import.meta.url))
const FORMATTER = 'src/utils/relativeTime.ts'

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

const { capitalized, clockWords, daysFromNow, formatClock, formatDay, formatDayTime, formatWhen } = await loadModule('../src/utils/relativeTime.ts')

const ZONE = 'Asia/Singapore'
/** Sunday 13 December 2026, 4:30 PM in Singapore. */
const NOW = Date.parse('2026-12-13T16:30:00+08:00')
const sg = (local) => Date.parse(`${local}+08:00`)

test('times read "9:30 AM" and days "Mon 14 Dec", whatever the device language', () => {
  assert.deepEqual([clockWords(0, 0), clockWords(0, 5), clockWords(9, 5), clockWords(12, 0), clockWords(23, 59)], ['12:00 AM', '12:05 AM', '9:05 AM', '12:00 PM', '11:59 PM'])
  assert.equal(formatClock(sg('2026-12-14T09:30:00'), ZONE), '9:30 AM')
  assert.equal(formatClock(new Date(sg('2026-12-14T21:07:00')), ZONE), '9:07 PM')
  assert.equal(formatClock('2026-12-14T01:30:00Z', ZONE), '9:30 AM', 'an ISO time, read on the zone given')
  assert.equal(formatDay(sg('2026-12-14T09:30:00'), { timeZone: ZONE }), 'Mon 14 Dec')
  assert.equal(formatDay(sg('2026-12-14T09:30:00'), { timeZone: ZONE, nowMs: NOW }), 'Mon 14 Dec', "this year's day has no year")
  assert.equal(formatDay(sg('2027-01-04T09:30:00'), { timeZone: ZONE, nowMs: NOW }), 'Mon 4 Jan 2027')
  assert.equal(formatDay(sg('2025-12-08T09:30:00'), { timeZone: ZONE, nowMs: NOW }), 'Mon 8 Dec 2025')
  assert.equal(formatDayTime(sg('2026-12-14T09:30:00'), { timeZone: ZONE }), 'Mon 14 Dec, 9:30 AM')
  assert.equal(formatDayTime(sg('2026-12-12T08:00:00'), { timeZone: 'America/New_York' }), 'Fri 11 Dec, 7:00 PM', "the zone's own day and clock")
  for (const nothing of ['', 'not a date', Number.NaN]) {
    assert.deepEqual([formatClock(nothing, ZONE), formatDay(nothing), formatDayTime(nothing), formatWhen(nothing, NOW), daysFromNow(nothing, NOW)], ['', '', '', '', null])
  }
})

test('a time near now says its day the way people do', () => {
  const when = (local, options = {}) => formatWhen(sg(local), NOW, { timeZone: ZONE, ...options })
  assert.equal(when('2026-12-13T09:30:00'), '9:30 AM')
  assert.equal(when('2026-12-13T09:30:00', { sayToday: true }), 'today 9:30 AM')
  assert.equal(when('2026-12-14T00:05:00'), 'tomorrow 12:05 AM')
  assert.equal(when('2026-12-12T23:55:00'), 'yesterday 11:55 PM')
  assert.equal(when('2026-12-08T09:05:00'), 'Tue 9:05 AM', 'within the week before')
  assert.equal(when('2026-12-19T09:00:00'), 'Sat 9:00 AM', 'within the week after')
  assert.equal(when('2026-12-21T09:00:00'), 'Mon 21 Dec, 9:00 AM')
  assert.equal(when('2026-12-06T09:00:00'), 'Sun 6 Dec, 9:00 AM')
  assert.equal(when('2027-01-04T09:00:00'), 'Mon 4 Jan 2027, 9:00 AM')
  assert.equal(daysFromNow(sg('2026-12-14T00:05:00'), NOW, ZONE), 1)
  assert.equal(capitalized(when('2026-12-12T23:55:00')), 'Yesterday 11:55 PM')
})

// ── The guard ─────────────────────────────────────────────────────────────────

/** Each way code wrote a time itself, and the words that send it to the formatter. */
const RULES = [
  { name: 'toLocaleTimeString', test: (text) => /\btoLocaleTimeString\b/u.test(text) },
  { name: 'hour12', test: (text) => /\bhour12\b/u.test(text) },
  { name: 'AM/PM picked by hand', test: (text) => /['"`](?:AM|PM|am|pm)['"`]\s*:\s*['"`](?:AM|PM|am|pm)['"`]/u.test(text) },
  { name: 'toLocaleDateString', test: (text) => /\btoLocaleDateString\b/u.test(text) },
  {
    // A date call that asks for the hour writes the browser's locale clock, unless it reads a
    // 24-hour number for a comparison (hourCycle: 'h23').
    name: 'a locale clock from toLocaleString or Intl.DateTimeFormat',
    test: (text) => localeCalls(text).some((call) => /\bhour\s*:/u.test(call) && !/hourCycle\s*:\s*['"]h23['"]/u.test(call)),
  },
]
const FIX = `write it with formatClock, formatDay, formatDayTime or formatWhen from ${FORMATTER}`

/** The text of each toLocaleString(…) and DateTimeFormat(…) call, up to its closing bracket. */
function localeCalls(text) {
  const calls = []
  for (const match of text.matchAll(/\b(?:toLocaleString|DateTimeFormat)\(/gu)) {
    let depth = 0
    let end = match.index + match[0].length - 1
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1
      else if (text[end] === ')' && --depth === 0) break
    }
    calls.push(text.slice(match.index, end + 1))
  }
  return calls
}

/** The rules a piece of code breaks. */
function brokenRules(text) {
  return RULES.filter((rule) => rule.test(text)).map((rule) => rule.name)
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|vue)$/u.test(entry.name) ? [path] : []
  })
}

test('the guard catches each way a time was written by hand before, and lets 24-hour readings and numbers be', () => {
  for (const [code, rule] of [
    ["`No answer by ${deadline.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}?`", 'toLocaleTimeString'],
    ["clock: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }),", 'hour12'],
    ["return `${String(hours % 12 || 12)}:${minutes} ${hours < 12 ? 'am' : 'pm'}`", 'AM/PM picked by hand'],
    ["return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })", 'toLocaleDateString'],
    ["`resets ${date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`", 'a locale clock from toLocaleString or Intl.DateTimeFormat'],
    [": resetDate.toLocaleString([], {\n      month: 'short',\n      hour: 'numeric',\n    })", 'a locale clock from toLocaleString or Intl.DateTimeFormat'],
  ]) assert.ok(brokenRules(code).includes(rule), `${rule}: ${code}`)
  for (const code of [
    "new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })",
    'return value.toLocaleString(undefined, { maximumFractionDigits: 1 })',
    "new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(now)",
    'Intl.DateTimeFormat().resolvedOptions().timeZone',
  ]) assert.deepEqual(brokenRules(code), [], code)
})

test(`every day and time on screen comes from ${FORMATTER}`, () => {
  const problems = sourceFiles(join(root, 'src')).flatMap((path) => {
    const file = relative(root, path)
    if (file === FORMATTER) return []
    const text = readFileSync(path, 'utf8')
    return brokenRules(text).map((rule) => `${file}: ${rule}; ${FIX}`)
  })
  assert.deepEqual(problems, [])
})
