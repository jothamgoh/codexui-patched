import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, so they share one copy of each class, as they do in the server. */
async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    // The Claude backend loads its SDK only when a Claude chat runs, which these tests never do.
    external: ['@anthropic-ai/claude-agent-sdk'],
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  InboxStore,
  InboxRequestError,
  MAX_CLOSED_ITEMS,
  MAX_OPEN_ITEMS_PER_CHAT,
  MAX_DELIVERY_ATTEMPTS,
  InboxService,
  createInboxTool,
  parseInboxPostArguments,
  parseInboxToolArguments,
  INBOX_DYNAMIC_TOOL_SPEC,
  INBOX_TOOL_INSTRUCTIONS,
  CLOSE_CARD_RULE,
  createClaudeInboxTool,
  createInboxRoutes,
  INBOX_ALERT_METHOD,
  inboxCardPush,
  shouldAlertInboxItem,
  INBOX_TOOL_NAME,
  INBOX_UPDATED_METHOD,
  compareInboxItems,
  inboxCardLink,
  inboxReplyText,
  inboxSnoozeChoices,
  notYetChoices,
  notYetFromDate,
  parseChatMail,
  snoozedInboxItems,
  waitingInboxItems,
  ChatMailbox,
} = await loadModules(
  '../src/server/chatMailbox.ts',
  '../src/server/inboxStore.ts',
  '../src/server/inboxService.ts',
  '../src/server/inboxTool.ts',
  '../src/server/claudeInboxTool.ts',
  '../src/server/inboxRoutes.ts',
  '../src/server/inboxAlert.ts',
  '../src/api/inbox.ts',
  '../src/utils/inbox.ts',
  '../src/utils/chatMail.ts',
)
const { withCodexChatTools, TODO_TOOL_INSTRUCTIONS } = await loadModules(
  '../src/server/codexChatTools.ts',
  '../src/server/todoTool.ts',
)
const { createTurnNotificationRouter } = await loadModules('../src/server/turnNotificationRouter.ts')
const { buildTasks, tasksNeedingYou, EVERYTHING_SCOPE, chatPipCandidates, shownInboxCards } = await loadModules(
  '../src/utils/tasksView.ts',
  '../src/utils/chatPip.ts',
  '../src/utils/notificationActivity.ts',
)
const { BackendRouter } = await loadModules('../src/server/backendRouter.ts')

const T0 = Date.parse('2026-12-12T02:00:00.000Z')

/** The inbox answers in a message the mailbox sent, as the chat shows them. */
const parseInboxReplies = (text) => parseChatMail(text).map((part) => part.reply)

/** A store in a temporary folder whose clock moves only when the test says so. */
async function setUpStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-inbox-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const stateFilePath = join(directory, 'codexui-inbox.json')
  let nowMs = T0
  const store = new InboxStore({ stateFilePath, now: () => new Date(nowMs) })
  return { store, stateFilePath, directory, advance: (ms) => { nowMs += ms } }
}

function draft(overrides = {}) {
  return {
    kind: 'review',
    priority: 'normal',
    title: 'Add dark mode toggle',
    summary: 'The toggle is in Settings.',
    recommendation: 'Ship it.',
    options: [],
    evidence: [],
    threadId: 'thread-a',
    threadTitle: 'Dark mode',
    cwd: '/work/app',
    replacesItemId: '',
    ...overrides,
  }
}

const rejectsWith = (status) => (error) => error instanceof InboxRequestError && error.status === status

/** Chats behind a fake rpc: thread/read names them, turn/start takes messages until told to fail. */
function fakeChats() {
  const calls = []
  const failures = []
  const replying = new Set()
  return {
    calls,
    failures,
    replying,
    rpc: async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/read') return { thread: { id: params.threadId, name: 'Dark mode chat', preview: 'Add a dark mode', cwd: '/work/app' } }
      if (method === 'turn/start' && failures.length > 0) throw new Error(failures.shift())
      return {}
    },
    sent: () => calls.filter((call) => call.method === 'turn/start').map((call) => ({ threadId: call.params.threadId, text: call.params.input[0].text })),
  }
}

/** The inbox with its answers going out through a mailbox to the fake chats. */
function setUpService(store, mailboxOptions = {}) {
  const chats = fakeChats()
  const published = []
  const mailbox = new ChatMailbox({
    rpc: chats.rpc,
    isReplying: (threadId) => chats.replying.has(threadId),
    settleDelayMs: 0,
    retryIntervalMs: 60_000,
    ...mailboxOptions,
  })
  const service = new InboxService({ store, rpc: chats.rpc, publish: (method, params) => published.push({ method, params }), mailbox })
  return { service, mailbox, chats, published }
}

/** An inbox whose mail goes nowhere, for tests about posting. */
const idleMailbox = () => new ChatMailbox({ rpc: async () => ({}), isReplying: () => false })

