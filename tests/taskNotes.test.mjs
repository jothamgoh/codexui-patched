import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  TASK_NOTE_EXCERPT_LENGTH,
  parseChatMail,
  parseTaskNote,
  taskNoteExcerpt,
  taskNoteText,
  taskNoteTitle,
  inboxReplyText,
  parseTaskMessage,
  taskMessageText,
} = await loadModules('../src/utils/taskNotes.ts', '../src/utils/chatMail.ts', '../src/utils/inbox.ts', '../src/utils/taskMessages.ts')

const TODO = '6f1c2a9e-0b7d-4c55-9a43-2f8e1d0c7b61'
const CHAT = 'claude-0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'

test('a note reads as the brief describes it', () => {
  assert.equal(
    taskNoteText({ event: 'finished', todoId: TODO, title: 'Book the Nagano rental car', chatId: CHAT, excerpt: 'Booked a 4WD at Iiyama station.\nPickup 23 Jan, 10:00.' }),
    `[Task] “Book the Nagano rental car” finished a reply (task ${TODO}, chat ${CHAT}):\nBooked a 4WD at Iiyama station.\nPickup 23 Jan, 10:00.`,
  )
  assert.equal(
    taskNoteText({ event: 'failed', todoId: TODO, title: 'Book the Nagano rental car', chatId: CHAT, excerpt: 'Claude stopped with an error.' }),
    `[Task] “Book the Nagano rental car” stopped with an error (task ${TODO}, chat ${CHAT}):\nClaude stopped with an error.`,
  )
  assert.equal(taskNoteText({ event: 'done', todoId: TODO, title: 'Book the Nagano rental car', chatId: '', excerpt: '' }), `[Task] “Book the Nagano rental car” was marked done (task ${TODO}).`)
  assert.equal(taskNoteText({ event: 'deleted', todoId: TODO, title: 'Book the Nagano rental car', chatId: '', excerpt: '' }), `[Task] “Book the Nagano rental car” was deleted (task ${TODO}).`)
})

test('every note reads back as it was written', () => {
  const notes = [
    { event: 'finished', todoId: TODO, title: 'Book the Nagano rental car', chatId: CHAT, excerpt: 'Booked it.' },
    { event: 'finished', todoId: TODO, title: 'Reply finished with no text', chatId: '019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8', excerpt: '' },
    { event: 'failed', todoId: TODO, title: 'Fix the (flaky) build: step “2”', chatId: CHAT, excerpt: 'Error: rate limit (429)\nRetry later.' },
    { event: 'done', todoId: TODO, title: 'Say “hi” finished a reply (task x) to Ana', chatId: '', excerpt: '' },
    { event: 'deleted', todoId: TODO, title: '[Inbox] look-alike: “quotes”', chatId: '', excerpt: '' },
    { event: 'finished', todoId: TODO, title: taskNoteTitle('Line one\n  line two\t'), chatId: CHAT, excerpt: taskNoteExcerpt('First paragraph.\r\n\r\n\r\nSecond, with [Task] “inside” (task y).\n\n- a list  \n- of things') },
  ]
  for (const note of notes) {
    assert.deepEqual(parseTaskNote(taskNoteText(note)), note, taskNoteText(note))
    assert.deepEqual(parseChatMail(taskNoteText(note)), [{ kind: 'task', note }])
  }
})

test('titles stay on one line and excerpts stay short and free of blank lines', () => {
  assert.equal(taskNoteTitle('  Book\nthe   car '), 'Book the car')
  assert.equal(taskNoteTitle('x'.repeat(130)), `${'x'.repeat(119)}…`)
  assert.equal(taskNoteExcerpt('One.\n\n\nTwo.\r\n\r\nThree.   \n'), 'One.\nTwo.\nThree.')

  const long = Array.from({ length: 200 }, (_, index) => `word${String(index)}`).join(' ')
  const excerpt = taskNoteExcerpt(long)
  assert.ok(excerpt.length <= TASK_NOTE_EXCERPT_LENGTH, String(excerpt.length))
  assert.ok(excerpt.endsWith('…'))
  assert.ok(long.startsWith(excerpt.slice(0, -1)), 'cut at a word')
  assert.match(excerpt, /word\d+…$/u)
  assert.equal(taskNoteExcerpt('y'.repeat(700)).length, TASK_NOTE_EXCERPT_LENGTH, 'a single long word is cut where it must be')
})

