import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { parse } from 'vue/compiler-sfc'

const root = fileURLToPath(new URL('..', import.meta.url))

async function bundle(contents) {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: root, sourcefile: 'row-gesture-kit.ts', loader: 'ts' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

// The composable and Vue from one bundle, so they share one copy of Vue.
const { useRowGestures, createRenderer, defineComponent, ref } = await bundle([
  "export { useRowGestures } from './src/components/content/inbox/useRowGestures.ts'",
  "export { createRenderer, defineComponent, ref } from 'vue'",
].join('\n'))

/** Vue drawing into plain objects: the rows here only need a component's lifecycle. */
const renderer = createRenderer({
  createElement: (tag) => ({ tag, children: [] }),
  createText: (text) => ({ text }),
  createComment: (text) => ({ comment: text }),
  setText: () => {},
  setElementText: () => {},
  insert: (child, parent) => { parent.children.push(child) },
  remove: () => {},
  parentNode: () => null,
  nextSibling: () => null,
  patchProp: () => {},
})

/** A row's gestures as its component sets them up, with what they did. */
function row(options = {}) {
  const did = { swipes: [], longPresses: 0 }
  let gestures
  const app = renderer.createApp(defineComponent({
    setup() {
      gestures = useRowGestures({
        canLongPress: () => true,
        canSwipe: () => true,
        onLongPress: () => { did.longPresses += 1 },
        onSwipe: (direction) => { did.swipes.push(direction) },
        ...options,
      })
      return () => null
    },
  }))
  app.mount({ tag: 'root', children: [] })
  return { gestures, did, unmount: () => app.unmount() }
}

/** A task row's opt-in: a left swipe rests open on Delete. */
const holdsLeft = () => ({ holdOpen: { ways: ['left'], row: ref(null) } })

/** A touch event at (x, y), or a lifted finger; `prevented` once a handler cancels it, so no click follows. */
function touch(x, y = 300) {
  return { touches: x === undefined ? [] : [{ clientX: x, clientY: y }], cancelable: true, prevented: false, preventDefault() { this.prevented = true } }
}

/** A finger down at x 200, moved by each (dx, dy) in turn, then lifted. Answers the lifting touch. */
function drag(gestures, ...moves) {
  gestures.onTouchStart(touch(200))
  for (const [dx, dy] of moves) gestures.onTouchMove(touch(200 + dx, 300 + dy))
  const end = touch()
  gestures.onTouchEnd(end)
  return end
}
const swipe = (gestures, ...dxs) => drag(gestures, ...dxs.map((dx) => [dx, 0]))

test('the gesture decision: a release past the threshold acts, or opens on a way the row holds; short ones and taps close, and only a tap on an open row is swallowed', async () => {
  const { MAX_PULL, OPEN_WIDTH, SWIPE_AT, pullOffset, rowRelease, touchIntent } = await bundle("export * from './src/utils/rowGesture.ts'")
  assert.deepEqual([SWIPE_AT, OPEN_WIDTH, MAX_PULL], [64, 88, 104], 'iOS Mail rests a row open at about 88 px')
  const release = (open, sliding, offset, holds = ['left']) => rowRelease({ open, sliding, offset, holds })

  assert.deepEqual(release(null, 'left', -SWIPE_AT), { kind: 'open', direction: 'left' }, 'a left release past the threshold opens, and does nothing else')
  assert.deepEqual(release(null, 'left', -MAX_PULL), { kind: 'open', direction: 'left' }, 'however far: no full swipe deletes')
  assert.deepEqual(release(null, 'left', -(SWIPE_AT - 1)), { kind: 'close', swallow: false }, 'a short one closes')
  assert.deepEqual(release(null, 'right', SWIPE_AT), { kind: 'act', direction: 'right' }, 'the right swipe still acts on release')
  assert.deepEqual(release(null, 'left', -SWIPE_AT, []), { kind: 'act', direction: 'left' }, 'a row that holds nothing open acts, as it always did')
  assert.deepEqual(release(null, null, 0), { kind: 'close', swallow: false }, 'a tap on a closed row is its click')
  assert.deepEqual(release('left', null, -OPEN_WIDTH), { kind: 'close', swallow: true }, 'a tap on an open row closes it and opens nothing')
  assert.deepEqual(release('left', 'right', -(SWIPE_AT - 1)), { kind: 'close', swallow: false }, 'swiped back')
  assert.deepEqual(release('left', 'right', -SWIPE_AT), { kind: 'open', direction: 'left' }, 'barely moved back: it stays open')
  assert.deepEqual(release('left', 'left', -MAX_PULL), { kind: 'open', direction: 'left' }, 'pulled further out: it springs back open, still without acting')

  assert.equal(pullOffset('left', null, -30), -30, 'a closed row follows the finger')
  assert.equal(pullOffset('left', null, 40), 0, 'only its own way')
  assert.equal(pullOffset('left', null, -500), -MAX_PULL)
  assert.equal(pullOffset('right', 'left', 30), -OPEN_WIDTH + 30, 'an open row moves from where it rests')
  assert.equal(pullOffset('right', 'left', 300), 0, 'back to closed, never past into the right swipe')
  assert.equal(pullOffset('left', 'left', -300), -MAX_PULL)

  assert.deepEqual([touchIntent(-9, 0), touchIntent(9, 3), touchIntent(4, 20), touchIntent(-30, 30), touchIntent(5, 5)], ['left', 'right', 'scroll', 'scroll', 'undecided'])
})

test('a left swipe past the threshold opens the row at its button’s width and does nothing else; a short one closes it', () => {
  const { gestures, did } = row(holdsLeft())
  gestures.onTouchStart(touch(200))
  gestures.onTouchMove(touch(170))
  gestures.onTouchMove(touch(110))
  assert.equal(gestures.offset.value, -90, 'the face follows the finger')
  gestures.onTouchEnd(touch())
  assert.deepEqual(did.swipes, [], 'nothing deleted')
  assert.equal(gestures.offset.value, -88, 'it rests open at the button’s width')
  assert.equal(gestures.opened.value, 'left')

  const short = row(holdsLeft())
  swipe(short.gestures, -30, -50)
  assert.deepEqual([short.did.swipes, short.gestures.offset.value, short.gestures.opened.value], [[], 0, null], 'a short swipe springs back closed')
})

test('an open row’s face eases to rest, but follows a finger without easing', () => {
  const { gestures } = row(holdsLeft())
  gestures.onTouchStart(touch(200))
  gestures.onTouchMove(touch(110))
  assert.equal(gestures.dragging.value, true)
  gestures.onTouchEnd(touch())
  assert.deepEqual([gestures.dragging.value, gestures.offset.value], [false, -88])
})

test('a tap on an open row closes it and opens nothing: its click is swallowed, and no long press follows', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { gestures, did } = row(holdsLeft())
  swipe(gestures, -30, -80)
  assert.deepEqual([did.swipes, gestures.offset.value], [[], -88], 'open, nothing deleted')

  gestures.onTouchStart(touch(150))
  t.mock.timers.tick(1000)
  const lifted = touch()
  gestures.onTouchEnd(lifted)
  assert.equal(lifted.prevented, true, 'the tap makes no click: the task does not open, its tick box does not tick')
  assert.deepEqual([gestures.offset.value, gestures.opened.value], [0, null], 'closed')
  assert.equal(gestures.swallowsClick(), true)
  assert.deepEqual([did.swipes, did.longPresses], [[], 0], 'nothing acted, and holding the finger on an open row is no long press')

  const closed = touch()
  gestures.onTouchStart(touch(150))
  gestures.onTouchEnd(closed)
  assert.equal(closed.prevented, false, 'a tap on a closed row is its click, which opens the task')
})

