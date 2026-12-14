import assert from 'node:assert/strict'
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const {
  MAX_TODOS,
  MAX_TODO_LINK_LENGTH,
  MAX_TODO_LIST_INPUT,
  MAX_TODO_MADE,
  MAX_TODO_NOTE_LENGTH,
  MAX_TODO_RESOURCES,
  MAX_TODO_STEPS,
  MAX_TODO_STEP_LENGTH,
  MAX_TODO_STEP_RESULT_LENGTH,
  MAX_TODO_TEXT_LENGTH,
  MAX_TODO_UPDATES,
  TodoInputError,
  TodoStore,
  parseMade,
  parseNewTodo,
  parseTodoPatch,
} = await loadModule('../src/server/todoStore.ts')

/** A clock that moves one second per reading, from a fixed start. */
function tickingClock(startIso = '2026-12-12T09:00:00.000Z') {
  let next = Date.parse(startIso)
  return () => {
    const now = new Date(next)
    next += 1000
    return now
  }
}

const at = (seconds) => new Date(Date.parse('2026-12-12T09:00:00.000Z') + seconds * 1000).toISOString()
const draft = (text, fields = {}) => ({ text, note: null, cwd: null, dueAtIso: null, ...fields })

async function scratchFile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-todos-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, stateFilePath: join(directory, 'codexui-todos.json') }
}

/** A stored to-do as the store wrote it before tasks had briefs. */
function storedTodo(id, fields = {}) {
  return {
    id, text: `To-do ${id}`, note: null, createdAtIso: at(0), updatedAtIso: at(0),
    completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, ...fields,
  }
}

/** The empty brief a to-do without one reads with. */
const NO_BRIEF = { suggestedByThreadId: null, follow: false, steps: [], updates: [], resources: [] }

test('adds, edits, completes and deletes to-dos, and keeps them across a reload', async (t) => {
  const { directory, stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })

  const first = await store.create(draft('Sign in at the Mac', { note: 'Claude is signed out.', cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z' }))
  assert.match(first.todo.id, /^[0-9a-f-]{36}$/u)
  assert.deepEqual(first.todo, {
    id: first.todo.id, text: 'Sign in at the Mac', note: 'Claude is signed out.', createdAtIso: at(0), updatedAtIso: at(0),
    completedAtIso: null, threadId: null, cwd: '/work/app', dueAtIso: '2026-12-13T01:00:00.000Z', ...NO_BRIEF,
  })
  const second = await store.create(draft('Renew the domain'))
  assert.deepEqual(second.todos.map((todo) => todo.text), ['Renew the domain', 'Sign in at the Mac'], 'newest first')

  const edited = await store.update(first.todo.id, { text: 'Sign in on the Mac mini', note: null, dueAtIso: null, threadId: 'chat-1' })
  assert.equal(edited.todo.text, 'Sign in on the Mac mini')
  assert.equal(edited.todo.note, null)
  assert.equal(edited.todo.dueAtIso, null)
  assert.equal(edited.todo.threadId, 'chat-1')
  assert.equal(edited.todo.cwd, '/work/app', 'fields the patch leaves out stay')
  assert.equal(edited.todo.updatedAtIso, at(2))

  const completed = await store.update(first.todo.id, { completed: true })
  assert.equal(completed.todo.completedAtIso, at(3))
  const completedAgain = await store.update(first.todo.id, { completed: true })
  assert.equal(completedAgain.todo.completedAtIso, at(3), 'completing again keeps the first completion time')
  assert.equal(completedAgain.todo.updatedAtIso, at(3), 'and saves nothing')
  assert.equal((await store.update(first.todo.id, { completed: false })).todo.completedAtIso, null)

  const removed = await store.delete(second.todo.id)
  assert.equal(removed.todo.text, 'Renew the domain')
  assert.deepEqual(removed.todos.map((todo) => todo.id), [first.todo.id])

  const reloaded = await new TodoStore({ stateFilePath }).list()
  assert.deepEqual(reloaded, removed.todos)
  assert.equal((await stat(stateFilePath)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(directory), ['codexui-todos.json'], 'no temporary files are left behind')
})

test('unknown ids change nothing, and reading creates no file', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath })

  assert.deepEqual(await store.list(), [])
  assert.equal(await store.update('missing', { completed: true }), null)
  assert.equal(await store.delete('missing'), null)
  await assert.rejects(access(stateFilePath), { code: 'ENOENT' })
})

test('parses new to-dos and patches strictly', () => {
  assert.deepEqual(parseNewTodo({ text: '  Pay the bill  ', note: '  ', cwd: ' /work/app ', dueAtIso: '2026-12-14T09:00:00+08:00', extra: 1 }), {
    text: 'Pay the bill', note: null, cwd: '/work/app', dueAtIso: '2026-12-14T01:00:00.000Z',
  })
  assert.deepEqual(parseNewTodo({ text: 'Pay', note: null, cwd: null, dueAtIso: null }), draft('Pay'))
  assert.equal(parseNewTodo({ text: 'x'.repeat(MAX_TODO_TEXT_LENGTH) }).text.length, MAX_TODO_TEXT_LENGTH)
  assert.equal(parseNewTodo({ text: 'x', note: 'n'.repeat(MAX_TODO_NOTE_LENGTH) }).note.length, MAX_TODO_NOTE_LENGTH)
  assert.equal(parseNewTodo({ text: 'x', dueAtIso: '2026-12-14T09:00Z' }).dueAtIso, '2026-12-14T09:00:00.000Z')

  for (const bad of [
    null, [], 'text', {}, { text: '   ' }, { text: 7 },
    { text: 'x', note: 5 }, { text: 'x', cwd: ['/work'] },
    { text: 'x', dueAtIso: 'tomorrow' }, { text: 'x', dueAtIso: '2026-12-14' }, { text: 'x', dueAtIso: '2026-12-14T09:00:00' },
    { text: 'x', dueAtIso: '2026-02-31T09:00:00Z' }, { text: 'x', dueAtIso: '2026-12-14T24:00:00Z' }, { text: 'x', dueAtIso: 1797123600000 },
  ]) {
    assert.throws(() => parseNewTodo(bad), TodoInputError, JSON.stringify(bad))
  }

  assert.deepEqual(parseTodoPatch({}), {})
  assert.deepEqual(parseTodoPatch({ id: 'ignored', completed: false, threadId: ' chat-1 ', cwd: '', dueAtIso: '' }), {
    completed: false, threadId: 'chat-1', cwd: null, dueAtIso: null,
  })
  assert.deepEqual(parseTodoPatch({ text: ' New ', note: ' Why ' }), { text: 'New', note: 'Why' })
  for (const bad of [null, [], { completed: 'yes' }, { text: '' }, { text: null }, { threadId: 3 }, { dueAtIso: 'soon' }]) {
    assert.throws(() => parseTodoPatch(bad), TodoInputError, JSON.stringify(bad))
  }
})

test('serializes concurrent adds and edits without losing any', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const { todo: target } = await store.create(draft('Target'))

  await Promise.all([
    ...Array.from({ length: 30 }, (_, index) => store.create(draft(`Task ${index}`))),
    store.update(target.id, { note: 'Edited while others were added' }),
    store.update(target.id, { completed: true }),
  ])

  const todos = await new TodoStore({ stateFilePath }).list()
  assert.equal(todos.length, 31)
  assert.equal(new Set(todos.map((todo) => todo.id)).size, 31)
  const saved = todos.find((todo) => todo.id === target.id)
  assert.equal(saved.note, 'Edited while others were added')
  assert.notEqual(saved.completedAtIso, null)
})

