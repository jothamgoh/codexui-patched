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

const { ChatMailbox, MAX_DELIVERY_ATTEMPTS, deliveryAfterSend } = await loadModule('../src/server/chatMailbox.ts')
const { isFollowUpTurn } = await loadModule('../src/utils/turnAlerts.ts')

const NOW = '2026-12-12T09:00:00.000Z'

/** A source that keeps its parts in memory and records each send as a store would. */
function memorySource() {
  const parts = []
  /** Each send as the source heard it: its parts, the error, and the reply it started. */
  const sends = []
  return {
    parts,
    sends,
    add: (part) => parts.push({ ...part, delivery: { state: 'waiting', attempts: 0, lastError: '' } }),
    state: (id) => parts.find((part) => part.id === id).delivery,
    mail: {
      waiting: async () => parts.filter((part) => part.delivery.state === 'waiting').map(({ id, threadId, text, atIso }) => ({ id, threadId, text, atIso })),
      record: async (sent, error, turn) => {
        sends.push({ ids: sent.map((part) => part.id), error, turn })
        for (const { id } of sent) {
          const part = parts.find((entry) => entry.id === id)
          part.delivery = deliveryAfterSend(part.delivery, error, NOW)
        }
      },
    },
  }
}

/** Chats behind a fake rpc: turn/start takes messages until told to fail. */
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
      if (method === 'turn/start' && failures.length > 0) throw new Error(failures.shift())
      return { turn: { id: `turn-${String(calls.length)}` } }
    },
    sent: () => calls.filter((call) => call.method === 'turn/start').map((call) => ({ threadId: call.params.threadId, text: call.params.input[0].text })),
  }
}

function setUp(options = {}) {
  const chats = fakeChats()
  const mailbox = new ChatMailbox({ rpc: chats.rpc, isReplying: (threadId) => chats.replying.has(threadId), settleDelayMs: 0, retryIntervalMs: 60_000, ...options })
  const answers = memorySource()
  const notes = memorySource()
  mailbox.addSource(answers.mail)
  mailbox.addSource({ ...notes.mail, quiet: true })
  return { chats, mailbox, answers, notes }
}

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
const completed = (threadId) => ({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-x', status: 'completed' } } })

test('mail for an idle chat goes out at once: one message, every source, in time order', async () => {
  const { chats, mailbox, answers, notes } = setUp()
  answers.add({ id: 'a2', threadId: 'chat-c', text: '[Inbox] Second', atIso: '2026-12-12T08:02:00.000Z' })
  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] First', atIso: '2026-12-12T08:01:00.000Z' })
  notes.add({ id: 'n3', threadId: 'chat-other', text: '[Task] Elsewhere', atIso: '2026-12-12T08:00:00.000Z' })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(answers.state('a2').state, 'delivered'))
  assert.deepEqual(chats.calls.map((call) => `${call.method} ${call.params.threadId}`), ['thread/resume chat-c', 'turn/start chat-c'])
  assert.deepEqual(chats.sent(), [{ threadId: 'chat-c', text: '[Task] First\n\n[Inbox] Second' }])
  assert.equal(notes.state('n1').state, 'delivered')
  assert.equal(notes.state('n3').state, 'waiting', "another chat's mail waits for that chat")
})

test('mail for a busy chat waits for its reply to end; another chat ending sends nothing', async () => {
  const { chats, mailbox, notes } = setUp()
  chats.replying.add('chat-c')
  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] One', atIso: NOW })
  mailbox.wake('chat-c')
  await delay(20)
  assert.deepEqual(chats.sent(), [], 'nothing goes to a chat mid-reply')
  notes.add({ id: 'n2', threadId: 'chat-c', text: '[Task] Two', atIso: NOW })
  mailbox.wake('chat-c')

  mailbox.handleNotification(completed('chat-other'))
  chats.replying.delete('chat-c')
  await delay(20)
  assert.deepEqual(chats.sent(), [], "another chat's reply ending sends nothing")

  mailbox.handleNotification(completed('chat-c'))
  await eventually(() => assert.equal(chats.sent().length, 1))
  assert.equal(chats.sent()[0].text, '[Task] One\n\n[Task] Two')
})

