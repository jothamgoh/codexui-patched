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
    external: ['@anthropic-ai/claude-agent-sdk', '@opencode/client'],
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { ChannelChapters, chapterAfterReply, createHistorySizer, CHAPTER_HISTORY_BYTES } = await loadModule('../src/server/channelChapters.ts')
const { historyOfTurns } = await loadModule('../src/server/channelHandover.ts')

const MB = 1024 * 1024
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** A channel's chat on duty, at rest after a reply, past the chapter size. */
const check = (fields = {}) => ({
  onDuty: true,
  reply: { turnId: 'turn-1', status: 'completed' },
  busy: false,
  waitingOnUser: false,
  paused: false,
  chapteredAfter: null,
  historyBytes: 31 * MB,
  thresholdBytes: CHAPTER_HISTORY_BYTES,
  ...fields,
})

test('a channel moves on to its next chapter right after a reply that leaves its chat past the size, and only then', () => {
  assert.equal(CHAPTER_HISTORY_BYTES, 30 * MB, 'about 30 MB of history, a Claude transcript\'s size')
  assert.deepEqual(chapterAfterReply(check()), { chapter: true })
  assert.equal(chapterAfterReply(check({ historyBytes: 30 * MB })).chapter, true, 'at the size counts as past it')
  const reasons = [
    [{ historyBytes: 30 * MB - 1 }, 'its history is under the chapter size'],
    [{ historyBytes: null }, 'its history\'s size could not be read'],
    [{ onDuty: false }, 'it is not a channel\'s chat on duty'],
    [{ reply: { turnId: 'turn-1', status: 'interrupted' } }, 'its reply did not finish'],
    [{ reply: { turnId: 'turn-1', status: 'failed' } }, 'its reply did not finish'],
    [{ chapteredAfter: 'turn-1' }, 'it was weighed after this reply already'],
    [{ busy: true }, 'it is working'],
    [{ waitingOnUser: true }, 'a question waits on the user'],
    [{ paused: true }, 'it is paused at a usage limit'],
  ]
  for (const [fields, reason] of reasons) assert.deepEqual(chapterAfterReply(check(fields)), { chapter: false, reason }, JSON.stringify(fields))
})

const T0 = Date.parse('2026-12-14T01:00:00.000Z')
const sec = (minutes) => Math.floor((T0 + minutes * 60_000) / 1000)