test('refuses a corrupt file instead of overwriting it', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath })

  for (const corrupt of ['{"todos": [', '[]', '{}', '{"todos": {}}']) {
    await writeFile(stateFilePath, corrupt)
    await assert.rejects(store.list(), /codexui-todos\.json is not valid to-do state/u)
    await assert.rejects(store.create(draft('Lost?')), /not valid to-do state/u)
    assert.equal(await readFile(stateFilePath, 'utf8'), corrupt)
  }
})

test('loads valid entries newest first, each id once, and drops the rest', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({
    todos: [
      storedTodo('older', { createdAtIso: at(1), note: 7, cwd: '  ' }),
      null,
      { ...storedTodo('no-text'), text: '   ' },
      { ...storedTodo('no-created'), createdAtIso: undefined },
      storedTodo('older', { text: 'Duplicate id' }),
      { ...storedTodo('newer', { createdAtIso: at(5), dueAtIso: at(99) }), updatedAtIso: undefined },
    ],
  }))

  assert.deepEqual(await new TodoStore({ stateFilePath }).list(), [
    { ...storedTodo('newer', { createdAtIso: at(5), updatedAtIso: at(5), dueAtIso: at(99) }), ...NO_BRIEF },
    { ...storedTodo('older', { createdAtIso: at(1) }), ...NO_BRIEF },
  ])
})

test('to-dos saved before briefs read as plain ones, and edit and save without losing a field', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const old = storedTodo('old', { note: 'From last week', threadId: 'chat-9', cwd: '/work/app' })
  await writeFile(stateFilePath, JSON.stringify({ todos: [old] }))
  const store = new TodoStore({ stateFilePath, now: tickingClock() })

  assert.deepEqual(await store.list(), [{ ...old, ...NO_BRIEF }])
  const { todo } = await store.update('old', { steps: [{ text: 'Check the log' }] })
  assert.deepEqual(todo, { ...old, ...NO_BRIEF, steps: [{ text: 'Check the log', status: 'todo' }], updatedAtIso: at(0) })
  assert.deepEqual(JSON.parse(await readFile(stateFilePath, 'utf8')).todos, [todo])
})