test('a refused send is retried after the next reply and on the timer, and stops after the limit', async (t) => {
  const { chats, mailbox, notes } = setUp({ retryIntervalMs: 15 })
  chats.failures.push(...Array.from({ length: MAX_DELIVERY_ATTEMPTS + 1 }, () => 'Session is busy in another app'))
  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] One', atIso: NOW })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(notes.state('n1').attempts, 1))
  mailbox.handleNotification(completed('chat-c'))
  await eventually(() => assert.equal(notes.state('n1').attempts, 2))

  t.after(() => mailbox.stop())
  await mailbox.start()
  await eventually(() => assert.equal(notes.state('n1').state, 'failed'))
  assert.deepEqual(notes.state('n1'), { state: 'failed', attempts: MAX_DELIVERY_ATTEMPTS, lastError: 'Session is busy in another app' })
  await delay(60)
  assert.equal(chats.sent().length, MAX_DELIVERY_ATTEMPTS, 'a part that failed for good is not sent again')
})

test('mail a restart left waiting goes out once the new mailbox starts', async (t) => {
  const { chats, mailbox, answers } = setUp({ retryIntervalMs: 10 })
  answers.add({ id: 'a1', threadId: 'chat-c', text: '[Inbox] Left over', atIso: NOW })
  t.after(() => mailbox.stop())
  await mailbox.start()
  await eventually(() => assert.equal(answers.state('a1').state, 'delivered'))
  assert.deepEqual(chats.sent(), [{ threadId: 'chat-c', text: '[Inbox] Left over' }])
})

test('one chat gets one send at a time', async () => {
  const { chats, mailbox, notes } = setUp()
  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] One', atIso: NOW })
  mailbox.wake('chat-c')
  mailbox.wake('chat-c')
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(notes.state('n1').state, 'delivered'))
  await delay(20)
  assert.equal(chats.sent().length, 1)
})

test('the reply to a message of quiet parts only is marked on its completion; any other reply is not', async () => {
  const { chats, mailbox, answers, notes } = setUp()
  /** Sends what waits for the chat, then completes the reply that message started. */
  const replyTo = async (threadId, { userWrites = false } = {}) => {
    const before = chats.sent().length
    mailbox.wake(threadId)
    await eventually(() => assert.equal(chats.sent().length, before + 1))
    await delay(5)
    const turnId = `turn-${String(chats.calls.length)}`
    if (userWrites) mailbox.userWrote(threadId)
    const params = { threadId, turn: { id: turnId, status: 'completed' } }
    mailbox.handleNotification({ method: 'turn/completed', params: { threadId, turn: { id: 'another-turn', status: 'completed' } } })
    mailbox.handleNotification({ method: 'turn/completed', params })
    return isFollowUpTurn(params)
  }

  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] One', atIso: NOW })
  assert.equal(await replyTo('chat-c'), true, 'task notes only')

  notes.add({ id: 'n2', threadId: 'chat-c', text: '[Task] Two', atIso: NOW })
  answers.add({ id: 'a1', threadId: 'chat-c', text: '[Inbox] Approved', atIso: NOW })
  assert.equal(await replyTo('chat-c'), false, 'an inbox answer alerts as it always has')

  notes.add({ id: 'n3', threadId: 'chat-c', text: '[Task] Three', atIso: NOW })
  assert.equal(await replyTo('chat-c', { userWrites: true }), false, 'the user wrote into the reply')
})

