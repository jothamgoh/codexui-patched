import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { parse } from 'vue/compiler-sfc'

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

const { taskMenuRows } = await loadModule('../src/components/content/tasks/taskMenu.ts')

const root = fileURLToPath(new URL('..', import.meta.url))
const template = (file) => parse(readFileSync(`${root}${file}`, 'utf8')).descriptor.template?.content ?? ''
const ids = (rows) => rows.map((row) => row.id)

test("a task's ⋯ has Rename and its note, then Move while there is another channel, then the page's own rows", () => {
  assert.deepEqual(ids(taskMenuRows({ channelCount: 3, hasNote: true })), ['rename', 'note', 'move'])
  assert.deepEqual(ids(taskMenuRows({ channelCount: 1, hasNote: true })), ['rename', 'note'], 'nowhere to move it with Everything alone')
  const own = [{ id: 'details', label: 'Details' }, { id: 'delete', label: 'Delete task', danger: true }]
  assert.deepEqual(ids(taskMenuRows({ channelCount: 2, hasNote: true, extra: own })), ['rename', 'note', 'move', 'details', 'delete'])
  assert.equal(taskMenuRows({ channelCount: 1, hasNote: true })[0].renames, true, 'Rename asks for the name in the sheet, with the mic')
})

test('the title and note read as text: Rename and the note are in the ⋯, not a pencil or an "Add a note" on the page', () => {
  const note = (hasNote) => taskMenuRows({ channelCount: 1, hasNote }).find((row) => row.id === 'note')
  assert.equal(note(true).label, 'Edit note')
  assert.equal(note(false).label, 'Add a note')
  assert.equal(note(true).focuses, true, 'the note becomes a field on the page, and keeps the focus there as the sheet closes')
  const brief = template('src/components/content/tasks/TaskBrief.vue')
  assert.doesNotMatch(brief, /<Pencil\b|data-task-edit(?![\w-])|data-task-note-add/u, 'no pencil and no "Add a note" button on the page')
})

test('every task page has the ⋯: a started task’s conversation and the brief page of one not started or worked on in another chat', () => {
  const more = /aria-label="More for this task"/u
  assert.match(template('src/components/content/tasks/TaskPage.vue'), more, 'the brief page’s header')
  assert.match(template('src/App.vue'), more, 'a started task’s header')
  for (const host of ['src/App.vue', 'src/components/content/tasks/TaskPageHost.vue']) {
    assert.match(template(host), /<TaskMenu\b/u, `${host} shows the task's ⋯`)
  }
})