test("keeps a suggested task's brief, stamps its updates and appends to it without a race", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const input = parseNewTodo({
    text: 'Book the Nagano rental car',
    note: 'Your stay runs 23 to 30 Jan. Once you start, I will compare winter cars.',
    steps: ['Compare winter cars with snow tyres', 'Pick the best pickup point', 'Book the car once you choose one'],
    updates: [
      { text: 'Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)', source: 'Finance Tracker', link: 'https://example.com/booking/123' },
      'Flight lands at Narita early on 23 Jan',
      { text: 'Noted earlier', atIso: '2026-12-11T08:24:00+08:00' },
    ],
    resources: [
      { label: 'Mac Mini workspace review', detail: 'Claude Code, 11 Dec', link: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' },
      { link: '#/thread/019b0d3e-4c2a-7c51-9d3e-0123456789ab' },
      { link: 'file:///work/trip/plan%20v2.md' },
      { label: 'The same chat again', link: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' },
    ],
  })
  const { todo } = await store.create({ ...input, suggestedByThreadId: 'chat-review' })

  assert.equal(todo.suggestedByThreadId, 'chat-review')
  assert.equal(todo.steps.length, 3)
  assert.deepEqual(todo.updates, [
    { text: 'Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)', source: 'Finance Tracker', atIso: at(0), link: { kind: 'url', target: 'https://example.com/booking/123' } },
    { text: 'Flight lands at Narita early on 23 Jan', source: null, atIso: at(0), link: null },
    { text: 'Noted earlier', source: null, atIso: '2026-12-11T00:24:00.000Z', link: null },
  ])
  assert.deepEqual(todo.resources, [
    { label: 'Mac Mini workspace review', detail: 'Claude Code, 11 Dec', link: { kind: 'chat', target: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' } },
    { label: null, detail: null, link: { kind: 'chat', target: '019b0d3e-4c2a-7c51-9d3e-0123456789ab' } },
    { label: null, detail: null, link: { kind: 'file', target: '/work/trip/plan v2.md' } },
  ], 'each link once')
  assert.deepEqual((await new TodoStore({ stateFilePath }).list())[0], todo, 'kept as given across a reload')

  // Two chats adding at once: each addition sees the other's, as the store applies them in turn.
  await Promise.all([
    store.update(todo.id, (current) => ({ updates: [...current.updates, { text: 'Tabirai has a 4WD', source: 'Tabirai', atIso: null, link: null }] })),
    store.update(todo.id, (current) => ({ updates: [...current.updates, { text: 'Jo prefers Nagano station', source: null, atIso: null, link: null }] })),
  ])
  const [saved] = await store.list()
  assert.deepEqual(saved.updates.slice(3).map((update) => [update.text, update.atIso]), [['Tabirai has a 4WD', at(1)], ['Jo prefers Nagano station', at(2)]])

  const many = Array.from({ length: MAX_TODO_UPDATES }, (_, index) => ({ text: `Update ${index.toString()}`, source: null, atIso: null, link: null }))
  const capped = (await store.update(todo.id, (current) => ({ updates: [...current.updates, ...many] }))).todo
  assert.equal(capped.updates.length, MAX_TODO_UPDATES, 'the oldest updates go first')
  assert.equal(capped.updates.at(-1).text, `Update ${(MAX_TODO_UPDATES - 1).toString()}`)

  const before = capped.updatedAtIso
  const same = await store.update(todo.id, { steps: [...capped.steps], resources: capped.resources.map((resource) => ({ ...resource })) })
  assert.equal(same.todo.updatedAtIso, before, 'a patch that repeats the lists saves nothing')
})

test("parses a brief's lists strictly, naming what is wrong", () => {
  const brief = (fields) => parseNewTodo({ text: 'x', ...fields })
  assert.deepEqual(brief({}), { text: 'x', note: null, cwd: null, dueAtIso: null }, 'lists left out stay out')
  assert.deepEqual(brief({ steps: [' One ', '   ', 'Two'] }).steps, [{ text: 'One' }, { text: 'Two' }])
  assert.deepEqual(brief({ resources: [{ link: 'https://example.com/a b' }] }).resources[0].link, { kind: 'url', target: 'https://example.com/a%20b' })
  assert.deepEqual(brief({ resources: ['~/notes/trip.md'] }).resources[0].link, { kind: 'file', target: '~/notes/trip.md' })
  assert.equal(brief({ updates: [{ text: 'x', link: '' }] }).updates[0].link, null)

  for (const [fields, message] of [
    [{ steps: 'Compare cars' }, /steps must be a list/u],
    [{ steps: Array(MAX_TODO_LIST_INPUT + 1).fill('Step') }, new RegExp(`steps can have at most ${MAX_TODO_LIST_INPUT}`, 'u')],
    [{ resources: [{ link: `https://example.com/${'a'.repeat(MAX_TODO_LINK_LENGTH)}` }] }, new RegExp(`resources\\[0\\]\\.link is longer than ${MAX_TODO_LINK_LENGTH}`, 'u')],
    [{ updates: [{ source: 'mail' }] }, /updates\[0\]\.text is empty/u],
    [{ updates: [7] }, /updates\[0\] must be an object/u],
    [{ updates: [{ text: 'x', link: 'the booking' }] }, /updates\[0\]\.link must be an http\(s\) URL/u],
    [{ updates: [{ text: 'x', link: 'javascript:alert(1)' }] }, /updates\[0\]\.link must be/u],
    [{ updates: [{ text: 'x', atIso: 'yesterday' }] }, /updates\[0\]\.atIso must be an ISO 8601/u],
    [{ resources: [{ label: 'No link' }] }, /resources\[0\]\.link is required/u],
    [{ resources: [{ link: 'relative/path.md' }] }, /resources\[0\]\.link must be/u],
    [{ resources: [{ link: { kind: 'url', target: '/work/file.md' } }] }, /resources\[0\]\.link must be/u],
  ]) {
    assert.throws(() => brief(fields), (error) => error instanceof TodoInputError && message.test(error.message), JSON.stringify(fields).slice(0, 80))
  }
  assert.deepEqual(parseTodoPatch({ steps: [], updates: [], resources: [] }), { steps: [], updates: [], resources: [] }, 'empty lists clear')
})

test('text past its limit is cut at a word with "…", and lists past theirs keep their first or last entries, each noted', () => {
  const words = (count) => Array.from({ length: count }, (_, index) => `word${String(index)}`).join(' ')
  const shortened = []
  const todo = parseNewTodo({
    text: words(400),
    note: words(200),
    steps: [words(40), 'Short step', ...Array.from({ length: MAX_TODO_STEPS }, (_, index) => `Step ${String(index)}`)],
    updates: Array.from({ length: MAX_TODO_UPDATES + 2 }, (_, index) => ({ text: index === MAX_TODO_UPDATES + 1 ? words(100) : `Update ${String(index)}`, source: words(20) })),
    resources: Array.from({ length: MAX_TODO_RESOURCES + 1 }, (_, index) => ({ link: `https://example.com/${String(index)}`, label: words(40) })),
  }, shortened)

  for (const [text, limit] of [[todo.text, MAX_TODO_TEXT_LENGTH], [todo.note, MAX_TODO_NOTE_LENGTH], [todo.steps[0].text, MAX_TODO_STEP_LENGTH]]) {
    assert.ok(text.length <= limit, `${String(text.length)} <= ${String(limit)}`)
    assert.match(text, /^word0 word1 .* word\d+…$/u, 'cut after a whole word')
  }
  assert.deepEqual(todo.steps.slice(1, 3), [{ text: 'Short step' }, { text: 'Step 0' }], 'what fits stays as it was')
  assert.equal(todo.steps.length, MAX_TODO_STEPS, 'the first steps are kept')
  assert.equal(todo.updates.length, MAX_TODO_UPDATES, 'the newest updates are kept')
  assert.equal(todo.updates[0].text, 'Update 2')
  assert.match(todo.updates.at(-1).text, /…$/u)
  assert.equal(todo.resources.length, MAX_TODO_RESOURCES, 'the first resources are kept')
  assert.equal(todo.resources[0].link.target, 'https://example.com/0')
  assert.deepEqual(shortened.map((entry) => entry.kept ? `${entry.field}:${entry.kept} ${String(entry.limit)}` : `${entry.field}:${String(entry.limit)}`).sort(), [
    'note:1000', 'resources:first 12', ...Array.from({ length: MAX_TODO_RESOURCES + 1 }, (_, index) => `resources[${String(index)}].label:200`),
    `steps:first ${String(MAX_TODO_STEPS)}`, 'steps[0]:200', 'text:2000',
    ...Array.from({ length: MAX_TODO_UPDATES + 2 }, (_, index) => `updates[${String(index)}].source:80`), 'updates:last 20', 'updates[21].text:500',
  ].sort())

  const patched = []
  assert.equal(parseTodoPatch({ note: 'n'.repeat(MAX_TODO_NOTE_LENGTH + 1) }, patched).note.length, MAX_TODO_NOTE_LENGTH, 'one long word is cut where it must be')
  assert.deepEqual(patched, [{ field: 'note', limit: MAX_TODO_NOTE_LENGTH }])
  assert.deepEqual(parseNewTodo({ text: 'Fits', steps: ['One'] }, patched), draft('Fits', { steps: [{ text: 'One' }] }))
  assert.equal(patched.length, 1, 'nothing that fits is noted')
})

test("a task's steps are live: each has a status and, once done, a result; old steps read as still to do", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [storedTodo('car', {
    suggestedByThreadId: 'chat-1',
    steps: ['Compare winter cars', { text: 'Pick the pickup point', status: 'doing' }, { text: 'Book the car', status: 'nonsense' }],
  })] }))
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const [saved] = await store.list()
  assert.deepEqual(saved.steps, [
    { text: 'Compare winter cars', status: 'todo' },
    { text: 'Pick the pickup point', status: 'doing' },
    { text: 'Book the car', status: 'todo' },
  ], "old steps saved as words, and a status the store doesn't know, read as still to do")

  // A chat ticks one step off alone: the rest stay as they were.
  const ticked = (await store.update('car', { steps: parseTodoPatch({ steps: [{ text: 'compare  winter cars', status: 'done', result: 'The JR Fit is cheapest, S$419' }] }).steps })).todo
  assert.deepEqual(ticked.steps, [
    { text: 'Compare winter cars', status: 'done', result: 'The JR Fit is cheapest, S$419', doneAtIso: ticked.updatedAtIso },
    { text: 'Pick the pickup point', status: 'doing' },
    { text: 'Book the car', status: 'todo' },
  ], 'matched by its words, whatever the case and spacing, and landed as it was ticked')

  // A new list replaces the steps; a step with the same words keeps its status and result.
  const replaced = (await store.update('car', { steps: parseTodoPatch({ steps: ['Compare winter cars', 'Book the car at Iiyama'] }).steps })).todo
  assert.deepEqual(replaced.steps, [
    { text: 'Compare winter cars', status: 'done', result: 'The JR Fit is cheapest, S$419', doneAtIso: ticked.updatedAtIso },
    { text: 'Book the car at Iiyama', status: 'todo' },
  ])
  const cleared = (await store.update('car', { steps: parseTodoPatch({ steps: [{ text: 'Compare winter cars', status: 'doing', result: '' }] }).steps })).todo
  assert.deepEqual(cleared.steps[0], { text: 'Compare winter cars', status: 'doing' }, 'an empty result clears it')
  assert.deepEqual((await new TodoStore({ stateFilePath }).list())[0].steps, cleared.steps, 'kept across a reload')

  const shortened = []
  const long = parseTodoPatch({ steps: [{ text: 'Check the log', status: 'done', result: `${'word '.repeat(80)}end` }] }, shortened)
  assert.ok(long.steps[0].result.length <= MAX_TODO_STEP_RESULT_LENGTH && long.steps[0].result.endsWith('…'), 'a long result is cut at a word')
  assert.deepEqual(shortened, [{ field: 'steps[0].result', limit: MAX_TODO_STEP_RESULT_LENGTH }])
  for (const [steps, message] of [
    [[{ text: 'Check', status: 'finished' }], /steps\[0\]\.status must be one of todo, doing, done, skipped/u],
    [[7], /steps\[0\] must be the step's words, or an object with text/u],
    [[{ text: 'Check', result: 7 }], /steps\[0\]\.result must be a string/u],
  ]) {
    assert.throws(() => parseTodoPatch({ steps }), (error) => error instanceof TodoInputError && message.test(error.message), JSON.stringify(steps))
  }
})

