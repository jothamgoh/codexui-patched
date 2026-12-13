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
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { checklistReady, ideaToKeep } = await loadModule('../src/utils/taskPane.ts')

const todo = (fields = {}) => ({ id: 't', text: 'Get ready for Japan', threadId: null, suggestedByThreadId: null, completedAtIso: null, steps: [], ...fields })
const step = (status) => ({ text: 'Book the car', status })

test("a task's page offers Add to my list on a chat's idea that nobody started, and on nothing else", () => {
  assert.equal(ideaToKeep(todo({ suggestedByThreadId: 'claude-1' })), true)
  assert.equal(ideaToKeep(todo({ suggestedByThreadId: 'claude-1', userDoes: true })), false, 'already Jo’s own')
  assert.equal(ideaToKeep(todo({ suggestedByThreadId: 'claude-1', threadId: 'claude-2' })), false, 'started')
  assert.equal(ideaToKeep(todo({ suggestedByThreadId: 'claude-1', queued: { byThreadId: 'claude-1', reason: null } })), false, 'a chat will start it')
  assert.equal(ideaToKeep(todo({ suggestedByThreadId: 'claude-1', completedAtIso: '2026-12-14T00:00:00.000Z' })), false, 'over')
  assert.equal(ideaToKeep(todo()), false, 'one Jo wrote down')
})

test('Mark done takes over the wide button once every item of Jo’s open checklist is ticked, and not before', () => {
  assert.equal(checklistReady(todo({ userDoes: true, steps: [step('done'), step('skipped')] })), true)
  assert.equal(checklistReady(todo({ userDoes: true, steps: [step('done'), step('todo')] })), false, 'an item still open')
  assert.equal(checklistReady(todo({ userDoes: true, steps: [] })), false, 'no checklist')
  assert.equal(checklistReady(todo({ userDoes: true, steps: [step('done')], completedAtIso: '2026-12-14T00:00:00.000Z' })), false, 'already closed')
  assert.equal(checklistReady(todo({ suggestedByThreadId: 'claude-1', steps: [step('done')] })), false, 'a chat’s idea: its steps are what the chat would do')
})
