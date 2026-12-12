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
  chatPipCandidates,
  dismissChatPips,
  followChat,
  keepDismissals,
  liveFollowedChats,
  MAX_FOLLOWED_CHATS,
  pickChatPip,
  PIP_FINISHED_MS,
  pipPlacement,
  readFollowedChats,
  trackFinishes,
} = await loadModule('../src/utils/chatPip.ts')

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

function waiting(threadId, overrides = {}) {
  return { threadId, requestId: 1, label: 'Approval needed', title: `Chat ${threadId}`, receivedAtIso: minutesAgo(5), ...overrides }
}

function running(threadId, title = `Chat ${threadId}`) {
  return { threadId, title }
}

/** Every chat that may have the card in this state of the world, most urgent first. */
function candidatesFor(state) {
  return chatPipCandidates({ waiting: [], running: [], finished: {}, ...state })
}

/** The card for this state of the world, as the floating card would pick it. */
function card(state, { activeThreadId = '', dismissed = {} } = {}) {
  return pickChatPip(candidatesFor(state), { activeThreadId, dismissed })
}

test('no card when nothing Jo follows is at work and nothing waits', () => {
  assert.equal(card({ followed: [] }), null)
  assert.equal(card({ followed: ['claude-a'] }), null, 'a followed chat at rest has no card')
})

test('a followed chat at work gets the card with its step and plan; a chat Jo never opened does not', () => {
  const pip = card({
    followed: ['claude-a'],
    running: [running('claude-a', 'Largest Vue files'), running('claude-b')],
    steps: { 'claude-a': 'Reading App.vue', 'claude-b': 'Thinking' },
    plans: { 'claude-a': 'Step 2 of 5 · Run the tests' },
  })
  assert.deepEqual(pip, {
    threadId: 'claude-a',
    state: 'working',
    key: 'working',
    title: 'Largest Vue files',
    lead: 'Working',
    detail: 'Reading App.vue',
    plan: 'Step 2 of 5 · Run the tests',
    cardId: '',
  })
  assert.equal(card({ followed: [], running: [running('claude-b')] }), null)
})

test('an open decision card needs Jo as a waiting request does, newest first, and opens the card', () => {
  const decision = (id, threadId, minutes) => ({ id, threadId, title: `Card ${id}`, createdAtIso: minutesAgo(minutes) })
  const state = {
    followed: ['claude-a'],
    running: [running('claude-a')],
    waiting: [waiting('codex-q', { requestId: 3, receivedAtIso: minutesAgo(10) })],
    decisions: [decision('ibx_old', 'claude-c', 30), decision('ibx_new', 'codex-d', 2)],
  }
  assert.deepEqual(card(state), {
    threadId: 'codex-d',
    state: 'needs_answer',
    key: 'card:ibx_new',
    title: 'Card ibx_new',
    lead: 'Codex needs you',
    detail: 'Make a decision',
    plan: '',
    cardId: 'ibx_new',
  })
  assert.deepEqual(candidatesFor(state).map((pip) => pip.key), ['card:ibx_new', 'needs:3', 'card:ibx_old', 'working'])
  assert.equal(card(state, { activeThreadId: 'codex-d' }).key, 'needs:3', 'the open chat never gets the card')
  const followedFirst = card({ ...state, followed: ['claude-a', 'claude-c'] })
  assert.equal(followedFirst.cardId, 'ibx_old', 'a chat Jo follows comes first')
})

test('the open chat never gets the card; the next chat does', () => {
  const state = { followed: ['claude-a', 'claude-b'], running: [running('claude-a'), running('claude-b')] }
  assert.equal(card(state, { activeThreadId: 'claude-b' }).threadId, 'claude-a')
  assert.equal(card(state, { activeThreadId: 'claude-a' }).threadId, 'claude-b')
  assert.equal(card({ followed: ['claude-a'], running: [running('claude-a')] }, { activeThreadId: 'claude-a' }), null)
})

test('of the chats at work, the one opened last gets the card', () => {
  const pip = card({ followed: ['claude-b', 'claude-a'], running: [running('claude-b'), running('claude-a')] })
  assert.equal(pip.threadId, 'claude-a')
})

test('a chat waiting on Jo comes first, whichever chat it is, as the old pill showed', () => {
  const state = {
    followed: ['claude-a'],
    running: [running('claude-a')],
    waiting: [waiting('claude-z', { label: 'Answer needed', title: 'Pick a plan' })],
  }
  assert.deepEqual(card(state), {
    threadId: 'claude-z',
    state: 'needs_answer',
    key: 'needs:1',
    title: 'Pick a plan',
    lead: 'Claude needs you',
    detail: 'Answer a question',
    plan: '',
    cardId: '',
  })
  const approval = card({ followed: [], waiting: [waiting('codex-thread', { requestId: 7 })] })
  assert.equal(approval.state, 'needs_ok')
  assert.equal(approval.lead, 'Codex needs you')
  assert.equal(approval.detail, 'Approve a request')
  assert.equal(approval.key, 'needs:7')
})

