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
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}
const { normalizeSubAgentActivity } = await loadModule('../src/api/subAgentActivity.ts')
const { normalizeThreadMessagesV2, normalizeThreadV2, normalizeThreadGroupsV2 } = await loadModule('../src/api/normalizers/v2.ts')
const base = { id: 'activity-1', type: 'subAgentActivity', agentThreadId: 'child-1', agentPath: '/root/ui_review' }

test('thread summaries and lists retain authoritative helper ancestry without guessing from names', () => {
  const summary = { id: 'child', name: 'Review helper', cwd: '/project', preview: '', createdAt: 1, updatedAt: 2 }
  for (const source of [
    { source: { subAgent: { thread_spawn: { parent_thread_id: 'lead' } } } },
    { source: { subagent: { threadSpawn: { parentThreadId: 'lead' } } } },
    { parentThreadId: 'lead' },
  ]) {
    const thread = normalizeThreadV2({ ...summary, ...source })
    assert.equal(thread.isInternalSubagent, true)
    assert.equal(thread.parentThreadId, 'lead')
    assert.equal(normalizeThreadGroupsV2({ data: [{ ...summary, ...source }] })[0].threads[0].parentThreadId, 'lead')
  }
  assert.equal(normalizeThreadV2({ ...summary, source: { subAgent: 'review' } }).isInternalSubagent, true)
  assert.equal(normalizeThreadV2({ ...summary, source: 'vscode' }).isInternalSubagent, false)
  assert.equal(normalizeThreadV2(summary).isInternalSubagent, undefined, 'Missing source is not proof of an ordinary chat')
  assert.equal(normalizeThreadV2(summary).parentThreadId, null)
})

test('normalizes persisted native and snake case activities with turn order and child identity', () => {
  const messages = normalizeThreadMessagesV2({ thread: { cwd: '/project', turns: [{
    id: 'turn-1', status: 'completed', items: [
      { ...base, kind: 'started' },
      { id: 'activity-2', type: 'sub_agent_activity', kind: 'interacted', agent_thread_id: 'child-1', agent_path: '/root/ui_review' },
    ],
  }] } })
  assert.equal(messages.length, 2)
  assert.equal(messages[0].text, 'Ui review started working')
  assert.equal(messages[0].subAgentActivity.threadId, 'child-1')
  assert.equal(messages[1].text, 'Ui review updated')
  assert.equal(messages[1].turnId, 'turn-1')
  assert.equal(messages[1].orderKey, '000000:000001:000000')
  for (const message of messages) {
    assert.equal(message.isUnhandled, undefined)
    assert.equal(message.rawPayload, undefined)
  }
})

test('agent lifecycle comes from kind even when the activity item and parent turn completed', () => {
  for (const [kind, status, statusLabel] of [
    ['started', 'active', 'Started working'],
    ['interacted', 'updated', 'Updated'],
    ['interrupted', 'interrupted', 'Interrupted'],
    ['completed', 'completed', 'Finished'],
  ]) {
    const message = normalizeSubAgentActivity({ ...base, kind, status: 'completed' })
    assert.equal(message.subAgentActivity.status, status)
    assert.equal(message.subAgentActivity.statusLabel, statusLabel)
  }
})

test('retains explicit agent names and bounded task context without dumping raw payloads', () => {
  const message = normalizeSubAgentActivity({ ...base, kind: 'started', name: 'Ada', prompt: 'Review the mobile UI. '.repeat(100), internal: { secret: 'not for presentation' } })
  assert.equal(message.subAgentActivity.name, 'Ada')
  assert.equal(message.subAgentActivity.task.length, 600)
  assert.match(message.subAgentActivity.task, /…$/u)
  assert.doesNotMatch(JSON.stringify(message), /secret|internal/)
})

test('unknown kinds and incomplete optional data render a bounded neutral fallback', () => {
  for (const kind of ['future-event', 'toString', undefined]) {
    const message = normalizeSubAgentActivity({ id: 'event-1', type: 'subAgentActivity', kind, agentThreadId: {}, agentPath: '/root/' })
    assert.equal(message.text, 'Agent activity')
    assert.deepEqual(message.subAgentActivity, { threadId: null, name: 'Agent', status: 'unknown', statusLabel: 'Activity', task: null })
  }
  assert.equal(normalizeSubAgentActivity({ type: 'agentMessage', id: 'other' }), null)
})

// --- Helpers under their owner chat ------------------------------------------------------------

const { collectThreadHelpers } = await loadModule('../src/utils/threadHelpers.ts')