/** Chapters over fakes: one channel whose chat on duty is `claude-old`, and what each fake heard. */
function setUp(options = {}) {
  const heard = { measured: [], started: [], read: [], logs: [], chapters: [] }
  let channels = [
    { id: 'everything', name: 'Everything', purpose: '', threadId: 'claude-main', chats: [{ threadId: 'claude-main', model: 'claude-default', startedAtIso: '', offDutyAtIso: null, seenUntilIso: '' }] },
    {
      id: 'ch_trip', name: 'Japan trip', purpose: 'Plan the ski week.', threadId: 'claude-old',
      chats: [{ threadId: 'claude-old', model: '', startedAtIso: options.onDutySince ?? '', offDutyAtIso: null, seenUntilIso: '' }],
    },
  ]
  const waiting = new Set(options.waiting ?? [])
  const paused = new Set(options.paused ?? [])
  let reading = null
  let nowMs = T0 + 90 * 60_000
  const chapters = new ChannelChapters({
    channels: {
      read: async () => ({ version: 1, channels }),
      startNextChat: async (channelId, next) => {
        heard.started.push({ channelId, ...next })
        if (options.failStart) throw new Error('OpenCode answered 503.')
        const threadId = heard.started.length === 1 ? 'claude-new' : `claude-new-${String(heard.started.length)}`
        channels = channels.map((channel) => channel.id === channelId
          ? { ...channel, threadId, chats: [...channel.chats.map((chat) => ({ ...chat, offDutyAtIso: chat.offDutyAtIso ?? next.seenUntilIso })), { threadId, model: next.model, startedAtIso: next.seenUntilIso, offDutyAtIso: null, seenUntilIso: next.seenUntilIso }] }
          : channel)
        return { threadId, turnId: 'turn-handover' }
      },
    },
    history: {
      readChats: async (threadIds) => {
        heard.read.push(...threadIds)
        await reading?.()
        const own = options.handoverOnly
          ? [{ type: 'userMessage', content: [{ type: 'text', text: '[Handover] You\'re picking up an ongoing conversation.' }] }, { type: 'agentMessage', text: 'NO_REPLY' }]
          : [{ type: 'userMessage', content: [{ type: 'text', text: 'Book a hotel near the lifts' }] }, { type: 'agentMessage', text: 'Hotel Hakuba is closest.' }]
        const earlier = [{ type: 'userMessage', content: [{ type: 'text', text: 'Plan the ski week' }] }, { type: 'agentMessage', text: 'Flights first?' }]
        return threadIds.map((threadId) => historyOfTurns(threadId, [{ startedAt: sec(0), completedAt: sec(1), items: options.handoverOnly && threadId !== 'claude-old' ? earlier : own }]))
      },
    },
    historyBytes: async (threadId) => {
      heard.measured.push(threadId)
      return options.bytes ?? 31 * MB
    },
    waitingOnUser: async (threadId) => waiting.has(threadId),
    paused: (threadId) => paused.has(threadId),
    modelOf: async () => ({ model: 'claude-opus-5-5', effort: 'high' }),
    contextWindowOf: async () => options.window ?? null,
    timeZone: () => 'Asia/Singapore',
    started: (chapter) => heard.chapters.push(chapter),
    now: () => nowMs,
    log: (line) => heard.logs.push(line),
    ...(options.threshold === undefined ? {} : { thresholdBytes: options.threshold }),
  })
  const reply = (threadId, turnId = 'turn-1', status = 'completed', extra = {}) => {
    chapters.handleNotification({ method: 'turn/started', params: { threadId, turn: { id: turnId } } })
    chapters.handleNotification({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status }, ...extra } })
  }
  return { chapters, heard, reply, waiting, paused, onRead: (hook) => { reading = hook }, advance: (ms) => { nowMs += ms } }
}

