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

const { turnAlerts, isFollowUpTurn, FOLLOW_UP_TURN_FLAG } = await loadModule('../src/utils/turnAlerts.ts')
const { createTelegramTurnNotifier } = await loadModule('../src/server/telegramTurnNotifier.ts')

test('a reply to [Task] notes alerts only when it fails; scheduled replies keep their policy; others always alert', () => {
  const followUp = { [FOLLOW_UP_TURN_FLAG]: true }
  assert.equal(isFollowUpTurn(followUp), true)
  assert.equal(isFollowUpTurn({}), false)
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(followUp, status)), [false, true])
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts({}, status)), [true, true])
  assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(null, status)), [true, true])
  for (const [policy, expected] of [['always', [true, true]], ['failure', [false, true]], ['never', [false, false]]]) {
    const params = { codexuiAutomation: { notificationPolicy: policy } }
    assert.deepEqual(['completed', 'failed'].map((status) => turnAlerts(params, status)), expected, policy)
  }
})

test("Telegram sends nothing for a chat's reply to [Task] notes, unless that reply failed", async (t) => {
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

  const telegram = createTelegramTurnNotifier()
  const completed = (threadId, status, params = {}) => ({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status }, ...params }, atIso: '2026-12-12T09:00:00.000Z' })
  telegram.handleNotification(completed('chat-quiet', 'completed', { [FOLLOW_UP_TURN_FLAG]: true }))
  telegram.handleNotification(completed('chat-broken', 'failed', { [FOLLOW_UP_TURN_FLAG]: true }))
  telegram.handleNotification(completed('chat-ordinary', 'completed'))
  for (let attempt = 0; attempt < 100 && sent.length < 2; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(sent.map((text) => text.split('/#/thread/')[1]).sort(), ['chat-broken', 'chat-ordinary'])
})