/** Retries an assertion for up to a second while background sends finish. */
async function eventually(check) {
  let lastError
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      return await check()
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw lastError
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const itemById = async (store, id) => (await store.read()).items.find((item) => item.id === id)

// ── The store ──

test('a posted card is open, saved privately, and read back by a new store', async (t) => {
  const { store, stateFilePath } = await setUpStore(t)
  const { item, snapshot } = await store.post(draft())
  assert.match(item.id, /^ibx_[0-9a-f]{12}$/u)
  assert.equal(item.status, 'open')
  assert.equal(item.snoozedUntilIso, '')
  assert.equal('replacesItemId' in item, false)
  assert.equal(snapshot.version, 1)
  assert.equal((await stat(stateFilePath)).mode & 0o777, 0o600)
  assert.deepEqual((await new InboxStore({ stateFilePath }).read()).items, [item])
})

test('replacing withdraws only an open card from the same chat', async (t) => {
  const { store } = await setUpStore(t)
  const first = (await store.post(draft())).item
  const other = (await store.post(draft({ threadId: 'thread-b' }))).item
  const second = await store.post(draft({ title: 'v2', replacesItemId: first.id }))
  assert.equal(second.replacedId, first.id)
  const withdrawn = second.snapshot.items.find((item) => item.id === first.id)
  assert.equal(withdrawn.status, 'withdrawn')
  assert.equal(withdrawn.replacedById, second.item.id)
  const notReplaced = await store.post(draft({ replacesItemId: other.id }))
  assert.equal(notReplaced.replacedId, '')
  assert.equal(notReplaced.snapshot.items.find((item) => item.id === other.id).status, 'open')
})

test('one chat cannot keep more than the open-card limit, but can still replace a card', async (t) => {
  const { store } = await setUpStore(t)
  const cards = []
  for (let index = 0; index < MAX_OPEN_ITEMS_PER_CHAT; index += 1) cards.push((await store.post(draft({ title: `card ${index}` }))).item)
  await assert.rejects(store.post(draft()), rejectsWith(409))
  assert.equal((await store.post(draft({ replacesItemId: cards[0].id }))).replacedId, cards[0].id)
  await store.post(draft({ threadId: 'thread-b' }))
})

test('answers are checked against the card they answer', async (t) => {
  const { store } = await setUpStore(t)
  const review = (await store.post(draft())).item
  const decision = (await store.post(draft({ kind: 'decision', options: ['Postgres', 'SQLite'] }))).item
  const openQuestion = (await store.post(draft({ kind: 'decision' }))).item
  const fyi = (await store.post(draft({ kind: 'fyi' }))).item
  const fyiWithReply = (await store.post(draft({ kind: 'fyi' }))).item

  await assert.rejects(store.resolve(review.id, { verdict: 'choose', comment: 'x' }), /review card can't be answered with "choose"/u)
  await assert.rejects(store.resolve(fyi.id, { verdict: 'approve' }), rejectsWith(400))
  await assert.rejects(store.resolve(review.id, { verdict: 'changes', comment: '  ' }), /Say what should change first/u)
  await assert.rejects(store.resolve(decision.id, { verdict: 'choose', choice: 'MySQL' }), rejectsWith(400))
  await assert.rejects(store.resolve(openQuestion.id, { verdict: 'choose' }), /Type an answer first/u)
  await assert.rejects(store.resolve(decision.id, { verdict: 'choose', comment: '  ' }), /Pick an option or type your answer first/u, 'neither an option nor words')
  await assert.rejects(store.resolve('ibx_missing', { verdict: 'approve' }), rejectsWith(404))

  const approved = await store.resolve(review.id, { verdict: 'approve', comment: ' ship it ' })
  assert.deepEqual(approved.item.resolution, { verdict: 'approve', choice: '', comment: 'ship it', resolvedAtIso: approved.item.updatedAtIso })
  assert.deepEqual(approved.item.delivery, { state: 'waiting', attempts: 0, lastError: '' })
  assert.equal('snoozedUntilIso' in approved.item, false)
  await assert.rejects(store.resolve(review.id, { verdict: 'approve' }), rejectsWith(409))

  assert.equal((await store.resolve(decision.id, { verdict: 'choose', choice: ' SQLite ' })).item.resolution.choice, 'SQLite')
  const askedBack = (await store.post(draft({ kind: 'decision', options: ['Calm task page', 'Not yet'] }))).item
  assert.deepEqual((await store.resolve(askedBack.id, { verdict: 'choose', comment: ' What is the calm task page? ' })).item.resolution,
    { verdict: 'choose', choice: '', comment: 'What is the calm task page?', resolvedAtIso: (await store.read()).items.find((item) => item.id === askedBack.id).updatedAtIso },
    'words alone answer a card that has options: a question back, or an answer the options miss')
  assert.equal((await store.resolve(openQuestion.id, { verdict: 'choose', comment: 'Use the cache' })).item.resolution.comment, 'Use the cache')
  assert.deepEqual((await store.resolve(fyi.id, { verdict: 'ack' })).item.delivery, { state: 'none' }, 'a plain "got it" sends nothing')
  assert.equal((await store.resolve(fyiWithReply.id, { verdict: 'ack', comment: 'Thanks, keep me posted.' })).item.delivery.state, 'waiting')
})

test('snoozing needs a future time within 30 days, and an empty time wakes the card', async (t) => {
  const { store } = await setUpStore(t)
  const { item } = await store.post(draft())
  await assert.rejects(store.snooze(item.id, new Date(T0 - 1000).toISOString()), rejectsWith(400))
  await assert.rejects(store.snooze(item.id, new Date(T0 + 31 * 86_400_000).toISOString()), rejectsWith(400))
  await assert.rejects(store.snooze(item.id, 'tomorrow'), rejectsWith(400))
  const until = new Date(T0 + 3_600_000).toISOString()
  assert.equal((await store.snooze(item.id, until)).items[0].snoozedUntilIso, until)
  assert.equal((await store.snooze(item.id, '')).items[0].snoozedUntilIso, '')
})

test('a send is retried until the attempt limit, then waits for the user to retry', async (t) => {
  const { store } = await setUpStore(t)
  const { item } = await store.post(draft())
  await store.resolve(item.id, { verdict: 'approve' })
  for (let attempt = 1; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    assert.deepEqual((await store.recordDelivery([item.id], 'busy')).items[0].delivery, { state: 'waiting', attempts: attempt, lastError: 'busy' })
  }
  assert.deepEqual((await store.recordDelivery([item.id], 'busy')).items[0].delivery, { state: 'failed', attempts: MAX_DELIVERY_ATTEMPTS, lastError: 'busy' })
  assert.deepEqual((await store.retryDelivery(item.id)).item.delivery, { state: 'waiting', attempts: 0, lastError: '' })
  await assert.rejects(store.retryDelivery(item.id), rejectsWith(409))
  assert.equal((await store.recordDelivery([item.id], '')).items[0].delivery.state, 'delivered')
})

test('loading drops malformed cards and keeps open cards, answers on their way, and the newest closed cards', async (t) => {
  const { store, stateFilePath } = await setUpStore(t)
  const base = { ...draft(), id: '', createdAtIso: '2026-12-01T00:00:00.000Z', updatedAtIso: '2026-12-01T00:00:00.000Z' }
  const resolved = (id, updatedAtIso, delivery) => ({
    ...base, id, updatedAtIso, status: 'resolved', resolution: { verdict: 'approve', choice: '', comment: '', resolvedAtIso: updatedAtIso }, delivery,
  })
  const closed = Array.from({ length: MAX_CLOSED_ITEMS + 5 }, (_, index) =>
    resolved(`ibx_closed${String(index).padStart(3, '0')}`, new Date(T0 - (index + 1) * 60_000).toISOString(), { state: 'delivered', deliveredAtIso: '' }))
  const oldWaiting = resolved('ibx_oldwaiting', '2026-01-01T00:00:00.000Z', { state: 'waiting', attempts: 2, lastError: 'busy' })
  const open = { ...base, id: 'ibx_open1', status: 'open', snoozedUntilIso: '' }
  const malformed = [{ ...base, id: 'ibx_bad', kind: 'memo', status: 'open' }, { ...base, id: 'ibx_bad2', status: 'resolved' }, { ...base, id: '', status: 'open' }]
  await writeFile(stateFilePath, JSON.stringify({ schemaVersion: 1, version: 7, items: [open, ...closed, oldWaiting, ...malformed] }))
  assert.equal((await store.read()).items.length, MAX_CLOSED_ITEMS + 7)

  const { snapshot } = await store.post(draft())
  assert.equal(snapshot.version, 8)
  const ids = new Set(snapshot.items.map((item) => item.id))
  assert.equal(snapshot.items.filter((item) => item.status === 'open').length, 2)
  assert.equal(ids.has('ibx_oldwaiting'), true, 'an answer still on its way is never pruned')
  assert.equal(snapshot.items.filter((item) => item.id.startsWith('ibx_closed')).length, MAX_CLOSED_ITEMS)
  assert.equal(ids.has(`ibx_closed${String(MAX_CLOSED_ITEMS + 4).padStart(3, '0')}`), false, 'the oldest closed card goes first')
})

test('a damaged inbox file is reported and never overwritten', async (t) => {
  const { store, stateFilePath } = await setUpStore(t)
  await writeFile(stateFilePath, '{"items": [oops')
  await assert.rejects(store.read(), /codexui-inbox\.json is not valid inbox state/u)
  await assert.rejects(store.post(draft()), /not valid inbox state/u)
  assert.equal(await readFile(stateFilePath, 'utf8'), '{"items": [oops')
})

// ── The tool ──

test('tool arguments get defaults, one-line titles and choices, and errors that say how to fix the call', () => {
  assert.deepEqual(parseInboxPostArguments({ kind: 'review', title: ' Cache\nit ', summary: 'Faster.\n\nMuch.', options: ['a', 'b'] }), {
    kind: 'review',
    priority: 'normal',
    title: 'Cache it',
    summary: 'Faster.\n\nMuch.',
    recommendation: '',
    options: [],
    evidence: [],
    replacesItemId: '',
  })
  const parsed = parseInboxPostArguments({
    kind: 'decision',
    title: 'x'.repeat(200),
    summary: 's',
    options: ['Use\nA', 'B', 'Use A'],
    recommendation: ' Use A, since it is faster. ',
    evidence: [{ path: '/tmp/shot.png' }, { label: 'PR', url: 'https://github.com/o/r/pull/1' }],
    priority: 'urgent',
  })
  assert.equal(parsed.title.length, 120)
  assert.deepEqual(parsed.options, ['Use A', 'B'])
  assert.equal(parsed.recommendation, 'Use A, since it is faster.')
  assert.deepEqual(parsed.evidence, [{ label: 'shot.png', path: '/tmp/shot.png' }, { label: 'PR', url: 'https://github.com/o/r/pull/1' }])
  const fails = (args, pattern) => assert.throws(() => parseInboxPostArguments({ kind: 'review', title: 't', summary: 's', ...args }), pattern)
  fails({ kind: 'memo' }, /kind must be one of decision, review, fyi/u)
  fails({ kind: 'idea' }, /kind must be one of/u)
  fails({ title: ' ' }, /title is required/u)
  fails({ summary: undefined }, /summary is required/u)
  fails({ kind: 'decision', options: ['only'] }, /at least two options/u)
  fails({ kind: 'decision', options: ['1', '2', '3', '4', '5', '6', '7'] }, /at most 6 options/u)
  fails({ evidence: [{ label: 'x', path: 'shot.png' }] }, /absolute path/u)
  fails({ evidence: [{ label: 'x', url: 'ftp://host/file' }] }, /http\(s\) link/u)
  fails({ evidence: [{ label: 'x', path: '/a.png', url: 'https://a.b' }] }, /exactly one of path or url/u)
  fails({ priority: 'asap' }, /priority must be one of/u)
})

test('a decision card needs a recommendation: the tool refuses one without and says what to add; a review or fyi needs none', async (t) => {
  const refusal = 'A decision needs a recommendation: add recommendation, saying what you suggest and why in a sentence, such as "I suggest the JR Fit, since its counter is inside the station."'
  for (const recommendation of [undefined, '', '   ']) {
    assert.throws(() => parseInboxPostArguments({ kind: 'decision', title: 'Which car?', summary: 'Three fit.', options: ['JR Fit', 'Nippon'], recommendation }), { message: refusal })
  }
  assert.throws(() => parseInboxPostArguments({ kind: 'decision', title: 'Which day?', summary: 'Pick one.' }), { message: refusal }, 'a typed answer too')
  for (const kind of ['review', 'fyi']) assert.equal(parseInboxPostArguments({ kind, title: 'Done', summary: 's' }).recommendation, '')

  const { store } = await setUpStore(t)
  const tool = createInboxTool(setUpService(store).service)
  await assert.rejects(tool.run('thread-a', { kind: 'decision', title: 'Which car?', summary: 'Three fit.', options: ['JR Fit', 'Nippon'] }), { message: refusal })
  assert.deepEqual((await store.read()).items, [], 'nothing is posted')
  const { kind, recommendation } = INBOX_DYNAMIC_TOOL_SPEC.inputSchema.properties
  assert.match(kind.description, /^decision: a choice only the user can make, with your recommendation\./u)
  assert.match(recommendation.description, /Required for a decision\.$/u)
})

test('the tool posts a card from its chat, names the chat, and tells open pages', async (t) => {
  const { store, directory } = await setUpStore(t)
  const { service, chats, published } = setUpService(store)
  const tool = createInboxTool(service)
  const shot = join(directory, 'after.png')
  await writeFile(shot, 'png')

  const result = await tool.handleDynamicToolCall({
    threadId: 'thread-a',
    turnId: 'turn-1',
    arguments: { kind: 'review', title: 'Dark mode', summary: 'Done.', evidence: [{ label: 'After', path: shot }] },
  })
  assert.equal(result.success, true)
  const [item] = (await store.read()).items
  assert.equal(result.contentItems[0].text, `Posted the card as ${item.id}. Their answer will arrive later as a message in this chat starting with [Inbox]; don't wait or poll for it.`)
  assert.deepEqual({ threadId: item.threadId, threadTitle: item.threadTitle, cwd: item.cwd }, { threadId: 'thread-a', threadTitle: 'Dark mode chat', cwd: '/work/app' })
  assert.deepEqual(item.evidence, [{ label: 'After', path: shot }])
  assert.deepEqual(chats.calls.map((call) => call.method), ['thread/read'])
  assert.equal(published[0].method, INBOX_UPDATED_METHOD)
  assert.deepEqual(published[0].params.snapshot.items, [item])

  assert.match(await tool.run('thread-a', { kind: 'review', title: 'Dark mode v2', summary: 'Done.', replacesItemId: item.id }), new RegExp(`It replaces ${item.id}\\.`, 'u'))
  assert.match(await tool.run('thread-a', { kind: 'review', title: 'v3', summary: 'Done.', replacesItemId: 'ibx_nothere' }), /ibx_nothere was not an open card from this chat/u)
  await assert.rejects(tool.run('thread-a', { kind: 'review', title: 't', summary: 's', evidence: [{ path: join(directory, 'missing.png') }] }), /These evidence files do not exist/u)
  await assert.rejects(tool.run('', { kind: 'review', title: 't', summary: 's' }), /could not tell which chat/u)
})

test("a card's text past its limits is cut at a word, never refused, and the answer says what was cut", async (t) => {
  const { store } = await setUpStore(t)
  const { service } = setUpService(store)
  const tool = createInboxTool(service)
  const title = 'Which rental car should I get ready to book for the whole family trip to Madarao, from 23 to 30 January, with snow tyres and chains'
  assert.ok(title.length > 120)

  const answer = await tool.run('thread-a', { kind: 'decision', title, summary: 'Three cars fit.', recommendation: 'I suggest the JR Fit, since its counter is inside the station.', options: ['JR Fit', `Nippon Fit ${'with a long note '.repeat(15)}`] })
  const [item] = (await store.read()).items
  assert.equal(item.title, 'Which rental car should I get ready to book for the whole family trip to Madarao, from 23 to 30 January, with snow…')
  assert.ok(item.options[1].length <= 200 && item.options[1].endsWith('note…'), item.options[1])
  assert.equal(answer, `Posted the card as ${item.id}. Shortened to fit: options[1] to 200 characters and title to 120 characters, cut at a word and ending in "…". Their answer will arrive later as a message in this chat starting with [Inbox]; don't wait or poll for it.`)
})

test('a chat whose details cannot be read still posts its card', async (t) => {
  const { store } = await setUpStore(t)
  const service = new InboxService({ store, rpc: async () => { throw new Error('thread not found') }, publish() {}, mailbox: idleMailbox() })
  await createInboxTool(service).run('thread-x', { kind: 'decision', title: 'Pick one', summary: 's', recommendation: 'The first, since it is cheaper.' })
  const [item] = (await store.read()).items
  assert.deepEqual({ threadId: item.threadId, threadTitle: item.threadTitle, cwd: item.cwd }, { threadId: 'thread-x', threadTitle: '', cwd: '' })
})

test('Codex chats CodexUI starts get the tool and its instructions once', () => {
  const chat = withCodexChatTools({ cwd: '/work/app', dynamicTools: [{ name: 'inbox_post', description: 'stale copy' }] })
  assert.deepEqual(chat.dynamicTools.map((spec) => spec.name), ['todo_update', INBOX_TOOL_NAME])
  assert.deepEqual(chat.dynamicTools[1], INBOX_DYNAMIC_TOOL_SPEC)
  assert.ok(chat.developerInstructions.endsWith(`${TODO_TOOL_INSTRUCTIONS}\n\n${INBOX_TOOL_INSTRUCTIONS}`))
  assert.deepEqual(withCodexChatTools(chat).dynamicTools.map((spec) => spec.name), ['todo_update', INBOX_TOOL_NAME])
})

test('the tool tells agents when to post, how cards differ from to-dos and replies, and not to wait', () => {
  const text = `${INBOX_DYNAMIC_TOOL_SPEC.description} ${INBOX_TOOL_INSTRUCTIONS}`
  for (const kind of ['decision', 'review', 'fyi']) assert.match(text, new RegExp(`\\b${kind}\\b`, 'u'))
  assert.doesNotMatch(text, /\bidea\b/u)
  assert.match(text, /To propose new work for the user, add it to their Tasks list with todo_update instead of posting a card\./u)
  assert.match(text, /sparingly/u)
  assert.match(text, /absolute paths/u)
  assert.match(text, /todo_update/u)
  assert.match(text, /ask in your reply instead/u)
  assert.match(text, /\[Inbox\]/u)
  assert.match(text, /don't wait or poll/u)
  assert.match(text, /Post a review when a \[Task\] note shows finished work the user should sign off\./u)
  assert.ok(text.length < 1_300, `keep it short (${String(text.length)} characters)`)
  const { summary, title, recommendation } = INBOX_DYNAMIC_TOOL_SPEC.inputSchema.properties
  assert.match(summary.description, /Lead with the outcome in one sentence, then one item per line as "Topic: plain sentence" with the real numbers and dates/u)
  assert.match(summary.description, /what you didn't do or couldn't check/u)
  assert.match(title.description, /The question or the outcome in plain words/u)
  assert.match(recommendation.description, /I suggest the JR Fit, since/u)
})

test('the tool tells agents to close a card once the user answers it in chat or it no longer applies, and never to decide one for the user', () => {
  assert.equal(CLOSE_CARD_RULE, "When the user answers a card's question in chat, or it no longer applies, close the card with a few words why instead of leaving it open. Never close a card the user still has to decide, and never answer a card for them.")
  assert.ok(INBOX_TOOL_INSTRUCTIONS.includes(` ${CLOSE_CARD_RULE} `), 'every chat with the tool reads it')
  assert.match(INBOX_DYNAMIC_TOOL_SPEC.description, /To close a card this chat posted, give only closeItemId and closeReason\.$/u)
  const { closeItemId, closeReason } = INBOX_DYNAMIC_TOOL_SPEC.inputSchema.properties
  assert.match(closeItemId.description, /when the user answered its question in chat, or it no longer applies\. No alert goes out and no answer comes back\./u)
  assert.match(closeReason.description, /"You answered in chat", "No longer needed: the trip is cancelled"/u)
})

test('Claude chats get the same tool, with the instructions in its description', async (t) => {
  const { store } = await setUpStore(t)
  const { service } = setUpService(store)
  const claudeTool = createClaudeInboxTool(createInboxTool(service))
  assert.equal(claudeTool.name, 'inbox_post')
  assert.ok(claudeTool.description.endsWith(INBOX_TOOL_INSTRUCTIONS))
  assert.deepEqual(Object.keys(claudeTool.shape), ['kind', 'title', 'summary', 'recommendation', 'options', 'evidence', 'priority', 'replacesItemId', 'closeItemId', 'closeReason'])
  assert.equal(claudeTool.shape.kind.safeParse('review').success, true)
  assert.equal(claudeTool.shape.kind.safeParse('memo').success, false)
  assert.equal(claudeTool.shape.evidence.safeParse([{ url: 'https://example.com' }]).success, true)
  assert.equal(claudeTool.shape.priority.safeParse(undefined).success, true)

  const reply = await claudeTool.handler({ threadId: 'claude-session-1', turnId: 'turn-1', model: 'claude-opus-5-5' }, { kind: 'decision', title: 'Pick a cache', summary: 's', recommendation: 'Redis, since it survives a restart.', options: ['Redis', 'Memory'] })
  const [item] = (await store.read()).items
  assert.match(reply, new RegExp(`^Posted the card as ${item.id}\\.`, 'u'))
  assert.equal(item.threadId, 'claude-session-1')
  assert.deepEqual(item.options, ['Redis', 'Memory'])
})

// ── Answers going back to the chat ──

test('an answer goes to its idle chat at once, is marked delivered, and alerts nobody', async (t) => {
  const { store } = await setUpStore(t)
  const { service, chats, published } = setUpService(store)
  const { item } = await store.post(draft())
  await service.answer(item.id, { verdict: 'approve' })
  await eventually(async () => assert.equal((await itemById(store, item.id)).delivery.state, 'delivered'))
  assert.deepEqual(chats.calls.map((call) => call.method), ['thread/resume', 'turn/start'])
  assert.deepEqual(chats.sent(), [{ threadId: 'thread-a', text: `[Inbox] Approved your review “Add dark mode toggle” (card ${item.id}).` }])
  assert.deepEqual(new Set(published.map((entry) => entry.method)), new Set([INBOX_UPDATED_METHOD]), 'answering sends no alert')
  assert.equal(published.at(-1).params.snapshot.items[0].delivery.state, 'delivered')
})

test('answers for a busy chat wait for its reply to end, then go out together in the order given', async (t) => {
  const { store, advance } = await setUpStore(t)
  const { service, mailbox, chats } = setUpService(store)
  const first = (await store.post(draft({ title: 'First' }))).item
  const second = (await store.post(draft({ title: 'Second' }))).item
  chats.replying.add('thread-a')
  await service.answer(first.id, { verdict: 'approve' })
  advance(1_000)
  await service.answer(second.id, { verdict: 'changes', comment: 'Rename it.\n\nThen ship.' })
  await delay(30)
  assert.deepEqual(chats.sent(), [], 'nothing is sent while the chat is replying')
  assert.equal((await itemById(store, first.id)).delivery.state, 'waiting')

  mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'thread-b', turn: { id: 'turn-8' } } })
  chats.replying.delete('thread-a')
  await delay(30)
  assert.deepEqual(chats.sent(), [], "another chat's reply ending sends nothing")

  mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'thread-a', turn: { id: 'turn-9' } } })
  await eventually(() => assert.equal(chats.sent().length, 1))
  const replies = parseInboxReplies(chats.sent()[0].text)
  assert.deepEqual(replies.map((reply) => reply.cardId), [first.id, second.id])
  assert.deepEqual(replies.map((reply) => reply.comment), ['', 'Rename it.\n\nThen ship.'])
  await eventually(async () => assert.deepEqual((await store.read()).items.map((item) => item.delivery.state), ['delivered', 'delivered']))
})