test('a swipe back, a vertical scroll or another row opening closes an open row: one is open at a time', () => {
  const { gestures, did } = row(holdsLeft())
  swipe(gestures, -30, -80)
  swipe(gestures, 15)
  assert.deepEqual([did.swipes, gestures.offset.value], [[], -88], 'moved back a little: still open')
  swipe(gestures, 15, 40)
  assert.deepEqual([gestures.offset.value, gestures.opened.value], [0, null], 'swiped back: closed')

  swipe(gestures, -30, -80)
  gestures.onTouchStart(touch(150))
  const scrolling = touch(150, 330)
  gestures.onTouchMove(scrolling)
  assert.deepEqual([gestures.offset.value, gestures.opened.value], [0, null], 'the list scrolling closes it at once')
  assert.equal(scrolling.prevented, false, 'and the scroll goes on')

  const other = row(holdsLeft())
  swipe(gestures, -30, -80)
  swipe(other.gestures, -30, -80)
  assert.equal(other.gestures.offset.value, -88)
  assert.deepEqual([gestures.offset.value, gestures.opened.value], [0, null], 'another row opening closes the first')
  assert.deepEqual([did.swipes, other.did.swipes], [[], []])
})

test('a touch anywhere else, where any scroll of the list starts, closes an open row; a touch on its button does not', (t) => {
  // The page, as far as the row watches it: who listens for a touch, and what a touch lands on.
  const watching = new Map()
  globalThis.Node = class {}
  globalThis.document = {
    addEventListener: (type, listener) => watching.set(type, listener),
    removeEventListener: (type, listener) => { if (watching.get(type) === listener) watching.delete(type) },
  }
  t.after(() => { delete globalThis.Node; delete globalThis.document })
  const button = new Node()
  const elsewhere = new Node()
  const { gestures, did } = row({ holdOpen: { ways: ['left'], row: ref({ contains: (node) => node === button }) } })
  assert.equal(watching.size, 0, 'a closed row leaves the page alone')
  swipe(gestures, -30, -80)
  assert.deepEqual([did.swipes, gestures.offset.value], [[], -88])
  watching.get('pointerdown')({ target: button })
  assert.equal(gestures.offset.value, -88, 'a touch on Delete leaves it open for the tap')
  watching.get('pointerdown')({ target: elsewhere })
  assert.deepEqual([gestures.offset.value, gestures.opened.value], [0, null], 'a touch elsewhere closes it')
  assert.equal(watching.size, 0, 'and the page is left alone again')
})

