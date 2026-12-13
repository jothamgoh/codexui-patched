import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function importTypeScriptModule(path, replacements = []) {
  let source = await readFile(new URL(path, import.meta.url), 'utf8')
  for (const [search, replacement] of replacements) {
    source = source.replaceAll(search, replacement)
  }
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
}

const threadSource = await readFile(
  new URL('../src/utils/codexThreadSource.ts', import.meta.url),
  'utf8',
)
const compiledThreadSource = ts.transpileModule(threadSource, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText
const threadSourceModuleUrl = `data:text/javascript;base64,${Buffer.from(compiledThreadSource).toString('base64')}`
const inputRequestSource = await readFile(new URL('../src/utils/inputRequestNotifications.ts', import.meta.url), 'utf8')
const inputRequestModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(inputRequestSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const { inputRequestNotificationCopy } = await import(inputRequestModuleUrl)
const turnContinuationSource = await readFile(new URL('../src/utils/turnContinuation.ts', import.meta.url), 'utf8')
const turnContinuationModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(turnContinuationSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const signInAlertSource = await readFile(new URL('../src/server/claudeSignInAlert.ts', import.meta.url), 'utf8')
const signInAlertModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(signInAlertSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const inboxUtilitySource = await readFile(new URL('../src/utils/inbox.ts', import.meta.url), 'utf8')
const inboxUtilityModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(inboxUtilitySource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const inboxAlertSource = (await readFile(new URL('../src/server/inboxAlert.ts', import.meta.url), 'utf8'))
  .replaceAll("from '../utils/inbox'", `from '${inboxUtilityModuleUrl}'`)
const inboxAlertModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(inboxAlertSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const silentRepliesSource = await readFile(new URL('../src/utils/silentReplies.ts', import.meta.url), 'utf8')
const silentRepliesModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(silentRepliesSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const scheduleAlertSource = await readFile(new URL('../src/server/scheduleAlert.ts', import.meta.url), 'utf8')
const scheduleAlertModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(scheduleAlertSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`
const { createTurnNotificationRouter } = await importTypeScriptModule(
  '../src/server/turnNotificationRouter.ts',
  [['../utils/codexThreadSource.js', threadSourceModuleUrl], ['../utils/inputRequestNotifications', inputRequestModuleUrl], ['../utils/silentReplies', silentRepliesModuleUrl], ['../utils/turnContinuation', turnContinuationModuleUrl], ['./claudeSignInAlert.js', signInAlertModuleUrl], ['./inboxAlert.js', inboxAlertModuleUrl], ['./scheduleAlert.js', scheduleAlertModuleUrl]],
)

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

function createHarness({
  readThread,
  listThreads = async () => ({ data: [], nextCursor: null }),
  threadLookupTimeoutMs = 40,
  backfillRequestTimeoutMs = 40,
  listPendingServerRequests,
  continuationSettleMs,
  quiet,
}) {
  let listener = null
  const telegram = []
  const webPush = []
  const customPush = []
  const removedHistory = []
  const inputPush = []
  const inputTelegram = []
  const silentPush = []
  const held = []
  const bridge = {
    listThreads,
    readThread,
    listPendingServerRequests,
    subscribeNotifications(nextListener) {
      listener = nextListener
      return () => { listener = null }
    },
  }
  const router = createTurnNotificationRouter({
    bridge,
    telegramTurnNotifier: {
      handleNotification(notification) { telegram.push(notification) },
      handleInputRequest(event, threadTitle) { inputTelegram.push({ event, threadTitle }) },
    },
    webPushTurnNotifier: {
      handleNotification(notification, options) {
        if (!options?.silent) {
          webPush.push(notification)
          return null
        }
        silentPush.push(notification)
        const { threadId, turn } = notification.params
        return { id: `${threadId}:${turn.id}`, threadId, status: turn.status, title: 'Agents', url: `/#/thread/${threadId}`, completedAt: notification.atIso }
      },
      async handleInputRequest(event, threadTitle) { inputPush.push({ event, threadTitle }) },
      async removeThreadHistory(threadIds) {
        removedHistory.push([...threadIds])
      },
      async sendCustomNotification(notification) { customPush.push(notification) },
    },
    threadLookupTimeoutMs,
    backfillRequestTimeoutMs,
    continuationSettleMs,
    ...(quiet ? { quietHours: { isQuiet: () => quiet.on, hold: (push) => held.push(push) } } : {}),
  })

  return {
    emit(notification) { listener?.(notification) },
    removedHistory,
    router,
    telegram,
    webPush,
    customPush,
    inputPush,
    inputTelegram,
    silentPush,
    held,
  }
}

function completedNotification(threadId, turnId = 'turn-1') {
  return {
    method: 'turn/completed',
    params: { threadId, turn: { id: turnId, status: 'completed' } },
    atIso: '2026-08-08T09:00:00.000Z',
  }
}

test('delivers an off-page interactive completion after authoritative lookup', async () => {
  const harness = createHarness({
    readThread: async (threadId) => ({ thread: { id: threadId, source: 'cli' } }),
  })

  harness.emit(completedNotification('off-page-interactive'))
  await delay(15)

  assert.equal(harness.telegram.length, 1)
  assert.equal(harness.webPush.length, 1)
  harness.router.dispose()
})

test('alerts once when an ordinary chat waits for an answer, naming the chat and the question', async () => {
  const question = {
    id: 5,
    method: 'item/tool/requestUserInput',
    params: { threadId: 'claude-abc', turnId: 'turn', itemId: 'toolu_1', questions: [
      { id: 'q0', header: 'Cutoff', question: 'Which cutoff should I use?', options: [] },
      { id: 'q1', header: 'Pinned', question: 'Keep pinned chats?', options: [] },
    ] },
    receivedAtIso: '2026-10-12T10:00:00.000Z',
  }
  let pending = [question]
  const harness = createHarness({
    readThread: async (threadId) => ({ thread: { id: threadId, name: 'Clean up old chats', preview: 'first prompt' } }),
    listPendingServerRequests: () => pending,
  })
  harness.emit({ method: 'server/request', params: question, atIso: question.receivedAtIso })
  harness.emit({ method: 'server/request', params: question, atIso: question.receivedAtIso })
  await delay(15)

  assert.equal(harness.inputPush.length, 1, 'A replayed request alerts once')
  assert.equal(harness.inputTelegram.length, 1)
  const { event, threadTitle } = harness.inputPush[0]
  assert.equal(threadTitle, 'Clean up old chats')
  assert.deepEqual(
    { kind: event.kind, threadId: event.threadId, requestId: event.requestId, detail: event.detail, moreQuestions: event.moreQuestions },
    { kind: 'question', threadId: 'claude-abc', requestId: 5, detail: 'Which cutoff should I use?', moreQuestions: 1 },
  )
  assert.deepEqual(inputRequestNotificationCopy(event, threadTitle), {
    title: 'Needs your answer · Clean up old chats',
    body: 'Which cutoff should I use? (+1 more question)',
  })

  const approval = { id: 6, method: 'item/commandExecution/requestApproval', params: { threadId: 'codex-chat', turnId: 'turn', command: 'PRIVATE command', reason: 'Needs network access' } }
  pending = [question, approval]
  harness.emit({ method: 'server/request', params: approval, atIso: question.receivedAtIso })
  harness.emit({ method: 'server/request', params: { id: 7, method: 'item/tool/call', params: { threadId: 'codex-chat', tool: 'x' } }, atIso: question.receivedAtIso })
  await delay(15)
  assert.equal(harness.inputPush.length, 2, 'Only questions and approvals alert')
  assert.equal(harness.inputPush[1].event.kind, 'approval')
  assert.equal(harness.inputPush[1].event.detail, 'Needs network access')
  assert.equal(JSON.stringify(harness.inputPush[1]).includes('PRIVATE'), false, 'An approval alert never carries the command line')
  harness.router.dispose()
})

test('does not alert for a request answered before the alert went out', async () => {
  let releaseLookup
  const lookup = new Promise((resolve) => { releaseLookup = resolve })
  let pending = []
  const harness = createHarness({
    readThread: async () => { await lookup; return { thread: { id: 'chat', name: 'Chat' } } },
    listPendingServerRequests: () => pending,
  })
  const question = { id: 9, method: 'item/tool/requestUserInput', params: { threadId: 'chat', turnId: 'turn', questions: [{ id: 'q0', question: 'Ship it?' }] } }
  pending = [question]
  harness.emit({ method: 'server/request', params: question, atIso: '2026-10-12T10:00:00.000Z' })
  await delay(5)
  pending = []
  releaseLookup()
  await delay(15)
  assert.equal(harness.inputPush.length, 0)
  assert.equal(harness.inputTelegram.length, 0)
  harness.router.dispose()
})

test('suppresses a newly spawned child completion even without thread-started', async () => {
  const harness = createHarness({
    readThread: async (threadId) => ({
      thread: {
        id: threadId,
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: 'parent-thread', depth: 2 },
          },
        },
      },
    }),
  })

  harness.emit(completedNotification('new-child'))
  await delay(15)

  assert.equal(harness.telegram.length, 0)
  assert.equal(harness.webPush.length, 0)
  assert.ok(harness.removedHistory.some((threadIds) => threadIds.includes('new-child')))
  harness.router.dispose()
})