test("each source hears which reply its send started, and whether another source's parts went with it", async () => {
  const { chats, mailbox, answers, notes } = setUp()
  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] Alone', atIso: NOW })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(notes.sends.length, 1))
  // thread/resume is call 1, turn/start call 2: the fake names the turn after the call.
  assert.deepEqual(notes.sends[0], { ids: ['n1'], error: '', turn: { id: 'turn-2', shared: false } })

  notes.add({ id: 'n2', threadId: 'chat-c', text: '[Task] With an answer', atIso: NOW })
  notes.add({ id: 'n3', threadId: 'chat-c', text: '[Task] And another', atIso: NOW })
  answers.add({ id: 'a1', threadId: 'chat-c', text: '[Inbox] Approved', atIso: NOW })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(answers.sends.length, 1))
  await eventually(() => assert.equal(notes.sends.length, 2))
  assert.deepEqual(notes.sends[1], { ids: ['n2', 'n3'], error: '', turn: { id: 'turn-4', shared: true } })
  assert.deepEqual(answers.sends[0], { ids: ['a1'], error: '', turn: { id: 'turn-4', shared: true } })

  chats.failures.push('Session is busy in another app')
  notes.add({ id: 'n4', threadId: 'chat-c', text: '[Task] Refused', atIso: NOW })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(notes.sends.length, 3))
  assert.deepEqual(notes.sends[2], { ids: ['n4'], error: 'Session is busy in another app', turn: { id: '', shared: false } })
})

test('a send the user writes during makes a shared reply, never a quiet one; sources hear every write', async () => {
  const chats = fakeChats()
  /** Set to a chat: the user writes to it while the next turn/start goes out. */
  const writeDuringSend = { threadId: '' }
  const mailbox = new ChatMailbox({
    rpc: async (method, params) => {
      if (method === 'turn/start' && writeDuringSend.threadId === params.threadId) {
        writeDuringSend.threadId = ''
        mailbox.userWrote(params.threadId)
      }
      return chats.rpc(method, params)
    },
    isReplying: () => false,
    settleDelayMs: 0,
    retryIntervalMs: 60_000,
  })
  const notes = memorySource()
  const heard = []
  mailbox.addSource({ ...notes.mail, quiet: true, userWrote: (threadId) => heard.push(threadId) })

  notes.add({ id: 'n1', threadId: 'chat-c', text: '[Task] Alone', atIso: NOW })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(notes.sends.length, 1))
  assert.deepEqual(notes.sends[0].turn, { id: 'turn-2', shared: false })

  // The user's message lands while the next one goes out: the reply that follows answers them too.
  writeDuringSend.threadId = 'chat-c'
  notes.add({ id: 'n2', threadId: 'chat-c', text: '[Task] With the user', atIso: NOW })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(notes.sends.length, 2))
  assert.deepEqual(notes.sends[1].turn, { id: 'turn-4', shared: true })
  const params = { threadId: 'chat-c', turn: { id: 'turn-4', status: 'completed' } }
  mailbox.handleNotification({ method: 'turn/completed', params })
  assert.equal(isFollowUpTurn(params), false, 'a reply that answers the user alerts as usual')

  mailbox.userWrote('chat-other')
  assert.deepEqual(heard, ['chat-c', 'chat-other'])
})

test('the mailbox knows when the user last wrote to each chat, for a check-in that waits while they write', () => {
  const clock = { now: Date.parse(NOW) }
  const { mailbox } = setUp({ now: () => clock.now })
  assert.equal(mailbox.lastUserWrite('chat-c'), null, 'not since the server started')
  mailbox.userWrote('chat-c')
  clock.now += 4 * 60_000
  mailbox.userWrote('chat-other')
  assert.equal(mailbox.lastUserWrite('chat-c'), Date.parse(NOW))
  clock.now += 60_000
  mailbox.userWrote('chat-c')
  assert.deepEqual([mailbox.lastUserWrite('chat-c'), mailbox.lastUserWrite('chat-other')], [Date.parse(NOW) + 5 * 60_000, Date.parse(NOW) + 4 * 60_000], 'the latest write counts')
})

/**
 * Chats that keep the effort a message brings, as Claude chats do: `thread/resume` answers the
 * effort each has, and `turn/start` with an effort changes it for good. Starts each at `efforts`.
 */
function effortChats(efforts) {
  const own = new Map(Object.entries(efforts))
  const starts = []
  return {
    own,
    starts,
    rpc: async (method, params) => {
      if (method === 'thread/resume') return { thread: { id: params.threadId }, reasoningEffort: own.get(params.threadId) ?? null }
      starts.push(params)
      if (params.effort) own.set(params.threadId, params.effort)
      return { turn: { id: `turn-${String(starts.length)}` } }
    },
  }
}