test('among waiting chats, a followed one first, then the newest request', () => {
  const requests = [
    waiting('claude-old', { requestId: 1, receivedAtIso: minutesAgo(30) }),
    waiting('claude-new', { requestId: 2, receivedAtIso: minutesAgo(1) }),
    waiting('claude-mine', { requestId: 3, receivedAtIso: minutesAgo(60) }),
  ]
  assert.equal(card({ followed: [], waiting: requests }).threadId, 'claude-new')
  assert.equal(card({ followed: ['claude-mine'], waiting: requests }).threadId, 'claude-mine')
  assert.equal(card({ followed: ['claude-mine'], waiting: requests }, { activeThreadId: 'claude-mine' }).threadId, 'claude-new')
})

test('a finished chat says so, ahead of chats at work and behind chats waiting', () => {
  const finished = { 'claude-done': { atMs: NOW, failed: false, title: 'Largest Vue files' } }
  const ready = card({ followed: ['claude-done', 'claude-a'], running: [running('claude-a')], finished })
  assert.equal(ready.threadId, 'claude-done')
  assert.equal(ready.state, 'ready')
  assert.equal(ready.lead, 'Ready for review')
  assert.equal(ready.title, 'Largest Vue files')

  const failed = card({ followed: ['claude-done'], finished: { 'claude-done': { atMs: NOW, failed: true, title: 'T' } } })
  assert.equal(failed.state, 'failed')
  assert.equal(failed.lead, 'Failed')

  assert.equal(card({ followed: ['claude-done'], finished, waiting: [waiting('claude-z')] }).threadId, 'claude-z')
  assert.equal(card({ followed: [], finished }), null, 'only chats Jo follows tell him they finished')
})

test('a chat counts once, in its most urgent state', () => {
  const candidates = chatPipCandidates({
    followed: ['claude-a'],
    waiting: [waiting('claude-a')],
    running: [running('claude-a')],
    finished: { 'claude-a': { atMs: NOW, failed: false, title: 'A' } },
  })
  assert.deepEqual(candidates.map((pip) => [pip.threadId, pip.state]), [['claude-a', 'needs_ok']])
})

test('✕ hides the card and every chat queued behind it, until one of them changes', () => {
  const working = { followed: ['claude-a', 'claude-b'], running: [running('claude-a'), running('claude-b')] }
  const shown = candidatesFor(working)
  const dismissed = dismissChatPips({}, shown, '')
  assert.deepEqual(dismissed, { 'claude-a': 'working', 'claude-b': 'working' })
  assert.equal(pickChatPip(shown, { activeThreadId: '', dismissed }), null, 'not the next chat in line')

  // A new step is not a new state.
  const stepped = candidatesFor({ ...working, steps: { 'claude-b': 'Running npm test' } })
  assert.deepEqual(keepDismissals(dismissed, stepped), dismissed)
  assert.equal(pickChatPip(stepped, { activeThreadId: '', dismissed }), null)

  // Chat b asks for an approval: its state changed, so its card is back.
  const asking = candidatesFor({ ...working, running: [running('claude-a')], waiting: [waiting('claude-b', { requestId: 9 })] })
  const afterAsk = keepDismissals(dismissed, asking)
  assert.deepEqual(afterAsk, { 'claude-a': 'working' })
  assert.equal(pickChatPip(asking, { activeThreadId: '', dismissed: afterAsk }).key, 'needs:9')

  // Approved, b works on, and it was not hidden at work this time round; a still is.
  const resumed = candidatesFor(working)
  const afterResume = keepDismissals(afterAsk, resumed)
  const pip = pickChatPip(resumed, { activeThreadId: '', dismissed: afterResume })
  assert.equal(pip.threadId, 'claude-b')
  assert.equal(pip.state, 'working')
})

test('✕ leaves the open chat alone: leaving it while it works shows its card', () => {
  const state = { followed: ['claude-a', 'claude-b'], running: [running('claude-a'), running('claude-b')] }
  const candidates = candidatesFor(state)
  const dismissed = dismissChatPips({}, candidates, 'claude-b')
  assert.deepEqual(dismissed, { 'claude-a': 'working' })
  assert.equal(pickChatPip(candidates, { activeThreadId: '', dismissed }).threadId, 'claude-b')
})

test('a dismissal ends once its chat has no card state at all', () => {
  const candidates = candidatesFor({ followed: [], waiting: [waiting('claude-z', { requestId: 4 })] })
  const dismissed = dismissChatPips({}, candidates, '')
  assert.deepEqual(keepDismissals(dismissed, candidatesFor({ followed: [] })), {})
})

