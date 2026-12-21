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

/** A task's rows as an open task with a note, no due date and no repeat has them, with these changes. */
const rows = (fields = {}) => taskMenuRows({ channelCount: 3, hasNote: true, done: false, due: '', repeat: '', ...fields })

test("a task's ⋯ has Rename, its note, its due date and repeat, then Move while there is another channel, then the page's own rows", () => {
  assert.deepEqual(ids(rows()), ['rename', 'note', 'due', 'repeat', 'move'])
  assert.deepEqual(ids(rows({ channelCount: 1 })), ['rename', 'note', 'due', 'repeat'], 'nowhere to move it with Everything alone')
  const own = [{ id: 'details', label: 'Details' }, { id: 'delete', label: 'Delete task', danger: true }]
  assert.deepEqual(ids(rows({ extra: own })), ['rename', 'note', 'due', 'repeat', 'move', 'details', 'delete'])
  assert.equal(rows()[0].renames, true, 'Rename asks for the name in the sheet, with the mic')
})

test("a started task's ⋯ offers Move to another model after Move to another channel; one not started, done or worked on in another chat has none", () => {
  assert.deepEqual(ids(rows({ movable: true, extra: [{ id: 'delete', label: 'Delete task' }] })), ['rename', 'note', 'due', 'repeat', 'move', 'model', 'delete'])
  const row = rows({ movable: true }).find((entry) => entry.id === 'model')
  assert.deepEqual([row.label, row.note, row.opens], ['Move to another model', 'A new chat picks up where this one left off', true])
  assert.equal(ids(rows()).includes('model'), false)
})

test('adding a due date or a repeat is in the ⋯, which says the ones set; a done task has no due date to add', () => {
  const row = (id, fields) => rows(fields).find((entry) => entry.id === id)
  const say = (entry) => entry && [entry.label, entry.note ?? '', entry.opens === true]
  assert.deepEqual(say(row('due')), ['Add a due date', '', true])
  assert.deepEqual(say(row('due', { due: 'Due Thu 17 Dec' })), ['Due Thu 17 Dec', 'Change or remove it', true])
  assert.equal(row('due', { done: true, due: 'Due Thu 17 Dec' }), undefined, 'done: nothing to be due')
  assert.deepEqual(say(row('repeat')), ['Repeat', 'Run it again on a schedule', true])
  assert.deepEqual(say(row('repeat', { repeat: 'Repeats daily at 8:45 AM', done: true })), ['Repeats daily at 8:45 AM', 'Change or stop it', true], 'a repeat rests done between runs, and stays changeable')
})

test('a task page shows no Due date or Repeat chips: its due date and repeat are lines, each only once set', () => {
  const brief = template('src/components/content/tasks/TaskBrief.vue')
  assert.doesNotMatch(brief, /<DueChips\b|<TaskRepeat|Due date|'Repeat'/u, 'no chips to add them on the page')
  assert.match(brief, /<button\s+v-if="due"[^>]*data-task-due/u, 'the due date line, once set')
  assert.match(brief, /<button v-if="repeatLine"[^>]*data-task-repeat/u, 'the repeat line, once set')
})

