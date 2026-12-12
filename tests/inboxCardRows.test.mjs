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

const { buildInbox, isCoveredByCard, searchInbox, selectNotificationActivity, selectPinnedActivity } = await loadModule('../src/utils/notificationActivity.ts')

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
const DAYS_AGO = 3 * 24 * 60

function thread(id, overrides = {}) {
  return {
    id,
    title: `Chat ${id}`,
    projectName: 'demo-app',
    cwd: '/work/demo-app',
    hasWorktree: false,
    createdAtIso: minutesAgo(600),
    updatedAtIso: minutesAgo(30),
    preview: `First prompt of ${id}`,
    unread: false,
    inProgress: false,
    ...overrides,
  }
}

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

function inboxFor(input, options = {}) {
  const activity = selectNotificationActivity({ boardAttention: [], history: [], dismissedActivityByThreadId: {}, ...input })
  return buildInbox({
    activity,
    filter: options.filter ?? 'all',
    threads: input.threads,
    boardAttention: input.boardAttention ?? [],
    pinned: selectPinnedActivity(activity, []),
    earlierLimit: 10,
    now: NOW,
    cards: input.cards,
    openedCardIds: input.openedCardIds,
    answeringCardIds: input.answeringCardIds,
  })
}

const section = (sections, id) => sections.find((entry) => entry.id === id)
const keys = (sections, id) => section(sections, id)?.rows.map((row) => row.key) ?? []
const rowFor = (sections, key) => sections.flatMap((entry) => entry.rows).find((row) => row.key === key)

test('a decision waits under Needs you; reviews and FYIs under Ready for review', () => {
  const sections = inboxFor({
    threads: [thread('a', { title: 'Payments API' })],
    cards: [
      card('ibx_d', { recommendation: 'Use **Postgres** for the cache.' }),
      card('ibx_r', { kind: 'review', summary: '## What changed\nThe login form now remembers you.\n- one\n' }),
      card('ibx_r2', { kind: 'review', priority: 'high' }),
      card('ibx_f', { kind: 'fyi', threadId: 'gone', threadTitle: 'An archived chat' }),
    ],
  })
  assert.deepEqual(keys(sections, 'needs_you'), ['card:ibx_d'])
  assert.deepEqual(keys(sections, 'ready').sort(), ['card:ibx_f', 'card:ibx_r', 'card:ibx_r2'])

  const decision = rowFor(sections, 'card:ibx_d')
  assert.deepEqual([decision.state, decision.stateLabel, decision.context, decision.update], ['needs_answer', 'Decision', 'Payments API', 'Use Postgres for the cache.'])
  assert.equal(decision.at, minutesAgo(20), 'the time is when it was posted')
  assert.equal(decision.target.kind, 'card')
  assert.equal(rowFor(sections, 'card:ibx_r').state, 'ready')
  assert.equal(rowFor(sections, 'card:ibx_r').update, 'The login form now remembers you.', 'no recommendation: the summary’s first line that is not a heading')
  assert.equal(rowFor(sections, 'card:ibx_r2').stateLabel, 'Review', 'only urgent cards say their priority on the row')
  assert.deepEqual([rowFor(sections, 'card:ibx_f').state, rowFor(sections, 'card:ibx_f').context], ['finished', 'An archived chat'], 'an FYI is a quiet row; an unknown chat goes by the name it had')
})

test('a chat with an open card leaves Ready for review and Earlier; its live rows stay', () => {
  const sections = inboxFor({
    threads: [
      thread('a', { unread: true }),
      thread('b', { updatedAtIso: minutesAgo(DAYS_AGO) }),
      thread('c', { inProgress: true }),
      thread('d'),
      thread('e'),
      thread('f', { updatedAtIso: minutesAgo(DAYS_AGO) }),
    ],
    pendingRequests: [{ id: 7, method: 'item/commandExecution/requestApproval', threadId: 'd', receivedAtIso: minutesAgo(3), params: { command: 'npm test' } }],
    cards: [
      card('ibx_a', { kind: 'review', threadId: 'a' }),
      card('ibx_b', { kind: 'review', threadId: 'b', snoozedUntilIso: new Date(NOW + 60 * 60_000).toISOString() }),
      card('ibx_c', { threadId: 'c' }),
      card('ibx_d', { threadId: 'd' }),
    ],
  })
  assert.deepEqual(keys(sections, 'ready').sort(), ['card:ibx_a', 'ready:thread:e'], 'a’s card stands for it; e has no card')
  assert.deepEqual(keys(sections, 'earlier'), ['earlier:thread:f'], 'b is covered by its snoozed card, which itself stays out of sight')
  assert.deepEqual(keys(sections, 'working'), ['working:c'], 'a chat still replying stays in Working')
  assert.deepEqual(keys(sections, 'needs_you'), ['request:d', 'card:ibx_c', 'card:ibx_d'], 'the native approval stays beside its chat’s card')
})