test('the followed chats live now: waiting or at work, and only the followed ones', () => {
  assert.deepEqual(liveFollowedChats({
    followed: ['claude-a', 'claude-b'],
    waiting: [waiting('claude-a', { title: 'A' }), waiting('claude-z')],
    running: [running('claude-b', 'B'), running('claude-c')],
  }), { 'claude-a': 'A', 'claude-b': 'B' })
})

function finishes(before, after, overrides = {}) {
  return trackFinishes({
    before,
    after,
    finished: {},
    activeThreadId: '',
    listedThreadIds: new Set(['claude-a', 'claude-b']),
    failedThreadIds: new Set(),
    now: NOW,
    ...overrides,
  })
}

test('a followed chat that stops is finished, failed when its reply failed', () => {
  assert.deepEqual(finishes({ 'claude-a': 'Largest Vue files' }, {}), { 'claude-a': { atMs: NOW, failed: false, title: 'Largest Vue files' } })
  assert.equal(finishes({ 'claude-a': 'A' }, {}, { failedThreadIds: new Set(['claude-a']) })['claude-a'].failed, true)
  assert.deepEqual(finishes({ 'claude-a': 'A' }, { 'claude-a': 'A' }), {}, 'still live: waiting or working, either way')
})

test('no finish for the chat on screen, or for a chat gone from the list', () => {
  assert.deepEqual(finishes({ 'claude-a': 'A' }, {}, { activeThreadId: 'claude-a' }), {})
  assert.deepEqual(finishes({ 'claude-gone': 'Deleted' }, {}), {})
})

test('a finish ends when the chat works again, is opened, or after a few seconds', () => {
  const finished = { 'claude-a': { atMs: NOW, failed: false, title: 'A' } }
  assert.deepEqual(finishes({}, { 'claude-a': 'A' }, { finished }), {}, 'live again')
  assert.deepEqual(finishes({}, {}, { finished, activeThreadId: 'claude-a' }), {}, 'opened')
  assert.deepEqual(finishes({}, {}, { finished, now: NOW + PIP_FINISHED_MS - 1 }), finished, 'still showing')
  assert.deepEqual(finishes({}, {}, { finished, now: NOW + PIP_FINISHED_MS }), {}, 'faded')
})

test('opening a chat follows it: newest last, the oldest dropped past the limit', () => {
  assert.deepEqual(followChat(['claude-a', 'claude-b'], 'claude-a'), ['claude-b', 'claude-a'])
  assert.deepEqual(followChat(['claude-a'], ''), ['claude-a'])
  const many = Array.from({ length: MAX_FOLLOWED_CHATS }, (_, index) => `claude-${index.toString()}`)
  const next = followChat(many, 'claude-new')
  assert.equal(next.length, MAX_FOLLOWED_CHATS)
  assert.equal(next.at(-1), 'claude-new')
  assert.equal(next.includes('claude-0'), false)
})

test('the followed chats kept for the tab are read back, and anything malformed is ignored', () => {
  assert.deepEqual(readFollowedChats('["claude-a", 3, "", "claude-b"]'), ['claude-a', 'claude-b'])
  assert.deepEqual(readFollowedChats('{"claude-a": true}'), [])
  assert.deepEqual(readFollowedChats('not json'), [])
  assert.deepEqual(readFollowedChats(null), [])
})

test('phones: the card stays top-right, and hides rather than reach the composer', () => {
  const phone = { phone: true, viewportWidth: 412, viewportHeight: 915, chatRight: 412, cardTop: 68, cardHeight: 130 }
  assert.deepEqual(pipPlacement({ ...phone, composerTop: 800 }), { visible: true, right: null, bottom: null })
  assert.equal(pipPlacement({ ...phone, composerTop: 205 }).visible, false, 'a raised keyboard in a short window')
  assert.equal(pipPlacement({ ...phone, composerTop: null }).visible, true)
})

test('desktop: bottom-right of the chat area, above the composer, and hidden when the window is too short', () => {
  const desktop = { phone: false, viewportWidth: 1440, viewportHeight: 900, cardTop: 0, cardHeight: 100 }
  assert.deepEqual(pipPlacement({ ...desktop, chatRight: 1440, composerTop: 776 }), { visible: true, right: 20, bottom: 136 })
  assert.equal(pipPlacement({ ...desktop, chatRight: 900, composerTop: 776 }).right, 560, 'clear of a side panel')
  assert.equal(pipPlacement({ ...desktop, viewportHeight: 300, chatRight: 1440, composerTop: 190 }).visible, true, 'just fits under the header')
  assert.equal(pipPlacement({ ...desktop, viewportHeight: 260, chatRight: 1440, composerTop: 160 }).visible, false)
  assert.deepEqual(pipPlacement({ ...desktop, chatRight: null, composerTop: null }), { visible: true, right: 20, bottom: null })
})