test("a part that asks for more effort runs its reply at it, and the chat's next message brings its own effort back", async () => {
  const chats = effortChats({ 'chat-c': 'medium', 'chat-max': 'max', 'chat-unknown': undefined })
  const mailbox = new ChatMailbox({ rpc: chats.rpc, isReplying: () => false, settleDelayMs: 0, retryIntervalMs: 60_000 })
  const source = memorySource()
  mailbox.addSource(source.mail)
  const send = async (part) => {
    source.add({ atIso: NOW, ...part })
    mailbox.wake(part.threadId)
    await eventually(() => assert.equal(source.state(part.id).state, 'delivered'))
    return chats.starts.at(-1)
  }
  // The memory source hands parts out without their effort; this one keeps it.
  source.mail.waiting = async () => source.parts.filter((part) => part.delivery.state === 'waiting').map(({ id, threadId, text, atIso, effort }) => ({ id, threadId, text, atIso, ...(effort ? { effort } : {}) }))

  assert.equal((await send({ id: 'brief', threadId: 'chat-c', text: '[Check-in] Mon 14 Dec, 8:00 AM', effort: 'high' })).effort, 'high', 'the check-in runs at high')
  assert.equal(chats.own.get('chat-c'), 'high')
  assert.equal((await send({ id: 'brief-2', threadId: 'chat-c', text: '[Check-in] Tue 15 Dec, 8:00 AM', effort: 'high' })).effort, undefined, 'still high: nothing to bring')
  const note = await send({ id: 'note', threadId: 'chat-c', text: '[Task] Done' })
  assert.deepEqual([note.effort, chats.own.get('chat-c')], ['medium', 'medium'], 'the next message brings its own effort back')
  assert.equal((await send({ id: 'note-2', threadId: 'chat-c', text: '[Task] Again' })).effort, undefined, 'and then nothing more')

  // The user chose another effort after a raised reply: theirs stays.
  await send({ id: 'brief-3', threadId: 'chat-c', text: '[Check-in] Wed 16 Dec, 8:00 AM', effort: 'high' })
  chats.own.set('chat-c', 'low')
  assert.equal((await send({ id: 'note-3', threadId: 'chat-c', text: '[Task] Later' })).effort, undefined)
  assert.equal(chats.own.get('chat-c'), 'low')

  // A chat at more than the part asks for, or whose effort can't be read, keeps its own.
  assert.equal((await send({ id: 'brief-max', threadId: 'chat-max', text: '[Check-in] Mon 14 Dec, 8:00 AM', effort: 'high' })).effort, undefined)
  assert.equal(chats.own.get('chat-max'), 'max')
  const unknown = await send({ id: 'brief-unknown', threadId: 'chat-unknown', text: '[Check-in] Mon 14 Dec, 8:00 AM', effort: 'high' })
  assert.deepEqual(Object.keys(unknown).sort(), ['input', 'threadId'])
})

test('one message carries the most effort any of its parts asks for', async () => {
  const chats = effortChats({ 'chat-c': 'low' })
  const mailbox = new ChatMailbox({ rpc: chats.rpc, isReplying: () => false, settleDelayMs: 0, retryIntervalMs: 60_000 })
  const parts = [
    { id: 'n1', threadId: 'chat-c', text: '[Task] One', atIso: '2026-12-12T08:01:00.000Z' },
    { id: 'c1', threadId: 'chat-c', text: '[Check-in] Two', atIso: '2026-12-12T08:02:00.000Z', effort: 'high' },
    { id: 'c2', threadId: 'chat-c', text: '[Check-in] Three', atIso: '2026-12-12T08:03:00.000Z', effort: 'medium' },
  ]
  const recorded = []
  mailbox.addSource({ waiting: async () => (recorded.length > 0 ? [] : parts), record: async (sent, error) => { recorded.push({ ids: sent.map((part) => part.id), error }) } })
  mailbox.wake('chat-c')
  await eventually(() => assert.equal(recorded.length, 1))
  assert.deepEqual([chats.starts.length, chats.starts[0].effort], [1, 'high'])
})
