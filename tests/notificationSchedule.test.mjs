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

const { applySchedulePatch, isQuietAt, minuteOfDay, readStoredSchedule, ScheduleInputError } = await loadModule('../src/server/notificationSchedule.ts')
const { composeAwaySummary } = await loadModule('../src/server/notificationDigests.ts')

const SINGAPORE = 'Asia/Singapore'
const sgt = (time, day = '2026-12-13') => Date.parse(`${day}T${time.length === 5 ? `${time}:00` : time}+08:00`)
const minuteAt = (time) => minuteOfDay(sgt(time), SINGAPORE)
const spoken = (push) => `${push.title} · ${push.body}`

// --- Quiet hours ----------------------------------------------------------------------------

test('quiet hours span midnight: 23:00 to 08:00', () => {
  const quiet = { enabled: true, from: '23:00', to: '08:00' }
  const at = (time) => isQuietAt(minuteAt(time), quiet)
  assert.deepEqual(['22:59', '23:00', '00:00', '03:00', '07:59', '08:00', '12:00'].map(at), [false, true, true, true, true, false, false])
})

test('quiet hours within one day, turned off, or with no length, hold nothing', () => {
  const afternoon = { enabled: true, from: '13:00', to: '15:00' }
  const at = (time, quiet) => isQuietAt(minuteAt(time), quiet)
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

// --- Settings ----------------------------------------------------------------------------------

test('the defaults: Singapore time, quiet hours off from 23:00 to 08:00', () => {
  assert.deepEqual(readStoredSchedule(undefined), {
    timeZone: 'Asia/Singapore',
    quietHours: { enabled: false, from: '23:00', to: '08:00' },
  })
  assert.deepEqual(readStoredSchedule({ timeZone: 'Mars/Base', quietHours: { enabled: 'yes', from: '22:30', to: '25:00' } }), {
    timeZone: 'Asia/Singapore',
    quietHours: { enabled: false, from: '22:30', to: '08:00' },
  }, 'each damaged field falls back on its own')
})

test('a change keeps what it leaves out, and refuses what makes no sense', () => {
  const current = readStoredSchedule(undefined)
  assert.deepEqual(applySchedulePatch(current, { quietHours: { enabled: true, to: '07:30:00' } }), {
    ...current,
    quietHours: { enabled: true, from: '23:00', to: '07:30' },
  })
  assert.equal(applySchedulePatch(current, { timeZone: 'US/Eastern' }).timeZone, 'America/New_York')
  for (const [body, message] of [
    [null, /JSON object/u],
    [{ quietHours: true }, /quietHours must be an object/u],
    [{ quietHours: { enabled: 'on' } }, /quietHours\.enabled must be true or false/u],
    [{ quietHours: { from: '24:00' } }, /quietHours\.from must be a time/u],
    [{ quietHours: { from: '08:00' } }, /different start and end/u],
    [{ timeZone: 'Mars/Base' }, /IANA time zone/u],
  ]) {
    assert.throws(() => applySchedulePatch(current, body), (error) => error instanceof ScheduleInputError && message.test(error.message))
  }
})