test('a step says when it landed: stamped as it turns done, kept while it stays done, gone once it is not; no chat or page sets it', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  let clock = Date.parse('2026-12-12T01:00:00.000Z')
  const store = new TodoStore({ stateFilePath, now: () => new Date(clock) })
  const steps = (todo) => todo.steps.map((step) => [step.text, step.status, step.doneAtIso ?? null])
  /** Steps as a chat's todo_update or a page sends them, read as the server reads them. */
  const sent = (list) => parseTodoPatch({ steps: list }).steps
  const { todo } = await store.create({
    ...draft('Build the milestones'),
    suggestedByThreadId: 'chat-1',
    steps: sent([{ text: 'Write the rule', status: 'done', result: 'Every chat reads it', doneAtIso: '2020-01-01T00:00:00.000Z' }, 'Date each milestone', 'Put it live']),
  })
  assert.deepEqual(steps(todo), [['Write the rule', 'done', '2026-12-12T01:00:00.000Z'], ['Date each milestone', 'todo', null], ['Put it live', 'todo', null]], 'done as it was added: landed then, whatever date a chat sent')

  clock = Date.parse('2026-12-13T12:30:00.000Z')
  const working = (await store.update(todo.id, { steps: sent([{ text: 'Date each milestone', status: 'doing' }]) })).todo
  assert.deepEqual(steps(working)[1], ['Date each milestone', 'doing', null], 'at work: not landed yet')
  clock = Date.parse('2026-12-14T02:00:00.000Z')
  const landed = (await store.update(todo.id, { steps: sent([{ text: 'Date each milestone', status: 'done', result: 'Dates show beside each result' }]) })).todo
  assert.deepEqual(steps(landed).slice(0, 2), [['Write the rule', 'done', '2026-12-12T01:00:00.000Z'], ['Date each milestone', 'done', '2026-12-14T02:00:00.000Z']])

  clock = Date.parse('2026-12-14T03:00:00.000Z')
  const again = (await store.update(todo.id, { steps: sent([{ text: 'Date each milestone', status: 'done', result: 'Dates show on the phone' }, { text: 'Write the rule', status: 'done' }]) })).todo
  assert.deepEqual(steps(again).slice(0, 2), [['Write the rule', 'done', '2026-12-12T01:00:00.000Z'], ['Date each milestone', 'done', '2026-12-14T02:00:00.000Z']], 'ticked again, or given a new result: the first stamp stays')
  const grown = (await store.update(todo.id, { steps: sent(['Write the rule', 'Date each milestone', 'Check it on the phone', 'Put it live']) })).todo
  assert.deepEqual(steps(grown).map(([, , doneAtIso]) => doneAtIso), ['2026-12-12T01:00:00.000Z', '2026-12-14T02:00:00.000Z', null, null], 'a milestone added replaces the list, and each landed step keeps its day')
  assert.deepEqual((await new TodoStore({ stateFilePath }).list())[0].steps, grown.steps, 'kept across a reload')

  const undone = (await store.update(todo.id, { steps: sent([{ text: 'Write the rule', status: 'doing' }, { text: 'Date each milestone', status: 'skipped' }]) })).todo
  assert.deepEqual(steps(undone).slice(0, 2), [['Write the rule', 'doing', null], ['Date each milestone', 'skipped', null]], 'back at work, or skipped: it has not landed')
  clock = Date.parse('2026-12-14T05:00:00.000Z')
  const redone = (await store.update(todo.id, { steps: sent([{ text: 'Write the rule', status: 'done' }]) })).todo
  assert.equal(redone.steps[0].doneAtIso, '2026-12-14T05:00:00.000Z', 'done again: it landed again, now')

  // Read back from the file: an instant on a done step, nothing on any other.
  await writeFile(stateFilePath, JSON.stringify({ todos: [storedTodo('stored', {
    suggestedByThreadId: 'chat-1',
    steps: [
      { text: 'Landed', status: 'done', doneAtIso: '2026-12-10T09:00:00+08:00' },
      { text: 'Still to do', status: 'todo', doneAtIso: '2026-12-10T01:00:00.000Z' },
      { text: 'Not a date', status: 'done', doneAtIso: 'yesterday' },
      { text: 'Done before stamps', status: 'done' },
    ],
  })] }))
  assert.deepEqual(steps((await new TodoStore({ stateFilePath }).list())[0]), [
    ['Landed', 'done', '2026-12-10T01:00:00.000Z'],
    ['Still to do', 'todo', null],
    ['Not a date', 'done', null],
    ['Done before stamps', 'done', null],
  ])
})

test('stored briefs drop entries that no longer parse, one by one', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [storedTodo('kept', {
    suggestedByThreadId: 'chat-1',
    steps: ['Good step', 7, ''],
    updates: [{ text: 'Good', source: 'mail', atIso: at(3), link: { kind: 'chat', target: 'chat-2' } }, { text: 'No time', source: null, link: null }, 'bare'],
    resources: [{ label: 'Good', detail: null, link: { kind: 'url', target: 'https://example.com/' } }, { label: 'No link' }],
  })] }))

  const [todo] = await new TodoStore({ stateFilePath }).list()
  assert.equal(todo.suggestedByThreadId, 'chat-1')
  assert.deepEqual(todo.steps, [{ text: 'Good step', status: 'todo' }], 'a step saved as its words alone is still to do')
  assert.deepEqual(todo.updates, [{ text: 'Good', source: 'mail', atIso: at(3), link: { kind: 'chat', target: 'chat-2' } }])
  assert.deepEqual(todo.resources, [{ label: 'Good', detail: null, link: { kind: 'url', target: 'https://example.com/' } }])
})