test("a channel in Resources is drawn on its own icon's tile, and the brief names no chat twice", () => {
  const brief = template('src/components/content/tasks/TaskBrief.vue')
  assert.match(brief, /<ChannelIcon v-if="resource\.channel"[^>]*tile/u)
  const view = readFileSync(`${root}src/components/content/tasks/useTaskView.ts`, 'utf8')
  const body = (name) => view.slice(view.indexOf(`const ${name} = computed(`), view.indexOf('\n  })', view.indexOf(`const ${name} = computed(`)))
  for (const line of ['byChat', 'followedBy']) assert.match(body(line), /resourcesListChat\(/u, `${line}: a chat Resources list is not named again above them`)
})

test('the title and note read as text: Rename and the note are in the ⋯, not a pencil or an "Add a note" on the page', () => {
  const note = (hasNote) => rows({ hasNote }).find((row) => row.id === 'note')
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

test("the page runs in Duet's order: title, note, Noticed, then its due date and repeat once set; steps, the wave, decisions, resources; then what it made and, folded, what Claude was asked", () => {
  const brief = template('src/components/content/tasks/TaskBrief.vue')
  const marks = ['data-task-title', 'class="task-note', 'data-task-meta', '{{ createdWord }} {{ noticed }}', 'data-task-due', 'data-task-repeat', 'data-task-by-chat', 'data-task-steps', 'class="task-wave"', 'aria-label="Decisions and updates"', 'aria-label="Resources"', '<TaskMadeSection', 'data-task-asked']
  const at = marks.map((mark) => brief.indexOf(mark))
  assert.deepEqual(marks.filter((_, index) => at[index] < 0), [], 'every part is on the page')
  assert.deepEqual([...at].sort((left, right) => left - right), at, `in this order: ${marks.join(' > ')}`)
})

test("an idea's page offers \"Add to my list\" beside Start, which makes it Jo's own to-do with no chat started; his own to-do's steps show as \"Your checklist\" in their place", () => {
  const page = readFileSync(`${root}src/components/content/tasks/TaskPage.vue`, 'utf8')
  assert.match(template('src/components/content/tasks/TaskPage.vue'), /<button v-if="idea"[^>]*data-task-add-to-list[^>]*@click="addToList">\s*<SquareCheck aria-hidden="true" \/>\s*Add to my list\s*<\/button>/u)
  assert.match(page, /emit\('save', \{ todoId: props\.todo\.id, patch: \{ userDoes: true \} \}\)/u, 'saved as a patch, which the page host carries out as any edit')
  const brief = template('src/components/content/tasks/TaskBrief.vue')
  assert.ok(brief.indexOf('data-task-checklist') >= 0 && brief.indexOf('data-task-checklist') < brief.indexOf('data-task-steps'), 'the checklist sits where the steps do')
  assert.match(brief, /<section v-else-if="shownSteps\.length > 0"[^>]*data-task-steps/u, 'one or the other, never both')
})

test("Not yet comes first in a task's ⋯ while it waits on Jo, says when it comes back once put off, and an idea can be dismissed from there", () => {
  assert.deepEqual(ids(rows({ notYet: 'offer' })).slice(0, 2), ['not-yet', 'rename'], "Duet's order: Not yet first")
  const offer = rows({ notYet: 'offer' })[0]
  assert.deepEqual([offer.label, offer.note, offer.opens], ['Not yet', 'Put it off until a time', true], 'it opens its option sheet')
  const back = rows({ notYet: { back: 'Back Mon 21 Dec, 9:00 AM' } })[0]
  assert.deepEqual([back.id, back.label, back.note], ['not-yet', 'Back Mon 21 Dec, 9:00 AM', 'Change it or bring it back now'])
  assert.equal(ids(rows({ notYet: null })).includes('not-yet'), false, 'a task at work, queued or repeating waits on nobody')
  assert.deepEqual(ids(rows({ idea: true, extra: [{ id: 'delete', label: 'Delete task' }] })).slice(-2), ['dismiss', 'delete'], 'an idea is dismissed, not deleted, from its ⋯ too')
  assert.equal(ids(rows()).includes('dismiss'), false)
  const sheet = readFileSync(`${root}src/components/content/tasks/NotYetSheet.vue`, 'utf8')
  assert.match(sheet, /notYetChoices\(/u, 'its choices are the card snooze choices and Duet\'s weekend and next week')
  assert.match(sheet, /type="date"/u, 'and Pick a date')
  assert.match(sheet, /Bring it back now/u)
  assert.match(template('src/components/content/tasks/TaskBrief.vue'), /data-task-not-yet/u, 'the page says when it comes back, under Noticed')
})

test("a task with no chat yet has \"Add a comment\" with the mic above its buttons, and Start, Start now and Run now save what's in it first", () => {
  for (const file of ['src/components/content/tasks/TaskPage.vue', 'src/components/content/tasks/TaskDeskPane.vue']) {
    const source = readFileSync(`${root}${file}`, 'utf8')
    assert.match(template(file), /<TaskCommentField v-if="commentable"[^>]*:reply="Boolean\(todo\.runHere\)"/u, `${file}: the field, "Add a reply" for a task worked on in another chat`)
    assert.match(source, /commentable = computed\(\(\) => \{[^}]*!todo\.threadId \|\| todo\.runHere/u, `${file}: only before it has a chat of its own`)
    for (const action of ['start', 'runNow']) assert.match(source, new RegExp(`await flushComment\\(\\)\\)[^\\n]*${action === 'start' ? "(emit\\('start'\\)|startTask\\(todo\\.id\\))" : 'runNow'}`, 'u'), `${file}: ${action} saves the comment first`)
  }
  const field = readFileSync(`${root}src/components/content/tasks/TaskCommentField.vue`, 'utf8')
  assert.match(field, /<DictationField/u, 'with the mic')
  assert.match(field, /'Add a comment'/u)
  assert.match(field, /localStorage\.setItem\(`\$\{DRAFT_KEY\}/u, 'words not sent stay as a draft on this device')
  const brief = template('src/components/content/tasks/TaskBrief.vue')
  assert.match(brief, /data-task-comment\b/u, 'comments show among the decisions and updates')
  assert.match(brief, /· You/u, 'as "You"')
  assert.match(brief, /data-task-comment-delete/u, 'a long press offers Delete')
})

test('a task page opens its time with a word that fits it: Started for work a chat does on your ask, Noticed for its idea, Added for your own', async () => {
  const { taskCreatedWord } = await loadModule('../src/utils/inboxTasks.ts')
  assert.equal(taskCreatedWord({ suggestedByThreadId: 'claude-1', runHere: true }), 'Started')
  assert.equal(taskCreatedWord({ suggestedByThreadId: 'claude-1' }), 'Noticed')
  assert.equal(taskCreatedWord({ suggestedByThreadId: 'claude-1', userDoes: true }), 'Added')
  assert.equal(taskCreatedWord({ suggestedByThreadId: null }), 'Added')
  assert.match(template('src/components/content/tasks/TaskBrief.vue'), /\{\{ createdWord \}\} \{\{ noticed \}\}/u, 'the page shows the word, not its own guess')
})
