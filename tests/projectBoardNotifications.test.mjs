import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { build } from 'esbuild'
import { ref, effectScope } from 'vue'

const sourceUrl = new URL('../src/utils/projectBoardNotifications.ts', import.meta.url)
const source = await readFile(sourceUrl, 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText
const {
  markProjectBoardAttentionSeen,
  projectBoardNeedsInputDeepLink,
  showProjectBoardNeedsInputNotification,
  showProjectBoardNotification,
  projectBoardNotificationDeepLink,
  projectBoardNotificationScope,
  projectBoardBatchCompletedNotification,
  isProjectBoardNotification,
  projectBoardNativeRequestNotification,
  projectBoardNotificationCopy,
} = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
const utilityModuleUrl = `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
const inputRequestModuleUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(await readFile(new URL('../src/utils/inputRequestNotifications.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64')}`

async function importModule(path, replacements = []) {
  let text = await readFile(new URL(path, import.meta.url), 'utf8')
  for (const [from, to] of replacements) text = text.replaceAll(from, to)
  const result = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(result).toString('base64')}`)
}

const { collectProjectBoardNotifications, projectBoardThreadIds } = await importModule('../src/server/projectBoardNotificationEvents.ts')
const { collectProjectBoardActivity, shouldSurfaceUnlistedBoardActivity } = await importModule('../src/utils/projectBoardActivity.ts')
const { collectThreadHelpers } = await importModule('../src/utils/threadHelpers.ts')

test('board activity shows an unlisted Lead and planning run once, preserving exact navigation context', () => {
  const snapshot = {
    boards: [{ id: 'board', name: 'Product fixes', planningThreadId: 'planning-chat' }],
    cards: [
      { id: 'feature', boardId: 'board', type: 'feature', title: 'Fix message rendering', status: 'working', threadId: '', lastRunId: 'run', updatedAtIso: '2026-09-07T01:00:00Z' },
      { id: 'task', parentCardId: 'feature', boardId: 'board', type: 'task', title: 'Internal implementation', status: 'working', threadId: 'child' },
    ],
    runs: [
      { id: 'run', boardId: 'board', cardId: 'feature', kind: 'execute', status: 'running', threadId: 'unlisted-lead' },
      { id: 'planning-run', boardId: 'board', cardId: '', kind: 'board_plan', status: 'queued', threadId: 'planning-chat' },
    ],
  }
  const running = collectProjectBoardActivity(snapshot)
  assert.deepEqual(running.map(({ featureId, threadId, status }) => ({ featureId, threadId, status })), [
    { featureId: 'feature', threadId: 'unlisted-lead', status: 'running' },
    { featureId: '', threadId: 'planning-chat', status: 'running' },
  ])
  assert.equal(running[0].title, 'Fix message rendering')
  snapshot.cards[0].status = 'needs_input'
  assert.equal(collectProjectBoardActivity(snapshot)[0].status, 'needs_input', 'Waiting questions belong in Needs you, not duplicated in Running')
  snapshot.cards[0].status = 'working'
  snapshot.runs[0].status = 'interrupted'
  snapshot.runs[0].error = 'The server restarted'
  snapshot.runs[1].status = 'succeeded'
  const stopped = collectProjectBoardActivity(snapshot)
  assert.equal(stopped.length, 2)
  assert.equal(stopped[1].status, 'review')
  assert.equal(stopped[1].threadId, 'planning-chat', 'Completed planning chats remain linked in the project')
  assert.equal(stopped[0].status, 'paused')
  assert.equal(stopped[0].summary, 'The server restarted')
})

test('only live unlisted board chats receive temporary sidebar rows', () => {
  const activity = (status) => ({ status })
  assert.equal(shouldSurfaceUnlistedBoardActivity(activity('running')), true)
  assert.equal(shouldSurfaceUnlistedBoardActivity(activity('needs_input')), true)
  for (const status of ['review', 'blocked', 'paused', 'done', 'backlog']) {
    assert.equal(shouldSurfaceUnlistedBoardActivity(activity(status)), false, `${status} must come from the real chat catalog`)
  }
})

test('planner conversations finish without review attention while newly requested cards remain reviewable', () => {
  const snapshot = {
    boards: [{ id: 'board', name: 'Completed project', planningThreadId: 'planner' }],
    cards: [{ id: 'feature', boardId: 'board', type: 'feature', title: 'Completed work', status: 'done', threadId: 'lead' }],
    runs: [{ id: 'reply', boardId: 'board', cardId: '', kind: 'board_plan', planningFollowUp: true, createdCardIds: [], status: 'running', threadId: 'planner' }],
    questions: [], updatedAtIso: '2026-09-07T02:00:00Z',
  }
  const activity = () => collectProjectBoardActivity(snapshot).find((entry) => !entry.featureId)
  assert.equal(activity().status, 'running')
  assert.equal(activity().title, 'Discuss Completed project')
  assert.equal(activity().planningFollowUp, true)
  const before = structuredClone(snapshot)
  snapshot.runs[0].status = 'succeeded'
  assert.equal(activity().status, 'done')
  assert.equal(activity().threadId, 'planner')
  assert.deepEqual(collectProjectBoardNotifications(before, snapshot), [], 'A casual reply is not a new plan or completion alert')
  snapshot.runs[0].createdCardIds = ['new-feature']
  assert.equal(activity().status, 'review')
  assert.equal(activity().title, 'Plan Completed project')
  assert.deepEqual(collectProjectBoardNotifications(before, snapshot).map((event) => event.kind), ['plan_ready'])
  snapshot.runs[0].createdCardIds = []
  snapshot.runs[0].status = 'interrupted'
  snapshot.runs[0].stoppedByUser = true
  assert.equal(activity().status, 'blocked')
  assert.equal(collectProjectBoardNotifications(before, snapshot)[0].quiet, true)
})

test('follow-up conversations stay visible without replacing the completed feature result', () => {
  const snapshot = {
    boards: [{ id: 'board', name: 'Product fixes' }],
    cards: [{ id: 'feature', boardId: 'board', type: 'feature', title: 'Finished feature', status: 'done', threadId: 'lead', lastRunId: 'build-run', summary: 'The implementation and checks passed.', updatedAtIso: '2026-09-07T01:00:00Z' }],
    runs: [
      { id: 'conversation', boardId: 'board', cardId: 'feature', kind: 'follow_up', status: 'running', threadId: 'lead', startedAtIso: '2026-09-07T02:00:00Z' },
      { id: 'build-run', boardId: 'board', cardId: 'feature', kind: 'execute', status: 'succeeded', threadId: 'lead' },
    ],
  }
  const active = collectProjectBoardActivity(snapshot)[0]
  assert.equal(active.status, 'running', 'Conversation remains visible in Activity')
  assert.equal(active.runKind, 'follow_up')
  assert.equal(active.featureStatus, 'done', 'Completion counters use the saved result')
  assert.equal(active.threadId, 'lead')
  assert.equal(active.updatedAtIso, '2026-09-07T02:00:00Z')
  snapshot.runs[0].status = 'failed'
  snapshot.runs[0].error = 'The conversation was interrupted.'
  const finished = collectProjectBoardActivity(snapshot)[0]
  assert.equal(finished.status, 'done')
  assert.equal(finished.summary, 'The implementation and checks passed.')
})

const attention = {
  boardId: 'board / one',
  featureId: 'feature-1',
  cardId: 'task-1',
  questionId: 'question-1',
  title: 'Secret feature title',
  message: 'Secret question body',
}

test('native board approvals and questions use redacted stable Lead links and exclude child chats', () => {
  const snapshot = { boards: [{ id: 'board', planningThreadId: 'planner' }], cards: [{ id: 'feature', boardId: 'board', type: 'feature', threadId: 'lead' }, { id: 'task', boardId: 'board', type: 'task', threadId: 'child' }] }
  const request = { id: 51, method: 'item/commandExecution/requestApproval', params: { threadId: 'lead', turnId: 'turn-1', command: 'PRIVATE command', reason: 'PRIVATE context' } }
  const event = projectBoardNativeRequestNotification(snapshot, request, '2026-09-07T01:00:00Z')
  assert.equal(isProjectBoardNotification(event), true)
  assert.equal(event.requestKind, 'approval')
  assert.equal(JSON.stringify(event).includes('PRIVATE'), false)
  assert.equal(projectBoardNotificationCopy(event).title, 'Lead needs your approval')
  assert.equal(projectBoardNotificationDeepLink(event), '#/thread/lead?board=board&feature=feature')
  assert.notEqual(projectBoardNativeRequestNotification(snapshot, { ...request, params: { ...request.params, turnId: 'turn-2' } }, event.occurredAt).id, event.id)
  const question = projectBoardNativeRequestNotification(snapshot, { ...request, method: 'item/tool/requestUserInput', params: { ...request.params, threadId: 'planner' } }, event.occurredAt)
  assert.equal(question.featureId, '')
  assert.equal(question.requestKind, 'question')
  assert.equal(projectBoardNotificationCopy(question).title, 'Lead needs your input')
  for (const threadId of ['ordinary-chat', 'child']) assert.equal(projectBoardNativeRequestNotification(snapshot, { ...request, params: { ...request.params, threadId } }, event.occurredAt), null)
  assert.equal(projectBoardNativeRequestNotification(snapshot, { ...request, method: 'item/tool/call' }, event.occurredAt), null)
})

test('builds an exact Needs You deep link and deduplicates question events', () => {
  assert.equal(
    projectBoardNeedsInputDeepLink(attention),
    '#/board/board%20%2F%20one?feature=feature-1&question=question-1',
  )
  const seen = new Set()
  assert.equal(markProjectBoardAttentionSeen(seen, attention.questionId), true)
  assert.equal(markProjectBoardAttentionSeen(seen, attention.questionId), false)
  assert.equal(markProjectBoardAttentionSeen(seen, ''), false)
  assert.equal(projectBoardNotificationDeepLink({ ...attention, kind: 'completed', questionId: undefined, threadId: 'lead / one' }), '#/thread/lead%20%2F%20one?board=board+%2F+one&feature=feature-1')
  const batch = projectBoardBatchCompletedNotification('board / one', 'queue-1', '2026-09-07T01:00:00Z')
  assert.equal(isProjectBoardNotification(batch), true)
  assert.equal(isProjectBoardNotification({ ...batch, queueId: undefined }), false)
  assert.equal(projectBoardNotificationDeepLink(batch), '#/board/board%20%2F%20one')
  assert.equal(projectBoardNotificationScope(batch), 'project-board:board / one:batch:queue-1')
})

test('does not notify without permission and redacts board content when permitted', (t) => {
  const previousNotification = globalThis.Notification
  const previousDocument = globalThis.document
  const previousWindow = globalThis.window
  t.after(() => {
    Object.defineProperty(globalThis, 'Notification', { configurable: true, value: previousNotification })
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow })
  })

  const created = []
  class FakeNotification {
    static permission = 'denied'
    constructor(title, options) {
      this.title = title
      this.options = options
      this.onclick = null
      created.push(this)
    }
    close() {}
  }
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value: FakeNotification })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { visibilityState: 'hidden', hasFocus: () => false },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { focus() {}, location: { hash: '' } },
  })

  const deepLink = projectBoardNeedsInputDeepLink(attention)
  assert.equal(showProjectBoardNeedsInputNotification(attention, deepLink, false), null)
  assert.equal(created.length, 0)

  FakeNotification.permission = 'granted'
  const notification = showProjectBoardNeedsInputNotification(attention, deepLink, false)
  assert.ok(notification)
  assert.equal(notification.title, 'Agents needs your input')
  assert.equal(notification.options.body, 'Open the project board to answer a question.')
  assert.equal(notification.options.body.includes(attention.message), false)
  assert.equal(notification.options.body.includes(attention.title), false)
  assert.equal(notification.options.tag, 'project-board-question:question-1')
  assert.equal(showProjectBoardNotification({ kind: 'completed', quiet: true }), null)
  assert.equal(created.length, 1, 'Quiet queue feature outcomes must not create a browser banner')
})

test('notifies authoritative board outcomes, not successful intermediate lead turns', () => {
  const initial = {
    boards: [{ id: 'board', planningThreadId: 'planner' }],
    cards: [{ id: 'feature', boardId: 'board', type: 'feature', status: 'working', threadId: 'lead' }],
    runs: [{ id: 'run', boardId: 'board', cardId: 'feature', kind: 'execute', status: 'running', threadId: 'lead' }],
    questions: [],
    updatedAtIso: '2026-09-06T01:00:00Z',
  }
  const paused = { ...initial, runs: [{ ...initial.runs[0], status: 'succeeded' }] }
  assert.deepEqual(collectProjectBoardNotifications(initial, paused), [])
  const question = { id: 'question', boardId: 'board', cardId: 'feature', status: 'open', createdAtIso: initial.updatedAtIso, prompt: 'PRIVATE' }
  const waiting = { ...paused, questions: [question] }
  const [questionEvent] = collectProjectBoardNotifications(paused, waiting)
  assert.equal(questionEvent.kind, 'question')
  assert.equal(questionEvent.featureId, 'feature')
  assert.equal(JSON.stringify(questionEvent).includes('PRIVATE'), false)
  assert.deepEqual(collectProjectBoardNotifications(waiting, waiting), [])
  const finished = { ...waiting, cards: [{ ...initial.cards[0], status: 'done', completedAtIso: initial.updatedAtIso }] }
  assert.deepEqual(collectProjectBoardNotifications(waiting, finished).map((event) => event.kind), ['completed'])
  assert.equal(collectProjectBoardNotifications(waiting, finished)[0].threadId, 'lead')
  const queued = { ...waiting, queues: [{ boardId: 'board', status: 'running', featureIds: ['feature'] }] }
  assert.equal(collectProjectBoardNotifications(queued, finished)[0].quiet, true, 'Last selected feature is still quiet after its queue disappears')
  const userStopped = { ...initial, runs: [{ ...initial.runs[0], status: 'interrupted', stoppedByUser: true }] }
  assert.equal(collectProjectBoardNotifications(initial, userStopped)[0].quiet, true, 'User Stop stays in Activity without an unsolicited device alert')
  const failed = { ...initial, runs: [{ ...initial.runs[0], status: 'interrupted', error: 'PRIVATE error' }] }
  assert.deepEqual(collectProjectBoardNotifications(initial, failed).map((event) => event.kind), ['failed'])
  const planned = { ...initial, runs: [{ id: 'plan', boardId: 'board', cardId: '', kind: 'board_plan', status: 'succeeded', threadId: 'planner' }] }
  assert.deepEqual(collectProjectBoardNotifications(initial, planned).map((event) => event.kind), ['plan_ready'])
  assert.deepEqual([...projectBoardThreadIds(initial)].sort(), ['lead', 'planner'])
})

