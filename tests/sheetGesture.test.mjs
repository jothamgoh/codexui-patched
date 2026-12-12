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
  DISMISS_DISTANCE_RATIO,
  DISMISS_VELOCITY,
  MIN_FLICK_PX,
  dismissDurationMs,
  dismissProgress,
  dragIntent,
  releaseVelocity,
  sheetOffset,
  shouldDismiss,
} = await loadModule('../src/utils/sheetGesture.ts')
const { recededStyle } = await loadModule('../src/utils/presentingScreen.ts')

const fromHandle = { fromHandle: true, atTop: false }
const atTop = { fromHandle: false, atTop: true }
const scrolledDown = { fromHandle: false, atTop: false }

test('a pull down closes from the header or from content at its top; anything else is left to the content', () => {
  assert.equal(dragIntent(fromHandle, 0, 1), 'drag', 'taken at once, before iOS starts its rubber band')
  assert.equal(dragIntent(atTop, 1, 2), 'drag')
  assert.equal(dragIntent(scrolledDown, 0, 30), 'content', 'scrolling up to older messages never closes')
  assert.equal(dragIntent(atTop, 0, -30), 'content', 'scrolling down the content')
  assert.equal(dragIntent(fromHandle, 0, -30), 'drag', 'pushing the header up stretches the sheet')
  assert.equal(dragIntent(atTop, 40, 10), 'content', 'a sideways swipe is the content\'s')
  assert.equal(dragIntent(atTop, 2, 1), 'undecided', 'too small to tell, and more sideways than down')
  assert.equal(dragIntent(atTop, 0, 0), 'undecided')
})

test('the sheet follows the finger down, and resists more and more when pushed up', () => {
  assert.equal(sheetOffset(140), 140)
  assert.equal(sheetOffset(0), 0)
  const ups = [-20, -80, -200, -2000].map((dy) => sheetOffset(dy))
  assert.ok(ups.every((offset, index) => offset < 0 && (index === 0 || offset < ups[index - 1])), 'further up, still moving up')
  assert.ok(ups[0] > -20 && ups.at(-1) > -120, 'but never as far as the finger, nor past its stretch')
})

test('a release closes the sheet past a third of its height, or on a flick; else it springs back', () => {
  const height = 800
  assert.equal(shouldDismiss(height * DISMISS_DISTANCE_RATIO, 0, height), true, 'far enough, however slow')
  assert.equal(shouldDismiss(height * DISMISS_DISTANCE_RATIO - 1, 0.2, height), false, 'not quite far enough, and slow')
  assert.equal(shouldDismiss(MIN_FLICK_PX, DISMISS_VELOCITY, height), true, 'a short flick')
  assert.equal(shouldDismiss(MIN_FLICK_PX - 1, 3, height), false, 'a twitch is not a flick')
  assert.equal(shouldDismiss(500, -0.5, height), false, 'moving back up at release keeps it open')
  assert.equal(shouldDismiss(0, 2, height), false)
  assert.equal(shouldDismiss(-40, 1, height), false, 'pushed up')
  assert.equal(shouldDismiss(120, 0.4, 300), true, 'a short sheet needs less distance')
})

test('the release speed comes from the last tenth of a second of the drag', () => {
  assert.equal(releaseVelocity([]), 0)
  assert.equal(releaseVelocity([{ y: 10, t: 0 }]), 0)
  assert.equal(releaseVelocity([{ y: 0, t: 0 }, { y: 50, t: 100 }]), 0.5)
  // A slow drag that ends in a quick flick is a flick.
  assert.equal(releaseVelocity([{ y: 0, t: 0 }, { y: 20, t: 400 }, { y: 40, t: 950 }, { y: 120, t: 1000 }]), 80 / 50)
  // One that stops before letting go is not.
  assert.equal(releaseVelocity([{ y: 0, t: 0 }, { y: 200, t: 100 }, { y: 200, t: 300 }, { y: 200, t: 350 }]), 0)
})

test('the slide out is quicker after a faster flick, within bounds, and progress runs from open to closed', () => {
  assert.ok(dismissDurationMs(100, 3, 800) < dismissDurationMs(100, 0, 800))
  assert.equal(dismissDurationMs(0, 0, 10_000), 320)
  assert.equal(dismissDurationMs(790, 5, 800), 160)
  assert.deepEqual([dismissProgress(0, 800), dismissProgress(400, 800), dismissProgress(900, 800), dismissProgress(-30, 800), dismissProgress(10, 0)], [0, 0.5, 1, 0, 0])
})

test('the screen behind a page sheet recedes: smaller and rounder the further the sheet is up', () => {
  assert.deepEqual(recededStyle(0), { transform: '', borderRadius: '' })
  assert.deepEqual(recededStyle(1), { transform: 'scale(0.9400)', borderRadius: '14.0px' })
  assert.deepEqual(recededStyle(0.5), { transform: 'scale(0.9700)', borderRadius: '7.0px' })
  assert.deepEqual(recededStyle(3), recededStyle(1))
})