test('a failed send is retried after the next reply, and after the limit waits for the user to retry', async (t) => {
  const { store } = await setUpStore(t)
  const { service, mailbox, chats } = setUpService(store)
  const { item } = await store.post(draft())
  chats.failures.push(...Array.from({ length: MAX_DELIVERY_ATTEMPTS }, () => 'Session is busy in another app'))
  await service.answer(item.id, { verdict: 'approve' })
  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    if (attempt > 1) mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'thread-a' } })
    await eventually(async () => assert.equal((await itemById(store, item.id)).delivery.attempts, attempt))
  }
  assert.deepEqual((await itemById(store, item.id)).delivery, { state: 'failed', attempts: MAX_DELIVERY_ATTEMPTS, lastError: 'Session is busy in another app' })
  mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'thread-a' } })
  await delay(30)
  assert.equal(chats.sent().length, MAX_DELIVERY_ATTEMPTS, 'a failed answer waits for the user')
  await service.retryDelivery(item.id)
  await eventually(async () => assert.equal((await itemById(store, item.id)).delivery.state, 'delivered'))
  assert.equal(chats.sent().length, MAX_DELIVERY_ATTEMPTS + 1)
})

test('answers a restart left waiting go out once the new server starts', async (t) => {
  const { store, stateFilePath } = await setUpStore(t)
  const { item } = await store.post(draft())
  await store.resolve(item.id, { verdict: 'reject', comment: 'Not now.' })

  const { mailbox, chats } = setUpService(new InboxStore({ stateFilePath }), { retryIntervalMs: 10 })
  t.after(() => mailbox.stop())
  await mailbox.start()
  await eventually(async () => assert.equal((await itemById(store, item.id)).delivery.state, 'delivered'))
  assert.deepEqual(chats.sent(), [{ threadId: 'thread-a', text: `[Inbox] Rejected your review “Add dark mode toggle” (card ${item.id}).\nNot now.` }])
})

