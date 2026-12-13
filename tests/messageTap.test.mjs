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

const { messageTapVerdict } = await loadModule('../src/components/content/chat/messageTap.ts')

/** A quick tap on a message's words: down at 10 s, up 120 ms later and 2 px away, nothing else going on. */
function tap(changes = {}) {
  return {
    down: { x: 100, y: 200, atMs: 10_000 },
    up: { x: 102, y: 201, atMs: 10_120 },
    fieldFocused: false,
    textSelected: false,
    selectionEndedAtMs: -Infinity,
    scrolledAtMs: -Infinity,
    draggedAtMs: -Infinity,
    onControl: false,
    ...changes,
  }
}

test('a quick tap on a message opens its actions', () => {
  assert.equal(messageTapVerdict(tap()), 'open')
  // A slow tap, a little drift, an old selection and an old flick still count.
  assert.equal(messageTapVerdict(tap({ up: { x: 106, y: 205, atMs: 10_450 } })), 'open')
  assert.equal(messageTapVerdict(tap({ selectionEndedAtMs: 9_500 })), 'open')
  assert.equal(messageTapVerdict(tap({ scrolledAtMs: 9_600, draggedAtMs: 9_000 })), 'open')
})

test('a tap with text selected, or just after a selection ended, only clears the selection', () => {
  const cases = [
    ['text selected as the finger went down', { textSelected: true }],
    ['a selection ended 200 ms before the finger lifted', { selectionEndedAtMs: 9_920 }],
    ['the selection ended as the tap cleared it, reported after the finger lifted', { selectionEndedAtMs: 10_130 }],
  ]
  for (const [name, changes] of cases) assert.equal(messageTapVerdict(tap(changes)), 'selection', name)
})

test('a tap on a link, a button, a code block header, a card or a picture is left to it', () => {
  assert.equal(messageTapVerdict(tap({ onControl: true })), 'control')
})

test('the first tap away from the composer only puts the keyboard away', () => {
  assert.equal(messageTapVerdict(tap({ fieldFocused: true })), 'field')
  assert.equal(messageTapVerdict(tap({ fieldFocused: true, onControl: true })), 'field')
})

test('a tap while the user was scrolling opens nothing, but the feed following a reply does not count', () => {
  const cases = [
    ['the finger drifted 15 px', { up: { x: 115, y: 201, atMs: 10_120 } }, 'scroll'],
    ['the feed was still moving from a flick when the finger went down', { scrolledAtMs: 9_950, draggedAtMs: 9_200 }, 'scroll'],
    ['the feed scrolled under the finger during the tap, after a flick', { scrolledAtMs: 10_060, draggedAtMs: 9_400 }, 'scroll'],
    ['the feed was following a streaming reply, with no flick for 5 s', { scrolledAtMs: 9_990, draggedAtMs: 5_000 }, 'open'],
    ['the feed was following a reply and nobody ever dragged it', { scrolledAtMs: 10_050 }, 'open'],
  ]
  for (const [name, changes, verdict] of cases) assert.equal(messageTapVerdict(tap(changes)), verdict, name)
})

test('a long press is the browser’s, even when it sends a click', () => {
  assert.equal(messageTapVerdict(tap({ up: { x: 101, y: 200, atMs: 10_600 } })), 'long-press')
})
