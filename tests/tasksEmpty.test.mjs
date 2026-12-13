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

const { tasksEmptyState } = await loadModule('../src/components/content/tasks/tasksEmpty.ts')

test("an empty Tasks list says Duet's words; a channel with nothing of its own offers every channel's open tasks", () => {
  assert.deepEqual(tasksEmptyState({ allChannels: false, openEverywhere: 12 }), {
    title: 'No tasks yet',
    text: 'Tasks Claude takes on for you will show up here.',
    seeAll: 'See all channels · 12 tasks',
  })
  assert.equal(tasksEmptyState({ allChannels: false, openEverywhere: 1 }).seeAll, 'See all channels · 1 task')
  assert.equal(tasksEmptyState({ allChannels: false, openEverywhere: 0 }).seeAll, null, 'with no tasks anywhere, only Duet’s words and Add a task')
  assert.equal(tasksEmptyState({ allChannels: true, openEverywhere: 0 }).seeAll, null, 'All channels has nowhere else to send you')
})