test('answers reach Claude chats through Claude and other chats through Codex', async (t) => {
  const { store } = await setUpStore(t)
  const backend = () => {
    const calls = []
    return { calls, rpc: async (method, params) => { calls.push(`${method} ${params.threadId}`); return {} } }
  }
  const codex = backend()
  const claude = backend()
  const chats = new BackendRouter(codex, claude)
  const mailbox = new ChatMailbox({ rpc: (method, params) => chats.rpc(method, params), isReplying: () => false, settleDelayMs: 0 })
  const service = new InboxService({ store, rpc: (method, params) => chats.rpc(method, params), publish() {}, mailbox })
  const claudeCard = (await store.post(draft({ threadId: 'claude-0d1e2f3a' }))).item
  const codexCard = (await store.post(draft({ threadId: '01a2b3c4-5d6e' }))).item
  await service.answer(claudeCard.id, { verdict: 'approve' })
  await service.answer(codexCard.id, { verdict: 'approve' })
  await eventually(async () => assert.deepEqual((await store.read()).items.map((item) => item.delivery.state), ['delivered', 'delivered']))
  assert.deepEqual(claude.calls, ['thread/resume claude-0d1e2f3a', 'turn/start claude-0d1e2f3a'])
  assert.deepEqual(codex.calls, ['thread/resume 01a2b3c4-5d6e', 'turn/start 01a2b3c4-5d6e'])
})