test('helpers follow native ancestry across nested and unlisted parents without guessing from names or folders', () => {
  const thread = (id, parentThreadId, extra = {}) => ({ id, title: 'Design', cwd: '/same-folder', ...(parentThreadId ? { parentThreadId, isInternalSubagent: true } : {}), ...extra })
  const threads = [thread('parent', null), thread('other-parent', null), thread('design', 'parent'), thread('engineer', 'middle'), thread('ordinary', null), thread('other-child', 'other-parent'), thread('unknown', 'missing'), thread('cycle-a', 'cycle-b')]
  const sources = { middle: { isInternalSubagent: true, parentThreadId: 'parent' }, 'cycle-b': { isInternalSubagent: true, parentThreadId: 'cycle-a' }, orphan: { isInternalSubagent: true } }
  const grouped = collectThreadHelpers(threads, sources)
  assert.deepEqual(grouped.helpersByOwnerId.parent.map((thread) => thread.id), ['design', 'engineer'])
  assert.deepEqual(grouped.helpersByOwnerId['other-parent'].map((thread) => thread.id), ['other-child'])
  assert.equal(grouped.ownerByChildId.ordinary, undefined)
  assert.equal(grouped.ownerByChildId.unknown, undefined)
  assert.equal(grouped.ownerByChildId['cycle-a'], undefined)
  assert.equal(grouped.childIds.has('ordinary'), false)
  assert.equal(grouped.childIds.has('orphan'), true, 'Unknown ownership must not turn a known helper into an independent job')
  assert.equal(grouped.childIds.has('middle'), true)
})

test('helper activity loads summaries on demand, resolves missing parents, and does not overwrite newer live state', async (t) => {
  const { ref, effectScope } = await import('vue')
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../src/composables/useThreadHelperActivity.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'node', plugins: [{ name: 'helper-activity-fixture', setup(build) {
    build.onResolve({ filter: /^vue$/ }, () => ({ path: import.meta.resolve('vue'), external: true }))
    build.onResolve({ filter: /codexGateway$|codexRpcClient$/ }, ({ path }) => ({ path, namespace: 'fixture' }))
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export const getThreadSummary=(...args)=>globalThis.__helperActivity.getThreadSummary(...args); export const rpcCall=(...args)=>globalThis.__helperActivity.rpcCall(...args); export const subscribeInPageRpcNotifications=(fn)=>{ globalThis.__helperActivity.notify=fn; return ()=>{}; };` }))
  } }] })
  const { useThreadHelperActivity } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  const raw = (id, parent, status = 'active') => ({ id, name: id, preview: id, cwd: '/fixture', createdAt: 1, updatedAt: 2, status: { type: status }, source: parent ? { subAgent: { thread_spawn: { parent_thread_id: parent } } } : 'vscode' })
  const calls = []
  let resolvePage
  globalThis.__helperActivity = {
    getThreadSummary: async (id) => { calls.push(['summary', id]); return { id, title: id, parentThreadId: id === 'middle' ? 'root' : null, inProgress: false } },
    rpcCall: (method, params) => { calls.push([method, params]); return params.ancestorThreadId ? new Promise((resolve) => { resolvePage = resolve }) : Promise.resolve({ data: [raw('discovered', 'idle-parent')], nextCursor: null }) },
  }
  const scope = effectScope()
  t.after(() => { scope.stop(); delete globalThis.__helperActivity })
  const catalog = ref([])
  const state = scope.run(() => useThreadHelperActivity(catalog, ref({ child: { parentThreadId: 'middle' } }), ref('')))
  assert.equal(calls.length, 0, 'Startup does not list helpers or download their transcripts')
  const loading = state.refresh(['root'], ['child'])
  globalThis.__helperActivity.notify({ method: 'thread/status/changed', params: { threadId: 'child', status: { type: 'idle' } } })
  resolvePage({ data: [raw('child', 'middle')], nextCursor: 'page-two' })
  for (let n = 0; n < 10; n++) await Promise.resolve()
  resolvePage({ data: [raw('second', 'root', 'idle')], nextCursor: null })
  await loading
  assert.equal(state.threads.value.find((thread) => thread.id === 'child').inProgress, false, 'Completion during the list request wins over the stale response')
  assert.deepEqual(calls.filter(([kind]) => kind === 'summary').map(([, id]) => id).sort(), ['idle-parent', 'middle', 'root'])
  assert.deepEqual(calls.filter(([kind, params]) => kind === 'thread/list' && params.ancestorThreadId).map(([, params]) => [params.ancestorThreadId, params.sourceKinds, params.cursor]), [['root', ['subAgentThreadSpawn'], null], ['root', ['subAgentThreadSpawn'], 'page-two']])
  const grouped = collectThreadHelpers(state.threads.value, { child: { parentThreadId: 'middle' } })
  assert.equal(grouped.ownerByChildId.child, 'root')
  assert.equal(grouped.ownerByChildId.discovered, 'idle-parent', 'A recently active helper remains discoverable when its ordinary parent is idle after reload')
  catalog.value = [{ id: 'root', title: 'New title', preview: 'New result', inProgress: true, unread: true }]
  assert.deepEqual(state.threads.value.find((thread) => thread.id === 'root'), catalog.value[0], 'A parent summary cannot replace newer ordinary-chat activity or unread state')
  globalThis.__helperActivity.rpcCall = async () => { throw new Error('offline') }
  await state.refresh(['root'], [])
  assert.match(state.error.value, /could not be loaded/u)
  assert.equal(state.threads.value.some((thread) => thread.id === 'child'), true, 'Failure preserves existing activity for retry')
  globalThis.__helperActivity.rpcCall = async () => ({ data: [raw('child', 'middle')], nextCursor: null })
  await state.refresh(['root'], [])
  assert.equal(state.error.value, '')
  assert.equal(state.threads.value.find((thread) => thread.id === 'child').inProgress, true, 'A fresh successful read can recover status after disconnection')
})
