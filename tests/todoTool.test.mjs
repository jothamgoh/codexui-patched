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

const { TodoStore } = await loadModule('../src/server/todoStore.ts')
const { createTodoTool, TODO_DYNAMIC_TOOL_SPEC, TODO_TOOL_INSTRUCTIONS } = await loadModule('../src/server/todoTool.ts')
const { createClaudeTodoTool } = await loadModule('../src/server/claudeTodoTool.ts')
const { AutomationService, AUTOMATION_DYNAMIC_TOOL_SPEC } = await loadModule('../src/server/automationService.ts')

/** A to-do tool over a store in a temporary folder; chat-1 is a chat in /work/app. */
async function setUp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-todo-tool-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json'), now: () => new Date('2026-12-12T09:00:00.000Z') })
  const published = []
  const cwdLookups = []
  const tool = createTodoTool({
    store,
    publish: (todos) => published.push(todos),
    readThreadCwd: async (threadId) => {
      cwdLookups.push(threadId)
      if (threadId === 'chat-1') return '/work/app'
      throw new Error('thread not found')
    },
  })
  const call = async (args, threadId = 'chat-1') => {
    const result = await tool.handleDynamicToolCall({ threadId, turnId: 'turn-1', callId: 'call-1', tool: 'todo_update', arguments: args })
    assert.equal(result.success, true)
    assert.equal(result.contentItems.length, 1)
    return result.contentItems[0].text
  }
  return { store, tool, call, published, cwdLookups }
}

