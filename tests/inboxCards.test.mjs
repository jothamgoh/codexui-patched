import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

let copies = 0
async function loadModule(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    banner: { js: `// copy ${String(++copies)}` },
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  createDeferredSender,
  decisionCanSend,
  inboxCardLine,
  inboxCardStatus,
  inboxDeliveryView,
  inboxEvidenceViews,
  INLINE_ANSWER_UNDO_MS,
  orderedInboxOptions,
  plainInboxHeadline,
} = await loadModule('../src/utils/inboxCards.ts')

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

function card(id, overrides = {}) {
  return {
    id,
    kind: 'decision',
    priority: 'normal',
    title: `Card ${id}`,
    summary: `What ${id} asks`,
    recommendation: '',
    options: [],
    evidence: [],
    threadId: 'a',
    threadTitle: 'Posted from a',
    cwd: '/work/demo-app',
    createdAtIso: minutesAgo(20),
    updatedAtIso: minutesAgo(20),
    status: 'open',
    snoozedUntilIso: '',
    ...overrides,
  }
}

function answered(id, overrides = {}, resolution = {}, delivery = { state: 'waiting', attempts: 0, lastError: '' }) {
  const { status: _status, snoozedUntilIso: _snoozed, ...fields } = card(id, overrides)
  return { ...fields, status: 'resolved', resolution: { verdict: 'approve', choice: '', comment: '', resolvedAtIso: minutesAgo(5), ...resolution }, delivery }
}

test('the recommended option is the one the recommendation names first', () => {
  assert.deepEqual(orderedInboxOptions(['A', 'B'], '').map((option) => option.recommended), [false, false])
  assert.deepEqual(orderedInboxOptions(['Keep both', 'Use Redis', 'Use Postgres'], 'Use Postgres; Redis would add a service.'), [
    { label: 'Use Postgres', recommended: true }, { label: 'Keep both', recommended: false }, { label: 'Use Redis', recommended: false },
  ])
  assert.equal(orderedInboxOptions(['Ship the fix on Friday', 'Wait'], 'friday')[0].label, 'Ship the fix on Friday', 'an option that contains the recommendation')
  assert.equal(inboxCardLine({ recommendation: '', summary: '# Title only' }), 'Title only')
})

test('evidence lists pictures, files by name and web links', () => {
  assert.deepEqual(inboxEvidenceViews([
    { label: '', path: '/work/app/report.html' },
    { label: 'Screenshot', path: '/work/app/shot.JPG' },
    { label: '', url: 'https://github.com/o/r/pull/4' },
    { label: 'Bad', url: 'javascript:alert(1)' },
  ]).map(({ kind, label }) => [kind, label]), [['file', 'report.html'], ['image', 'Screenshot'], ['link', 'github.com']])
})

test('a card’s status reads as the chat shows it', () => {
  const now = NOW
  assert.equal(inboxCardStatus(undefined, now), '')
  assert.equal(inboxCardStatus(card('o'), now), 'Needs input')
  assert.match(inboxCardStatus(card('s', { snoozedUntilIso: new Date(NOW + 3 * 60 * 60_000).toISOString() }), now), /^Not yet · Back /u, 'put off, as its row in Tasks says it')
  assert.equal(inboxCardStatus(answered('c', {}, { verdict: 'choose', choice: 'Postgres' }), now), 'You chose: Postgres')
  assert.equal(inboxCardStatus(answered('c', {}, { verdict: 'choose', choice: '', comment: 'Use both' }), now), 'You answered')
  assert.equal(inboxCardStatus(answered('r', { kind: 'review' }), now), 'Approved')
  assert.equal(inboxCardStatus(answered('r', { kind: 'review' }, { verdict: 'changes', comment: 'Tighten it' }), now), 'Changes requested')
  assert.equal(inboxCardStatus(answered('r', { kind: 'review' }, { verdict: 'reject' }), now), 'Rejected')
  assert.equal(inboxCardStatus(answered('d', {}, { verdict: 'reject' }), now), 'None of these')
  assert.equal(inboxCardStatus(answered('f', { kind: 'fyi' }, { verdict: 'ack' }, { state: 'none' }), now), 'Got it')
  const { status: _s, snoozedUntilIso: _u, ...fields } = card('w')
  assert.equal(inboxCardStatus({ ...fields, status: 'withdrawn', withdrawnAtIso: minutesAgo(1), replacedById: 'ibx_n' }, now), 'Replaced')
})