test('a plain "got it" on an FYI sends nothing to the chat', async (t) => {
  const { store } = await setUpStore(t)
  const { service, chats } = setUpService(store)
  const { item } = await store.post(draft({ kind: 'fyi' }))
  await service.answer(item.id, { verdict: 'ack' })
  await delay(30)
  assert.deepEqual(chats.calls, [])
  assert.deepEqual((await itemById(store, item.id)).delivery, { state: 'none' })
})

// ── A chat closing a card it posted ──

/** A posted card's own fields, as a closed card keeps them. */
const postedFields = ({ status: _status, snoozedUntilIso: _snoozed, ...fields }) => fields

test('only the chat that posted a card closes it, open or snoozed, with when and why; a card no longer open stays as it was', async (t) => {
  const { store, stateFilePath, advance } = await setUpStore(t)
  const decision = (await store.post(draft({ kind: 'decision', title: 'Which change next?', options: ['Calm task page', 'Not yet'] }))).item
  const snoozed = (await store.post(draft({ title: 'Trip budget' }))).item
  await store.snooze(snoozed.id, new Date(T0 + 3_600_000).toISOString())
  const answered = (await store.post(draft({ title: 'Login fix' }))).item
  await store.resolve(answered.id, { verdict: 'approve' })
  const replaced = (await store.post(draft({ title: 'v1' }))).item
  await store.post(draft({ title: 'v2', replacesItemId: replaced.id }))

  await assert.rejects(store.close(decision.id, 'thread-b', 'You answered in chat'), (error) => rejectsWith(403)(error) && /Only the chat that posted a card can close it/u.test(error.message))
  assert.equal((await itemById(store, decision.id)).status, 'open', "another chat's try changes nothing")
  await assert.rejects(store.close('ibx_000000000000', 'thread-a', 'You answered in chat'), rejectsWith(404))

  advance(60_000)
  const closedAtIso = new Date(T0 + 60_000).toISOString()
  const closed = await store.close(decision.id, 'thread-a', 'You answered in chat')
  assert.equal(closed.closed, true)
  assert.deepEqual(closed.item, { ...postedFields(decision), updatedAtIso: closedAtIso, status: 'closed', closedAtIso, reason: 'You answered in chat' })
  assert.deepEqual(closed.snapshot.items.find((item) => item.id === decision.id), closed.item)
  assert.equal((await store.close(snoozed.id, 'thread-a', 'No longer needed: the trip is cancelled')).item.status, 'closed', 'a snoozed card is still open')

  const version = (await store.read()).version
  for (const [id, status] of [[decision.id, 'closed'], [answered.id, 'resolved'], [replaced.id, 'withdrawn']]) {
    const again = await store.close(id, 'thread-a', 'Never mind')
    assert.deepEqual([again.closed, again.item.status], [false, status], `a ${status} card stays ${status}`)
  }
  assert.equal((await store.read()).version, version, 'and nothing is written')
  assert.equal((await itemById(store, decision.id)).reason, 'You answered in chat', 'the first reason stands')

  await assert.rejects(store.resolve(decision.id, { verdict: 'choose', choice: 'Not yet' }), (error) => rejectsWith(409)(error) && error.message === 'Its chat already closed this card (You answered in chat).')
  await assert.rejects(store.snooze(decision.id, ''), rejectsWith(409))
  assert.deepEqual(await itemById(new InboxStore({ stateFilePath }), decision.id), closed.item, 'read back by a new store')
})

test('a closed card reads back as saved, beside replaced cards saved before cards could be closed', async (t) => {
  const { store, stateFilePath } = await setUpStore(t)
  const { replacesItemId: _replaces, ...fields } = draft()
  const base = { ...fields, createdAtIso: '2026-12-12T01:00:00.000Z', updatedAtIso: '2026-12-12T01:30:00.000Z' }
  const closed = { ...base, id: 'ibx_aaaaaaaaaaaa', status: 'closed', closedAtIso: '2026-12-12T01:30:00.000Z', reason: 'You answered in chat' }
  const replaced = { ...base, id: 'ibx_bbbbbbbbbbbb', status: 'withdrawn', withdrawnAtIso: '2026-12-12T01:30:00.000Z', replacedById: 'ibx_cccccccccccc' }
  await writeFile(stateFilePath, JSON.stringify({ schemaVersion: 1, version: 4, items: [closed, replaced] }))
  assert.deepEqual((await store.read()).items, [closed, replaced])
})

test("a chat closing its card sends nothing back to the chat and alerts nobody; open pages see it closed", async (t) => {
  const { store } = await setUpStore(t)
  const { service, mailbox, chats, published } = setUpService(store)
  const harness = routerHarness()
  t.after(() => harness.router.dispose())
  const { item } = await service.post('thread-a', draft({ kind: 'decision', title: 'Which change next?', options: ['Calm task page', 'Not yet'] }))
  published.length = 0
  chats.calls.length = 0

  const result = await service.close('thread-a', item.id, 'You answered in chat')
  assert.equal(result.closed, true)
  assert.deepEqual(published.map((entry) => entry.method), [INBOX_UPDATED_METHOD], 'pages hear of it; no alert is published')
  assert.equal(published[0].params.snapshot.items.find((card) => card.id === item.id).status, 'closed')
  for (const entry of published) harness.emit({ ...entry, atIso: new Date(T0).toISOString() })
  mailbox.handleNotification({ method: 'turn/completed', params: { threadId: 'thread-a', turn: { id: 'turn-2' } } })
  await delay(30)
  assert.deepEqual(chats.calls, [], 'no [Inbox] message goes to the chat, now or after its reply')
  assert.deepEqual([harness.webPush, harness.telegram, harness.held], [[], [], []], 'no push, no Telegram message')

  published.length = 0
  assert.equal((await service.close('thread-a', item.id, 'You answered in chat')).closed, false)
  assert.deepEqual(published, [], 'closing it again changes nothing, so nothing is published')
})

