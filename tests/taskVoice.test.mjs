import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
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

const { TodoStore, createTodoTool, voiceRefusal, todoChatMessage, todoBriefParts, checkHostFolder, MAX_TODO_INSTRUCTIONS_LENGTH } = await loadModules(
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/taskVoice.ts',
  '../src/server/hostFolders.ts',
  '../src/utils/inboxTasks.ts',
)

const NOW = '2026-12-13T09:00:00.000Z'
const CHANNEL_CHAT = 'claude-11111111-1111-4111-8111-111111111111'

/** The two notes a channel's chat wrote in the live check on 13 Dec, as the task page showed them. */
const LIVE_NOTES = [
  "The user wants a two-sentence plain explanation of what a heat pump does, written to a new file heat-pump.md in this chat's folder, to read later. Write the file, list it with todo_update update and made (absolute path), then finish with todo_update complete, leaving it Ready for review (not review: …",
  "The user asked to delete heat-pump.md from this chat's folder (/Users/…). Delete only that file, check it…",
]
const LIVE_TITLE = 'Explain what a heat pump does in heat-pump.md'

/** Notes as Duet writes them, to the user, including ones that share words with tool arguments. */
const DUET_NOTES = [
  "Your Madarao stay runs 23 to 30 Jan after your flight lands in Tokyo, and Friday's Mac Mini review listed the car as still to book. Once you start, I'll compare winter cars and pickup points, and leave the booking to you.",
  'Your Google Health app stopped syncing on 10 Dec. Once you start, I’ll find why and get it running again; signing in on your phone is yours to do.',
  'The ICA appointment is Mon 14 Dec at 9:30 AM.',
  'MyRepublic bill: S$7.90, asked for by 17 Dec.',
  'You made a shortlist of three cars on Friday, and the headline rate is S$419. Review the two you liked before Monday; booking is yours.',
  'The user manual says your purifier takes the M filter. Once you start, I’ll find the cheapest pack of two; ordering it is yours.',
  'You asked how a heat pump works, to read later. Once you start, I’ll write a two-sentence explanation you can keep.',
]
const DUET_TITLES = [
  'Book the Nagano rental car',
  'Explain how a heat pump works',
  'Fix the missed runs of your daily email summaries',
  'Upgrade the build to Node.js 22',
  'Book the airport transfer on Booking.com',
  'Email the users who signed up in November',
]

async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-task-voice-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const folder = join(directory, 'check')
  await mkdir(folder)
  const store = new TodoStore({ stateFilePath: join(directory, 'codexui-todos.json'), now: () => new Date(NOW) })
  const started = []
  const tool = createTodoTool({
    store,
    publish() {},
    readThreadCwd: async () => folder,
    taskChats: {
      ready: async () => {},
      checkFolder: (cwd) => checkHostFolder(cwd),
      start: async (input) => {
        started.push(input)
        return { threadId: `claude-task-${String(started.length)}`, turnId: 'turn-task' }
      },
      send: async () => {},
      chatTitle: async (threadId) => (threadId === CHANNEL_CHAT ? 'CodexUI check' : ''),
    },
  })
  return { store, tool, started, folder }
}