test("after a reply past the size, the channel's chat on duty hands over to a new chat on the same model and effort", async () => {
  const { chapters, heard, reply, onRead } = setUp()
  const during = []
  onRead(async () => { during.push(chapters.isChanging('claude-old')) })
  reply('claude-old')
  await flush()
  assert.deepEqual(heard.measured, ['claude-old'])
  assert.deepEqual(heard.read, ['claude-old'], "the channel's chats, read where they live")
  assert.deepEqual(during, [true], 'mail for the channel waits while its next chat is made')
  assert.equal(chapters.isChanging('claude-old'), false)
  assert.equal(heard.started.length, 1)
  const [next] = heard.started
  assert.equal(next.channelId, 'ch_trip')
  assert.equal(next.model, 'claude-opus-5-5', 'the same model as the chat it follows')
  assert.equal(next.effort, 'high')
  assert.equal(next.seenUntilIso, new Date(T0 + 90 * 60_000).toISOString(), 'its bookmark: the moment its handover was read')
  assert.match(next.message, /^\[Handover\] You're picking up an ongoing conversation\./u)
  assert.match(next.message, /What it's for: the user's channel “Japan trip”\. Plan the ski week\./u)
  assert.match(next.message, /User: Book a hotel near the lifts\n\[Mon 14 Dec, 9:01 AM\] Assistant: Hotel Hakuba is closest\./u)
  assert.deepEqual(heard.chapters, [{ channelId: 'ch_trip', from: 'claude-old', to: 'claude-new', turnId: 'turn-handover' }])
  assert.match(heard.logs[0], /^"Japan trip" moved on to a new chat claude-new: chat claude-old held 31\.0 MB of history\./u)

  reply('claude-old', 'turn-2')
  await flush()
  assert.equal(heard.started.length, 1, 'the old chat, off duty now, never starts another')
  assert.deepEqual(heard.measured, ['claude-old'], 'nor is it measured')
})

test('nothing is measured or started for a chat that is not a channel\'s on duty, or while something stands in the way', async () => {
  const cases = [
    ['an ordinary chat', (env) => env.reply('claude-ordinary')],
    ['a reply that did not finish', (env) => env.reply('claude-old', 'turn-1', 'interrupted')],
    ['a condense', (env) => env.reply('claude-old', 'turn-1', 'completed', { codexuiCondense: true })],
    ['a question waiting', (env) => { env.waiting.add('claude-old'); env.reply('claude-old') }],
    ['a chat paused at a usage limit', (env) => { env.paused.add('claude-old'); env.reply('claude-old') }],
    ['another reply running', (env) => {
      env.chapters.handleNotification({ method: 'turn/started', params: { threadId: 'claude-old', turn: { id: 'turn-other' } } })
      env.reply('claude-old')
    }],
    ['background work', (env) => {
      env.chapters.handleNotification({ method: 'thread/backgroundTasks/updated', params: { threadId: 'claude-old', tasks: [{ id: 'b' }] } })
      env.reply('claude-old')
    }],
  ]
  for (const [name, act] of cases) {
    const env = setUp()
    act(env)
    await flush()
    assert.deepEqual(env.heard.measured, [], `${name}: nothing measured`)
    assert.deepEqual(env.heard.started, [], `${name}: no chapter`)
  }
  const small = setUp({ bytes: 2 * MB })
  small.reply('claude-old')
  await flush()
  assert.deepEqual(small.heard.measured, ['claude-old'])
  assert.deepEqual(small.heard.started, [], 'under the size, the chat carries on')
})

test('a message that reaches the chat while its history is read stops the chapter, which waits for the next reply', async () => {
  const { chapters, heard, reply, onRead } = setUp()
  onRead(async () => chapters.handleNotification({ method: 'turn/started', params: { threadId: 'claude-old', turn: { id: 'turn-2' } } }))
  reply('claude-old')
  await flush()
  assert.deepEqual(heard.started, [], 'never mid-reply')
  onRead(null)
  chapters.handleNotification({ method: 'turn/completed', params: { threadId: 'claude-old', turn: { id: 'turn-2', status: 'completed' } } })
  await flush()
  assert.equal(heard.started.length, 1, 'the next reply tries again')
})

test('a chapter that cannot start says why and waits for a reply an hour on, never on a timer', async () => {
  const { heard, reply, advance } = setUp({ failStart: true })
  reply('claude-old')
  await flush()
  assert.equal(heard.started.length, 1)
  assert.match(heard.logs[0], /^Could not start the next chapter of "Japan trip"; it tries again after its next reply: OpenCode answered 503\.$/u)
  reply('claude-old', 'turn-1')
  await flush()
  assert.equal(heard.started.length, 1, 'not again after the same reply')
  reply('claude-old', 'turn-2')
  await flush()
  assert.equal(heard.started.length, 1, 'a start that failed may have made a chat: the channel waits an hour')
  advance(60 * 60_000)
  reply('claude-old', 'turn-3')
  await flush()
  assert.equal(heard.started.length, 2)
})

test('the handover fits the model the new chat runs on: its listed window, else the one the old chat last reported', async () => {
  const listed = setUp({ window: 40_000 })
  listed.reply('claude-old')
  await flush()
  assert.ok(listed.heard.started[0].message.length / 4 <= 10_000)

  const reported = setUp()
  reported.chapters.handleNotification({ method: 'thread/tokenUsage/updated', params: { threadId: 'claude-old', turnId: 'turn-1', tokenUsage: { modelContextWindow: 1_000_000 } } })
  reported.reply('claude-old')
  await flush()
  assert.equal(reported.heard.started.length, 1)
})

test("a chat's history is measured where its agent keeps it", async () => {
  const files = { '/claude/a.jsonl': 31 * MB, '/codex/rollout.jsonl': 12 }
  const calls = []
  const size = createHistorySizer({
    rpc: async (method, params) => {
      calls.push(params)
      if (params.threadId === '019b-broken') throw new Error('no rollout')
      return { thread: params.includeTurns ? { turns: [{ id: 't', items: [{ type: 'agentMessage', text: 'héllo' }] }] } : { path: '/codex/rollout.jsonl' } }
    },
    locateClaudeTranscript: async (threadId) => (threadId === 'claude-a' ? { path: '/claude/a.jsonl' } : null),
    fileBytes: async (path) => files[path],
  })
  assert.equal(await size('claude-a'), 31 * MB, "a Claude chat's transcript file")
  assert.equal(await size('claude-missing'), null)
  assert.equal(await size('019b-codex'), 12, "a Codex chat's rollout file")
  assert.equal(await size('opencode-ses_1'), Buffer.byteLength(JSON.stringify([{ id: 't', items: [{ type: 'agentMessage', text: 'héllo' }] }])), "an OpenCode chat's history as its agent gives it")
  assert.equal(await size('019b-broken'), null, 'one that can\'t be read is no size')
  assert.deepEqual(calls.map((call) => [call.threadId, call.includeTurns]), [['019b-codex', false], ['opencode-ses_1', true], ['019b-broken', false]])
})

test("a new chat's answer to its handover is never weighed, so a chapter never starts another on its own", async () => {
  const { heard, reply, advance } = setUp()
  reply('claude-old')
  await flush()
  assert.equal(heard.started.length, 1)
  reply('claude-new', 'turn-handover')
  await flush()
  assert.equal(heard.started.length, 1, 'past the size or not, the new chat first answers the user')
  assert.deepEqual(heard.measured, ['claude-old'], 'and is not even measured for its handover reply')
  reply('claude-new', 'turn-user')
  await flush()
  assert.equal(heard.started.length, 1, 'nor a reply of its own within the hour it came on duty')
  advance(60 * 60_000)
  reply('claude-new', 'turn-later')
  await flush()
  assert.equal(heard.started.length, 2, 'an hour on, a reply of its own is weighed as any other')
  assert.equal(heard.started[1].channelId, 'ch_trip')
})

test('chapters never cascade, whatever the size: a lowered size, new chats answering at once, and a restart in between', async () => {
  // The live check that found it: a size of 1 byte, and each new chat answering its handover at once.
  const env = setUp({ bytes: 1, threshold: 1 })
  let opened = 0
  const answerAtOnce = async () => {
    for (; opened < env.heard.chapters.length; opened += 1) {
      const { to } = env.heard.chapters[opened]
      env.reply(to, 'turn-handover')
      env.reply(to, `turn-user-${String(opened)}`)
    }
  }
  env.reply('claude-old')
  for (let round = 0; round < 10; round += 1) {
    await flush()
    await answerAtOnce()
  }
  assert.equal(env.heard.started.length, 1, 'one chapter, not one per new chat')

  // After a restart nothing is remembered but the channel's list: its chat on duty came on duty a minute ago.
  const fresh = setUp({ bytes: 1, threshold: 1, onDutySince: new Date(T0 + 89 * 60_000).toISOString() })
  fresh.reply('claude-old')
  await flush()
  assert.deepEqual(fresh.heard.started, [], 'a chat on duty for under an hour never moves on')
})

test('a chat that holds nothing but its handover never moves on, even an hour on', async () => {
  const env = setUp({ handoverOnly: true })
  env.reply('claude-old')
  await flush()
  assert.deepEqual(env.heard.started, [])
  assert.match(env.heard.logs[0], /its chat holds nothing but its handover yet/u)
})