test('on a row that opens on Delete, the right swipe still acts on release, and the left one never does', () => {
  const { gestures, did } = row(holdsLeft())
  swipe(gestures, 30, 80)
  assert.deepEqual([did.swipes, gestures.offset.value], [['right'], 0], 'Done, at once')
  swipe(gestures, -30, -104)
  assert.deepEqual(did.swipes, ['right'], 'the left swipe only opened the row')
  assert.equal(gestures.opened.value, 'left')
})

test('a row without the opt-in acts on release both ways, as the Chats list’s rows do; the same left swipe only opens a task row', () => {
  const chat = row()
  swipe(chat.gestures, -30, -80)
  swipe(chat.gestures, 30, 80)
  swipe(chat.gestures, -30, -50)
  drag(chat.gestures, [4, 20], [6, 60])
  assert.deepEqual([chat.did.swipes, chat.gestures.offset.value], [['left', 'right'], 0], 'archive and pin at once; a short swipe and a scroll do nothing')

  const task = row(holdsLeft())
  swipe(task.gestures, -30, -80)
  assert.deepEqual(task.did.swipes, [], 'the task row only opened')
  assert.deepEqual([chat.gestures.opened.value, task.gestures.opened.value], [null, 'left'], 'the chat row was never held open')

  const chats = readFileSync(`${root}src/components/sidebar/SidebarChatRow.vue`, 'utf8')
  assert.match(chats, /useRowGestures\(\{/u)
  assert.doesNotMatch(chats, /holdOpen/u, 'a chat row keeps archiving on release, with its own Undo')
})

test('the row’s Delete is a real button named for its task, out of reach while the row is closed', () => {
  const source = readFileSync(`${root}src/components/content/tasks/TodoRow.vue`, 'utf8')
  const template = parse(source).descriptor.template.content
  const button = template.match(/<button\b[^>]*class="todo-row-action"[^>]*>[\s\S]*?<\/button>/u)?.[0] ?? ''
  assert.ok(button, 'a <button>, not a picture behind the row')
  assert.match(button, /:aria-label="`\$\{idea \? 'Dismiss' : 'Delete'\}: \$\{row\.title\}`"/u, 'its name says what it does to which task: "Delete: Book the rental car"')
  assert.match(button, /:inert="opened !== 'left'"/u, 'not tappable or focusable until a left swipe opens the row')
  assert.match(button, /<Trash2 v-else aria-hidden="true" \/>/u)
  assert.match(button, /\{\{ idea \? 'Dismiss' : 'Delete' \}\}/u, 'Delete, or Dismiss on an idea')
  assert.match(button, /@click="act"/u)
  const behind = template.match(/<div class="todo-row-swipe is-left"[^>]*>/u)?.[0] ?? ''
  assert.ok(behind && !/aria-hidden/u.test(behind), 'what holds the button is not hidden from screen readers')
  const style = parse(source).descriptor.styles[0].content
  assert.match(style, /\.todo-row-swipe \{[^}]*pointer-events: none;/u, 'both ways\' backgrounds fill the row, so the one drawn last would take the tap')
  assert.match(style, /\.todo-row-action \{[^}]*pointer-events: auto;/u, 'only the button takes it')
  assert.match(source, /holdOpen: \{ ways: \['left'\], row: rowRef \}/u, 'the left swipe opens the row')
  assert.match(source, /onSwipe: \(direction\) => \{ if \(direction === 'right'\) emit\('toggle'\) \}/u, 'only the right swipe acts on release')
})
