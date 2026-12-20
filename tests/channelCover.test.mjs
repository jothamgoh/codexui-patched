import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-channel-cover-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'channel-cover.mjs')
  await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(new URL(path, import.meta.url).pathname)}`).join('\n'),
      resolveDir: new URL('.', import.meta.url).pathname,
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    external: ['@anthropic-ai/claude-agent-sdk', 'zod'],
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

const {
  ChannelCovers, coverDecision, stepWhileCovering, stoppedAtLimit, coverCapCard,
  ChannelStore, CoverSpend, ChatMailbox, chapterAfterReply, historyOfTurns, buildHandover,
  chatOnDutyFor, onDutyChat, activeCover, nextCoverMinMs, readStoredCover, coverLine, MIN_COVER_MS, MAX_COVER_MS,
} = await loadModules(
  '../src/server/channelCover.ts',
  '../src/server/channelStore.ts',
  '../src/server/coverSpend.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/channelChapters.ts',
  '../src/server/channelHandover.ts',
  '../src/utils/channelChats.ts',
  '../src/utils/channelCover.ts',
)

const START = '2026-12-20T01:00:00.000Z'
const MIN = 60_000
const MAIN = 'opencode-ses_main'
const BIG_PICKLE = 'opencode:opencode/big-pickle'
const FLASH = 'opencode:deepseek/deepseek-flash'
const PRO = 'opencode:deepseek/deepseek-pro'
const ZONE = 'Asia/Singapore'

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** Waits until `condition` holds, up to 3 s: a slow machine (CI) takes longer than a few ticks. */
const until = async (condition, ms = 3_000) => {
  const end = Date.now() + ms
  while (!(await condition()) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5))
}

/** Gives a wrong delivery time to happen before checking it didn't. */
const settle = async () => {
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 50))
}

/** A reply's end as an agent reports it: stopped at a usage limit, or finished. */
const ended = (threadId, { limit = false, id = 'turn-x' } = {}) => ({
  method: 'turn/completed',
  params: { threadId, turn: { id, status: limit ? 'failed' : 'completed', error: limit ? { message: 'Free usage limit reached.', codexErrorInfo: 'usageLimitExceeded' } : null } },
})

/**
 * A channel "Trip" whose own chat runs on a free model, a real store, and a world of fakes the
 * covers read: which models can run, which chats are busy, paused or asked something, and what was
 * sent, started, released and woken.
 */
async function setUp(t, { spend = null, mainModel = BIG_PICKLE } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-cover-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let nowMs = Date.parse(START)
  const clock = { now: () => nowMs, advance: (minutes) => { nowMs += minutes * MIN } }
  const store = new ChannelStore({ stateFilePath: join(directory, 'channels.json'), defaultCwd: async () => directory, checkFolder: async (path) => path, now: () => new Date(nowMs) })
  const channel = (await store.create({ name: 'Trip', icon: 'plane', color: 'blue', purpose: 'Plan the ski week.' })).channel
  await store.putOnDuty(channel.id, { threadId: MAIN, model: mainModel })
  const world = {
    settings: { backupModels: [FLASH, PRO], coverPausedChannels: true, coverDailyCapUsd: 2 },
    room: new Set([FLASH, PRO]),
    backAt: null,
    paused: new Set(),
    busy: new Set(),
    waiting: new Set(),
    spent: 0,
    told: false,
    histories: new Map([[MAIN, [
      { kind: 'user', text: 'Book the ski bus for Monday.', atMs: Date.parse(START) - 60 * MIN, threadId: MAIN },
      { kind: 'reply', text: 'Booked: the 8:00 AM bus on Mon 21 Dec.', atMs: Date.parse(START) - 59 * MIN, threadId: MAIN },
      { kind: 'user', text: 'What time does the ski bus leave?', atMs: Date.parse(START) - MIN, threadId: MAIN },
    ]]]),
    sent: [],
    started: [],
    released: [],
    woken: [],
    quiet: [],
    notices: [],
    nextId: 1,
  }
  const channels = {
    read: () => store.read(),
    startNextChat: async (id, next) => {
      const threadId = `opencode-ses_backup${String(world.nextId++)}`
      world.started.push({ threadId, ...next })
      await store.putOnDuty(id, { threadId, model: next.model, seenUntilIso: next.seenUntilIso }, next.cover)
      return { threadId, turnId: `turn-${threadId}` }
    },
    returnToDuty: (id, chat, cover) => store.putOnDuty(id, chat, cover),
  }
  const fakeSpend = {
    today: async () => world.spent,
    track: async () => undefined,
    untrack: async () => undefined,
    observe: async () => undefined,
    settle: async () => undefined,
    tellOnce: async () => {
      if (world.told) return false
      world.told = true
      return true
    },
  }
  const make = () => new ChannelCovers({
    channels,
    settings: async () => world.settings,
    canRun: async (model) => world.room.has(model),
    backAt: async () => world.backAt,
    paused: (threadId) => world.paused.has(threadId),
    release: async (threadId) => { world.released.push(threadId); world.paused.delete(threadId) },
    busy: (threadId) => world.busy.has(threadId),
    waitingOnUser: async (threadId) => world.waiting.has(threadId),
    exists: async () => true,
    modelOf: async () => '',
    contextWindowOf: async () => null,
    history: { readChats: async (ids) => ids.map((id) => world.histories.get(id) ?? []) },
    timeZone: () => ZONE,
    send: async (threadId, text) => { world.sent.push({ threadId, text }); return `turn-sent-${String(world.sent.length)}` },
    quietReply: (threadId, turnId) => world.quiet.push([threadId, turnId]),
    wake: (threadId) => world.woken.push(threadId),
    spend: spend ?? fakeSpend,
    capReached: async (notice) => { world.notices.push(notice) },
    now: clock.now,
    settleMs: 0,
    log: () => undefined,
  })
  const read = async () => (await store.read()).channels.find((entry) => entry.id === channel.id)
  return { store, channel, world, covers: make(), make, clock, read }
}

/** The main chat stops at its limit, and its model can't run now. */
function runOut(covers, world, threadId = MAIN) {
  covers.handleNotification(ended(threadId, { limit: true }))
}

// ── The decisions ──

test('a backup takes the channel only when covering is on for it, its chat ran out, nothing runs or waits on the user, the model can\'t run and the cap allows', () => {
  const check = (fields = {}) => ({ enabled: true, channelAllows: true, hasBackups: true, stopped: true, busy: false, waitingOnUser: false, mainCanRun: false, capReached: false, ...fields })
  assert.deepEqual(coverDecision(check()), { cover: true })
  const reasons = [
    [{ enabled: false }, 'covering is off'],
    [{ channelAllows: false }, 'the channel keeps to its own model'],
    [{ hasBackups: false }, 'there are no backups'],
    [{ stopped: false }, 'its chat has not run out'],
    [{ busy: true }, 'its chat is working'],
    [{ waitingOnUser: true }, 'a question waits on the user'],
    [{ mainCanRun: true }, 'its model can run again'],
    [{ capReached: true }, 'backups reached the daily cap'],
  ]
  for (const [fields, reason] of reasons) assert.deepEqual(coverDecision(check(fields)), { cover: false, reason }, JSON.stringify(fields))
})

test('a cover hands back once the backup has covered for its minimum, is idle with nothing asked, and the main model has room; it never flaps', () => {
  const check = (fields = {}) => ({ mayCover: true, coverStopped: false, coverBusy: false, waitingOnUser: false, coveredMs: 31 * MIN, minMs: MIN_COVER_MS, mainHasRoom: true, ...fields })
  assert.equal(MIN_COVER_MS, 30 * MIN)
  assert.deepEqual(stepWhileCovering(check()), { step: 'handBack', why: 'the main model has room again' })
  assert.deepEqual(stepWhileCovering(check({ coveredMs: 29 * MIN })), { step: 'wait', reason: 'it has covered for less than its minimum' })
  assert.deepEqual(stepWhileCovering(check({ mainHasRoom: false })), { step: 'wait', reason: 'the main model has no room yet' })
  assert.deepEqual(stepWhileCovering(check({ coverBusy: true })), { step: 'wait', reason: 'the backup is working' })
  assert.deepEqual(stepWhileCovering(check({ waitingOnUser: true, mayCover: false })), { step: 'wait', reason: 'a question waits on the user' }, 'never with a question waiting, even when covering stopped')
  assert.deepEqual(stepWhileCovering(check({ mayCover: false, mainHasRoom: false, coveredMs: 0 })), { step: 'handBack', why: 'covering stopped' }, 'switched off or at the cap: the channel waits for its own model, as before')
  assert.deepEqual(stepWhileCovering(check({ coverStopped: true, mainHasRoom: false, coveredMs: 0 })), { step: 'nextBackup' }, 'a backup that runs out moves to the next')
  assert.deepEqual(stepWhileCovering(check({ coverStopped: true, coveredMs: 0 })), { step: 'handBack', why: 'the backup ran out and the main model has room' })

  const ended = (minutesAgo, minMs = MIN_COVER_MS) => ({ endedAtIso: new Date(Date.parse(START) - minutesAgo * MIN).toISOString(), minMs })
  const now = Date.parse(START)
  assert.equal(nextCoverMinMs(null, now), 30 * MIN)
  assert.equal(nextCoverMinMs(ended(90), now), 30 * MIN, 'a cover long after the last starts afresh')
  assert.equal(nextCoverMinMs(ended(10), now), 60 * MIN, 'a handback that did not hold: twice as long')
  assert.equal(nextCoverMinMs(ended(10, 6 * 60 * MIN), now), MAX_COVER_MS, 'never more than 8 hours')
})

test('a reply stopped by its usage counts, by Codex\'s words for it, which OpenCode\'s backend uses too', () => {
  assert.equal(stoppedAtLimit(ended('x', { limit: true }).params), true)
  assert.equal(stoppedAtLimit({ turn: { status: 'failed', error: { codexErrorInfo: 'rateLimitExceeded' } } }), true)
  assert.equal(stoppedAtLimit({ turn: { status: 'failed', error: { codexErrorInfo: 'serverOverloaded' } } }), false)
  assert.equal(stoppedAtLimit({ turn: { status: 'failed', error: { codexErrorInfo: null } } }), false)
  assert.equal(stoppedAtLimit(ended('x').params), false)
})

// ── Covering ──

test('when its chat runs out, the first backup that can run takes the channel, handed the conversation, and answers what waits', async (t) => {
  const { covers, world, read, channel } = await setUp(t)
  world.backAt = Date.parse('2026-12-21T00:00:00.000Z')
  world.room.delete(FLASH)
  runOut(covers, world)
  await covers.weigh(channel.id)

  assert.equal(world.started.length, 1)
  const [started] = world.started
  assert.equal(started.model, PRO, 'the first backup that can run, in order')
  assert.match(started.message, /^\[Handover\] /u)
  assert.match(started.message, /What time does the ski bus leave\?/u, 'the message waiting for an answer')
  assert.match(started.message, /answer it now/u, 'it answers what waits')
  assert.doesNotMatch(started.message, /opencode|deepseek|pickle|usage|limit|backup/iu, 'the handover names no provider and not why')

  const after = await read()
  assert.equal(onDutyChat(after).threadId, started.threadId)
  assert.deepEqual(after.cover, {
    mainThreadId: MAIN, mainModel: BIG_PICKLE, coverThreadId: started.threadId, coverModel: PRO,
    sinceIso: START, backAtIso: '2026-12-21T00:00:00.000Z', minMs: 30 * MIN, endedAtIso: null,
  })
  assert.equal(after.chats.find((chat) => chat.threadId === MAIN).seenUntilIso, START, "the chat that ran out is bookmarked as it goes off duty")
  assert.deepEqual(world.released, [MAIN], 'the chat that ran out stops going on by itself')
  assert.deepEqual(world.woken, [MAIN], 'mail held for it goes out, to the backup')
  assert.equal(chatOnDutyFor((await covers.options.channels.read()).channels, MAIN), started.threadId, 'everything sent to the channel\'s chat reaches the backup')
})

test('a channel waits as before when covering is off, the channel keeps to its own model, no backup can run, its chat works or asks, or its model can run', async (t) => {
  const cases = [
    ['covering is off', ({ world }) => { world.settings = { ...world.settings, coverPausedChannels: false } }],
    ['the channel keeps to its own model', async ({ store, channel }) => { await store.update(channel.id, { backupCovers: false }) }],
    ['there are no backups', ({ world }) => { world.settings = { ...world.settings, backupModels: [] } }],
    ['no backup can run', ({ world }) => { world.room.clear() }],
    ['mid-reply', ({ world }) => { world.busy.add(MAIN) }],
    ['a question waits', ({ world }) => { world.waiting.add(MAIN) }],
    ['its model can run', ({ world }) => { world.room.add(BIG_PICKLE) }],
    ['it never ran out', () => undefined],
  ]
  for (const [name, arrange] of cases) {
    const setup = await setUp(t)
    await arrange(setup)
    if (name !== 'it never ran out') runOut(setup.covers, setup.world)
    await setup.covers.weigh(setup.channel.id)
    assert.equal(setup.world.started.length, 0, name)
    assert.equal(onDutyChat(await setup.read()).threadId, MAIN, name)
    assert.equal(activeCover(await setup.read()), null, name)
    assert.deepEqual(setup.world.released, [], name)
  }
})

test('a Claude chat paused at its limit is covered too, and never goes on by itself while the backup has the channel, even after a restart', async (t) => {
  const { covers, make, world, channel, read } = await setUp(t, { mainModel: 'claude-default' })
  world.paused.add(MAIN)
  covers.handleNotification({ method: 'thread/limitContinuation/updated', params: { threadId: MAIN, needed: true } })
  // The paused chat is released right after the backup starts.
  await until(() => world.started.length > 0 && world.released.length > 0)
  assert.equal(world.started.length, 1, 'heard from the pause itself, once it settled')
  assert.equal(world.started[0].model, FLASH)
  assert.deepEqual(world.released, [MAIN])

  // A restart: Claude's stored wait came back before the release reached it.
  world.paused.add(MAIN)
  const restarted = make()
  await restarted.checkAll()
  assert.deepEqual(world.released, [MAIN, MAIN], 'its own continuation is switched off again')
  assert.equal(activeCover(await read()).coverThreadId, world.started[0].threadId, 'the cover carries on')
  assert.equal(onDutyChat(await read()).threadId, world.started[0].threadId)
  assert.equal(world.started.length, 1, 'nothing started twice')
  void channel
})

test('mail for the chat that ran out waits while the backup takes over, then reaches the backup once', async (t) => {
  const { covers, world, channel, store } = await setUp(t)
  const turns = []
  const parts = [{ id: 'note-1', threadId: MAIN, text: '[Task] Ski passes: bought.', atIso: START }]
  const delivered = new Set()
  const mailbox = new ChatMailbox({
    rpc: async (method, params) => {
      if (method === 'turn/start') turns.push(params.threadId)
      return { turn: { id: `turn-${String(turns.length)}` } }
    },
    isReplying: (threadId) => covers.isChanging(threadId),
    onDuty: async (threadId) => chatOnDutyFor((await store.read()).channels, threadId),
    retryIntervalMs: 60 * MIN,
  })
  mailbox.addSource({
    waiting: async () => parts.filter((part) => !delivered.has(part.id)),
    record: async (sent, error) => { if (!error) for (const part of sent) delivered.add(part.id) },
  })
  covers.options.wake = (threadId) => mailbox.wake(threadId)

  // The history read stalls, as a slow agent's would: mail arrives meanwhile.
  let readHistory
  const stalled = new Promise((resolve) => { readHistory = resolve })
  const reads = covers.options.history.readChats
  covers.options.history = { readChats: async (ids) => { await stalled; return reads(ids) } }
  runOut(covers, world)
  const weighing = covers.weigh(channel.id)
  await until(() => covers.isChanging(MAIN))
  assert.equal(covers.isChanging(MAIN), true)
  mailbox.wake(MAIN)
  await settle()
  assert.deepEqual(turns, [], 'nothing reaches the chat going off duty')

  readHistory()
  await weighing
  await until(() => turns.length > 0)
  const backup = world.started[0].threadId
  assert.deepEqual(turns, [backup], 'the note reaches the backup, once')
  mailbox.wake(MAIN)
  await settle()
  assert.deepEqual(turns, [backup], 'and is not sent twice')
})

test('the main chat comes back once its model has room, the backup idle and covering 30 minutes, handed what happened meanwhile, quietly', async (t) => {
  const { covers, world, channel, read, clock } = await setUp(t)
  runOut(covers, world)
  await covers.weigh(channel.id)
  const backup = world.started[0].threadId
  world.histories.set(backup, [
    { kind: 'reply', text: 'The bus leaves at 8:00 AM from the hotel.', atMs: Date.parse(START) + MIN, threadId: backup },
    { kind: 'tool', text: '[used todo_update: added "Pack the ski boots"]', atMs: Date.parse(START) + MIN, threadId: backup },
  ])
  world.room.add(BIG_PICKLE)

  clock.advance(29)
  await covers.weigh(channel.id)
  assert.equal(onDutyChat(await read()).threadId, backup, 'not before 30 minutes')

  clock.advance(2)
  world.busy.add(backup)
  await covers.weigh(channel.id)
  assert.equal(onDutyChat(await read()).threadId, backup, 'never mid-reply')
  world.busy.delete(backup)
  world.waiting.add(backup)
  await covers.weigh(channel.id)
  assert.equal(onDutyChat(await read()).threadId, backup, 'never with a question waiting')
  world.waiting.delete(backup)
  world.room.delete(BIG_PICKLE)
  await covers.weigh(channel.id)
  assert.equal(onDutyChat(await read()).threadId, backup, 'not until the main model has room')

  world.room.add(BIG_PICKLE)
  covers.handleNotification(ended(backup))
  await until(async () => onDutyChat(await read()).threadId !== backup)
  const after = await read()
  assert.equal(onDutyChat(after).threadId, MAIN, 'checked after the backup\'s reply')
  assert.equal(after.cover.endedAtIso, new Date(clock.now()).toISOString())
  const handover = world.sent.find((entry) => entry.threadId === MAIN)
  assert.match(handover.text, /The bus leaves at 8:00 AM from the hotel\./u, 'what the backup replied')
  assert.match(handover.text, /\[used todo_update: added "Pack the ski boots"\]/u, 'and the tools it used')
  assert.doesNotMatch(handover.text, /Book the ski bus/u, 'not what the main chat holds already')
  assert.match(handover.text, /Reply to this message with only NO_REPLY/u)
  assert.deepEqual(world.quiet, [[MAIN, 'turn-sent-1']], 'its answer to the handover alerts nobody')
  assert.deepEqual(world.released.at(-1), backup)
  assert.equal(after.chats.find((chat) => chat.threadId === backup).offDutyAtIso, new Date(clock.now()).toISOString())
})

test('a handback that doesn\'t hold brings the same backup back, handed only what is new, for twice as long', async (t) => {
  const { covers, world, channel, read, clock } = await setUp(t)
  runOut(covers, world)
  await covers.weigh(channel.id)
  const backup = world.started[0].threadId
  world.room.add(BIG_PICKLE)
  clock.advance(31)
  await covers.weigh(channel.id)
  assert.equal(onDutyChat(await read()).threadId, MAIN)

  clock.advance(5)
  world.room.delete(BIG_PICKLE)
  world.histories.get(MAIN).push({ kind: 'user', text: 'And the way back?', atMs: clock.now() - MIN, threadId: MAIN })
  runOut(covers, world)
  await covers.weigh(channel.id)
  assert.equal(world.started.length, 1, 'no new chat')
  const after = await read()
  assert.equal(onDutyChat(after).threadId, backup, 'the backup\'s earlier chat covers again')
  assert.equal(after.cover.minMs, 60 * MIN)
  const handover = world.sent.at(-1)
  assert.equal(handover.threadId, backup)
  assert.match(handover.text, /And the way back\?/u)
  assert.doesNotMatch(handover.text, /Book the ski bus/u, 'only what was said since it last had the channel')
})

test('a backup that runs out moves the channel to the next that can run; none able, it waits; and the main chat comes back as soon as it has room', async (t) => {
  const { covers, world, channel, read } = await setUp(t)
  runOut(covers, world)
  await covers.weigh(channel.id)
  const first = world.started[0].threadId
  const since = (await read()).cover.sinceIso

  world.room.delete(FLASH)
  covers.handleNotification(ended(first, { limit: true }))
  await covers.weigh(channel.id)
  const second = world.started[1]
  assert.equal(second.model, PRO)
  const moved = await read()
  assert.equal(onDutyChat(moved).threadId, second.threadId)
  assert.deepEqual([moved.cover.mainThreadId, moved.cover.coverModel, moved.cover.sinceIso], [MAIN, PRO, since], 'still covering for the same chat, since the same time')
  assert.ok(world.released.includes(first))

  world.room.delete(PRO)
  covers.handleNotification(ended(second.threadId, { limit: true }))
  await covers.weigh(channel.id)
  assert.equal(world.started.length, 2)
  assert.equal(onDutyChat(await read()).threadId, second.threadId, 'none can run: it waits, as before')

  world.room.add(BIG_PICKLE)
  await covers.weigh(channel.id)
  assert.equal(onDutyChat(await read()).threadId, MAIN, 'its model has room: back at once, whatever the minimum')
})

test('switching covering off, for all or for the channel, hands the channel back at once, to wait for its own model', async (t) => {
  for (const off of ['settings', 'channel']) {
    const { covers, world, channel, read, store } = await setUp(t)
    runOut(covers, world)
    await covers.weigh(channel.id)
    if (off === 'settings') world.settings = { ...world.settings, coverPausedChannels: false }
    else await store.update(channel.id, { backupCovers: false })
    await covers.weigh(channel.id)
    assert.equal(onDutyChat(await read()).threadId, MAIN, off)
    assert.equal(activeCover(await read()), null, off)
  }
})

test('backups stop for the day at the cap: no cover starts, one that covers hands back, and Jo is told once', async (t) => {
  const { covers, world, channel, read } = await setUp(t)
  world.spent = 2.04
  runOut(covers, world)
  await covers.weigh(channel.id)
  await covers.weigh(channel.id)
  assert.equal(world.started.length, 0)
  assert.deepEqual(world.notices, [{ threadId: MAIN, spentUsd: 2.04, capUsd: 2 }], 'told once')

  const covering = await setUp(t)
  runOut(covering.covers, covering.world)
  await covering.covers.weigh(covering.channel.id)
  covering.world.spent = 2.5
  await covering.covers.weigh(covering.channel.id)
  assert.equal(onDutyChat(await covering.read()).threadId, MAIN, 'the cover ends at the cap')
  assert.equal(covering.world.notices.length, 1)
  void read

  const card = coverCapCard(2.04, 2)
  assert.equal(card.kind, 'fyi')
  assert.match(card.summary, /\$2\.04 today/u)
  assert.match(card.summary, /\$2 daily cap/u)
  assert.match(card.summary, /Settings › Proactive work/u)
  assert.doesNotMatch(`${card.title} ${card.summary}`, /OpenCode|DeepSeek|Claude|—/u)
})

test('spending counts what pay-per-use chats spend while they cover, today only, across a restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-cover-spend-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let nowMs = Date.parse('2026-12-20T02:00:00.000Z')
  const costs = new Map([['opencode-ses_old', 3]])
  const make = () => new CoverSpend({
    stateFilePath: join(directory, 'spend.json'),
    charges: (threadId) => threadId.startsWith('opencode-'),
    costOf: async (threadId) => costs.get(threadId) ?? null,
    timeZone: () => ZONE,
    now: () => nowMs,
  })
  const spend = make()
  await spend.track('opencode-ses_new', true)
  await spend.track('opencode-ses_old', false)
  await spend.track('claude-x', true)
  await spend.observe('opencode-ses_new', 0.5)
  await spend.observe('opencode-ses_new', 0.4)
  await spend.observe('opencode-ses_old', 3.25)
  await spend.observe('claude-x', 9)
  await spend.observe('opencode-ses_other', 9)
  assert.equal(await spend.today(), 0.75, 'a new chat from nothing, one that covered before from its cost then; Claude and chats that don\'t cover never count')
  costs.set('opencode-ses_new', 1.1)
  await spend.untrack('opencode-ses_new')
  assert.equal(await spend.today(), 1.35, 'what it spent until it stopped covering')
  await spend.observe('opencode-ses_new', 5)
  assert.equal(await spend.today(), 1.35, 'and nothing after')

  assert.equal(await make().today(), 1.35, 'a restart keeps the day\'s total')
  assert.equal(await spend.tellOnce(), true)
  assert.equal(await spend.tellOnce(), false)

  nowMs = Date.parse('2026-12-20T16:30:00.000Z')
  assert.equal(await spend.today(), 0, 'a new day in Jo\'s time zone starts at nothing')
  await spend.observe('opencode-ses_old', 3.5)
  assert.equal(await spend.today(), 0.25)
  assert.equal(await spend.tellOnce(), true, 'told again on a new day')
})

// ── The store, the line and the handover ──

test('a channel keeps its cover in the same write as its chat on duty, and a cover that no longer fits its chats ends or goes', async (t) => {
  const { store, channel, read, clock } = await setUp(t)
  assert.equal((await read()).backupCovers, true, 'every channel may be covered until Jo says no')
  await store.putOnDuty(channel.id, { threadId: 'opencode-ses_b', model: FLASH }, { covers: { threadId: MAIN, model: BIG_PICKLE }, sinceIso: START, backAtIso: null, minMs: 30 * MIN })
  assert.equal(activeCover(await read()).coverThreadId, 'opencode-ses_b')

  clock.advance(5)
  await store.dropChat('opencode-ses_b')
  const dropped = await read()
  assert.equal(onDutyChat(dropped).threadId, MAIN, 'the backup\'s chat deleted: the channel\'s own chat comes back')
  assert.equal(dropped.cover.endedAtIso, new Date(clock.now()).toISOString())

  await store.putOnDuty(channel.id, { threadId: 'opencode-ses_c', model: FLASH }, { covers: { threadId: MAIN, model: BIG_PICKLE }, sinceIso: START, backAtIso: null, minMs: 30 * MIN })
  await store.dropChat(MAIN)
  const orphan = await read()
  assert.equal(orphan.cover, null, 'its own chat deleted: no cover, the backup\'s chat carries on as the channel\'s')
  assert.equal(onDutyChat(orphan).threadId, 'opencode-ses_c')

  const chats = [
    { threadId: MAIN, model: BIG_PICKLE, startedAtIso: START, offDutyAtIso: START, seenUntilIso: START },
    { threadId: 'opencode-ses_b', model: FLASH, startedAtIso: START, offDutyAtIso: START, seenUntilIso: START },
    { threadId: 'opencode-ses_x', model: FLASH, startedAtIso: START, offDutyAtIso: null, seenUntilIso: START },
  ]
  const stored = { mainThreadId: MAIN, mainModel: BIG_PICKLE, coverThreadId: 'opencode-ses_b', coverModel: FLASH, sinceIso: START, backAtIso: 'soon', minMs: -1, endedAtIso: null }
  assert.deepEqual(readStoredCover(stored, chats, '2026-12-20T02:00:00.000Z'), { ...stored, backAtIso: null, minMs: 30 * MIN, endedAtIso: '2026-12-20T02:00:00.000Z' }, 'its backup no longer on duty: it ended')
  assert.equal(readStoredCover({ ...stored, mainThreadId: 'gone' }, chats, START), null)
  assert.equal(readStoredCover({ ...stored, sinceIso: 'never' }, chats, START), null)
  assert.equal(readStoredCover('nope', chats, START), null)
})

test('a chapter waits while a backup covers its channel', () => {
  const check = { onDuty: true, reply: { turnId: 't', status: 'completed' }, busy: false, waitingOnUser: false, paused: false, covered: true, chapteredAfter: null, historyBytes: 40 * 1024 * 1024, thresholdBytes: 30 * 1024 * 1024, onDutySinceMs: null, lastChapterAtMs: null, nowMs: 0 }
  assert.deepEqual(chapterAfterReply(check), { chapter: false, reason: 'a backup covers its channel' })
})

test('the channel says who covers, while whom is out, and when it should be back, in plain words', () => {
  const models = [
    { id: FLASH, label: 'DeepSeek V4.1 Flash', provider: 'opencode' },
    { id: BIG_PICKLE, label: 'Big Pickle', provider: 'opencode' },
    { id: 'claude-default', label: 'Claude · Default (Opus 5.5)', provider: 'anthropic' },
  ]
  const now = Date.parse('2026-12-20T10:00:00+08:00')
  const cover = (fields) => ({ mainThreadId: 'm', mainModel: 'claude-default', coverThreadId: 'c', coverModel: FLASH, sinceIso: START, backAtIso: null, minMs: MIN_COVER_MS, endedAtIso: null, ...fields })
  assert.equal(coverLine(cover({}), models, now, ZONE), 'DeepSeek V4.1 Flash is covering while Claude is out.')
  assert.equal(coverLine(cover({ backAtIso: '2026-12-21T08:00:00+08:00' }), models, now, ZONE), 'DeepSeek V4.1 Flash is covering while Claude is out. Back around tomorrow 8:00 AM.')
  assert.equal(coverLine(cover({ backAtIso: '2026-12-20T15:30:00+08:00' }), models, now, ZONE), 'DeepSeek V4.1 Flash is covering while Claude is out. Back around 3:30 PM.')
  assert.equal(coverLine(cover({ backAtIso: '2026-12-23T08:00:00+08:00' }), models, now, ZONE), 'DeepSeek V4.1 Flash is covering while Claude is out. Back around Wed 8:00 AM.')
  assert.equal(coverLine(cover({ backAtIso: '2026-12-20T09:00:00+08:00' }), models, now, ZONE), 'DeepSeek V4.1 Flash is covering while Claude is out.', 'a time gone by says nothing')
  assert.equal(coverLine(cover({ mainModel: BIG_PICKLE }), models, now, ZONE), 'DeepSeek V4.1 Flash is covering while Big Pickle is out.', 'an OpenCode model by its own name')
  assert.equal(coverLine(cover({ mainModel: 'gpt-6.1-sol', coverModel: 'opencode:x/unlisted' }), models, now, ZONE), 'x/unlisted is covering while Codex is out.')
})

test('the handover a backup gets asks it to answer what waits, and a failed reply\'s error is never taken for an answer', () => {
  const turns = [
    { id: 't1', status: 'completed', startedAt: 100, completedAt: 101, items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Book the bus.' }] }, { type: 'agentMessage', text: 'Booked.' }] },
    { id: 't2', status: 'failed', error: { message: "You've hit your limit · resets 3pm" }, startedAt: 200, completedAt: 201, items: [{ type: 'userMessage', content: [{ type: 'text', text: 'And the way back?' }] }, { type: 'agentMessage', text: "You've hit your limit · resets 3pm" }] },
  ]
  const history = historyOfTurns('claude-a', turns)
  assert.deepEqual(history.map((entry) => [entry.kind, entry.text]), [['user', 'Book the bus.'], ['reply', 'Booked.'], ['user', 'And the way back?']])
  const input = { channel: { name: 'Trip', purpose: '' }, histories: [history], forThreadId: '', seenUntilMs: 0, contextWindow: null, timeZone: ZONE }
  assert.match(buildHandover({ ...input, answer: true }).text, /If the latest messages end with something the user or CodexUI asked that has no answer yet, answer it now/u)
  assert.doesNotMatch(buildHandover(input).text, /answer it now/u)
  assert.match(buildHandover(input).text, /Reply to this message with only NO_REPLY/u)
})

test('waiting on a weigh while another runs waits for that one to finish, so the channel was weighed since', async (t) => {
  const { covers, world, channel, read } = await setUp(t)
  runOut(covers, world)
  const first = covers.weigh(channel.id)
  await covers.weigh(channel.id)
  assert.equal(world.started.length, 1, 'the second call returned only after the cover started')
  assert.equal(onDutyChat(await read()).threadId, world.started[0].threadId)
  await first
})
