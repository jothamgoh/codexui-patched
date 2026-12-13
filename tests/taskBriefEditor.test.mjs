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
  const editor = createBriefEditor({ todo: () => todo, save: (edit) => saved.push(edit) })
  return { editor, saved, change: (next) => { todo = { ...todo, ...next } } }
}

test("a task's note reads as text until the ⋯'s note row makes it a field, filled with the note", () => {
  const { editor, saved } = editorFor()
  assert.equal(editor.editing.value, false, 'read-only by default: no field, so no mic button')
  editor.save()
  assert.deepEqual(saved, [], 'nothing saves while it only reads')
  editor.edit()
  assert.deepEqual([editor.editing.value, editor.note.value], [true, 'Your stay runs 23 to 30 Jan.'])
  assert.equal(editor.title, undefined, 'the note alone: the title is renamed in the ⋯, never typed on the page')
})

test('Done saves a changed note and reads again; nothing changed saves nothing; an emptied note is cleared', () => {
  const { editor, saved } = editorFor()
  editor.edit()
  editor.finish()
  assert.deepEqual([saved, editor.editing.value], [[], false])

  editor.edit()
  editor.note.value = '  Pick it up at Iiyama station.  '
  editor.finish()
  assert.deepEqual(saved, [{ todoId: 'car', patch: { note: 'Pick it up at Iiyama station.' } }])
  assert.equal(editor.editing.value, false)

  editor.edit()
  editor.note.value = '   '
  editor.save()
  assert.deepEqual(saved[1], { todoId: 'car', patch: { note: null } })
})

test('another task, or the page opening again, reads; a change from a chat is taken unless Jo is typing in the note', () => {
  const { editor, change } = editorFor()
  editor.edit()
  editor.note.value = 'Half typed'
  change({ note: 'From the chat' })
  editor.take(true)
  assert.equal(editor.note.value, 'Half typed')
  editor.take(false)
  assert.equal(editor.note.value, 'From the chat')
  editor.note.value = 'Typed again'
  editor.reset()
  assert.deepEqual([editor.editing.value, editor.note.value], [false, 'From the chat'])
})

test("the brief's title always reads as text; its note is a DictationField with its mic only while the ⋯'s note row edits it", async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(fileURLToPath(new URL('../src/components/content/tasks/TaskBrief.vue', import.meta.url)), 'utf8')
  const template = source.slice(source.indexOf('<template>'), source.lastIndexOf('</template>'))
  const fields = [...template.matchAll(/<DictationField\b[^>]*>/gu)].map((match) => match[0])
  assert.equal(fields.length, 2, "the note, and a checklist's next item: the ⋯ renames the title, in its sheet with the mic")
  assert.match(fields[0], /v-if="editor\.editing\.value"/u, 'read-only by default, so the page reads as text, not as a form')
  assert.match(fields[0], /label="Description"/u)
  assert.match(fields[1], /v-if="addingItem"/u, '"Add an item" reads as text until tapped')
  assert.match(fields[1], /label="Add an item to your checklist"/u)
  assert.match(template, /<h1 class="task-title-text">\{\{ todo\.text \}\}<\/h1>/u, 'the title is never a field on the page')
  assert.match(source, /defineExpose\(\{[^}]*\beditNote\b/u, "the ⋯'s note row makes the note a field")
})