test('a call that closes a card gives only its id and a few words why; a call that mixes it with a card to post is refused, saying how to fix it', () => {
  assert.deepEqual(parseInboxToolArguments({ closeItemId: ' ibx_0123456789ab ', closeReason: ' You answered\nin chat. ' }), { action: 'close', itemId: 'ibx_0123456789ab', reason: 'You answered in chat' })
  assert.deepEqual(parseInboxToolArguments({ closeItemId: 'ibx_0123456789ab', closeReason: 'No longer needed', title: '', options: [], evidence: [] }).action, 'close', 'empty card fields are not a card')
  assert.deepEqual(parseInboxToolArguments({ kind: 'fyi', title: 'Backup done', summary: 'Nothing failed.' }), { action: 'post', card: parseInboxPostArguments({ kind: 'fyi', title: 'Backup done', summary: 'Nothing failed.' }) })

  const shortened = []
  const long = parseInboxToolArguments({ closeItemId: 'ibx_0123456789ab', closeReason: 'No longer needed now that the trip is off, '.repeat(4) }, shortened)
  assert.ok(long.reason.length <= 120 && long.reason.endsWith('…'), long.reason)
  assert.deepEqual(shortened, [{ field: 'closeReason', limit: 120 }])

  assert.throws(() => parseInboxToolArguments({ closeItemId: 'ibx_0123456789ab', closeReason: 'x', kind: 'decision', title: 'Which?', summary: 's' }),
    /^Error: A call closes a card or posts one: to close ibx_0123456789ab, give only closeItemId and closeReason, and leave out kind, title, summary\. To swap a card for a new one, post the new card with replacesItemId\.$/u)
  assert.throws(() => parseInboxToolArguments({ closeItemId: 'ibx_0123456789ab', closeReason: 'x', priority: 'low' }), /leave out priority\./u)
  assert.throws(() => parseInboxToolArguments({ closeItemId: 'ibx_0123456789ab' }), /closeReason is required: a few words why, as the user reads them, such as "You answered in chat"\./u)
  assert.throws(() => parseInboxToolArguments({ closeItemId: 'ibx_0123456789ab', closeReason: ' . ' }), /closeReason is required/u)
  assert.throws(() => parseInboxToolArguments({ closeReason: 'You answered in chat' }), /closeReason goes with closeItemId, the id of the card to close\./u)
  assert.throws(() => parseInboxToolArguments({}), /kind must be one of/u, 'with nothing to close, a call posts a card, which needs one')
})

test('a chat closes its card through the tool, as Codex and Claude call it: nothing is posted, and the answer says what happened', async (t) => {
  const { store } = await setUpStore(t)
  const { service, chats, published } = setUpService(store)
  const tool = createInboxTool(service)
  const asked = (await service.post('thread-a', draft({ kind: 'decision', title: 'Which change next?', options: ['Calm task page', 'Not yet'] }))).item
  published.length = 0

  const result = await tool.handleDynamicToolCall({ threadId: 'thread-a', turnId: 'turn-2', arguments: { closeItemId: asked.id, closeReason: 'You answered in chat' } })
  assert.deepEqual(result, { contentItems: [{ type: 'inputText', text: `Closed ${asked.id} (“Which change next?”). No alert goes out, and no answer will come.` }], success: true })
  const [only] = (await store.read()).items
  assert.deepEqual([(await store.read()).items.length, only.status, only.reason], [1, 'closed', 'You answered in chat'], 'closed, and no card posted')
  assert.deepEqual(published.map((entry) => entry.method), [INBOX_UPDATED_METHOD])
  assert.equal(await tool.run('thread-a', { closeItemId: asked.id, closeReason: 'Never mind' }), `${asked.id} (“Which change next?”) was already closed (“You answered in chat”), so nothing changed.`)

  const review = (await service.post('thread-a', draft({ title: 'Login fix' }))).item
  chats.replying.add('thread-a')
  await service.answer(review.id, { verdict: 'approve' })
  assert.equal(await tool.run('thread-a', { closeItemId: review.id, closeReason: 'You answered in chat' }),
    `${review.id} (“Login fix”) was already answered, so nothing changed. The answer will arrive as a message in this chat starting with [Inbox].`)
  assert.equal((await itemById(store, review.id)).status, 'resolved', 'the answer stands')
  const first = (await service.post('thread-a', draft({ title: 'Budget v1' }))).item
  const second = (await service.post('thread-a', { ...draft({ title: 'Budget v2' }), replacesItemId: first.id })).item
  assert.equal(await tool.run('thread-a', { closeItemId: first.id, closeReason: 'No longer needed' }),
    `${first.id} (“Budget v1”) was replaced by ${second.id}, so nothing changed. Close ${second.id} instead if it no longer applies.`)

  const theirs = (await service.post('thread-b', draft({ title: 'Theirs' }))).item
  await assert.rejects(tool.run('thread-a', { closeItemId: theirs.id, closeReason: 'You answered in chat' }), /Only the chat that posted a card can close it, and another chat posted this one\./u)
  assert.equal((await itemById(store, theirs.id)).status, 'open')
  await assert.rejects(tool.run('thread-a', { closeItemId: 'ibx_000000000000', closeReason: 'You answered in chat' }), /^Error: No card has the id ibx_000000000000: use the id inbox_post answered with when it posted the card\.$/u)

  const claudeTool = createClaudeInboxTool(tool)
  for (const field of ['kind', 'title', 'summary']) assert.equal(claudeTool.shape[field].safeParse(undefined).success, true, `closing leaves ${field} out`)
  const hotel = (await service.post('claude-session-1', draft({ kind: 'decision', title: 'Which hotel?', options: ['Hilton', 'Marriott'] }))).item
  const answer = await claudeTool.handler({ threadId: 'claude-session-1', turnId: 'turn-1', model: 'claude-opus-5-5' }, { closeItemId: hotel.id, closeReason: 'No longer needed: the trip is cancelled' })
  assert.equal(answer, `Closed ${hotel.id} (“Which hotel?”). No alert goes out, and no answer will come.`)
  assert.equal((await itemById(store, hotel.id)).reason, 'No longer needed: the trip is cancelled')
})

test("a decision its chat closes stops floating, leaves the Tasks tab's dot and the queue, and shows under Resolved", async (t) => {
  const { store } = await setUpStore(t)
  const tool = createInboxTool(setUpService(store).service)
  await tool.run('claude-everything', { kind: 'decision', title: 'Which change next?', summary: 'Two ideas.', recommendation: 'The calm task page, since it is half done.', options: ['Calm task page', 'Not yet'] })
  const [card] = (await store.read()).items
  const nowMs = T0 + 60_000
  // As App feeds the floating card and the Tasks tab: the open decisions, and the Tasks list's rows.
  const floating = (items) => chatPipCandidates({ waiting: [], decisions: shownInboxCards(items, nowMs).filter((item) => item.kind === 'decision') })
  const tasks = (items) => buildTasks({
    todos: [],
    cards: items,
    chatStatus: () => ({ state: 'started', update: '', unread: false, at: '' }),
    chatTitle: (threadId) => (threadId === 'claude-everything' ? 'Everything' : ''),
    scope: EVERYTHING_SCOPE,
    now: nowMs,
  })
  const open = (await store.read()).items
  assert.deepEqual([floating(open).map((pip) => pip.cardId), tasksNeedingYou(tasks(open)), waitingInboxItems(open, nowMs).length], [[card.id], 1, 1])

  await tool.run('claude-everything', { closeItemId: card.id, closeReason: 'You answered in chat' })
  const closed = (await store.read()).items
  assert.deepEqual(floating(closed), [], 'nothing floats')
  assert.equal(tasksNeedingYou(tasks(closed)), 0, "the Tasks tab's dot has nothing to count")
  assert.deepEqual(waitingInboxItems(closed, nowMs), [], 'nor does the queue')
  assert.deepEqual(tasks(closed).resolved.map((row) => `${row.stateLabel} · ${row.update}`), ['Closed by Everything · You answered in chat'])
})

// ── HTTP routes ──