test("the live check's notes and title are refused, with the fix named", () => {
  for (const note of LIVE_NOTES) {
    const refusal = voiceRefusal({ note })
    assert.match(refusal, /^Nothing was saved: the user reads a task's title, note and steps as written, and the note says "The user", about them rather than to them/u, note)
    assert.match(refusal, /Write the note to the user, as "your …": why it matters now, what you'll do and what stays theirs\. Put instructions for the task's chat in instructions\.$/u)
  }
  assert.match(voiceRefusal({ note: LIVE_NOTES[0] }), /the note says "The user", about them rather than to them, and names todo_update\./u)
  assert.match(voiceRefusal({ text: LIVE_TITLE }), /the title names a file, "heat-pump\.md"\. Write the title as their outcome in plain words, such as "Book the Nagano rental car", with no file names or paths\./u)
})

test('notes and titles written to the user pass, even where they share words with tool arguments', () => {
  for (const note of DUET_NOTES) assert.equal(voiceRefusal({ note }), '', note)
  for (const text of DUET_TITLES) assert.equal(voiceRefusal({ text }), '', text)
  assert.equal(voiceRefusal({ steps: ['Compare winter cars with snow tyres for 23 to 30 Jan', 'Book the car once you choose one and say yes'] }), '')
  assert.equal(voiceRefusal({ text: 42, note: null, steps: 'one' }), '', 'values that are not text are left to the parsers')
})

test('tool names, tool arguments, the third person and paths are each refused where the user reads them', () => {
  const cases = [
    [{ note: "Finish with mcp__codexui__todo_update complete once it is written." }, /the note names todo_update/u],
    [{ note: 'Post the draft with inbox_post for sign-off.' }, /the note names inbox_post/u],
    [{ note: 'Close it with review: false, since there is nothing to see.' }, /the note gives a tool argument, "review: false"/u],
    [{ note: 'List it with made: ["/tmp/x.md"] when done.' }, /the note gives a tool argument, "made: \["/u],
    [{ note: 'Set its `headline` as you go.' }, /the note gives a tool argument, "`headline`"/u],
    [{ note: "Keep the user's list tidy." }, /the note says "the user's"/u],
    [{ text: 'Clean up ~/Downloads' }, /the title has a file path/u],
    [{ text: 'Archive /Users/you/old-notes' }, /the title has a file path/u],
    [{ steps: ['Compare the cars', 'Ask the user which one to book'] }, /step 2 says "the user"/u],
  ]
  for (const [words, problem] of cases) {
    const refusal = voiceRefusal(words)
    assert.match(refusal, problem, JSON.stringify(words))
    assert.match(refusal, /Put instructions for the task's chat in instructions\.$/u)
  }
})

test('add, start and update refuse such words and save nothing; start makes no chat', async (t) => {
  const { store, tool, started } = await setUp(t)
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'add', text: LIVE_TITLE, note: 'Your heat pump note.' }), /the title names a file/u)
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'start', text: 'Explain how a heat pump works', note: LIVE_NOTES[0] }, 'turn-1'), /the note says "The user"/u)
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'start', here: true, text: 'Delete the heat pump note', note: LIVE_NOTES[1] }, 'turn-1'), /the note says "The user"/u)
  assert.deepEqual(await store.list(), [])
  assert.deepEqual(started, [])

  await tool.run(CHANNEL_CHAT, { action: 'add', text: 'Explain how a heat pump works', note: DUET_NOTES[6] })
  const [todo] = await store.list()
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'update', todoId: todo.id, note: LIVE_NOTES[1] }), /the note says "The user"/u)
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'update', todoId: todo.id, steps: ['Write it with todo_update'] }), /step 1 names todo_update/u)
  assert.equal((await store.list())[0].note, DUET_NOTES[6], 'the refused update changed nothing')
})

test("instructions reach the task's chat after the user's part of the brief, and never the part the user reads", async (t) => {
  const { store, tool, started, folder } = await setUp(t)
  const instructions = 'Write it to heat-pump.md in this folder and list it with made. Finish with complete, leaving it for review.'
  await tool.run(CHANNEL_CHAT, { action: 'start', text: 'Explain how a heat pump works', note: DUET_NOTES[6], instructions }, 'turn-1')
  const [todo] = await store.list()
  assert.equal(todo.instructions, instructions)
  assert.equal(started.length, 1)
  assert.equal(started[0].cwd, folder)
  assert.equal(started[0].message, todoChatMessage(todo, (threadId) => (threadId === CHANNEL_CHAT ? 'CodexUI check' : '')))
  assert.match(started[0].message, new RegExp(`^Explain how a heat pump works\\n\\n${DUET_NOTES[6]}\\n\\nResources:\\n- \\[CodexUI check\\]\\(#/thread/${CHANNEL_CHAT}\\)\\n\\nInstructions:\\n${instructions.replace(/[.]/gu, '\\.')}\\n\\nThis task is the user's, and you run it\\.`, 'u'))

  const { shown, told } = todoBriefParts(todo)
  assert.doesNotMatch(shown, /heat-pump\.md|Instructions/u, 'the part the user reads, and edits before a start from the page, leaves them out')
  assert.match(told, /^Instructions:\nWrite it to heat-pump\.md/u)
  assert.equal(todoChatMessage(todo), `${shown}\n\n${told}`)

  const listed = JSON.parse(await tool.run(CHANNEL_CHAT, { action: 'list' }))
  assert.equal(listed.todos[0].instructions, instructions, 'list shows a chat the instructions it left')
})

test('instructions can be added with add, changed or cleared with update, and are refused past their limit rather than cut', async (t) => {
  const { store, tool } = await setUp(t)
  await tool.run(CHANNEL_CHAT, { action: 'add', text: 'Delete the heat pump note', note: 'You’ve read it. Once you start, I’ll delete that one file and nothing else.', instructions: 'Delete only heat-pump.md.' })
  const [todo] = await store.list()
  assert.equal(todo.instructions, 'Delete only heat-pump.md.')
  assert.match(await tool.run(CHANNEL_CHAT, { action: 'update', todoId: todo.id, instructions: '  Delete only heat-pump.md, then finish with complete and review: false.  ' }), /^Updated/u)
  assert.equal((await store.list())[0].instructions, 'Delete only heat-pump.md, then finish with complete and review: false.', 'instructions may name tools and arguments: only the chat reads them')
  await tool.run(CHANNEL_CHAT, { action: 'update', todoId: todo.id, instructions: '' })
  assert.equal('instructions' in (await store.list())[0], false, 'an empty string clears them')
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'update', todoId: todo.id, instructions: 'x'.repeat(MAX_TODO_INSTRUCTIONS_LENGTH + 1) }), /instructions are longer than 4000 characters/u)
  await assert.rejects(tool.run(CHANNEL_CHAT, { action: 'add', text: 'Another', instructions: 7 }), /instructions must be a string/u)
})

