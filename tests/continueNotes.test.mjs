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
  CONTINUED_AFTER_LIMIT, CONTINUED_AFTER_RESTART, LIMIT_CONTINUE_TEXT, RESTART_CONTINUE_TEXT, continueNote, limitStopNote,
} = await loadModule('../src/utils/continueNotes.ts')

const ZONE = 'Asia/Singapore'
/** Sunday 13 December 2026, 2:13 PM in Singapore, when the limit hit. */
const HIT = Date.parse('2026-12-13T14:13:00+08:00')
const stop = (text, options = {}) => limitStopNote(text, { nowMs: HIT, timeZone: ZONE, ...options })

test("CodexUI's continue messages read as a quiet line, in every wording chats still hold", () => {
  assert.equal(continueNote(LIMIT_CONTINUE_TEXT), 'Continued when the limit reset')
  assert.equal(continueNote(`  ${RESTART_CONTINUE_TEXT}\n`), 'Continued after a restart')
  assert.equal(CONTINUED_AFTER_LIMIT, 'Continued when the limit reset')
  assert.equal(CONTINUED_AFTER_RESTART, 'Continued after a restart')
  for (const earlier of [
    'Continue where you left off. The previous Claude account reached its session limit, so CodexUI switched to another saved account. Do not repeat work that is already complete.',
    'Continue where you left off. The previous session hit its usage limit, so it switched to another account. Do not redo work that is already done.',
  ]) assert.equal(continueNote(earlier), CONTINUED_AFTER_LIMIT, earlier)
  for (const earlier of [
    'CodexUI restarted while you were working, which stopped your last reply. Continue where you left off.',
    'CodexUI restarted while you were working, which stopped your last reply or background tasks. Continue where you left off, and restart any background task that was still needed.',
    'Your session was interrupted by a restart, which stopped your last reply or any background tasks. Continue where you left off, and restart any background task that was still needed.',
  ]) assert.equal(continueNote(earlier), CONTINUED_AFTER_RESTART, earlier)
  // Jo's own words stay his, even close ones.
  for (const words of ['Continue where you left off, please', 'Continue where you left off.', 'Do not redo work that is already done.', '']) {
    assert.equal(continueNote(words), null, words)
  }
})

test("Claude's limit notice reads as one quiet line with its reset in WRITING.md's time", () => {
  assert.equal(stop("You've hit your 5-hour limit · resets 4:10pm (Asia/Singapore)"), 'Stopped at the 5-hour limit · resets 4:10 PM')
  assert.equal(stop('You’ve hit your 5-hour limit · resets 4pm (Asia/Singapore) · progress saved'), 'Stopped at the 5-hour limit · resets 4:00 PM')
  assert.equal(stop("You've hit your session limit · resets 11:30am (Asia/Singapore)"), 'Stopped at the session limit · resets 11:30 AM')
  assert.equal(stop("You've hit your weekly limit · resets Dec 14, 8am (Asia/Singapore)"), 'Stopped at the weekly limit · resets Mon 14 Dec, 8:00 AM')
  assert.equal(stop("You've hit your Opus limit · resets Jan 2, 9:30am (Asia/Singapore)"), 'Stopped at the Opus limit · resets Sat 2 Jan 2027, 9:30 AM', 'the reset day nearest the notice, in the next year')
  assert.equal(stop("You've hit your limit · resets 4pm (Asia/Singapore)"), 'Stopped at the usage limit · resets 4:00 PM')
  assert.equal(stop("You've hit your 5-hour limit"), 'Stopped at the 5-hour limit')
  // Notices from older Claude Code versions.
  assert.equal(stop('5-hour limit reached ∙ resets 4pm'), 'Stopped at the 5-hour limit · resets 4:00 PM')
  assert.equal(stop('Session limit reached · resets 11pm'), 'Stopped at the session limit · resets 11:00 PM')
  assert.equal(stop('Claude usage limit reached. Your limit will reset at 4pm (Asia/Singapore).'), 'Stopped at the usage limit · resets 4:00 PM')
  assert.equal(stop(`Claude AI usage limit reached|${String(Date.parse('2026-12-13T16:10:00+08:00') / 1000)}`), 'Stopped at the usage limit · resets 4:10 PM')
})

test('a reset in a zone other than the reader’s keeps its zone, and notices that ask something stay replies', () => {
  assert.equal(stop("You've hit your 5-hour limit · resets 4:10pm (Asia/Singapore)", { timeZone: 'Asia/Tokyo' }), 'Stopped at the 5-hour limit · resets 4:10 PM Singapore time')
  for (const reply of [
    "You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage",
    "You've hit your team's shared budget · ask your admin to raise it at https://claude.ai/admin",
    "You've hit your org's monthly spend limit · contact your admin to increase it",
    "You're out of usage credits · resets 4pm",
    'The 5-hour limit is how much you can use in five hours. You hit it at 2:13 PM.',
    "I think you've hit your 5-hour limit · resets 4pm",
  ]) assert.equal(stop(reply), null, reply)
})

test('the senders and the watch take their words from the one module', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const path of ['../src/server/restartResume.ts', '../src/server/claudeBackend.ts', '../src/composables/useDesktopState.ts', '../src/server/watch/watchMapping.ts']) {
    const source = read(path)
    assert.match(source, /from '\.\.?\/(?:\.\.\/)*utils\/continueNotes'/u, `${path} imports the shared texts`)
    assert.doesNotMatch(source, /'Continue where you left off\./u, `${path} writes no continue text of its own`)
  }
})
