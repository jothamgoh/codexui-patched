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
  CONTINUED_AFTER_LIMIT, CONTINUED_AFTER_RESTART, CONTINUED_AFTER_SWITCH, LIMIT_CONTINUE_TEXT, RESTART_CONTINUE_TEXT, SWITCH_CONTINUE_TEXT,
  continueNote, limitStopNote, quietNotesFor,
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
  assert.equal(continueNote(SWITCH_CONTINUE_TEXT), 'Switched to another Claude account and continued')
  assert.equal(CONTINUED_AFTER_SWITCH, 'Switched to another Claude account and continued')
  assert.notEqual(SWITCH_CONTINUE_TEXT, LIMIT_CONTINUE_TEXT)
  // The earliest wordings said they had switched, so they read as a switch too.
  for (const earlier of [
    'Continue where you left off. The previous Claude account reached its session limit, so CodexUI switched to another saved account. Do not repeat work that is already complete.',
    'Continue where you left off. The previous session hit its usage limit, so it switched to another account. Do not redo work that is already done.',
  ]) assert.equal(continueNote(earlier), CONTINUED_AFTER_SWITCH, earlier)
  for (const earlier of [
    'CodexUI restarted while you were working, which stopped your last reply. Continue where you left off.',
    'CodexUI restarted while you were working, which stopped your last reply or background tasks. Continue where you left off, and restart any background task that was still needed.',
    'Your session was interrupted by a restart, which stopped your last reply or any background tasks. Continue where you left off, and restart any background task that was still needed.',
  ]) assert.equal(continueNote(earlier), CONTINUED_AFTER_RESTART, earlier)
  assert.equal(continueNote('Continue where you left off. Do not redo work that is already done.'), CONTINUED_AFTER_LIMIT, 'the first limit wording')
  assert.equal(continueNote('Continue where you left off on another Claude account. Do not redo work that is already done.'), CONTINUED_AFTER_SWITCH)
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

test('a chat continued after a limit is told to bring back the helpers the limit stopped', () => {
  assert.equal(LIMIT_CONTINUE_TEXT, 'Continue where you left off. A usage limit stopped this session; restart any background task or helper that is still needed. Do not redo work that is already done.')
  assert.equal(SWITCH_CONTINUE_TEXT, 'Continue where you left off on another Claude account. A usage limit stopped this session; restart any background task or helper that is still needed. Do not redo work that is already done.')
  for (const text of [LIMIT_CONTINUE_TEXT, SWITCH_CONTINUE_TEXT, RESTART_CONTINUE_TEXT]) {
    assert.match(text, /^Continue where you left off/u)
    assert.match(text, /restart any background task/u, 'as after a restart')
    assert.doesNotMatch(text, /CodexUI/u, 'the chat is usually working in another project')
    assert.ok(text.length <= 200, 'short')
  }
})

test('a limit and the switch that followed it read as one line, and a real wait as two', () => {
  const NOTICE = "You've hit your 5-hour limit · resets 4:10pm (Asia/Singapore)"
  const lines = (rows) => {
    const { notes, folded } = quietNotesFor(rows.map(([role, text], index) => ({ id: `row-${String(index)}`, role, text })), { nowMs: HIT, timeZone: ZONE })
    return rows.map((_, index) => (folded.has(`row-${String(index)}`) ? 'folded' : notes.get(`row-${String(index)}`) ?? null))
  }
  // Another account took over two seconds later: one event, with no reset time and no "reset".
  assert.deepEqual(lines([
    ['user', 'Check the build'], ['assistant', NOTICE], ['user', SWITCH_CONTINUE_TEXT], ['assistant', 'The build passes.'],
  ]), [null, 'Hit the 5-hour limit · switched to another Claude account and continued', 'folded', null])
  // Every account was used up, so the chat did wait for the reset.
  assert.deepEqual(lines([
    ['assistant', NOTICE], ['user', LIMIT_CONTINUE_TEXT], ['assistant', 'Done.'],
  ]), ['Stopped at the 5-hour limit · resets 4:10 PM', 'Continued when the limit reset', null])
  // Two limits in a row, each followed by a switch, are two events.
  assert.deepEqual(lines([
    ['assistant', NOTICE], ['user', SWITCH_CONTINUE_TEXT], ['assistant', "You've hit your weekly limit · resets Dec 14, 8am (Asia/Singapore)"], ['user', SWITCH_CONTINUE_TEXT],
  ]), ['Hit the 5-hour limit · switched to another Claude account and continued', 'folded', 'Hit the weekly limit · switched to another Claude account and continued', 'folded'])
  // A switch with no notice before it, or with Jo's message in between, keeps its own line.
  assert.deepEqual(lines([
    ['assistant', 'Halfway there.'], ['user', SWITCH_CONTINUE_TEXT],
  ]), [null, 'Switched to another Claude account and continued'])
  assert.deepEqual(lines([
    ['assistant', NOTICE], ['user', 'ok, carry on'], ['user', SWITCH_CONTINUE_TEXT],
  ]), ['Stopped at the 5-hour limit · resets 4:10 PM', null, 'Switched to another Claude account and continued'])
  // A work-log row between the two does not split them.
  assert.deepEqual(lines([
    ['assistant', NOTICE], ['system', 'work log'], ['user', SWITCH_CONTINUE_TEXT],
  ]), ['Hit the 5-hour limit · switched to another Claude account and continued', null, 'folded'])
})

test('where a chat condensed reads as one quiet line, whatever the row says', () => {
  const { notes } = quietNotesFor([
    { id: 'u1', role: 'user', text: 'Check my mail' },
    { id: 'k1', role: 'system', text: 'Context compacted', messageType: 'contextCompaction' },
    { id: 'a1', role: 'assistant', text: 'Two bills due.' },
  ])
  assert.deepEqual([...notes], [['k1', 'Earlier messages condensed']])
})

test('the senders and the watch take their words from the one module', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const path of ['../src/server/restartResume.ts', '../src/server/claudeBackend.ts', '../src/composables/useDesktopState.ts', '../src/server/watch/watchMapping.ts']) {
    const source = read(path)
    assert.match(source, /from '\.\.?\/(?:\.\.\/)*utils\/continueNotes'/u, `${path} imports the shared texts`)
    assert.doesNotMatch(source, /'Continue where you left off\./u, `${path} writes no continue text of its own`)
  }
})