test('an answered card keeps its chat out until the chat replies again', () => {
  const cards = [answered('ibx_a', { kind: 'review', threadId: 'a' }, { resolvedAtIso: minutesAgo(10) })]
  const before = inboxFor({ threads: [thread('a', { updatedAtIso: minutesAgo(30) })], cards })
  assert.deepEqual(keys(before, 'ready'), [], 'answered after the chat’s last reply: nothing new to review')
  const after = inboxFor({ threads: [thread('a', { updatedAtIso: minutesAgo(2) })], cards })
  assert.deepEqual(keys(after, 'ready'), ['ready:thread:a'], 'the chat replied to the answer: news again')
  assert.equal(isCoveredByCard(cards, 'a', minutesAgo(10)), true, 'the same second counts as answered')
  assert.equal(isCoveredByCard([card('w', { status: 'withdrawn', withdrawnAtIso: minutesAgo(1), replacedById: '' })], 'a', minutesAgo(30)), false)
})

test('urgent and high cards lead their group; the rest keep their places', () => {
  const sections = inboxFor({
    threads: [thread('a'), thread('b', { updatedAtIso: minutesAgo(15) }), thread('q')],
    boardAttention: [{ questionId: 'q1', boardId: 'board', featureId: 'f1', title: 'Board question', prompt: 'Which?', createdAtIso: minutesAgo(4) }],
    pendingRequests: [{ id: 9, method: 'item/tool/requestUserInput', threadId: 'q', receivedAtIso: minutesAgo(2), params: {} }],
    cards: [
      card('ibx_old', { threadId: 'z', createdAtIso: minutesAgo(50) }),
      card('ibx_new', { threadId: 'z', createdAtIso: minutesAgo(1) }),
      card('ibx_high', { threadId: 'z', priority: 'high', createdAtIso: minutesAgo(3) }),
      card('ibx_urgent', { threadId: 'z', priority: 'urgent', createdAtIso: minutesAgo(2) }),
      card('ibx_low', { threadId: 'z', priority: 'low', createdAtIso: minutesAgo(90) }),
      card('ibx_r_urgent', { kind: 'review', priority: 'urgent', threadId: 'b', createdAtIso: minutesAgo(80) }),
      card('ibx_r_new', { kind: 'review', threadId: 'b', createdAtIso: minutesAgo(5) }),
      card('ibx_r_old', { kind: 'fyi', threadId: 'b', createdAtIso: minutesAgo(45) }),
    ],
  })
  assert.deepEqual(keys(sections, 'needs_you'), [
    'card:ibx_urgent', 'card:ibx_high',
    'board-question:q1', 'request:q',
    'card:ibx_old', 'card:ibx_new', 'card:ibx_low',
  ])
  assert.equal(rowFor(sections, 'card:ibx_urgent').stateLabel, 'Urgent decision')
  // a finished 30 minutes ago sits between the reviews by time; b is covered by its cards.
  assert.deepEqual(keys(sections, 'ready'), ['card:ibx_r_urgent', 'card:ibx_r_new', 'ready:thread:a', 'card:ibx_r_old'])
  assert.equal(section(sections, 'ready').total, 4)
})

