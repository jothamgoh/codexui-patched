import assert from 'node:assert/strict'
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
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { createUserMessageSender, ChatMailbox, isFollowUpTurn } = await loadModules(
  '../src/server/userMessage.ts',
  '../src/server/chatMailbox.ts',
  '../src/utils/turnAlerts.ts',
)

const NOW = '2026-12-12T09:00:00.000Z'

/**
 * Chats behind a fake rpc that answers as both backends do: thread/resume reports the chat's model
 * and effort, and turn/start on a chat whose reply is running hands the message to that reply.
 */
function fakeChats(chats) {
  const calls = []
  /** Everything that happened, in order: each call, and what the test's mailbox heard. */
  const log = []
  const state = new Map(Object.entries(chats).map(([threadId, chat]) => [threadId, { running: null, ...chat }]))
  let turns = 0
  const rpc = async (method, params) => {
    calls.push({ method, params })
    log.push(`${method} ${params.threadId}`)
    const chat = state.get(params.threadId)
    if (!chat) throw new Error(`Chat ${params.threadId} was not found.`)
    if (method === 'thread/resume') {
      return { thread: { id: params.threadId, turns: [] }, model: chat.model ?? null, reasoningEffort: chat.effort ?? null }
    }
    if (method === 'turn/start') {
      if (chat.refusal) throw new Error(chat.refusal)
      const text = params.input[0].text
      if (chat.running) chat.running.messages.push(text)
      else chat.running = { id: `turn-${String(++turns)}`, messages: [text] }
      return { turn: { id: chat.running.id, status: 'inProgress' } }
    }
    throw new Error(`${method} is not part of sending a message.`)
  }
  /** Ends the chat's reply; returns its turn/completed params. */
  const finish = (threadId) => {
    const chat = state.get(threadId)
    const turnId = chat.running.id
    chat.running = null
    return { threadId, turn: { id: turnId, status: 'completed' } }
  }
  return { rpc, calls, log, state, finish }
}

/** A mailbox that only notes when it hears the user wrote. */
const listeningMailbox = (log) => ({ userWrote: (threadId) => log.push(`userWrote ${threadId}`) })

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

test("resumes the chat, then starts a turn with the message on the chat's own model and effort", async () => {
  const chats = fakeChats({ 'chat-c': { model: 'claude-opus-5-5', effort: 'high' }, 'chat-d': {} })
  const send = createUserMessageSender({ rpc: chats.rpc, mailbox: listeningMailbox(chats.log) })

  await send('chat-c', 'Also check the footer.')
  assert.deepEqual(chats.calls, [
    { method: 'thread/resume', params: { threadId: 'chat-c', excludeTurns: true } },
    { method: 'turn/start', params: { threadId: 'chat-c', input: [{ type: 'text', text: 'Also check the footer.' }], model: 'claude-opus-5-5', effort: 'high' } },
  ])
  assert.deepEqual(chats.log, ['userWrote chat-c', 'thread/resume chat-c', 'turn/start chat-c'], 'the mailbox hears before anything is sent')
  assert.deepEqual(chats.state.get('chat-c').running.messages, ['Also check the footer.'])

  await send('chat-d', 'Hello')
  assert.deepEqual(chats.calls.at(-1).params, { threadId: 'chat-d', input: [{ type: 'text', text: 'Hello' }] }, 'a chat that names no model or effort is sent neither')
})

test('steers a reply that is running: the message joins it at once, and nothing is interrupted', { timeout: 5_000 }, async () => {
  const chats = fakeChats({ 'chat-c': { model: 'gpt-6.1-sol', effort: 'medium' } })
  const send = createUserMessageSender({ rpc: chats.rpc, mailbox: listeningMailbox(chats.log) })

  await send('chat-c', 'Draft the release notes.')
  const reply = chats.state.get('chat-c').running
  // The reply never ends in this test: a send that waited for it would time out.
  await send('chat-c', 'Keep them under 200 words.')
  assert.equal(chats.state.get('chat-c').running, reply)
  assert.deepEqual(reply.messages, ['Draft the release notes.', 'Keep them under 200 words.'])
  assert.deepEqual(chats.calls.map((call) => call.method), ['thread/resume', 'turn/start', 'thread/resume', 'turn/start'])
})

test('tells the mailbox the user wrote, so a reply that a quiet note started alerts as usual once the user writes into it', async () => {
  const chats = fakeChats({ 'chat-c': {} })
  const mailbox = new ChatMailbox({
    rpc: chats.rpc,
    isReplying: (threadId) => Boolean(chats.state.get(threadId).running),
    settleDelayMs: 0,
    retryIntervalMs: 60_000,
  })
  const notes = []
  const sends = []
  mailbox.addSource({
    quiet: true,
    waiting: async () => notes.filter((note) => !note.sent),
    record: async (parts) => {
      for (const part of parts) part.sent = true
      sends.push(parts.map((part) => part.id))
    },
  })
  const send = createUserMessageSender({ rpc: chats.rpc, mailbox })
  /** A [Task] note goes to the idle chat and starts a reply, which ends after `during`; true when that reply is marked quiet. */
  const quietReply = async (id, during = async () => {}) => {
    notes.push({ id, threadId: 'chat-c', text: `[Task] Note ${id}`, atIso: NOW })
    mailbox.wake('chat-c')
    await eventually(() => assert.deepEqual(sends.at(-1), [id]))
    await during()
    const completed = chats.finish('chat-c')
    mailbox.handleNotification({ method: 'turn/completed', params: completed })
    return isFollowUpTurn(completed)
  }

  assert.equal(await quietReply('n1'), true, 'left alone, the reply to a note alerts only if it fails')
  assert.equal(await quietReply('n2', () => send('chat-c', 'Then deploy it.')), false)
  assert.deepEqual(chats.state.get('chat-c').running, null)
})

test("rejects with the chat's reason when it refuses the message, and sends nothing to a chat it cannot resume", async () => {
  const chats = fakeChats({ 'chat-c': { refusal: 'Claude is signed out. Sign in to Claude before starting a Claude turn.' } })
  const send = createUserMessageSender({ rpc: chats.rpc, mailbox: listeningMailbox(chats.log) })

  await assert.rejects(send('chat-c', 'Hi'), /^Error: Claude is signed out\. Sign in to Claude before starting a Claude turn\.$/u)
  await assert.rejects(send('chat-gone', 'Hi'), /Chat chat-gone was not found/u)
  assert.deepEqual(chats.calls.filter((call) => call.params.threadId === 'chat-gone').map((call) => call.method), ['thread/resume'])
})