async function startServer(t, service) {
  const route = createInboxRoutes(service)
  const server = createServer((req, res) => {
    route(req, res, new URL(req.url, 'http://localhost')).then((handled) => {
      if (handled) return
      res.statusCode = 404
      res.end(JSON.stringify({ unhandled: true }))
    }, (error) => {
      res.statusCode = 500
      res.end(JSON.stringify({ thrown: error.message }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${String(server.address().port)}`
  return async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
}

test('the routes answer with the whole inbox and report problems as { error } with a fitting status', async (t) => {
  const { store } = await setUpStore(t)
  const { service } = setUpService(store)
  const request = await startServer(t, service)
  const review = (await store.post(draft())).item
  const decision = (await store.post(draft({ kind: 'decision', options: ['A', 'B'] }))).item

  const listed = await request('GET', '/codex-api/inbox')
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.body.data.items.map((item) => item.id), [decision.id, review.id])

  assert.deepEqual(await request('POST', `/codex-api/inbox/${review.id}/answer`, {}), { status: 400, body: { error: 'Choose an answer.' } })
  assert.deepEqual(await request('POST', `/codex-api/inbox/${review.id}/answer`, 'not json'), { status: 400, body: { error: 'Choose an answer.' } })
  assert.deepEqual(await request('POST', `/codex-api/inbox/${review.id}/answer`, { verdict: 'changes' }), { status: 400, body: { error: 'Say what should change first.' } })
  assert.deepEqual(await request('POST', '/codex-api/inbox/ibx_gone/answer', { verdict: 'approve' }), { status: 404, body: { error: 'That inbox card no longer exists.' } })

  const answered = await request('POST', `/codex-api/inbox/${encodeURIComponent(decision.id)}/answer`, { verdict: 'choose', choice: 'B', comment: 'Go.' })
  assert.equal(answered.status, 200)
  assert.deepEqual(answered.body.data.items.find((item) => item.id === decision.id).resolution, { verdict: 'choose', choice: 'B', comment: 'Go.', resolvedAtIso: new Date(T0).toISOString() })
  assert.equal((await request('POST', `/codex-api/inbox/${decision.id}/answer`, { verdict: 'reject' })).status, 409)

  const until = new Date(T0 + 3_600_000).toISOString()
  const snoozed = await request('POST', `/codex-api/inbox/${review.id}/snooze`, { untilIso: until })
  assert.equal(snoozed.body.data.items.find((item) => item.id === review.id).snoozedUntilIso, until)
  assert.equal((await request('POST', `/codex-api/inbox/${review.id}/snooze`, { untilIso: '' })).body.data.items.find((item) => item.id === review.id).snoozedUntilIso, '')
  assert.equal((await request('POST', `/codex-api/inbox/${review.id}/snooze`, {})).status, 400)

  assert.deepEqual(await request('POST', `/codex-api/inbox/${review.id}/retry`), { status: 409, body: { error: 'Only an answer that could not be delivered can be retried.' } })
  assert.deepEqual(await request('GET', `/codex-api/inbox/${review.id}/answer`), { status: 404, body: { unhandled: true } })
  assert.deepEqual(await request('POST', `/codex-api/inbox/${review.id}/delete`), { status: 404, body: { unhandled: true } })
})

// ── Alerts ──

test('a new card that needs an answer is handed to the notification router; FYIs and low-priority cards are not', async (t) => {
  const { store } = await setUpStore(t)
  const { service, published } = setUpService(store)
  const { item } = await service.post('thread-a', draft({ kind: 'decision', options: ['A', 'B'] }))
  assert.deepEqual(published.map((entry) => entry.method), [INBOX_UPDATED_METHOD, INBOX_ALERT_METHOD])
  assert.deepEqual(published[1].params, { item })

  published.length = 0
  await service.post('thread-a', draft({ kind: 'fyi' }))
  await service.post('thread-a', draft({ kind: 'review', priority: 'low' }))
  assert.deepEqual(published.map((entry) => entry.method), [INBOX_UPDATED_METHOD, INBOX_UPDATED_METHOD])
})

test("while a check-in's reply runs in a chat, only its urgent cards alert; other chats' cards alert as usual", async (t) => {
  const { store } = await setUpStore(t)
  const published = []
  const checkInChats = new Set(['thread-check-in'])
  const service = new InboxService({
    store,
    rpc: async () => ({}),
    publish: (method, params) => published.push({ method, params }),
    mailbox: idleMailbox(),
    isCheckInTurn: (threadId) => checkInChats.has(threadId),
  })
  const alerted = () => published.filter((entry) => entry.method === INBOX_ALERT_METHOD).map((entry) => entry.params.item.title)
  await service.post('thread-check-in', draft({ kind: 'decision', title: 'Which hotel?', options: ['A', 'B'] }))
  await service.post('thread-check-in', draft({ kind: 'review', title: 'Visa form', priority: 'high' }))
  await service.post('thread-check-in', draft({ kind: 'decision', title: 'Pay the deposit today?', priority: 'urgent', options: ['Yes', 'No'] }))
  await service.post('thread-a', draft({ kind: 'review', title: 'Dark mode' }))
  assert.deepEqual(alerted(), ['Pay the deposit today?', 'Dark mode'])
  assert.equal(published.filter((entry) => entry.method === INBOX_UPDATED_METHOD).length, 4, 'every card is still posted')

  checkInChats.clear()
  await service.post('thread-check-in', draft({ kind: 'decision', title: 'Which flight?', options: ['A', 'B'] }))
  assert.deepEqual(alerted().at(-1), 'Which flight?', 'once the check-in is over, its chat alerts as usual')
})

test('a card alert says what is needed and from which chat, and opens the card', () => {
  const item = { ...draft({ kind: 'decision', title: 'Pick a database' }), id: 'ibx_0123456789ab', status: 'open', snoozedUntilIso: '' }
  assert.deepEqual(inboxCardPush(item), {
    title: 'Needs input · Dark mode',
    body: 'Pick a database',
    url: inboxCardLink('ibx_0123456789ab'),
    tag: 'inbox:ibx_0123456789ab',
  })
  assert.equal(inboxCardLink('ibx_0123456789ab'), '/#/tasks?card=ibx_0123456789ab', 'a card push opens its sheet in Tasks')
  assert.equal(inboxCardPush({ ...item, kind: 'review', threadTitle: '' }).title, 'Ready for review')
  assert.equal(shouldAlertInboxItem(item), true)
  assert.equal(shouldAlertInboxItem({ ...item, kind: 'review', priority: 'urgent' }), true)
  assert.equal(shouldAlertInboxItem({ ...item, kind: 'fyi' }), false)
  assert.equal(shouldAlertInboxItem({ ...item, priority: 'low' }), false)
})

function routerHarness({ quiet = false } = {}) {
  let listener = null
  const webPush = []
  const telegram = []
  const held = []
  const router = createTurnNotificationRouter({
    bridge: {
      listThreads: async () => ({ data: [], nextCursor: null }),
      readThread: async () => ({ thread: {} }),
      subscribeNotifications(next) {
        listener = next
        return () => { listener = null }
      },
    },
    telegramTurnNotifier: {
      handleNotification() {},
      async sendScheduledMessage(text, path) { telegram.push({ text, path }) },
    },
    webPushTurnNotifier: {
      handleNotification() { return null },
      async removeThreadHistory() {},
      async sendScheduledNotification(push) { webPush.push(push) },
    },
    quietHours: { isQuiet: () => quiet, hold: (push) => held.push(push) },
    backfillRequestTimeoutMs: 20,
  })
  return { emit: (notification) => listener?.(notification), router, webPush, telegram, held }
}

test('a new card alerts devices and Telegram like a chat alert; answering a card alerts nobody', async (t) => {
  const harness = routerHarness()
  t.after(() => harness.router.dispose())
  const item = { ...draft({ kind: 'review', title: 'Dark mode is ready' }), id: 'ibx_0123456789ab', status: 'open', snoozedUntilIso: '' }
  harness.emit({ method: INBOX_ALERT_METHOD, params: { item }, atIso: '2026-12-12T09:00:00.000Z' })
  harness.emit({ method: INBOX_UPDATED_METHOD, params: { snapshot: { items: [item] } }, atIso: '2026-12-12T09:01:00.000Z' })
  await delay(10)
  assert.deepEqual(harness.webPush, [inboxCardPush(item)])
  assert.deepEqual(harness.telegram, [{ text: 'Ready for review · Dark mode', path: inboxCardLink(item.id) }], 'Telegram names the chat and leaves the card in the app')
  assert.deepEqual(harness.held, [])
})

test('in quiet hours a new decision or review still alerts, like a question or an approval', async (t) => {
  const harness = routerHarness({ quiet: true })
  t.after(() => harness.router.dispose())
  const card = (kind, id) => ({ ...draft({ kind, title: `A ${kind}` }), id, status: 'open', snoozedUntilIso: '' })
  harness.emit({ method: INBOX_ALERT_METHOD, params: { item: card('decision', 'ibx_000000000001') }, atIso: '2026-12-12T15:00:00.000Z' })
  harness.emit({ method: INBOX_ALERT_METHOD, params: { item: card('review', 'ibx_000000000002') }, atIso: '2026-12-12T15:00:00.000Z' })
  await delay(10)
  assert.deepEqual(harness.webPush.map((push) => push.tag), ['inbox:ibx_000000000001', 'inbox:ibx_000000000002'])
  assert.equal(harness.telegram.length, 2)
  assert.deepEqual(harness.held, [])
})

// ── The answer message ──

test('answer messages read back as the card id, headline and comment, also when batched', () => {
  const resolved = (overrides, resolution) => ({
    ...draft(overrides),
    id: 'ibx_0123456789ab',
    createdAtIso: '',
    updatedAtIso: '',
    status: 'resolved',
    resolution: { choice: '', comment: '', resolvedAtIso: '', ...resolution },
    delivery: { state: 'waiting', attempts: 0, lastError: '' },
  })
  const approved = resolved({}, { verdict: 'approve' })
  assert.deepEqual(parseInboxReplies(inboxReplyText(approved)), [{
    headline: 'Approved your review “Add dark mode toggle” (card ibx_0123456789ab).',
    cardId: 'ibx_0123456789ab',
    comment: '',
  }])

  const comment = 'Two things:\n\n1. Rename the toggle to “Theme”.\n\n2. Keep the old setting working.'
  const changes = resolved({}, { verdict: 'changes', comment })
  const chosen = { ...resolved({ kind: 'decision', title: 'Pick a database' }, { verdict: 'choose', choice: 'SQLite', comment: 'Keep it simple.' }), id: 'ibx_ba9876543210' }
  const message = [changes, chosen].map(inboxReplyText).join('\n\n')
  assert.deepEqual(parseInboxReplies(message), [
    { headline: 'Changes requested on your review “Add dark mode toggle” (card ibx_0123456789ab):', cardId: 'ibx_0123456789ab', comment },
    { headline: 'Answered your question “Pick a database” (card ibx_ba9876543210): SQLite', cardId: 'ibx_ba9876543210', comment: 'Keep it simple.' },
  ])

  for (const [overrides, resolution] of [
    [{ kind: 'review' }, { verdict: 'reject', comment: 'Not this quarter.' }],
    [{ kind: 'decision' }, { verdict: 'reject' }],
    [{ kind: 'decision' }, { verdict: 'choose', comment: 'Use the cache.' }],
    [{ kind: 'fyi' }, { verdict: 'ack', comment: 'Thanks.' }],
  ]) {
    const item = resolved(overrides, resolution)
    const [reply] = parseInboxReplies(inboxReplyText(item))
    assert.equal(reply.cardId, item.id)
    assert.equal(reply.comment, item.resolution.comment)
  }
  assert.deepEqual(parseInboxReplies('Approved, thanks'), [])
})

// ── The queue helpers the inbox page uses ──

test('the queue orders by priority, then kind, then age, and leaves snoozed cards out', () => {
  const card = (id, priority, kind, createdAtIso, snoozedUntilIso = '') => ({ id, priority, kind, createdAtIso, status: 'open', snoozedUntilIso })
  const items = [
    card('fyi-urgent', 'urgent', 'fyi', '2026-12-12T01:00:00Z'),
    card('review-old', 'normal', 'review', '2026-12-11T01:00:00Z'),
    card('decision-new', 'normal', 'decision', '2026-12-12T01:30:00Z'),
    card('review-new', 'normal', 'review', '2026-12-12T01:40:00Z'),
    card('snoozed', 'urgent', 'decision', '2026-12-01T00:00:00Z', '2026-12-12T05:00:00Z'),
    card('woken', 'low', 'review', '2026-12-01T00:00:00Z', '2026-12-12T01:00:00Z'),
    { ...card('answered', 'urgent', 'decision', '2026-12-01T00:00:00Z'), status: 'resolved' },
  ]
  assert.deepEqual(waitingInboxItems(items, T0).map((item) => item.id), ['fyi-urgent', 'decision-new', 'review-old', 'review-new', 'woken'])
  assert.deepEqual(snoozedInboxItems(items, T0).map((item) => item.id), ['snoozed'])
  assert.equal(compareInboxItems(items[1], items[3]) < 0, true)
})

test('snooze choices skip "This evening" once it is close', () => {
  const morning = new Date(2026, 11, 12, 10, 0)
  assert.deepEqual(inboxSnoozeChoices(morning).map((choice) => choice.label), ['In 1 hour', 'This evening', 'Tomorrow morning'])
  const late = new Date(2026, 11, 12, 17, 0)
  assert.deepEqual(inboxSnoozeChoices(late).map((choice) => choice.label), ['In 1 hour', 'Tomorrow morning'])
  assert.equal(new Date(inboxSnoozeChoices(late)[1].untilIso).getHours(), 9)
})

test("Not yet offers Duet's choices: In 1 hour, This evening until 4:30 PM, Tomorrow morning, This weekend on a weekday, Next week, each at 9:00 AM where it is a day", () => {
  const monday = new Date(2026, 11, 14, 9, 0)
  const offered = notYetChoices(monday)
  assert.deepEqual(offered.map((choice) => choice.label), ['In 1 hour', 'This evening', 'Tomorrow morning', 'This weekend', 'Next week'])
  const at = (label) => new Date(offered.find((choice) => choice.label === label).untilIso)
  assert.deepEqual([at('This weekend').getDay(), at('This weekend').getDate(), at('This weekend').getHours()], [6, 19, 9], 'Saturday 9:00 AM')
  assert.deepEqual([at('Next week').getDay(), at('Next week').getDate(), at('Next week').getHours()], [1, 21, 9], 'next Monday 9:00 AM')
  assert.deepEqual(notYetChoices(new Date(2026, 11, 14, 17, 0)).map((choice) => choice.label), ['In 1 hour', 'Tomorrow morning', 'This weekend', 'Next week'], 'no This evening once it is close')
  const saturday = notYetChoices(new Date(2026, 11, 19, 10, 0))
  assert.deepEqual(saturday.map((choice) => choice.label), ['In 1 hour', 'This evening', 'Tomorrow morning', 'Next week'], 'at the weekend, no This weekend')
  assert.equal(new Date(saturday.at(-1).untilIso).getDate(), 21, 'Next week from a Saturday is the Monday after')
  assert.equal(new Date(notYetChoices(new Date(2026, 11, 20, 10, 0)).at(-1).untilIso).getDate(), 21, 'from a Sunday, tomorrow')
  const picked = new Date(notYetFromDate('2026-12-24'))
  assert.deepEqual([picked.getFullYear(), picked.getMonth(), picked.getDate(), picked.getHours()], [2026, 11, 24, 9], 'a picked date comes back at 9:00 AM that day')
  assert.equal(notYetFromDate('2026-02-31'), null)
  assert.equal(notYetFromDate('next week'), null)
})