test('a snoozed card drops out until its time, then comes back', () => {
  const snoozed = card('ibx_s', { snoozedUntilIso: new Date(NOW + 30 * 60_000).toISOString() })
  assert.deepEqual(keys(inboxFor({ threads: [thread('a')], cards: [snoozed] }), 'needs_you'), [])
  const woken = card('ibx_s', { snoozedUntilIso: new Date(NOW - 60_000).toISOString() })
  assert.deepEqual(keys(inboxFor({ threads: [thread('a')], cards: [woken] }), 'needs_you'), ['card:ibx_s'])
})

test('a card is unread until it is opened; the Unread tab lists only unopened ones', () => {
  const cards = [card('ibx_d'), card('ibx_r', { kind: 'review' }), card('ibx_seen', { kind: 'fyi' })]
  const all = inboxFor({ threads: [thread('a')], cards, openedCardIds: new Set(['ibx_seen']) })
  assert.equal(rowFor(all, 'card:ibx_r').unread, true)
  assert.equal(rowFor(all, 'card:ibx_seen').unread, false)
  const unread = inboxFor({ threads: [thread('a')], cards, openedCardIds: new Set(['ibx_seen']) }, { filter: 'unread' })
  assert.deepEqual(keys(unread, 'needs_you'), ['card:ibx_d'], 'a decision needs you whether or not it was opened')
  assert.deepEqual(keys(unread, 'ready'), ['card:ibx_r'])
})

test('cards being answered leave the list at once; an answer that could not be delivered asks for a retry', () => {
  const failed = answered('ibx_f', { threadId: 'b' }, { verdict: 'choose', choice: 'Postgres', resolvedAtIso: minutesAgo(8) }, { state: 'failed', attempts: 5, lastError: 'The chat is archived.' })
  const sections = inboxFor({
    threads: [thread('a'), thread('b')],
    cards: [card('ibx_d'), card('ibx_r', { kind: 'review' }), failed],
    answeringCardIds: new Set(['ibx_d']),
  })
  assert.deepEqual(keys(sections, 'needs_you'), ['card:ibx_f'])
  const row = rowFor(sections, 'card:ibx_f')
  assert.deepEqual([row.state, row.stateLabel, row.update], ['failed', "Couldn't deliver", 'The chat is archived.'])
  assert.deepEqual(keys(inboxFor({ threads: [thread('b')], cards: [failed], answeringCardIds: new Set(['ibx_f']) }), 'needs_you'), [], 'retrying')
})

test('a review shows its first picture under its row, and a decision its options', () => {
  const sections = inboxFor({
    threads: [thread('a')],
    cards: [
      card('ibx_r', { kind: 'review', evidence: [{ label: 'CI run', url: 'https://ci.example.com/run/1' }, { label: 'Home page', path: '/tmp/shots/home.png' }] }),
      card('ibx_r2', { kind: 'review', evidence: [{ label: 'Mock', url: 'https://example.com/mock.webp' }] }),
      card('ibx_f', { kind: 'fyi', evidence: [{ label: 'Chart', path: '/tmp/chart.png' }] }),
      card('ibx_d', { options: ['Redis', 'Postgres', 'Both'], recommendation: 'Postgres: we already run it.', evidence: [{ label: 'Chart', path: '/tmp/chart.png' }] }),
    ],
  })
  assert.deepEqual(rowFor(sections, 'card:ibx_r').card.thumbnail, { src: '/codex-local-image?path=%2Ftmp%2Fshots%2Fhome.png', label: 'Home page' })
  assert.deepEqual(rowFor(sections, 'card:ibx_r2').card.thumbnail, { src: 'https://example.com/mock.webp', label: 'Mock' })
  assert.equal(rowFor(sections, 'card:ibx_f').card.thumbnail, null, 'an FYI stays a quiet row')
  const decision = rowFor(sections, 'card:ibx_d').card
  assert.equal(decision.thumbnail, null, 'a decision shows its options instead')
  assert.deepEqual(decision.options, [{ label: 'Postgres', recommended: true }, { label: 'Redis', recommended: false }, { label: 'Both', recommended: false }])
})

test('search finds a card by its summary', () => {
  const sections = inboxFor({ threads: [thread('a')], cards: [card('ibx_d', { summary: 'The **flaky** login test' }), card('ibx_x')] })
  assert.deepEqual(keys(searchInbox(sections, 'flaky'), 'needs_you'), ['card:ibx_d'])
})