test("the posting chat's feed says a card it closed is closed, and why", () => {
  const { status: _s, snoozedUntilIso: _u, ...fields } = card('c')
  const closed = { ...fields, status: 'closed', closedAtIso: minutesAgo(1), reason: 'You answered in chat' }
  assert.equal(inboxCardStatus(closed, NOW), 'Closed · You answered in chat')
  assert.equal(inboxCardStatus({ ...closed, reason: 'No longer needed: the trip is cancelled' }, NOW), 'Closed · No longer needed: the trip is cancelled')
})

test('delivery reads as sent, waiting for the chat, or failed', () => {
  assert.deepEqual(inboxDeliveryView({ state: 'delivered', deliveredAtIso: minutesAgo(1) }), { tone: 'sent', text: 'Sent to the chat', detail: '' })
  assert.deepEqual(inboxDeliveryView({ state: 'waiting', attempts: 0, lastError: '' }), { tone: 'waiting', text: 'Sends when the chat finishes its reply', detail: '' })
  assert.equal(inboxDeliveryView({ state: 'waiting', attempts: 1, lastError: 'busy' }).detail, 'The last try failed: busy')
  assert.deepEqual(inboxDeliveryView({ state: 'failed', attempts: 5, lastError: 'Thread not found' }), { tone: 'failed', text: "Couldn't deliver", detail: 'Thread not found' })
  assert.equal(inboxDeliveryView({ state: 'none' }).text, '')
})

test('an answer’s headline drops the card id', () => {
  assert.equal(plainInboxHeadline('Approved your review “Login fix” (card ibx_abc123).'), 'Approved your review “Login fix”.')
  assert.equal(plainInboxHeadline('Answered your question “Which cache?” (card ibx_9f): Postgres'), 'Answered your question “Which cache?”: Postgres')
  assert.equal(plainInboxHeadline('Changes requested on your review “X” (card ibx_1):'), 'Changes requested on your review “X”:')
})

// --- The five seconds before an answer tapped in the list is sent ---------------------

function fakeTimers() {
  let now = 0
  const timers = []
  return {
    timers: {
      set: (callback, ms) => { const timer = { at: now + ms, callback, live: true }; timers.push(timer); return timer },
      clear: (timer) => { timer.live = false },
    },
    advance(ms) {
      now += ms
      for (const timer of timers.filter((entry) => entry.live && entry.at <= now)) {
        timer.live = false
        timer.callback()
      }
    },
  }
}

function sender() {
  const clock = fakeTimers()
  const sent = []
  const changes = []
  const deferred = createDeferredSender({ delayMs: INLINE_ANSWER_UNDO_MS, timers: clock.timers, send: (pending) => sent.push(pending.key), onChange: (pending) => changes.push(pending?.key ?? null) })
  return { clock, sent, changes, deferred }
}

test('an answer tapped in the list is sent after five seconds, once', () => {
  const { clock, sent, changes, deferred } = sender()
  assert.equal(INLINE_ANSWER_UNDO_MS, 5000)
  deferred.schedule('ibx_a', { choice: 'Postgres' })
  assert.equal(deferred.current().key, 'ibx_a')
  clock.advance(4999)
  assert.deepEqual(sent, [], 'nothing leaves before five seconds')
  clock.advance(1)
  assert.deepEqual(sent, ['ibx_a'])
  clock.advance(10_000)
  assert.deepEqual(sent, ['ibx_a'], 'sent once')
  assert.equal(deferred.current(), null)
  assert.deepEqual(changes, ['ibx_a', null])
})

