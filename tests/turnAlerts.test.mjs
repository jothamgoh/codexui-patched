import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const { turnAlerts, isFollowUpTurn, isSilentCompletion, isCondenseTurn, CONDENSE_TURN_FLAG, EXTERNAL_TURN_FLAG, FOLLOW_UP_TURN_FLAG, RUN_TURN_TAG, SILENT_TURN_FLAG, readRunTag, runAlertTitle, runAlertBody, TASK_LINE_TAG, taskAlertLine } = await loadModule('../src/utils/turnAlerts.ts')
const { createTelegramTurnNotifier } = await loadModule('../src/server/telegramTurnNotifier.ts')
const { SilentReplyMarker } = await loadModule('../src/server/silentReplyMarker.ts')

test('a reply to [Task] notes alerts only when it fails; others always alert', () => {
  const followUp = { [FOLLOW_UP_TURN_FLAG]: true }
  assert.equal(isFollowUpTurn(followUp), true)
  assert.equal(isFollowUpTurn({}), false)
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(followUp, status)), [false, true])
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts({}, status)), [true, true])
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(null, status)), [true, true])
})

test('a reply that said nothing to the user alerts no device unless it failed, whatever its schedule says', () => {
  const silent = { [SILENT_TURN_FLAG]: true }
  assert.equal(isSilentCompletion(silent), true)
  assert.equal(isSilentCompletion({}), false)
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(silent, status)), [false, true])
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts({ ...silent, [RUN_TURN_TAG]: { notify: 'always', title: 'Check-in · Work' } }, status)), [false, true])
})

test('the quiet reply that condensed a chat alerts no device, even when it failed, and marks no chat unread', () => {
  const condense = { [CONDENSE_TURN_FLAG]: true }
  assert.equal(isCondenseTurn(condense), true)
  assert.equal(isCondenseTurn({}), false)
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(condense, status)), [false, false])
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts({ ...condense, [RUN_TURN_TAG]: { notify: 'always', title: 'Check-in' } }, status)), [false, false])
  assert.equal(isSilentCompletion(condense), true, 'the page keeps the chat where it was, as for a silent reply')
})

test('the marker marks a reply that said only NO_REPLY, or nothing in answer to notes alone, and no other', () => {
  const marker = new SilentReplyMarker()
  const silentAfter = (threadId, status, items, extra = {}) => {
    const params = { threadId, turn: { id: `turn-${threadId}`, status, items }, ...extra }
    marker.handleNotification({ method: 'turn/completed', params })
    return isSilentCompletion(params)
  }
  const said = (text) => [{ type: 'agentMessage', id: 'a', text, phase: 'final_answer' }]
  // Claude sends a reply's last words with its completion.
  assert.equal(silentAfter('note', 'completed', said('NO_REPLY'), { [FOLLOW_UP_TURN_FLAG]: true }), true)
  assert.equal(silentAfter('note-wordless', 'completed', [], { [FOLLOW_UP_TURN_FLAG]: true }), true)
  assert.equal(silentAfter('mixed', 'completed', said('**`no_reply`.**')), true, 'NO_REPLY to a message that also carried an inbox answer')
  assert.equal(silentAfter('wordless', 'completed', []), false, 'an ordinary reply without words still did its work')
  assert.equal(silentAfter('note-said', 'completed', said('I suggest sending it tonight.'), { [FOLLOW_UP_TURN_FLAG]: true }), false)
  assert.equal(silentAfter('note-failed', 'failed', said('NO_REPLY'), { [FOLLOW_UP_TURN_FLAG]: true }), false, 'a failure alerts as before')

  // Codex sends them as finished items before its completion.
  const codexReply = (texts) => {
    marker.handleNotification({ method: 'turn/started', params: { threadId: 'codex-1', turn: { id: 't' } } })
    for (const text of texts) marker.handleNotification({ method: 'item/completed', params: { threadId: 'codex-1', item: { type: 'agentMessage', id: text, text } } })
    return silentAfter('codex-1', 'completed', [])
  }
  assert.equal(codexReply(['Checking the task.', 'NO_REPLY']), true)
  assert.equal(codexReply(['NO_REPLY', 'Actually, the toast needs a date.']), false)
  assert.equal(codexReply([]), false, "a new reply forgets the last one's words")
})