test('what a chat lists as made: files and pages, once each, stamped when saved, kept across a reload and never from a page', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const made = parseMade([
    { link: '/work/trip/cars.pdf', label: 'Nagano car comparison', detail: 'PDF, 3 pages' },
    'https://trip.example.com/plan',
    { link: 'file:///work/trip/shot%201.png' },
    { link: '~/trip/notes.md' },
    { link: '/work/trip/cars.pdf', label: 'The same file again' },
  ], 'chat-task')
  assert.deepEqual(made, [
    { label: 'Nagano car comparison', detail: 'PDF, 3 pages', link: { kind: 'file', target: '/work/trip/cars.pdf' }, atIso: null, byThreadId: 'chat-task' },
    { label: null, detail: null, link: { kind: 'url', target: 'https://trip.example.com/plan' }, atIso: null, byThreadId: 'chat-task' },
    { label: null, detail: null, link: { kind: 'file', target: '/work/trip/shot 1.png' }, atIso: null, byThreadId: 'chat-task' },
    { label: null, detail: null, link: { kind: 'file', target: '~/trip/notes.md' }, atIso: null, byThreadId: 'chat-task' },
  ], 'each link once, the first kept')

  for (const [entry, message] of [
    [{ link: 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0' }, /made\[0\]\.link must be an absolute file path or an http\(s\) URL/u],
    [{ link: 'out/report.pdf' }, /made\[0\]\.link must be/u],
    [{ label: 'No link' }, /made\[0\]\.link is required: an absolute file path or an http\(s\) URL/u],
    [7, /made\[0\] must be an object with a link/u],
  ]) {
    assert.throws(() => parseMade([entry], 'chat-task'), (error) => error instanceof TodoInputError && message.test(error.message), JSON.stringify(entry))
  }
  const shortened = []
  const many = parseMade(Array.from({ length: MAX_TODO_MADE + 2 }, (_, index) => `/work/out/${String(index)}.png`), 'chat-task', shortened)
  assert.equal(many.length, MAX_TODO_MADE)
  assert.deepEqual(shortened, [{ field: 'made', limit: MAX_TODO_MADE, kept: 'first' }])

  // A page's request carries no paths: the brief's parsers leave made out.
  assert.equal('made' in parseNewTodo({ text: 'x', made: ['/etc/hosts'] }), false)
  assert.equal('made' in parseTodoPatch({ made: ['/etc/hosts'] }), false)

  const { todo } = await store.create({ ...draft('Compare the cars'), made: made.slice(0, 2) }, 'chat-task')
  assert.deepEqual(todo.made.map((entry) => [entry.link.target, entry.atIso, entry.byThreadId]), [
    ['/work/trip/cars.pdf', at(0), 'chat-task'],
    ['https://trip.example.com/plan', at(0), 'chat-task'],
  ])
  const { todo: plain } = await store.create(draft('Nothing made'))
  assert.equal('made' in plain, false, 'a task that made nothing has no list')

  const updated = (await store.update(todo.id, (current) => ({ made: [...current.made.slice(1), ...made.slice(2, 3)] }))).todo
  assert.deepEqual(updated.made.map((entry) => [entry.link.target, entry.atIso]), [['https://trip.example.com/plan', at(0)], ['/work/trip/shot 1.png', at(2)]], 'a new item is stamped when saved; the rest keep their times')
  assert.deepEqual((await new TodoStore({ stateFilePath }).list()).find((entry) => entry.id === todo.id), updated, 'kept as saved across a reload')
  const cleared = (await store.update(todo.id, { made: [] })).todo
  assert.equal('made' in cleared, false)

  const capped = (await store.update(todo.id, { made: many })).todo
  assert.equal(capped.made.length, MAX_TODO_MADE)
  const more = (await store.update(todo.id, (current) => ({ made: [...current.made, ...parseMade(['/work/out/newest.png'], null)] }))).todo
  assert.deepEqual([more.made.length, more.made[0].link.target, more.made.at(-1).link.target], [MAX_TODO_MADE, '/work/out/1.png', '/work/out/newest.png'], 'the oldest goes first')
})

test('stored made items drop entries that no longer parse, one by one', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [storedTodo('kept', {
    made: [
      { label: 'Good', detail: null, link: { kind: 'file', target: '/work/out.png' }, atIso: at(3), byThreadId: 'chat-1' },
      { label: 'No time', detail: null, link: { kind: 'file', target: '/work/a.png' } },
      { label: 'A chat', detail: null, link: { kind: 'chat', target: 'chat-2' }, atIso: at(3), byThreadId: null },
      'bare',
    ],
  }), storedTodo('none', { made: 'not a list' })] }))

  const todos = await new TodoStore({ stateFilePath }).list()
  assert.deepEqual(todos.find((todo) => todo.id === 'kept').made, [{ label: 'Good', detail: null, link: { kind: 'file', target: '/work/out.png' }, atIso: at(3), byThreadId: 'chat-1' }])
  assert.equal('made' in todos.find((todo) => todo.id === 'none'), false)
})

test(`past ${MAX_TODOS}, drops the to-dos completed longest ago first, then the oldest open ones`, async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const seeded = Array.from({ length: MAX_TODOS }, (_, index) => storedTodo(`todo-${index}`, { createdAtIso: at(-10_000 + index) }))
  seeded[10].completedAtIso = at(-50)
  seeded[20].completedAtIso = at(-90)
  seeded[30].completedAtIso = at(-70)
  await writeFile(stateFilePath, JSON.stringify({ todos: seeded }))
  const store = new TodoStore({ stateFilePath, now: tickingClock() })

  const ids = (todos) => new Set(todos.map((todo) => todo.id))
  let todos = (await store.create(draft('One more'))).todos
  assert.equal(todos.length, MAX_TODOS)
  assert.equal(ids(todos).has('todo-20'), false, 'the to-do completed longest ago goes first')
  todos = (await store.create(draft('And another'))).todos
  assert.equal(ids(todos).has('todo-30'), false)
  assert.equal(ids(todos).has('todo-10'), true)
  assert.equal(ids(todos).has('todo-0'), true, 'open to-dos stay while completed ones remain')

  await store.update('todo-10', { completed: false })
  todos = (await store.create(draft('Third'))).todos
  assert.equal(todos.length, MAX_TODOS)
  assert.equal(ids(todos).has('todo-0'), false, 'with none completed, the oldest open to-do goes')
  assert.equal(todos[0].text, 'Third')

  await writeFile(stateFilePath, JSON.stringify({ todos: [...seeded, storedTodo('extra', { createdAtIso: at(1) })] }))
  assert.equal((await store.list()).length, MAX_TODOS, 'an oversized file loads capped')
})

test("only a suggested to-do is followed: by default, until turned off, and also when saved before following existed", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [
    storedTodo('old-suggested', { suggestedByThreadId: 'chat-c', createdAtIso: at(3) }),
    storedTodo('old-unfollowed', { suggestedByThreadId: 'chat-c', follow: false, createdAtIso: at(2) }),
    storedTodo('old-own', { follow: true, createdAtIso: at(1) }),
  ] }))
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  assert.deepEqual((await store.list()).map((todo) => [todo.id, todo.follow]), [['old-suggested', true], ['old-unfollowed', false], ['old-own', false]])

  const suggested = (await store.create({ ...draft('Book the car'), suggestedByThreadId: 'chat-c' })).todo
  const quiet = (await store.create({ ...draft('Water the plants'), suggestedByThreadId: 'chat-c', follow: false })).todo
  const own = (await store.create({ ...draft('Call mum'), follow: true })).todo
  assert.deepEqual([suggested.follow, quiet.follow, own.follow], [true, false, false], 'a to-do no chat suggested has nobody to tell')

  assert.equal((await store.update(suggested.id, parseTodoPatch({ follow: false }))).todo.follow, false)
  assert.equal((await store.update(quiet.id, parseTodoPatch({ follow: true }))).todo.follow, true)
  assert.equal((await store.update(own.id, parseTodoPatch({ follow: true }))).todo.follow, false)
  assert.throws(() => parseTodoPatch({ follow: 'yes' }), /follow must be true or false/u)
  assert.equal(parseNewTodo({ text: 'x', follow: false }).follow, false)
})

test('subscribers hear every saved change, before and after, and nothing for a change that saves nothing', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const heard = []
  const unsubscribe = store.subscribe(({ before, after, todos }) => heard.push([before?.text ?? null, after?.text ?? null, after?.completedAtIso ? 'done' : 'open', todos.length]))
  const { todo } = await store.create(draft('Book the car'))
  await store.update(todo.id, { completed: true })
  await store.update(todo.id, { completed: true })
  await store.delete(todo.id)
  unsubscribe()
  await store.create(draft('Unheard'))
  assert.deepEqual(heard, [
    [null, 'Book the car', 'open', 1],
    ['Book the car', 'Book the car', 'done', 1],
    ['Book the car', null, 'open', 0],
  ])
})

