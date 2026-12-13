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

const { plainProse } = await loadModule('../src/components/content/chat/plainProse.ts')

const HOME = '/Users/you'

test('a task note shows the start of its reply as plain prose, with home paths as ~', () => {
  const cases = [
    // The rain poem note as the channel feed showed it: quote markers, bold and a full path.
    [
      'Here’s your poem about **Singapore rain**:\n> Four o’clock thunder rolls in over the HDB blocks,\n> the void deck fills with aunties, uncles and stray cats,',
      'Here’s your poem about Singapore rain:\nFour o’clock thunder rolls in over the HDB blocks,\nthe void deck fills with aunties, uncles and stray cats,',
    ],
    ['- **File:** `/Users/you/workspace/notes/rain-poem.md`', 'File: ~/workspace/notes/rain-poem.md'],
    ['It’s saved in [rain-poem.md](/Users/you/workspace/notes/rain-poem.md) for you.', 'It’s saved in rain-poem.md for you.'],
    ['## What changed\nThe test reads the injected clock.', 'What changed\nThe test reads the injected clock.'],
    ['I *really* mean it, _honestly_, __truly__, and ~~not~~ maybe.', 'I really mean it, honestly, truly, and not maybe.'],
    ['***Booked*** at 10:00.', 'Booked at 10:00.'],
    ['1. **JR Fit:** S$419\n2. **Nippon Fit:** S$402', '1. JR Fit: S$419\n2. Nippon Fit: S$402'],
    ['* one\n+ two\n- three', 'one\ntwo\nthree'],
    ['![The forecast chart](https://example.com/chart.png) shows rain at 3 PM.', 'The forecast chart shows rain at 3 PM.'],
    ['See <https://www.nea.gov.sg/weather> for more.', 'See https://www.nea.gov.sg/weather for more.'],
    ['Read [the article](https://en.wikipedia.org/wiki/Rain_(disambiguation)) first.', 'Read the article first.'],
    ['Open [Write a poem](#/?todo=poem) to read it.', 'Open Write a poem to read it.'],
  ]
  for (const [markdown, prose] of cases) assert.equal(plainProse(markdown, HOME), prose, markdown)
})

test('line breaks stay, and a line that only held markup goes', () => {
  const cases = [
    ['Booked a 4WD at Iiyama station.\nPickup 23 Jan, 10:00.', 'Booked a 4WD at Iiyama station.\nPickup 23 Jan, 10:00.'],
    ['The poem:\n>\n> Rain on the void deck.', 'The poem:\nRain on the void deck.'],
    ['Done.\n---\nNothing else changed.', 'Done.\nNothing else changed.'],
    ['First part.\r\n\r\n\r\n\r\nSecond part.', 'First part.\n\nSecond part.'],
  ]
  for (const [markdown, prose] of cases) assert.equal(plainProse(markdown, HOME), prose, markdown)
})

test('code keeps its characters; only its ticks and fences go', () => {
  const cases = [
    ['Run `npm test` again.', 'Run npm test again.'],
    ['It matches `src/**/*.ts` and `snake_case_name`.', 'It matches src/**/*.ts and snake_case_name.'],
    ['Run this:\n```sh\nnpm test -- --watch\n  **not bold**\n```\nThen check.', 'Run this:\nnpm test -- --watch\n  **not bold**\nThen check.'],
    // An excerpt cut short leaves a code span or bold open.
    ['- **File:** `/Users/you/workspace/notes/long-na…', 'File: ~/workspace/notes/long-na…'],
  ]
  for (const [markdown, prose] of cases) assert.equal(plainProse(markdown, HOME), prose, markdown)
})

test('words that only look like markup stay as they are', () => {
  const cases = [
    'my_file_name.md and snake_case stay whole.',
    'Keep draft_1_ and draft_2_ as they are.',
    '5 * 3 * 2 = 30, and 2*3 is 6.',
    'Price: S$7.90 #1 choice, with C# and F#.',
    'Use the - key or the + key.',
  ]
  for (const text of cases) assert.equal(plainProse(text, HOME), text)
})

test('only paths under the home folder read ~, and nothing does until the home folder is known', () => {
  assert.equal(plainProse(`Saved in ${HOME}.`, HOME), 'Saved in ~.')
  assert.equal(plainProse(`Saved in ${HOME}, as asked.`, HOME), 'Saved in ~, as asked.')
  assert.equal(plainProse(`Saved in (${HOME}/notes).`, HOME), 'Saved in (~/notes).')
  assert.equal(plainProse(`Saved in ${HOME}/notes/a.md`, `${HOME}/`), 'Saved in ~/notes/a.md')
  // Another folder that starts with the same letters, a longer name, a file address, a path elsewhere.
  for (const text of [`${HOME}th/notes/a.md`, `${HOME}-old/notes/a.md`, `${HOME}.backup is old`, `file://${HOME}/notes/a.md`, '/tmp/you/notes/a.md']) {
    assert.equal(plainProse(text, HOME), text)
  }
  assert.equal(plainProse(`- **File:** \`${HOME}/notes/a.md\``, ''), `File: ${HOME}/notes/a.md`)
})