test("a scheduled run's reply alerts as its schedule says, ahead of the [Task] flag", () => {
  const expectations = { always: [true, true], failure: [false, true], never: [false, false] }
  for (const [notify, expected] of Object.entries(expectations)) {
    for (const extra of [{}, { [FOLLOW_UP_TURN_FLAG]: true }]) {
      const params = { ...extra, [RUN_TURN_TAG]: { notify, title: 'Check-in · Work' } }
      assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(params, status)), expected, `${notify} with ${JSON.stringify(extra)}`)
    }
  }
  assert.deepEqual(readRunTag({ [RUN_TURN_TAG]: { notify: 'failure', title: '  Repeat · Job radar ' } }), { notify: 'failure', title: 'Repeat · Job radar' })
  assert.equal(runAlertTitle({ [RUN_TURN_TAG]: { notify: 'always', title: 'Check-in · Work' } }), 'Check-in · Work')
  // A tag without a known setting is not a run tag: the reply alerts as it would without one.
  for (const tag of [{ notify: 'sometimes', title: 'Odd' }, { title: 'No setting' }, 'always', null]) {
    const params = { [RUN_TURN_TAG]: tag, [FOLLOW_UP_TURN_FLAG]: true }
    assert.equal(readRunTag(params), null, JSON.stringify(tag))
    assert.equal(runAlertTitle(params), '', JSON.stringify(tag))
    assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(params, status)), [false, true], JSON.stringify(tag))
  }
})

/** A Telegram notifier with a made-up bot token whose sends are recorded, not made; restores the environment after. */
async function setUpTelegram(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-turn-alerts-'))
  const names = ['CODEX_HOME', 'CODEXUI_TELEGRAM_BOT_TOKEN', 'CODEXUI_TELEGRAM_CHAT_ID', 'CODEXUI_PUBLIC_BASE_URL', 'CODEXUI_TELEGRAM_NOTIFICATIONS', 'CODEXUI_BASE_URL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'MY_TELEGRAM_CHAT_ID', 'PUBLIC_BASE_URL', 'PUBLIC_URL']
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  const realFetch = globalThis.fetch
  const sent = []
  // No real message leaves: fetch is replaced and the bot token is made up.
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body).text)
    return new Response('{}', { status: 200 })
  }
  for (const name of names) delete process.env[name]
  Object.assign(process.env, { CODEX_HOME: directory, CODEXUI_TELEGRAM_BOT_TOKEN: 'test-token', CODEXUI_TELEGRAM_CHAT_ID: '42', CODEXUI_PUBLIC_BASE_URL: 'https://agents.example.test' })
  t.after(async () => {
    globalThis.fetch = realFetch
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
    await rm(directory, { recursive: true, force: true })
  })
  return { telegram: createTelegramTurnNotifier(), sent }
}

/** Lets the notifier's background sends finish. */
async function settle(sent, count) {
  for (let attempt = 0; attempt < 100 && sent.length < count; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  await new Promise((resolve) => setTimeout(resolve, 20))
}

test("Telegram sends nothing for a chat's reply to [Task] notes, unless that reply failed", async (t) => {
  const { telegram, sent } = await setUpTelegram(t)
  const completed = (threadId, status, params = {}) => ({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status }, ...params }, atIso: '2026-12-12T09:00:00.000Z' })
  telegram.handleNotification(completed('chat-quiet', 'completed', { [FOLLOW_UP_TURN_FLAG]: true }))
  telegram.handleNotification(completed('chat-broken', 'failed', { [FOLLOW_UP_TURN_FLAG]: true }))
  telegram.handleNotification(completed('chat-ordinary', 'completed'))
  await settle(sent, 2)
  assert.deepEqual(sent.map((text) => text.split('/#/thread/')[1]).sort(), ['chat-broken', 'chat-ordinary'])
  assert.deepEqual(sent.map((text) => text.split('\n')[0]).sort(), ['A chat finished its reply', 'A reply failed'], 'an untitled chat is named plainly, never "codex complete"')
})

test('Telegram sends nothing for a reply that said only NO_REPLY, even to a message the user answered a card in', async (t) => {
  const { telegram, sent } = await setUpTelegram(t)
  const marker = new SilentReplyMarker()
  for (const [threadId, text] of [['chat-silent', 'NO_REPLY'], ['chat-said', 'Your toast needs a date.']]) {
    const notification = { method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status: 'completed', items: [{ type: 'agentMessage', id: 'a', text }] } }, atIso: '2026-12-12T09:00:00.000Z' }
    marker.handleNotification(notification)
    telegram.handleNotification(notification)
  }
  await settle(sent, 1)
  assert.deepEqual(sent.map((text) => text.split('/#/thread/')[1]), ['chat-said'])
})

test('Telegram names the chat a reply finished or failed in by its title, as its push does, never "Ready for review"', async (t) => {
  const { telegram, sent } = await setUpTelegram(t)
  const completed = (threadId, status, threadTitle) => ({ method: 'turn/completed', params: { threadId, threadTitle, turn: { id: 'turn-1', status } }, atIso: '2026-12-12T09:00:00.000Z' })
  telegram.handleNotification(completed('chat-upload', 'completed', 'Fix the flaky upload test'))
  telegram.handleNotification(completed('chat-login', 'failed', 'Fix the login redirect'))
  await settle(sent, 2)
  assert.deepEqual(sent.sort(), [
    'Failed · Fix the login redirect\nhttps://agents.example.test/#/thread/chat-login',
    'Fix the flaky upload test\nhttps://agents.example.test/#/thread/chat-upload',
  ])
})