test('a done to-do says who ticked it off; doing it again keeps when and by whom, and reopening forgets both', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const heard = []
  store.subscribe(({ after }) => heard.push(after?.completedBy ?? null))
  const byUser = (await store.create(draft('Renew the domain'))).todo
  const byChat = (await store.create(draft('Book the car', { suggestedByThreadId: 'chat-c' }))).todo
  await store.update(byChat.id, { threadId: 'chat-t' })

  const done = (await store.update(byUser.id, { completed: true })).todo
  assert.deepEqual([done.completedAtIso, done.completedBy], [at(3), { kind: 'user' }], 'the page, HTTP and the server act for the user')
  assert.deepEqual((await store.update(byChat.id, { completed: true }, 'chat-t')).todo.completedBy, { kind: 'chat', threadId: 'chat-t' })
  const again = await store.update(byUser.id, { completed: true }, 'chat-other')
  assert.deepEqual([again.todo.completedAtIso, again.todo.completedBy], [at(3), { kind: 'user' }], 'done again changes nothing')
  assert.equal(heard.length, 5, 'and saves nothing')

  const reopened = (await store.update(byChat.id, { completed: false })).todo
  assert.equal(reopened.completedAtIso, null)
  assert.equal('completedBy' in reopened, false, 'an open to-do names nobody')
  const reloaded = new TodoStore({ stateFilePath })
  assert.deepEqual((await reloaded.list()).map((todo) => [todo.text, todo.completedBy ?? null]), [['Book the car', null], ['Renew the domain', { kind: 'user' }]])
  const saved = await readFile(stateFilePath, 'utf8')
  const reopenedAgain = await store.update(byChat.id, { completed: false })
  assert.equal(heard.length, 6, 'reopening an open one tells nobody')
  assert.equal(reopenedAgain.todo.updatedAtIso, reopened.updatedAtIso)
  assert.equal(await readFile(stateFilePath, 'utf8'), saved, 'and saves nothing')
})

test('to-dos done before who did it was kept name nobody; a stored name that makes no sense is dropped', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [
    storedTodo('old', { completedAtIso: at(5) }),
    storedTodo('chat', { completedAtIso: at(4), completedBy: { kind: 'chat', threadId: ' chat-t ' } }),
    storedTodo('odd', { completedAtIso: at(3), completedBy: { kind: 'robot' } }),
    storedTodo('open', { completedBy: { kind: 'user' } }),
  ] }))
  const todos = await new TodoStore({ stateFilePath }).list()
  assert.deepEqual(Object.fromEntries(todos.map((todo) => [todo.id, todo.completedBy ?? null])), {
    old: null, chat: { kind: 'chat', threadId: 'chat-t' }, odd: null, open: null,
  })
})

test('a new to-do with the text of an open one in its channel is that one, ignoring case and spaces; done ones and other channels do not count', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const heard = []
  store.subscribe(({ after }) => heard.push(after?.text))
  const first = await store.createUnlessDuplicate(draft('Book the Nagano rental car', { channelId: 'ch_trip', suggestedByThreadId: 'chat-c' }), 'chat-c')
  assert.equal(first.duplicate, false)

  const again = await store.createUnlessDuplicate(draft('  book the NAGANO   rental car ', { channelId: 'ch_trip', suggestedByThreadId: 'chat-d' }), 'chat-d')
  assert.deepEqual([again.duplicate, again.todo.id, again.todo.suggestedByThreadId, again.todos.length], [true, first.todo.id, 'chat-c', 1], 'the open one, unchanged')
  assert.equal(heard.length, 1, 'nothing saved')

  assert.equal((await store.createUnlessDuplicate(draft('Book the Nagano rental car'))).duplicate, false, 'Everything is another channel')
  await store.update(first.todo.id, { completed: true })
  const second = await store.createUnlessDuplicate(draft('Book the Nagano rental car', { channelId: 'ch_trip' }))
  assert.equal(second.duplicate, false, 'a done one does not count')
  assert.equal((await store.createUnlessDuplicate(draft('Book the nagano rental car', { channelId: 'ch_trip' }))).todo.id, second.todo.id, 'the open one now counts')
  assert.equal((await store.createUnlessDuplicate(draft('Book the Nagano rental car!', { channelId: 'ch_trip' }))).duplicate, false, 'only case and spaces are ignored')
  assert.equal((await store.list()).length, 4)
})

test('a queue lasts until the task starts, runs here or is done; work here lasts while its chat is the one that took it on', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const queue = { byThreadId: 'chat-c', reason: 'after the current builders finish' }
  const add = async (text) => (await store.create(draft(text, { suggestedByThreadId: 'chat-c', queued: queue }), 'chat-c')).todo
  const started = await add('Started in its own chat')
  const here = await add('Worked on here')
  const done = await add('Done before it started')
  const kept = await add('Still queued')
  assert.deepEqual(kept.queued, queue)

  assert.equal('queued' in (await store.update(started.id, { threadId: 'chat-t' })).todo, false, 'a page or todo_update start gave it a chat')
  const workedHere = (await store.update(here.id, { threadId: 'chat-c', runHere: true }, 'chat-c')).todo
  assert.deepEqual(['queued' in workedHere, workedHere.runHere, workedHere.threadId], [false, true, 'chat-c'])
  assert.equal('queued' in (await store.update(done.id, { completed: true })).todo, false)
  assert.deepEqual((await store.update(kept.id, { note: 'Edited.' })).todo.queued, queue, 'other edits keep it')
  assert.equal('queued' in (await store.update(kept.id, { queued: null })).todo, false, 'taken off the queue')

  const doneHere = (await store.update(here.id, { completed: true }, 'chat-c')).todo
  assert.equal(doneHere.runHere, true, 'done, it was still worked on here')
  const reopened = (await store.update(here.id, { completed: false })).todo
  assert.equal(reopened.runHere, true, 'open again, it is still that chat’s to finish')
  const moved = (await store.update(here.id, { threadId: 'chat-fresh' })).todo
  assert.equal('runHere' in moved, false, 'a chat of its own ends work here')

  const reloaded = await new TodoStore({ stateFilePath }).list()
  assert.deepEqual(reloaded.map((todo) => [todo.text, todo.queued ?? null, todo.runHere ?? false]), [
    ['Still queued', null, false],
    ['Done before it started', null, false],
    ['Worked on here', null, false],
    ['Started in its own chat', null, false],
  ])
})

test('to-dos saved before queues and work here read as before; a stored flag that no longer fits is dropped', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [
    storedTodo('old', { suggestedByThreadId: 'chat-c' }),
    storedTodo('queued', { queued: { byThreadId: ' chat-c ', reason: ' after lunch ' } }),
    storedTodo('queued-but-started', { threadId: 'chat-t', queued: { byThreadId: 'chat-c', reason: null } }),
    storedTodo('queued-by-nobody', { queued: { reason: 'soon' } }),
    storedTodo('here', { threadId: 'chat-c', runHere: true }),
    storedTodo('here-without-chat', { runHere: true }),
  ] }))
  const todos = Object.fromEntries((await new TodoStore({ stateFilePath }).list()).map((todo) => [todo.id, todo]))
  assert.deepEqual(todos.old, { ...storedTodo('old'), suggestedByThreadId: 'chat-c', follow: true, steps: [], updates: [], resources: [] }, 'exactly as before')
  assert.deepEqual(todos.queued.queued, { byThreadId: 'chat-c', reason: 'after lunch' })
  assert.deepEqual(Object.fromEntries(Object.entries(todos).map(([id, todo]) => [id, ['queued' in todo, 'runHere' in todo]])), {
    old: [false, false], queued: [true, false], 'queued-but-started': [false, false], 'queued-by-nobody': [false, false], here: [false, true], 'here-without-chat': [false, false],
  })
})