test('Undo takes the answer back before anything is sent', () => {
  const { clock, sent, deferred } = sender()
  const pending = deferred.schedule('ibx_a', {})
  clock.advance(4000)
  assert.equal(deferred.undo(pending.id), true)
  clock.advance(10_000)
  assert.deepEqual(sent, [], 'never sent')
  assert.equal(deferred.undo(pending.id), false, 'nothing left to undo')

  const late = deferred.schedule('ibx_b', {})
  clock.advance(5000)
  assert.equal(deferred.undo(late.id), false, 'too late: it has gone')
  assert.deepEqual(sent, ['ibx_b'])
})

test('a second answer sends the first at once; cancel and flush act on the waiting one', () => {
  const { clock, sent, deferred } = sender()
  const first = deferred.schedule('ibx_a', {})
  clock.advance(1000)
  deferred.schedule('ibx_b', {})
  assert.deepEqual(sent, ['ibx_a'], 'the first is not lost')
  assert.equal(deferred.undo(first.id), false)
  clock.advance(4999)
  assert.deepEqual(sent, ['ibx_a'])
  clock.advance(1)
  assert.deepEqual(sent, ['ibx_a', 'ibx_b'])

  deferred.schedule('ibx_c', {})
  assert.equal(deferred.cancel('ibx_other'), false)
  assert.equal(deferred.cancel('ibx_c'), true, 'answered another way: dropped unsent')
  deferred.schedule('ibx_d', {})
  deferred.flush()
  clock.advance(10_000)
  assert.deepEqual(sent, ['ibx_a', 'ibx_b', 'ibx_d'])
})

test('the inbox sends a chip’s choice five seconds after the tap, and Undo sends nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = []
  const snapshot = (items) => ({ schemaVersion: 1, version: requests.length + 1, updatedAtIso: minutesAgo(0), items })
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify({ data: snapshot([answered('ibx_a', {}, { verdict: 'choose', choice: 'Postgres' })]) }), { status: 200 })
  }
  const { useInboxCards } = await loadModule('../src/composables/useInboxCards.ts')
  const inbox = useInboxCards()
  const decision = card('ibx_a', { options: ['Postgres', 'Redis'] })

  inbox.chooseLater(decision, 'Postgres')
  assert.equal(inbox.waitingAnswer.value.message, 'Chose “Postgres”')
  assert.equal(inbox.answeringIds.value.has('ibx_a'), true, 'the card leaves the list at once')
  assert.equal(inbox.openedIds.value.has('ibx_a'), true)
  t.mock.timers.tick(4999)
  assert.deepEqual(requests, [])
  t.mock.timers.tick(1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(requests, [{ url: '/codex-api/inbox/ibx_a/answer', method: 'POST', body: { verdict: 'choose', choice: 'Postgres' } }])
  assert.equal(inbox.itemById('ibx_a').status, 'resolved', 'the server’s snapshot shows the answer')

  inbox.chooseLater(card('ibx_b', { options: ['A', 'B'] }), 'B')
  assert.equal(inbox.undoWaitingAnswer(inbox.waitingAnswer.value.id), true)
  assert.equal(inbox.waitingAnswer.value, null)
  assert.equal(inbox.answeringIds.value.has('ibx_b'), false, 'back in the list')
  t.mock.timers.tick(10_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 1, 'Undo sent nothing')
})

test("a decision's Send goes with an option, with words alone, or with both; never empty", () => {
  assert.equal(decisionCanSend('Calm task page', ''), true)
  assert.equal(decisionCanSend('', 'what is calm task page?'), true, 'typed words alone send, even on a card with options')
  assert.equal(decisionCanSend('Not yet', 'after dinner'), true)
  assert.equal(decisionCanSend('', '   '), false)
  assert.equal(decisionCanSend('', ''), false)
})