test('no page that shows a task reads its instructions: only the brief does', async () => {
  const roots = ['../src/components/content/tasks/', '../src/components/content/inbox/', '../src/components/content/chat/']
  const offenders = []
  for (const root of roots) {
    const directory = fileURLToPath(new URL(root, import.meta.url))
    for (const name of await readdir(directory)) {
      if (!/\.(?:vue|ts)$/u.test(name)) continue
      const source = await readFile(join(directory, name), 'utf8')
      // A read of the field: `todo.instructions`, `item?.instructions`, or `{ instructions }` taken apart.
      if (/\.instructions\b|\{[^}]*\binstructions\b[^}]*\}\s*=/u.test(source)) offenders.push(`${root}${name}`)
    }
  }
  assert.deepEqual(offenders, [], 'a page names instructions; show a task the way the user reads it (todoBriefParts().shown)')
})

test("no answer of todo_update describes the user's list, a task's state or clearing it, which replies would echo", async (t) => {
  const { store, tool } = await setUp(t)
  const answers = []
  const run = async (args, threadId = CHANNEL_CHAT) => {
    const answer = await tool.run(threadId, args, 'turn-1')
    answers.push(answer)
    return answer
  }
  await run({ action: 'add', text: 'Explain how a heat pump works', note: DUET_NOTES[6] })
  await run({ action: 'add', text: 'Explain how a heat pump works' })
  await run({ action: 'add', text: 'Book the lodge dinner', queue: true, queueReason: 'once the car is booked' })
  await run({ action: 'add', text: 'Pay the MyRepublic bill', userDoes: true, separate: true })
  await run({ action: 'start', text: 'Compare ski passes', here: true, separate: true })
  const here = (await store.list()).find((todo) => todo.text === 'Compare ski passes')
  await run({ action: 'complete', todoId: here.id })
  await run({ action: 'complete', todoId: here.id, review: false })
  await run({ action: 'complete', todoId: here.id })
  await run({ action: 'reopen', todoId: here.id })
  await run({ action: 'start', text: 'Delete the heat pump note', note: 'Once you start, I’ll delete that one file and nothing else.', separate: true })
  const started = (await store.list()).find((todo) => todo.text === 'Delete the heat pump note')
  await run({ action: 'complete' }, started.threadId)
  await run({ action: 'update', todoId: started.id, headline: 'Deleted heat-pump.md' })
  await run({ action: 'delete', todoId: started.id })
  assert.equal(answers.length, 13)
  for (const answer of answers) {
    assert.doesNotMatch(answer, /Ready for review|Tasks list|the user's list|open tasks|clear|sees it as|waits there/iu, answer)
  }
  assert.match(answers[10], /^Finished "Delete the heat pump note" for the user to look over\. Lead your reply with what's ready/u)
  assert.match(answers[10], /Now reply with the result itself in plain words\.$/u, 'it asks for the result, right before the reply is written')
})

test('starting a suggested task by id briefs its chat with its instructions, or with new ones given as it starts', async (t) => {
  const { store, tool, started } = await setUp(t)
  await tool.run(CHANNEL_CHAT, { action: 'add', text: 'Explain how a heat pump works', note: DUET_NOTES[6], instructions: 'Write it to heat-pump.md.' })
  await tool.run(CHANNEL_CHAT, { action: 'add', text: 'Delete the heat pump note', note: 'Once you start, I’ll delete that one file and nothing else.', instructions: 'Delete only heat-pump.md.' })
  const byText = new Map((await store.list()).map((todo) => [todo.text, todo]))
  await tool.run(CHANNEL_CHAT, { action: 'start', todoId: byText.get('Explain how a heat pump works').id }, 'turn-1')
  assert.match(started[0].message, /\n\nInstructions:\nWrite it to heat-pump\.md\.\n\n/u, 'the instructions it was added with')
  await tool.run(CHANNEL_CHAT, { action: 'start', todoId: byText.get('Delete the heat pump note').id, instructions: 'Delete only heat-pump.md, then check it is gone.' }, 'turn-1')
  assert.match(started[1].message, /\n\nInstructions:\nDelete only heat-pump\.md, then check it is gone\.\n\n/u, 'new ones given as it starts')
  assert.doesNotMatch(started[1].message, /Delete only heat-pump\.md\.\n/u)
  assert.equal((await store.list()).find((todo) => todo.text === 'Delete the heat pump note').instructions, 'Delete only heat-pump.md, then check it is gone.')
})