test("a task's line and its wait for review: a chat writes them, a new chat or reopening starts both afresh, and finishing ends the wait but keeps the line", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const { todo } = await store.create(draft('Daily todo', { suggestedByThreadId: 'chat-c' }))
  await store.update(todo.id, { threadId: 'chat-1' })

  const line = (await store.update(todo.id, { headline: 'Comparing your calendar with your mail' })).todo
  assert.deepEqual(line.headline, { text: 'Comparing your calendar with your mail', atIso: at(2) })
  const ready = (await store.update(todo.id, { ready: true, headline: 'Your list for Saturday is ready' })).todo
  assert.deepEqual([ready.readyAtIso, ready.headline.text, ready.completedAtIso], [at(3), 'Your list for Saturday is ready', null])

  const done = (await store.update(todo.id, { completed: true })).todo
  assert.deepEqual([done.readyAtIso, done.headline.text], [undefined, 'Your list for Saturday is ready'], 'clearing it ends the wait and keeps the last line')
  assert.equal((await store.update(todo.id, { ready: true })).todo.readyAtIso, undefined, 'a done task never waits for review')

  const reopened = (await store.update(todo.id, { completed: false })).todo
  assert.deepEqual([reopened.readyAtIso, reopened.headline], [undefined, undefined], 'opening it again starts afresh')

  await store.update(todo.id, { ready: true, headline: 'Your list for Sunday is ready' })
  const moved = (await store.update(todo.id, { threadId: 'chat-2' })).todo
  assert.deepEqual([moved.readyAtIso, moved.headline], [undefined, undefined], 'a new chat for it starts afresh')
  await store.update(todo.id, { headline: 'Reading your mail' })
  assert.equal((await store.update(todo.id, { headline: null })).todo.headline, undefined, 'null clears the line')

  // Saved and read back, with stored oddities dropped rather than the to-do.
  await store.update(todo.id, { ready: true, headline: 'Your list is ready', userDoes: true })
  const raw = JSON.parse(await readFile(stateFilePath, 'utf8'))
  raw.todos.push(storedTodo('odd', { headline: { text: '  two\n lines ' }, readyAtIso: '2026-12-12T10:00:00.000Z', completedAtIso: '2026-12-12T11:00:00.000Z', userDoes: 'yes' }))
  await writeFile(stateFilePath, JSON.stringify(raw))
  const [kept, odd] = [...await store.list()].sort((left) => (left.id === 'odd' ? 1 : -1))
  assert.deepEqual([kept.readyAtIso, kept.headline.text, kept.userDoes], [at(11), 'Your list is ready', true])
  assert.deepEqual([odd.headline, odd.readyAtIso, odd.userDoes], [undefined, undefined, undefined], 'a line with no time, a done task waiting, and a userDoes that is not true are left out')
})

test("a chat writes down the user's own to-do with userDoes, which parses as true or false only", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const input = parseNewTodo({ text: 'Pay the MyRepublic bill', userDoes: true })
  assert.equal(input.userDoes, true)
  assert.throws(() => parseNewTodo({ text: 'x', userDoes: 'yes' }), /userDoes must be true or false/u)
  const { todo } = await store.create({ ...input, suggestedByThreadId: 'chat-1' })
  assert.deepEqual([todo.userDoes, todo.suggestedByThreadId], [true, 'chat-1'])
  assert.equal((await store.update(todo.id, { userDoes: false })).todo.userDoes, undefined)
  assert.equal((await store.create(draft('Jotted down'))).todo.userDoes, undefined, 'left out unless set')
})

test("a checklist's items keep their dates: given with an offset, saved as instants, kept across a reload, and old steps read with none", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [storedTodo('old', { steps: [{ text: 'Pack', status: 'done' }, 'Book the car'] })] }))
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  assert.deepEqual((await store.list())[0].steps, [{ text: 'Pack', status: 'done' }, { text: 'Book the car', status: 'todo' }], 'saved before dates: none')

  const items = Array.from({ length: 12 }, (_, index) => ({ text: `Item ${String(index + 1)}`, dueAtIso: `2027-01-${String(index + 10)}T09:00:00+08:00` }))
  const { todo } = await store.create(parseNewTodo({ text: 'Get ready for Japan', userDoes: true, steps: items }))
  assert.equal(todo.steps.length, 12, 'a checklist keeps every item a goal needs, past the 8 a chat\'s steps took')
  assert.deepEqual(todo.steps[0], { text: 'Item 1', status: 'todo', dueAtIso: '2027-01-10T01:00:00.000Z' })
  assert.ok(MAX_TODO_STEPS >= 30)

  const moved = (await store.update(todo.id, { steps: parseTodoPatch({ steps: [{ text: 'Item 1', dueAtIso: '2027-01-11T09:00:00+08:00' }, { text: 'Item 2', dueAtIso: '' }] }).steps })).todo
  assert.deepEqual(moved.steps.slice(0, 3), [
    { text: 'Item 1', status: 'todo', dueAtIso: '2027-01-11T01:00:00.000Z' },
    { text: 'Item 2', status: 'todo' },
    { text: 'Item 3', status: 'todo', dueAtIso: '2027-01-12T01:00:00.000Z' },
  ], 'a new date replaces one, an empty one clears it, and the rest keep theirs')
  assert.deepEqual((await new TodoStore({ stateFilePath }).list()).find((entry) => entry.id === todo.id).steps, moved.steps, 'kept across a reload')
  assert.throws(() => parseNewTodo({ text: 'Trip', steps: [{ text: 'Book', dueAtIso: 'next week' }] }), (error) => error instanceof TodoInputError && /^steps\[0\]\.dueAtIso must be an ISO 8601 date-time/u.test(error.message))
})

