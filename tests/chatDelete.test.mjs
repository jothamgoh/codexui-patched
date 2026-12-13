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

const { deleteRefusal, stopThenDelete } = await loadModule('../src/utils/chatDelete.ts')

// The server's own words when it keeps a Claude chat (claudeBackend.ts deleteThread).
const STILL_WORKING = 'This chat is still working. Stop it before deleting it.'
const OPEN_ELSEWHERE = 'This chat is open in another Claude app, such as a terminal. Close it there before deleting it.'

test('a refused delete says why in plain words, and offers what Jo can do there and then', () => {
  assert.deepEqual(deleteRefusal(new Error(STILL_WORKING)), { message: 'Couldn’t delete this chat while it’s working. Stop it, then delete it.', remedy: 'stop' })
  const elsewhere = deleteRefusal(new Error(OPEN_ELSEWHERE))
  assert.equal(elsewhere.remedy, 'archive', 'a chat another Claude app has open would be written again: archive it instead')
  assert.match(elsewhere.message, /^Couldn’t delete this chat: it’s open in another Claude app on this Mac/u)
  assert.deepEqual(deleteRefusal(new Error('API Error: 529 {"type":"error","error":{"message":"Overloaded"}}')).remedy, null)
  assert.match(deleteRefusal(new Error('The chat file is locked.')).message, /^Couldn’t delete this chat\. The chat file is locked\.$/u)
  assert.equal(deleteRefusal(new Error('Couldn’t reach CodexUI.')).message, 'Couldn’t reach CodexUI.', 'a reason that already says so is not said twice')
  assert.equal(deleteRefusal(undefined).message, 'Couldn’t delete this chat. Try again in a moment.')
})

test('Stop and delete stops the reply, then tries the delete again while Claude is still ending it', async () => {
  const calls = []
  let refusals = 2
  const outcome = await stopThenDelete({
    stop: async () => { calls.push('stop') },
    remove: async () => {
      calls.push('delete')
      if (refusals-- > 0) throw new Error(STILL_WORKING)
    },
    wait: async () => { calls.push('wait') },
  })
  assert.equal(outcome, null, 'the chat is gone')
  assert.deepEqual(calls, ['stop', 'delete', 'wait', 'delete', 'wait', 'delete'])
})

test('Stop and delete gives up with the reason: a chat that keeps working, one open elsewhere, or one that will not stop', async () => {
  const noWait = async () => {}
  const working = await stopThenDelete({ stop: async () => {}, remove: async () => { throw new Error(STILL_WORKING) }, wait: noWait, attempts: 3 })
  assert.equal(working.remedy, 'stop')
  let tries = 0
  const elsewhere = await stopThenDelete({ stop: async () => {}, remove: async () => { tries += 1; throw new Error(OPEN_ELSEWHERE) }, wait: noWait })
  assert.equal(elsewhere.remedy, 'archive')
  assert.equal(tries, 1, 'only "still working" is worth another try')
  let removed = false
  const stuck = await stopThenDelete({ stop: async () => { throw new Error('The reply has already finished.') }, remove: async () => { removed = true }, wait: noWait })
  assert.deepEqual(stuck, { message: 'Couldn’t stop this chat. The reply has already finished.', remedy: null })
  assert.equal(removed, false, 'nothing is deleted when the stop fails')
})