test("add puts a to-do in the chat's folder and broadcasts the whole list", async (t) => {
  const { store, call, published, cwdLookups } = await setUp(t)

  const reply = await call({ action: 'add', text: ' Sign in on the Mac mini ', note: 'Claude is signed out there.', dueAtIso: '2026-12-13T09:00:00+08:00' })
  const [todo] = await store.list()
  assert.equal(reply, `Added to the user's to-dos: "Sign in on the Mac mini" (due Sun 13 Dec, 09:00). To-do id: ${todo.id}`)
  assert.deepEqual({ text: todo.text, note: todo.note, cwd: todo.cwd, dueAtIso: todo.dueAtIso, threadId: todo.threadId }, {
    text: 'Sign in on the Mac mini', note: 'Claude is signed out there.', cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z', threadId: null,
  })
  assert.deepEqual(cwdLookups, ['chat-1'])
  assert.deepEqual(published, [await store.list()])

  assert.match(await call({ action: 'add', text: 'Back up the photos', cwd: '/work/photos', dueAtIso: '2026-12-14T00:00:00+08:00' }), /^Added to the user's to-dos: "Back up the photos" \(due Mon 14 Dec\)\. To-do id: /u)
  assert.deepEqual(cwdLookups, ['chat-1'], 'a given folder needs no lookup')
  assert.match(await call({ action: 'add', text: 'From a chat that cannot be read' }, 'gone'), /^Added/u)
  assert.equal((await store.list())[0].cwd, null)
  assert.equal(published.length, 3)
  assert.deepEqual(published.at(-1), await store.list())
})

test('complete, reopen, update and delete find the to-do by id and say what changed', async (t) => {
  const { store, call, published } = await setUp(t)
  await call({ action: 'add', text: 'Renew the domain', dueAtIso: '2026-12-20T10:30:00+08:00' })
  const { id } = (await store.list())[0]

  assert.equal(await call({ action: 'complete', todoId: id }), 'Marked done: "Renew the domain".')
  assert.notEqual((await store.list())[0].completedAtIso, null)
  assert.equal(await call({ action: 'reopen', todoId: ` ${id} ` }), 'Reopened: "Renew the domain".')
  assert.equal((await store.list())[0].completedAtIso, null)
  assert.equal(await call({ action: 'update', todoId: id, text: 'Renew both domains', note: 'They expire together.' }), 'Updated: "Renew both domains" (due Sun 20 Dec, 10:30).')
  assert.equal(await call({ action: 'update', todoId: id, dueAtIso: '' }), 'Updated: "Renew both domains".')
  assert.equal((await store.list())[0].note, 'They expire together.')
  assert.equal(await call({ action: 'delete', todoId: id }), 'Deleted: "Renew both domains".')
  assert.deepEqual(await store.list(), [])
  assert.equal(published.length, 6)
  assert.deepEqual(published.at(-1), [])
})

test('list shows open to-dos first, with dates in Singapore time', async (t) => {
  const { call, store } = await setUp(t)
  assert.equal(await call({ action: 'list' }), 'The user has no to-dos.')
  await call({ action: 'add', text: 'Older and open', dueAtIso: '2026-12-13T16:00:00Z' })
  await call({ action: 'add', text: 'Newer and done' })
  const [done] = await store.list()
  await call({ action: 'complete', todoId: done.id })

  const listed = JSON.parse(await call({ action: 'list' }))
  assert.deepEqual({ open: listed.open, done: listed.done }, { open: 1, done: 1 })
  assert.deepEqual(listed.todos.map(({ text, due, done: isDone, cwd }) => ({ text, due, done: isDone, cwd })), [
    { text: 'Older and open', due: 'Mon 14 Dec', done: false, cwd: '/work/app' },
    { text: 'Newer and done', due: null, done: true, cwd: '/work/app' },
  ])
})

test('a bad call fails with a message the model can act on and changes nothing', async (t) => {
  const { tool, store, published } = await setUp(t)
  const run = (args) => tool.handleDynamicToolCall({ threadId: 'chat-1', arguments: args })

  await assert.rejects(run({ action: 'add', text: '   ' }), /text is empty/u)
  await assert.rejects(run({ action: 'add', text: 'x', dueAtIso: 'next Sunday' }), /ISO 8601 date-time with an offset/u)
  await assert.rejects(run({ action: 'add', text: 'x', note: 'n'.repeat(1001) }), /note is longer than 1000/u)
  await assert.rejects(run({ action: 'explode' }), /Unsupported to-do action: explode/u)
  await assert.rejects(run({}), /Unsupported to-do action: \(missing\)/u)
  await assert.rejects(run({ action: 'complete' }), /todoId is required to complete/u)
  await assert.rejects(run({ action: 'delete', todoId: 'missing' }), /No to-do has the id missing/u)
  await tool.run('chat-1', { action: 'add', text: 'Keep me' })
  const [kept] = await store.list()
  await assert.rejects(run({ action: 'update', todoId: kept.id }), /Give text, note, dueAtIso or cwd/u)
  await assert.rejects(run({ action: 'update', todoId: kept.id, text: '' }), /text is empty/u)
  assert.deepEqual(await store.list(), [kept])
  assert.equal(published.length, 1)
})

test('Claude chats get the same tool, with the instructions in its description', async (t) => {
  const { tool, store, cwdLookups } = await setUp(t)
  const claudeTool = createClaudeTodoTool(tool)

  assert.equal(claudeTool.name, 'todo_update')
  assert.match(claudeTool.description, /only the user can do/u)
  assert.match(claudeTool.description, /tell the user which date you chose/u)
  assert.deepEqual(Object.keys(claudeTool.shape), ['action', 'todoId', 'text', 'note', 'dueAtIso', 'cwd'])
  assert.equal(claudeTool.shape.action.safeParse('reopen').success, true)
  assert.equal(claudeTool.shape.action.safeParse('explode').success, false)
  assert.equal(claudeTool.shape.note.safeParse(undefined).success, true)

  const reply = await claudeTool.handler({ threadId: 'chat-1', turnId: 'turn-1', model: 'claude-opus-5-5' }, { action: 'add', text: 'Reply to the landlord' })
  assert.match(reply, /^Added to the user's to-dos: "Reply to the landlord"\. To-do id: [0-9a-f-]{36}$/u)
  assert.deepEqual(cwdLookups, ['chat-1'])
  assert.equal((await store.list())[0].cwd, '/work/app')
})

test('every Codex chat CodexUI starts gets the tool and its instructions', () => {
  const service = new AutomationService({
    store: {},
    appServer: { rpc: async () => ({}), publishLocalNotification() {} },
    createWorktree: async (cwd) => cwd,
    dynamicToolSpec: AUTOMATION_DYNAMIC_TOOL_SPEC,
    extraDynamicTools: [{ spec: TODO_DYNAMIC_TOOL_SPEC, instructions: TODO_TOOL_INSTRUCTIONS }],
  })

  const params = service.augmentThreadStartParams({
    cwd: '/work/app',
    dynamicTools: [{ name: 'other_tool' }, { name: 'todo_update', description: 'stale copy' }],
    developerInstructions: 'Be brief.',
  })
  assert.deepEqual(params.dynamicTools.map((spec) => spec.name), ['other_tool', 'automation_update', 'todo_update'])
  assert.equal(params.dynamicTools[2], TODO_DYNAMIC_TOOL_SPEC)
  assert.match(params.developerInstructions, /^Be brief\.\n\nYou can manage scheduled tasks/u)
  assert.ok(params.developerInstructions.endsWith(TODO_TOOL_INSTRUCTIONS))
  assert.equal(params.cwd, '/work/app')
})