test("Telegram names a scheduled run's reply by the run's title, says when it failed, and keeps its notify setting", async (t) => {
  const { telegram, sent } = await setUpTelegram(t)
  const completed = (threadId, status, tag) => ({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status }, [RUN_TURN_TAG]: tag }, atIso: '2026-12-12T09:00:00.000Z' })
  telegram.handleNotification(completed('chat-check-in', 'completed', { notify: 'always', title: 'Check-in · Work' }))
  telegram.handleNotification(completed('chat-repeat', 'failed', { notify: 'failure', title: 'Repeat · Job radar' }))
  telegram.handleNotification(completed('chat-quiet-repeat', 'completed', { notify: 'failure', title: 'Repeat · Backups' }))
  telegram.handleNotification(completed('chat-silent', 'failed', { notify: 'never', title: 'Repeat · Silent' }))
  await settle(sent, 2)
  assert.deepEqual(sent.sort(), [
    'Check-in · Work\nhttps://agents.example.test/#/thread/chat-check-in',
    'Failed · Repeat · Job radar\nhttps://agents.example.test/#/thread/chat-repeat',
  ])
})

test("a run's tag may carry its own alert text, such as a check-in's first line; Telegram puts it after the title", async (t) => {
  assert.deepEqual(
    readRunTag({ [RUN_TURN_TAG]: { notify: 'always', title: 'Check-in · Work', body: ' Two things need you. ' } }),
    { notify: 'always', title: 'Check-in · Work', body: 'Two things need you.' },
  )
  assert.equal(runAlertBody({ [RUN_TURN_TAG]: { notify: 'always', title: 'Check-in · Work', body: 'Two things need you.' } }), 'Two things need you.')
  assert.equal(runAlertBody({ [RUN_TURN_TAG]: { notify: 'always', title: 'Repeat · Job radar', body: 42 } }), '')
  assert.equal(runAlertBody({}), '')

  const { telegram, sent } = await setUpTelegram(t)
  const completed = (threadId, status, tag) => ({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status }, [RUN_TURN_TAG]: tag }, atIso: '2026-12-12T09:00:00.000Z' })
  telegram.handleNotification(completed('chat-work', 'completed', { notify: 'always', title: 'Check-in · Work', body: 'Two things need you: the hotel and the visa form.' }))
  telegram.handleNotification(completed('chat-home', 'failed', { notify: 'always', title: 'Check-in · Home', body: 'Half a reply' }))
  await settle(sent, 2)
  assert.deepEqual(sent.sort(), [
    'Check-in · Work · Two things need you: the hotel and the visa form.\nhttps://agents.example.test/#/thread/chat-work',
    'Failed · Check-in · Home\nhttps://agents.example.test/#/thread/chat-home',
  ])
})

test("a task's chat that wrote the task's line alerts with it; Telegram puts it after the chat's name, never on a failure", async (t) => {
  assert.equal(taskAlertLine({ [TASK_LINE_TAG]: '  Your list for Saturday is ready ' }), 'Your list for Saturday is ready')
  assert.equal(taskAlertLine({ [TASK_LINE_TAG]: 7 }), '')
  assert.equal(taskAlertLine({}), '')

  const { telegram, sent } = await setUpTelegram(t)
  const completed = (threadId, status, threadTitle) => ({ method: 'turn/completed', params: { threadId, threadTitle, turn: { id: 'turn-1', status }, [TASK_LINE_TAG]: 'Your unsubscribe reply to Citibank is ready to send' }, atIso: '2026-12-12T09:00:00.000Z' })
  telegram.handleNotification(completed('chat-news', 'completed', 'Find newsletters you no longer read'))
  telegram.handleNotification(completed('chat-broken', 'failed', 'Fix the missed runs'))
  await settle(sent, 2)
  assert.deepEqual(sent.sort(), [
    'Failed · Fix the missed runs\nhttps://agents.example.test/#/thread/chat-broken',
    'Ready for review · Find newsletters you no longer read · Your unsubscribe reply to Citibank is ready to send\nhttps://agents.example.test/#/thread/chat-news',
  ])
})

test("an OpenCode reply CodexUI didn't start alerts no device, even when it failed", () => {
  const external = { [EXTERNAL_TURN_FLAG]: true }
  assert.equal(turnAlerts(external, 'completed'), false)
  assert.equal(turnAlerts(external, 'failed'), false)
  assert.equal(turnAlerts({}, 'completed'), true)
})
