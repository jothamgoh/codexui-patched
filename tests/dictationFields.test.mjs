import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { dictationFieldProblems, textFieldsIn } from '../scripts/check-dictation-fields.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('every field where Jo writes words has the dictation mic, or is allowed without one for a reason', () => {
  assert.deepEqual(dictationFieldProblems(root), [])
})

/** A repo with one component, src/components/Card.vue, holding `template`. */
function repoWith(t, template) {
  const repo = mkdtempSync(join(tmpdir(), 'codexui-dictation-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  mkdirSync(join(repo, 'src/components'), { recursive: true })
  writeFileSync(join(repo, 'src/components/Card.vue'), `<template>\n  <div>\n${template}\n  </div>\n</template>\n<script setup lang="ts">\nconst input = '<input>'\n</script>\n`)
  return repo
}

// The card sheet's "What should change?" note as it was: a bare textarea, no mic.
const CARD_NOTE = `    <textarea
      v-if="(item.kind === 'review' || item.kind === 'fyi') && noteOpen"
      v-model="note"
      class="card-sheet-note"
      :placeholder="notePlaceholder"
      @keydown.enter.meta.prevent="void submitPrimary()"
    />`

test('a bare text field fails, naming the fix', (t) => {
  const problems = dictationFieldProblems(repoWith(t, CARD_NOTE), [])
  assert.equal(problems.length, 1)
  assert.match(problems[0], /^src\/components\/Card\.vue:3: <textarea> "note" is a text field without a mic/u)
  assert.match(problems[0], /use DictationField, or add the field to the allow-list in scripts\/check-dictation-fields\.mjs with a reason/u)
})

test('a DictationField, a non-text input or an allowed field passes; an unused or unexplained entry fails', (t) => {
  const repo = repoWith(t, `    <DictationField v-model="note" multiline label="What should change?" />
    <input type="checkbox" :checked="done">
    <Input v-model="when" type="time" />
    <input v-model="query" type="search" placeholder="Search">`)
  assert.deepEqual(dictationFieldProblems(repo, [{ file: 'src/components/Card.vue', field: 'query', reason: 'A search box.' }]), [])
  assert.deepEqual(dictationFieldProblems(repo, [
    { file: 'src/components/Card.vue', field: 'query', reason: '' },
    { file: 'src/components/Card.vue', field: 'gone', reason: 'Was here once.' },
  ]), [
    'src/components/Card.vue: allow-list entry "query" needs a reason.',
    'src/components/Card.vue: allow-list entry "gone" matches no field; remove it.',
  ])
})

test('fields are found through quoted ">" and multi-line attributes, and not in comments or scripts', () => {
  const source = `<template>
  <!-- <textarea v-model="old" /> -->
  <input
    v-if="items.length > 3"
    :type="kind"
    v-model="draft.title"
  >
  <Textarea :value="text" @input="update" />
</template>
<script setup>const html = '<input v-model="x">'</script>`
  assert.deepEqual(textFieldsIn(source), [
    { line: 3, tag: 'input', key: 'draft.title' },
    { line: 8, tag: 'Textarea', key: 'text' },
  ])
})