test('Not yet: a time puts a task off and null brings it back; it goes once the task is done, starts or is queued, and a done or queued task is never put off', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const { todo } = await store.create(draft('Find newsletters you no longer read', { suggestedByThreadId: 'claude-everything' }))
  const off = await store.update(todo.id, parseTodoPatch({ snoozedUntilIso: '2026-12-21T09:00:00+08:00' }))
  assert.equal(off.todo.snoozedUntilIso, '2026-12-21T01:00:00.000Z', 'saved as an instant')
  assert.equal((await new TodoStore({ stateFilePath }).list())[0].snoozedUntilIso, '2026-12-21T01:00:00.000Z', 'kept across a reload')
  assert.equal((await store.update(todo.id, parseTodoPatch({ snoozedUntilIso: null }))).todo.snoozedUntilIso, undefined, 'null brings it back now')
  assert.throws(() => parseTodoPatch({ snoozedUntilIso: 'Monday' }), /snoozedUntilIso must be an ISO 8601 date-time with an offset/u)

  await store.update(todo.id, parseTodoPatch({ snoozedUntilIso: '2026-12-21T09:00:00+08:00' }))
  assert.equal((await store.update(todo.id, { threadId: 'claude-task' })).todo.snoozedUntilIso, undefined, 'started: it no longer waits on Jo')
  const { todo: mine } = await store.create(draft('Renew the domain'))
  await store.update(mine.id, parseTodoPatch({ snoozedUntilIso: '2026-12-21T09:00:00+08:00' }))
  assert.equal((await store.update(mine.id, { completed: true })).todo.snoozedUntilIso, undefined, 'done: Not yet is over')
  await assert.rejects(store.update(mine.id, parseTodoPatch({ snoozedUntilIso: '2026-12-21T09:00:00+08:00' })), (error) => error instanceof TodoInputError && /is done, so it can’t be put off/u.test(error.message))
  const reopened = await store.update(mine.id, parseTodoPatch({ completed: false, snoozedUntilIso: '2026-12-22T09:00:00+08:00' }))
  assert.equal(reopened.todo.snoozedUntilIso, '2026-12-22T01:00:00.000Z', 'brought back and put off in one change')
  assert.equal((await store.update(mine.id, { queued: { byThreadId: 'claude-everything', reason: null } })).todo.snoozedUntilIso, undefined, 'queued: its chat starts it')
  await assert.rejects(store.update(mine.id, parseTodoPatch({ snoozedUntilIso: '2026-12-21T09:00:00+08:00' })), /is queued/u)
})

test("dismissing a chat's idea marks it done by Jo, as Dismissed; bringing it back undoes that, and only an idea nobody started can be dismissed", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const { todo } = await store.create(draft('Compare ski passes', { suggestedByThreadId: 'claude-everything' }))
  const dismissed = await store.update(todo.id, parseTodoPatch({ dismissed: true }))
  assert.deepEqual([Boolean(dismissed.todo.completedAtIso), dismissed.todo.completedBy, dismissed.todo.dismissed], [true, { kind: 'user' }, true])
  assert.equal((await new TodoStore({ stateFilePath }).list())[0].dismissed, true, 'kept across a reload')
  const back = await store.update(todo.id, parseTodoPatch({ completed: false }))
  assert.deepEqual([back.todo.completedAtIso, back.todo.dismissed], [null, undefined], 'open again, no longer dismissed')
  assert.throws(() => parseTodoPatch({ dismissed: false }), /dismissed can only be true/u)
  const { todo: mine } = await store.create(draft('Renew the domain'))
  await assert.rejects(store.update(mine.id, parseTodoPatch({ dismissed: true })), /Only a chat’s idea that hasn’t started can be dismissed/u)
  await store.update(todo.id, { threadId: 'claude-task' })
  await assert.rejects(store.update(todo.id, parseTodoPatch({ dismissed: true })), /hasn’t started/u)
})

test('an idea Jo dismissed in the last 30 days counts as on his list: a chat adding it again gets it back, unchanged; older ones and other done tasks do not count', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  let now = Date.parse('2026-12-01T09:00:00.000Z')
  const store = new TodoStore({ stateFilePath, now: () => new Date(now) })
  const idea = (await store.create(draft('Compare ski passes', { suggestedByThreadId: 'claude-everything' }))).todo
  await store.update(idea.id, parseTodoPatch({ dismissed: true }))
  const ticked = (await store.create(draft('Pay the bill', { suggestedByThreadId: 'claude-everything' }))).todo
  await store.update(ticked.id, { completed: true })
  now += 29 * 24 * 3600_000
  const again = await store.createUnlessDuplicate(draft('compare  ski passes', { suggestedByThreadId: 'claude-everything' }), 'claude-everything')
  assert.deepEqual([again.duplicate, again.todo.id, again.todo.dismissed], [true, idea.id, true], 'the dismissed idea, as it was')
  assert.equal((await store.createUnlessDuplicate(draft('Pay the bill', { suggestedByThreadId: 'claude-everything' }))).duplicate, false, 'a task ticked off is no duplicate')
  now += 2 * 24 * 3600_000
  assert.equal((await store.createUnlessDuplicate(draft('Compare ski passes', { suggestedByThreadId: 'claude-everything' }))).duplicate, false, 'dismissed over 30 days ago: it may come back')
})

test("Jo's comments: stamped and kept in order, none ever dropped, a 51st refused, deleted only by their words; nothing else about the task changes", async (t) => {
  const { stateFilePath } = await scratchFile(t)
  const store = new TodoStore({ stateFilePath, now: tickingClock() })
  const { todo } = await store.create(draft('Compare ski passes', { suggestedByThreadId: 'claude-everything' }))
  const commented = await store.addComment(todo.id, "  Only Madarao, I'm not going to Nozawa  ")
  assert.deepEqual(commented.todo.comments, [{ text: "Only Madarao, I'm not going to Nozawa", atIso: at(1) }])
  assert.equal(commented.todo.updatedAtIso, todo.updatedAtIso, 'the row keeps its place: a comment tells no chat and changes no state')
  assert.equal((await store.addComment('nope', 'Hello')), null)
  assert.throws(() => store.addComment(todo.id, '   '), /The comment is empty/u)
  assert.throws(() => store.addComment(todo.id, 'x'.repeat(2001)), /longer than 2000 characters/u)
  for (let index = 1; index < 50; index += 1) await store.addComment(todo.id, `Comment ${String(index)}`)
  await assert.rejects(store.addComment(todo.id, 'One more'), /has 50 comments, the most a task keeps/u)
  const saved = (await new TodoStore({ stateFilePath }).list())[0]
  assert.equal(saved.comments.length, 50)
  assert.equal(saved.comments[0].text, "Only Madarao, I'm not going to Nozawa", 'the first is still there')
  await assert.rejects(store.deleteComment(todo.id, 0, 'Comment 1'), /changed while they were showing/u)
  const deleted = await store.deleteComment(todo.id, 0, "Only Madarao, I'm not going to Nozawa")
  assert.equal(deleted.todo.comments.length, 49)
  assert.equal(deleted.todo.comments[0].text, 'Comment 1')
})

test('to-dos saved before Not yet, dismissing and comments read as before; stored values that no longer fit are dropped', async (t) => {
  const { stateFilePath } = await scratchFile(t)
  await writeFile(stateFilePath, JSON.stringify({ todos: [
    storedTodo('old', { createdAtIso: at(0) }),
    storedTodo('done', { createdAtIso: at(1), completedAtIso: at(2), snoozedUntilIso: at(9), dismissed: true }),
    storedTodo('open', { createdAtIso: at(3), snoozedUntilIso: 'next week', dismissed: true, comments: [{ text: 'Keep it short', atIso: at(4) }, { text: '', atIso: at(5) }, { text: 'No time' }] }),
  ] }))
  const [open, done, old] = await new TodoStore({ stateFilePath }).list()
  assert.deepEqual([old.snoozedUntilIso, old.dismissed, old.comments], [undefined, undefined, undefined])
  assert.deepEqual([done.snoozedUntilIso, done.dismissed], [undefined, true], 'a done task is put off no more; it can be dismissed')
  assert.deepEqual([open.snoozedUntilIso, open.dismissed, open.comments], [undefined, undefined, [{ text: 'Keep it short', atIso: at(4) }]], 'no time that makes sense, no dismissal on an open task, each broken comment dropped alone')
})