test('one message mixing inbox answers and task notes reads back part by part, in order', () => {
  const answer = inboxReplyText({
    id: 'ibx_0123456789ab',
    kind: 'review',
    title: 'Add dark mode toggle',
    status: 'resolved',
    resolution: { verdict: 'changes', choice: '', comment: 'Rename it.\n\nThen ship.', resolvedAtIso: '' },
  })
  const finished = { event: 'finished', todoId: TODO, title: 'Book the Nagano rental car', chatId: CHAT, excerpt: 'Booked it.\nConfirmation 123.' }
  const done = { event: 'done', todoId: TODO, title: 'Book the Nagano rental car', chatId: '', excerpt: '' }
  const message = [taskNoteText(finished), answer, taskNoteText(done)].join('\n\n')
  assert.deepEqual(parseChatMail(message), [
    { kind: 'task', note: finished },
    { kind: 'inbox', reply: { headline: 'Changes requested on your review “Add dark mode toggle” (card ibx_0123456789ab):', cardId: 'ibx_0123456789ab', comment: 'Rename it.\n\nThen ship.' } },
    { kind: 'task', note: done },
  ])
})

test('anything else is not mail, so it shows as written', () => {
  assert.deepEqual(parseChatMail('Approved, thanks'), [])
  assert.deepEqual(parseChatMail('[Task] remind me to book the car'), [], 'a [Task] the user typed is theirs')
  assert.deepEqual(parseChatMail(`[Inbox] Read your note “x” (card ibx_0123456789ab).\n\n[Task] not a note`), [])
  assert.equal(parseTaskNote(`[Task] “Book it” was marked done (task ${TODO}) and more.`), null)
  assert.equal(parseTaskNote(`[Task] “Book it” exploded (task ${TODO}).`), null)
})

test('a message for a task chat names its sender, a channel or a chat, and reads back as written', () => {
  const fromChannel = { from: { kind: 'channel', name: 'Everything' }, text: 'Also check whether the policy covers the rental car excess.' }
  assert.equal(taskMessageText(fromChannel), '[From channel “Everything”] Also check whether the policy covers the rental car excess.')
  assert.deepEqual(parseTaskMessage(taskMessageText(fromChannel)), fromChannel)
  const fromChat = { from: { kind: 'chat', name: 'Fix the build' }, text: 'Two things:\n\n1. Skip the flaky test.\n2. Rerun.' }
  assert.deepEqual(parseChatMail(taskMessageText(fromChat)), [{ kind: 'message', message: fromChat }], 'blank lines inside a message stay in it')

  assert.equal(
    taskMessageText({ from: { kind: 'chat', name: '  Say “hi”\n to Ana  ' + 'x'.repeat(100) }, text: ' Hi ' }),
    `[From chat “Say "hi" to Ana ${'x'.repeat(63)}…”] Hi`,
    'a name stays on one line, without curly quotes, cut short',
  )
  assert.equal(parseTaskMessage('[From channel “Travel” Hello'), null)
  assert.equal(parseTaskMessage('From channel “Travel”] Hello'), null)
  assert.deepEqual(parseChatMail('[From someone “Travel”] Hello'), [], 'anything else shows as typed')
})

test('a message for a task chat that waited with inbox answers and task notes reads back part by part', () => {
  const finished = { event: 'finished', todoId: TODO, title: 'Book the Nagano rental car', chatId: CHAT, excerpt: 'Booked it.' }
  const message = { from: { kind: 'channel', name: 'Travel' }, text: 'Prefer a 4WD.\nAnd snow chains.' }
  const answer = inboxReplyText({ id: 'ibx_0123456789ab', kind: 'fyi', title: 'Lift passes', status: 'resolved', resolution: { verdict: 'ack', choice: '', comment: 'Thanks.', resolvedAtIso: '' } })
  const text = [taskNoteText(finished), taskMessageText(message), answer].join('\n\n')
  assert.deepEqual(parseChatMail(text).map((part) => part.kind), ['task', 'message', 'inbox'])
  assert.deepEqual(parseChatMail(text)[1], { kind: 'message', message })
  assert.deepEqual(parseChatMail([taskMessageText(message), taskNoteText(finished)].join('\n\n')).map((part) => part.kind), ['message', 'task'])
})
