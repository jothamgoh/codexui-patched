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

const { createTaskComposer, taskComposerPlaceholder } = await loadModule('../src/components/content/tasks/taskComposer.ts')

/** A composer over fakes: starts and adds are recorded, and a start fails while `refuse` says why. */
function composerFor({ channelId = null, refuse = '' } = {}) {
  const calls = []
  const composer = createTaskComposer({
    start: async (input) => {
      calls.push(['start', input])
      if (refuse) throw new Error(refuse)
      return { id: 'started', text: input.text, threadId: 'claude-task-1' }
    },
    add: async (input) => {
      calls.push(['add', input])
      return { id: 'added', text: input.text, threadId: null }
    },
    channelId: () => channelId,
  })
  return { composer, calls }
}

test("sending Jo's words adds the task and lets Claude start on it at once, in the channel he is in", async () => {
  const { composer, calls } = composerFor({ channelId: 'ch_trip' })
  composer.text.value = '  research nagano '
  composer.dueAtIso.value = '2026-12-14T04:00:00.000Z'
  assert.equal(composer.canSend.value, true)
  const todo = await composer.submit('start')
  assert.deepEqual(calls, [['start', { text: 'research nagano', dueAtIso: '2026-12-14T04:00:00.000Z', channelId: 'ch_trip' }]])
  assert.deepEqual([todo.threadId, composer.text.value, composer.dueAtIso.value, composer.error.value], ['claude-task-1', '', null, ''], 'started, and the field is clear for the next')
})

test('"Add to my list" keeps it as his own to-do, not started', async () => {
  const { composer, calls } = composerFor()
  composer.text.value = 'Renew the season parking'
  await composer.submit('add')
  assert.deepEqual(calls, [['add', { text: 'Renew the season parking', dueAtIso: null, channelId: null }]])
  assert.equal(composer.text.value, '')
})

test("when Claude can't start it, the words stay with the server's reason, and nothing else happens", async () => {
  const { composer, calls } = composerFor({ refuse: "Claude isn't signed in on this computer." })
  composer.text.value = 'research nagano'
  assert.equal(await composer.submit('start'), null)
  assert.deepEqual([composer.text.value, composer.error.value, composer.busy.value], ['research nagano', "Claude isn't signed in on this computer.", null])
  assert.equal(calls.length, 1)
  await composer.submit('add')
  assert.deepEqual([calls.at(-1)[0], composer.text.value, composer.error.value], ['add', '', ''], 'adding it to his list instead still works')
})

test('blank words send nothing, and a second send waits for the first', async () => {
  const { composer, calls } = composerFor()
  composer.text.value = '   '
  assert.equal(composer.canSend.value, false)
  assert.equal(await composer.submit('start'), null)
  composer.text.value = 'research nagano'
  const first = composer.submit('start')
  assert.equal(composer.busy.value, 'start')
  assert.equal(composer.canSend.value, false)
  assert.equal(await composer.submit('start'), null, 'ignored while the first is on its way')
  await first
  assert.equal(calls.length, 1)
})

test("on a wide screen the empty composer says what sending does, in Duet's words; a phone keeps its short hint", () => {
  assert.equal(taskComposerPlaceholder(true), 'Add a task and Claude starts on it')
  assert.equal(taskComposerPlaceholder(false), 'Add a task…')
})

