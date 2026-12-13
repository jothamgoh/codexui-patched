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

const { createBriefEditor } = await loadModule('../src/components/content/tasks/taskBriefEditor.ts')

/** A brief's editor over a task that can change under it, recording what it saves. */
function editorFor(fields = {}) {
  let todo = { id: 'car', text: 'Book the Nagano rental car', note: 'Your stay runs 23 to 30 Jan.', ...fields }
  const saved = []
  const editor = createBriefEditor({ todo: () => todo, showTitle: () => true, save: (edit) => saved.push(edit) })
  return { editor, saved, change: (next) => { todo = { ...todo, ...next } } }
}

test("a task's page reads as text until Edit, which makes the title and note fields filled with the task", () => {
  const { editor, saved } = editorFor()
  assert.equal(editor.editing.value, false, 'read-only by default: no fields, so no mic buttons')
  editor.save()
  assert.deepEqual(saved, [], 'nothing saves while it only reads')
  editor.edit()
  assert.deepEqual([editor.editing.value, editor.title.value, editor.note.value], [true, 'Book the Nagano rental car', 'Your stay runs 23 to 30 Jan.'])
})

test('Done saves what changed and reads again; nothing changed saves nothing; a blank title goes back', () => {
  const { editor, saved } = editorFor()
  editor.edit()
  editor.finish()
  assert.deepEqual([saved, editor.editing.value], [[], false])

  editor.edit()
  editor.title.value = '  Book the JR Fit at Iiyama  '
  editor.note.value = ''
  editor.finish()
  assert.deepEqual(saved, [{ todoId: 'car', patch: { text: 'Book the JR Fit at Iiyama', note: null } }])
  assert.equal(editor.editing.value, false)

  editor.edit()
  editor.title.value = '   '
  editor.save()
  assert.equal(editor.title.value, 'Book the Nagano rental car', 'a blank title is never saved')
  assert.equal(saved.length, 1)
})

test('another task, or the page opening again, reads; a change from a chat is taken unless Jo is typing in that field', () => {
  const { editor, change } = editorFor()
  editor.edit()
  editor.note.value = 'Half typed'
  change({ text: 'Book the car', note: 'From the chat' })
  editor.take('note', true)
  editor.take('title', false)
  assert.deepEqual([editor.title.value, editor.note.value], ['Book the car', 'Half typed'])
  editor.reset()
  assert.deepEqual([editor.editing.value, editor.note.value], [false, 'From the chat'])
  assert.equal(editor.typedTitle.value, 'Book the car', 'Start reads the title as it shows')
})

test("the brief's title and note fields, each a DictationField with its mic, exist only while editing", async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(fileURLToPath(new URL('../src/components/content/tasks/TaskBrief.vue', import.meta.url)), 'utf8')
  const template = source.slice(source.indexOf('<template>'), source.lastIndexOf('</template>'))
  const fields = [...template.matchAll(/<DictationField\b[^>]*>/gu)].map((match) => match[0])
  assert.equal(fields.length, 2, 'the title and the note')
  for (const field of fields) assert.match(field, /v-if="editor\.editing\.value"/u, 'read-only by default, so the page reads as text, not as a form')
  assert.match(template, /<h1 v-else class="task-title-text">\{\{ todo\.text \}\}<\/h1>/u)
  assert.match(template, /data-task-edit\b/u, 'with an Edit action to turn them into fields')
})
