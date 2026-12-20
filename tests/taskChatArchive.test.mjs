import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadKit() {
  const { outputFiles } = await build({
    stdin: {
      contents: [
        "export { archiveChatsOfDeletedTasks, interruptChat } from './src/server/taskChatArchive.ts'",
        "export { TodoStore } from './src/server/todoStore.ts'",
      ].join('\n'),
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      sourcefile: 'task-chat-archive-kit.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { archiveChatsOfDeletedTasks, interruptChat, TodoStore } = await loadKit()
const draft = (text, fields = {}) => ({ text, note: null, cwd: null, dueAtIso: null, ...fields })
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

test("deleting a task sends its own chat to Archive, whoever deletes it; a chat it was worked on in, a channel's chat and a chat another task runs in stay", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-task-archive-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json') })
  const archived = []
  const calls = []
  const stop = archiveChatsOfDeletedTasks({
    todos: store,
    interrupt: async (threadId) => { calls.push(`interrupt ${threadId}`) },
    archive: async (threadId) => { archived.push(threadId); calls.push(`archive ${threadId}`) },
    keeps: async (threadId) => threadId === 'claude-channel',
  })
  t.after(stop)
  const add = async (text, fields) => (await store.create(draft(text, fields))).todo
  const started = await add('Compare ski passes', { threadId: 'claude-task' })
  const here = await add('Show more chats under Recent', { threadId: 'claude-jos-chat' })
  await store.update(here.id, { runHere: true, threadId: 'claude-jos-chat' })
  const idea = await add('Unsubscribe from newsletters')
  const channel = await add('A task linked to a channel chat', { threadId: 'claude-channel' })
  const twin = await add('Second task in one chat', { threadId: 'claude-shared' })
  await add('First task in one chat', { threadId: 'claude-shared' })

  for (const todo of [started, here, idea, channel, twin]) await store.delete(todo.id, todo === started ? 'claude-everything' : null)
  await settle()
  assert.deepEqual(archived, ['claude-task'], 'only the deleted task’s own chat, once no other task runs in it')
  assert.deepEqual(calls, ['interrupt claude-task', 'archive claude-task'], 'a reply still running stops before the chat goes to Archive')
})

test("a deleted task's reply stops on whichever agent runs its chat: Codex by each reply's id, Claude and OpenCode by the chat", async () => {
  const calls = []
  const rpc = async (method, params) => { calls.push([method, params]) }
  const running = new Map([['019b0000-0000-7000-8000-codexchat001', ['turn-1', 'turn-2']]])
  const runningTurns = (threadId) => running.get(threadId) ?? []
  await interruptChat('claude-task', rpc, runningTurns)
  await interruptChat('opencode-ses_task', rpc, runningTurns)
  await interruptChat('019b0000-0000-7000-8000-codexchat001', rpc, runningTurns)
  await interruptChat('019b0000-0000-7000-8000-codexrest002', rpc, runningTurns)
  assert.deepEqual(calls, [
    ['turn/interrupt', { threadId: 'claude-task' }],
    ['turn/interrupt', { threadId: 'opencode-ses_task' }],
    ['turn/interrupt', { threadId: '019b0000-0000-7000-8000-codexchat001', turnId: 'turn-1' }],
    ['turn/interrupt', { threadId: '019b0000-0000-7000-8000-codexchat001', turnId: 'turn-2' }],
  ], 'a Codex chat at rest is left alone')
})
