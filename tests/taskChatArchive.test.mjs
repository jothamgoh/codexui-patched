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
        "export { archiveChatsOfDeletedTasks } from './src/server/taskChatArchive.ts'",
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

const { archiveChatsOfDeletedTasks, TodoStore } = await loadKit()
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