test('fails open after a bounded source lookup timeout', async () => {
  const harness = createHarness({
    readThread: async () => await new Promise(() => {}),
    threadLookupTimeoutMs: 10,
  })

  harness.emit(completedNotification('temporarily-unreadable-thread'))
  await delay(25)

  assert.equal(harness.telegram.length, 1)
  assert.equal(harness.webPush.length, 1)
  harness.router.dispose()
})

test('does not gate completions on a stalled startup backfill', async () => {
  const harness = createHarness({
    listThreads: async () => await new Promise(() => {}),
    readThread: async (threadId) => ({ thread: { id: threadId, source: 'appServer' } }),
    backfillRequestTimeoutMs: 10,
  })

  harness.emit(completedNotification('interactive-during-backfill'))
  await delay(15)

  assert.equal(harness.telegram.length, 1)
  assert.equal(harness.webPush.length, 1)
  harness.router.dispose()
})

test('production and Vite dev servers share the notification router', async () => {
  const [httpServerSource, viteConfigSource] = await Promise.all([
    readFile(new URL('../src/server/httpServer.ts', import.meta.url), 'utf8'),
    readFile(new URL('../vite.config.ts', import.meta.url), 'utf8'),
  ])

  assert.match(httpServerSource, /createTurnNotificationRouter\(\{/u)
  assert.match(viteConfigSource, /createTurnNotificationRouter\(\{/u)
  assert.doesNotMatch(viteConfigSource, /webPushTurnNotifier\.handleNotification\(notification\)/u)
})

const claudeChat = 'claude-11111111-2222-3333-4444-555555555555'
const continuing = (turnId, continuation) => {
  const notification = completedNotification(claudeChat, turnId)
  return { ...notification, params: { ...notification.params, codexuiContinuation: continuation } }
}
const started = (turnId) => ({ method: 'turn/started', params: { threadId: claudeChat, turn: { id: turnId, status: 'inProgress' } }, atIso: '2026-10-30T09:00:00.000Z' })
const backgroundTasks = (tasks) => ({ method: 'thread/backgroundTasks/updated', params: { threadId: claudeChat, tasks }, atIso: '2026-10-30T09:00:00.000Z' })
const pushedTurnIds = (harness) => harness.webPush.map((notification) => notification.params.turn.id)

function createContinuationHarness() {
  return createHarness({
    readThread: async (threadId) => ({ thread: { id: threadId, source: 'cli' } }),
    continuationSettleMs: 30,
  })
}

test('stays quiet while background work runs and alerts once, for the reply that ends it', async () => {
  const harness = createContinuationHarness()
  harness.emit(started('turn-1'))
  harness.emit(backgroundTasks([{ id: 'validator', type: 'local_agent', description: 'Re-check the cut' }]))
  harness.emit(continuing('turn-1', { reason: 'backgroundWork' }))
  await delay(90)
  assert.deepEqual(pushedTurnIds(harness), [], 'a reply that ends while its validator runs does not alert, however long it runs')

  harness.emit(backgroundTasks([]))
  harness.emit(started('turn-2'))
  harness.emit(completedNotification(claudeChat, 'turn-2'))
  await delay(90)
  assert.deepEqual(pushedTurnIds(harness), ['turn-2'])
  assert.deepEqual(harness.telegram.map((notification) => notification.params.turn.id), ['turn-2'])
  harness.router.dispose()
})

test('alerts for a held reply when the chat goes quiet instead of carrying on', async () => {
  const harness = createContinuationHarness()
  harness.emit(backgroundTasks([{ id: 'server', type: 'local_bash', description: 'Stopped by the user' }]))
  harness.emit(continuing('turn-1', { reason: 'backgroundWork' }))
  await delay(15)
  harness.emit(backgroundTasks([]))
  assert.deepEqual(pushedTurnIds(harness), [])
  await delay(90)
  assert.deepEqual(pushedTurnIds(harness), ['turn-1'], 'stopped background work that never wakes the chat still ends in one alert')

  harness.emit(started('turn-2'))
  harness.emit(continuing('turn-2', { reason: 'queuedMessage' }))
  await delay(90)
  assert.deepEqual(pushedTurnIds(harness), ['turn-1', 'turn-2'], 'a queued message that never starts its reply still alerts')
  harness.router.dispose()
})

test('a usage-limit failure that the chat retries alerts only for the retried reply', async () => {
  const harness = createContinuationHarness()
  const failed = continuing('turn-1', { reason: 'limitRetry' })
  failed.params.turn = { ...failed.params.turn, status: 'failed', error: { message: "You've hit your session limit" } }
  harness.emit(failed)
  await delay(40)
  harness.emit(started('retry'))
  harness.emit(completedNotification(claudeChat, 'retry'))
  await delay(160)
  assert.deepEqual(pushedTurnIds(harness), ['retry'])
  harness.router.dispose()
})

test('a scheduled wakeup holds the alert until the chat has had time to wake', async () => {
  const harness = createContinuationHarness()
  harness.emit(continuing('turn-1', { reason: 'scheduledWakeup', resumesAt: new Date(Date.now() + 100).toISOString() }))
  await delay(100)
  assert.deepEqual(pushedTurnIds(harness), [], 'the wait covers the wakeup time plus a grace period')
  await delay(160)
  assert.deepEqual(pushedTurnIds(harness), ['turn-1'], 'a wakeup that never fires still ends in one alert')
  harness.router.dispose()
})

test('a held reply whose next reply started during its lookup never alerts', async () => {
  let releaseLookup
  const lookup = new Promise((resolve) => { releaseLookup = resolve })
  const harness = createHarness({
    readThread: async (threadId) => { await lookup; return { thread: { id: threadId, source: 'cli' } } },
    threadLookupTimeoutMs: 500,
    continuationSettleMs: 30,
  })
  harness.emit(continuing('turn-1', { reason: 'goal' }))
  harness.emit(started('turn-2'))
  releaseLookup()
  await delay(90)
  assert.deepEqual(pushedTurnIds(harness), [], 'no alert while the next reply is still running')
  harness.emit(completedNotification(claudeChat, 'turn-2'))
  await delay(15)
  assert.deepEqual(pushedTurnIds(harness), ['turn-2'])
  harness.router.dispose()
})

test('an expired Claude sign-in sends one phone alert naming the accounts, not a turn notification', async () => {
  const harness = createHarness({ readThread: async () => ({}) })
  harness.emit({
    method: 'codexui/claudeAccounts/signInExpired',
    params: { accounts: [{ email: 'a@example.test', active: true }, { email: 'b@example.test', active: false }] },
    atIso: new Date().toISOString(),
  })
  await delay(5)
  assert.equal(harness.customPush.length, 1)
  assert.equal(harness.customPush[0].title, 'Claude sign-in expired')
  assert.match(harness.customPush[0].body, /a@example\.test, b@example\.test/u)
  assert.match(harness.customPush[0].body, /Claude chats stop/u)
  assert.equal(harness.webPush.length, 0)
  harness.router.dispose()
})

test("web push gets each chat's last streamed reply with its completion; Telegram gets the completion as sent", async () => {
  const harness = createHarness({
    readThread: async (threadId) => ({ thread: { id: threadId, source: 'cli' } }),
  })
  const item = (threadId, item) => ({ method: 'item/completed', params: { threadId, turnId: 'turn-1', item }, atIso: '2026-08-08T08:59:00.000Z' })
  harness.emit(item('chat', { type: 'agentMessage', id: 'a1', text: 'First draft' }))
  harness.emit(item('chat', { type: 'agentMessage', id: 'a2', text: '  Final answer  ' }))
  harness.emit(item('chat', { type: 'commandExecution', id: 'c1', command: 'npm test', aggregatedOutput: 'ok' }))
  harness.emit(item('chat', { type: 'agentMessage', id: 'a3', text: '   ' }))
  harness.emit(item('chat', { type: 'agentMessage', id: 'a4', text: '`NO_REPLY`' }))
  harness.emit(completedNotification('chat'))
  harness.emit(completedNotification('quiet-chat'))
  await delay(15)

  const sent = Object.fromEntries(harness.webPush.map((notification) => [notification.params.threadId, notification]))
  assert.equal(sent.chat.params.codexuiLastReply, 'Final answer', 'never NO_REPLY, which said nothing')
  assert.deepEqual(sent['quiet-chat'], completedNotification('quiet-chat'), 'a chat with no streamed reply passes through unchanged')
  assert.deepEqual(harness.telegram.map((notification) => notification.params.codexuiLastReply), [undefined, undefined])
  harness.router.dispose()
})

// --- Quiet hours ---------------------------------------------------------------------------------

test('in quiet hours a finished chat goes to the inbox without an alert and waits for the summary', async () => {
  const quiet = { on: true }
  const harness = createHarness({ readThread: async (threadId) => ({ thread: { id: threadId, source: 'cli' } }), quiet })
  harness.emit(completedNotification('chat'))
  harness.emit({ ...completedNotification('broken', 'turn-2'), params: { threadId: 'broken', turn: { id: 'turn-2', status: 'failed' } } })
  await delay(15)
  assert.equal(harness.webPush.length, 0)
  assert.equal(harness.telegram.length, 0, 'Telegram waits for the summary too')
  assert.deepEqual(harness.silentPush.map((notification) => notification.params.threadId), ['chat', 'broken'], 'both are in the inbox history')
  assert.deepEqual(harness.held.map(({ id, kind, threadId, url }) => ({ id, kind, threadId, url })), [
    { id: 'chat:turn-1', kind: 'finished', threadId: 'chat', url: '/#/thread/chat' },
    { id: 'broken:turn-2', kind: 'failed', threadId: 'broken', url: '/#/thread/broken' },
  ])

  quiet.on = false
  harness.emit(completedNotification('morning', 'turn-3'))
  await delay(15)
  assert.equal(harness.webPush.length, 1, 'after quiet hours a finished chat alerts again')
  assert.equal(harness.telegram.length, 1)
  assert.equal(harness.held.length, 2)
  harness.router.dispose()
})

test('in quiet hours questions and approvals still alert at once', async () => {
  const approval = { id: 6, method: 'item/commandExecution/requestApproval', params: { threadId: 'codex-chat', turnId: 'turn', reason: 'Needs network access' }, receivedAtIso: '2026-12-12T18:00:00.000Z' }
  const harness = createHarness({
    readThread: async (threadId) => ({ thread: { id: threadId, name: 'Deploy' } }),
    listPendingServerRequests: () => [approval],
    quiet: { on: true },
  })
  harness.emit({ method: 'server/request', params: approval, atIso: approval.receivedAtIso })
  await delay(15)
  assert.equal(harness.inputPush.length, 1)
  assert.equal(harness.inputTelegram.length, 1)
  assert.deepEqual(harness.held, [])
  harness.router.dispose()
})

test('in quiet hours an expired Claude sign-in waits for the summary', async () => {
  const harness = createHarness({ readThread: async () => ({}), quiet: { on: true } })
  harness.emit({ method: 'codexui/claudeAccounts/signInExpired', params: { accounts: [{ email: 'a@example.test', active: true }] }, atIso: '2026-12-12T19:00:00.000Z' })
  await delay(5)
  assert.equal(harness.customPush.length, 0)
  assert.deepEqual(harness.held, [{ id: 'codexui-claude-sign-in', kind: 'alert', title: 'Claude sign-in expired', url: '/#/', atIso: '2026-12-12T19:00:00.000Z' }])
  harness.router.dispose()
})
