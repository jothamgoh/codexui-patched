import assert from 'node:assert/strict'
import { appendFile, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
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

const { firstPlainSentence, replySummary } = await loadModule('../src/utils/notificationText.ts')
const {
  codexTurnOutcome,
  createThreadOutcomeReader,
  createThreadOutcomeRoute,
  LruCache,
  parseThreadOutcomeIds,
  readTranscriptOutcome,
} = await loadModule('../src/server/threadOutcomes.ts')

async function tempDir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'codexui-outcomes-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/**
 * Writes Claude Code transcripts the way the CLI does: one entry per line, each linked to the one
 * before, with bookkeeping lines (last-prompt, cost-state) that are not part of the conversation.
 */
function transcript() {
  const lines = []
  let parent = null
  let clock = Date.UTC(2026, 11, 12, 8, 0, 0)
  let messages = 0
  let tools = 0
  const add = (entry) => {
    const uuid = `entry-${String(lines.length).padStart(4, '0')}`
    clock += 60_000
    lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, uuid, timestamp: new Date(clock).toISOString(), ...entry }))
    parent = uuid
    return uuid
  }
  const assistant = (content, stopReason, model = 'claude-opus-5-5', extra = {}) => add({
    type: 'assistant',
    message: { id: `msg_${String(++messages)}`, role: 'assistant', model, stop_reason: stopReason, content },
    ...extra,
  })
  return {
    prompt: (text) => add({ type: 'user', message: { role: 'user', content: text } }),
    reply: (text) => assistant([{ type: 'text', text }], 'end_turn'),
    /** A message that ends in a tool call: Claude carries on once the tool answers. */
    toolCall: (text = '') => {
      const id = `toolu_${String(++tools)}`
      assistant([...(text ? [{ type: 'text', text }] : []), { type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }], 'tool_use')
      return id
    },
    toolResult: (id, output = 'ok') => add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] } }),
    interrupt: () => add({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    apiError: (text) => assistant([{ type: 'text', text }], 'stop_sequence', '<synthetic>', { isApiErrorMessage: true }),
    synthetic: (text) => assistant([{ type: 'text', text }], 'stop_sequence', '<synthetic>'),
    /** Continues from an earlier entry, as rewinding a conversation in Claude Code does. */
    branchFrom: (uuid) => { parent = uuid },
    bookkeeping: () => {
      lines.push(JSON.stringify({ type: 'last-prompt', lastPrompt: 'x', sessionId: 's' }))
      lines.push(JSON.stringify({ type: 'cost-state', costUSD: 1 }))
    },
    raw: (line) => lines.push(line),
    toString: () => `${lines.join('\n')}\n`,
  }
}

async function writeTranscript(directory, name, chat) {
  const path = join(directory, `${name}.jsonl`)
  await writeFile(path, chat.toString())
  return path
}

// --- Summaries ---------------------------------------------------------------------

test('a reply is summed up by its first sentence or two, as plain text', () => {
  assert.equal(replySummary('Done. Pull request **#112** is open on `chore/audit`. Nothing is merged.'), 'Done. Pull request #112 is open on chore/audit.')
  assert.equal(replySummary('The load is now **1.45**. That figure is the one-minute average.'), 'The load is now 1.45. That figure is the one-minute average.', 'a decimal point is not a full stop')
  assert.equal(replySummary('Use a tool, e.g. the [Bash tool](https://x.test), etc. for that. Then commit.'), 'Use a tool, e.g. the Bash tool, etc. for that. Then commit.', 'abbreviations and links')
  assert.equal(replySummary('Fixed! Tap **update** in the game, or reload?'), 'Fixed! Tap update in the game, or reload?')
  assert.equal(replySummary(`It works. Then ${'more words and '.repeat(14)}the end.`), 'It works.', 'a second sentence that does not fit is left out')
})

test('headings, labels, code and tables are not the summary', () => {
  assert.equal(replySummary('# Job radar\n\n3 new roles today: 1 to apply for.\n\n| Role | Score |\n|---|---|\n| SA | 74 |'), '3 new roles today: 1 to apply for.')
  assert.equal(replySummary('I cut AGENTS.md to 4 KB.\n\n**What changed**\n\n- Moved the server notes'), 'I cut AGENTS.md to 4 KB.', 'a bold label is not a sentence')
  assert.equal(replySummary('**1. Chrome leftovers**\nChrome leaves a copy behind each time. I cleaned them up.'), 'Chrome leaves a copy behind each time. I cleaned them up.', 'a label line before a line break')
  assert.equal(replySummary('```sh\nnpm test\n```\n\nAll 59 tests pass.'), 'All 59 tests pass.')
  assert.equal(replySummary('Here is what changed:\n\n- fixed the login bug\n- added a test'), 'Here is what changed: fixed the login bug', 'a lead-in takes the line after it')
  assert.equal(replySummary("Here's what's left.\n\n**1. Broken things.** I left these alone."), "Here's what's left. 1. Broken things.", 'a number leads its sentence')
  assert.equal(replySummary('SMOKE OK, BLOCKED'), 'SMOKE OK, BLOCKED', 'a reply that is only a label still says it')
  assert.equal(replySummary('```js\nconsole.log(1)\n```'), 'console.log(1)', 'a reply with no prose is flattened')
  assert.equal(replySummary(':::writing{id="a"}\nThe draft is ready.\n:::'), 'The draft is ready.')
})

test('a long sentence is cut at a word, to 200 characters at most', () => {
  const summary = replySummary(`What happened: ${'the drive moved and macOS blocked background jobs, '.repeat(8)}so I fixed it.`)
  assert.ok(summary.length <= 200, String(summary.length))
  assert.match(summary, /\w…$/u, 'cut after a whole word, not after a comma')
  assert.equal(replySummary('One two three four five six', 16), 'One two three…')
})

// --- Claude transcripts --------------------------------------------------------------

test("a transcript's outcome is the final reply of its newest finished turn", async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Fix the login bug')
  const tool = chat.toolCall('Let me run the tests first.')
  chat.toolResult(tool)
  chat.reply('Fixed the **login bug**. The token now refreshes before it expires.\n\n## Details\n\nMore text.')
  chat.bookkeeping()
  const { outcome, bytesRead } = await readTranscriptOutcome(await writeTranscript(directory, 'done', chat))
  assert.deepEqual(outcome, { body: 'Fixed the login bug. The token now refreshes before it expires.', completedAt: '2026-12-12T08:04:00.000Z' })
  assert.ok(bytesRead < 64 * 1024)
})

test('an interrupted, failed or unfinished last turn gives way to the turn before it', async (t) => {
  const directory = await tempDir(t)
  const base = () => {
    const chat = transcript()
    chat.prompt('First question')
    chat.reply('The first answer.')
    chat.prompt('Second question')
    return chat
  }
  const interrupted = base()
  interrupted.toolCall('Checking.')
  interrupted.interrupt()
  interrupted.synthetic('No response requested.')
  const failed = base()
  failed.apiError("You've hit your 5-hour limit · resets 3:40am")
  const running = base()
  running.toolResult(running.toolCall('Now let me run the build.'), 'building')
  const steered = base()
  steered.toolCall('Looking.')
  for (const [name, chat] of Object.entries({ interrupted, failed, running, steered })) {
    const { outcome } = await readTranscriptOutcome(await writeTranscript(directory, name, chat))
    assert.equal(outcome?.body, 'The first answer.', name)
  }
})

test('a turn whose last words were only NO_REPLY gives way to the reply before it', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Write me a birthday toast')
  chat.reply('Started it. Your toast is on its way.')
  chat.prompt('[Task] “Write a birthday toast” finished a reply (task td1, chat claude-t1):\nYour toast is ready.\n(The user sees this note as a card. If you have nothing to add, reply with only NO_REPLY.)')
  const tool = chat.toolCall('Let me look at the task.')
  chat.toolResult(tool)
  chat.reply('`NO_REPLY`.')
  chat.bookkeeping()
  const { outcome } = await readTranscriptOutcome(await writeTranscript(directory, 'silent', chat))
  assert.equal(outcome?.body, 'Started it. Your toast is on its way.', "neither NO_REPLY nor the words before it in that reply are the chat's last reply")
})

test('a transcript without a finished turn has no outcome', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Only question')
  chat.toolCall('Starting.')
  chat.interrupt()
  chat.bookkeeping()
  assert.deepEqual(await readTranscriptOutcome(await writeTranscript(directory, 'none', chat)), { outcome: null, bytesRead: (await stat(join(directory, 'none.jsonl'))).size })
  assert.equal((await readTranscriptOutcome(await writeTranscript(directory, 'empty', transcript()))).outcome, null)
  const promptOnly = transcript()
  promptOnly.prompt('Hello')
  assert.equal((await readTranscriptOutcome(await writeTranscript(directory, 'prompt', promptOnly))).outcome, null)
})

test('the walk follows the conversation, not the file: a rewound branch and side chains are skipped', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Question')
  const kept = chat.reply('The answer that stays.')
  chat.prompt('A question later rewound')
  chat.reply('An answer on the abandoned branch.')
  chat.raw(JSON.stringify({ type: 'assistant', uuid: 'side', parentUuid: kept, isSidechain: true, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'A helper said this.' }] } }))
  chat.branchFrom(kept)
  chat.prompt('The question asked instead')
  chat.toolCall('Thinking about it.')
  const { outcome } = await readTranscriptOutcome(await writeTranscript(directory, 'branch', chat))
  assert.equal(outcome?.body, 'The answer that stays.')
})

test('a rolled-back chat ends where it was rolled back to', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('One')
  const first = chat.reply('Reply one.')
  chat.prompt('Two')
  chat.reply('Reply two.')
  const path = await writeTranscript(directory, 'rolled', chat)
  assert.equal((await readTranscriptOutcome(path)).outcome?.body, 'Reply two.')
  assert.equal((await readTranscriptOutcome(path, { endUuid: first })).outcome?.body, 'Reply one.')
  assert.equal((await readTranscriptOutcome(path, { endUuid: 'missing' })).outcome, null)
})

test('slash-command output and half-written lines are not prompts or replies', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Summarise the logs')
  chat.reply('The logs are clean.')
  chat.prompt('<local-command-stdout>Set effort level to max</local-command-stdout>')
  chat.raw('{"type":"assistant","uuid":"partial","message":{"content":[{"type":"text","text":"Half')
  const { outcome } = await readTranscriptOutcome(await writeTranscript(directory, 'command', chat))
  assert.equal(outcome?.body, 'The logs are clean.')
})

test('a large transcript is read from its end only', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Build the report')
  const tool = chat.toolCall('Reading the data.')
  chat.toolResult(tool, 'x'.repeat(12 * 1024 * 1024))
  chat.reply('The report is ready.')
  const path = await writeTranscript(directory, 'large', chat)
  const { outcome, bytesRead } = await readTranscriptOutcome(path)
  assert.equal(outcome?.body, 'The report is ready.')
  assert.equal(bytesRead, 64 * 1024, 'only the first read of a 12 MB file')

  // The newest turn has a 3 MB tool output and never finished: reads grow until the turn before.
  chat.prompt('Now chart it')
  chat.toolResult(chat.toolCall('Charting.'), 'y'.repeat(3 * 1024 * 1024))
  const grown = await readTranscriptOutcome(await writeTranscript(directory, 'grown', chat))
  assert.equal(grown.outcome?.body, 'The report is ready.')
  assert.ok(grown.bytesRead > 3 * 1024 * 1024 && grown.bytesRead < 8 * 1024 * 1024, String(grown.bytesRead))

  const capped = await readTranscriptOutcome(join(directory, 'grown.jsonl'), { maxBytes: 1024 * 1024 })
  assert.deepEqual(capped, { outcome: null, bytesRead: 1024 * 1024 }, 'a reply further back than the cap is not looked for')
})

// --- Codex chats ----------------------------------------------------------------------

const codexTurn = (id, status, text, completedAt = 1_800_000_000) => ({
  id, status, itemsView: 'summary', completedAt,
  items: [{ type: 'userMessage', id: `${id}-u`, content: [] }, ...(text ? [{ type: 'agentMessage', id: `${id}-a`, phase: 'final_answer', text }] : [])],
})

test("a Codex turn's outcome is its final answer, once it completed", () => {
  assert.deepEqual(codexTurnOutcome(codexTurn('t1', 'completed', 'Tailscale is on. I ran `tailscale up`.')), { body: 'Tailscale is on. I ran tailscale up.', completedAt: new Date(1_800_000_000_000).toISOString() })
  assert.equal(codexTurnOutcome(codexTurn('t2', 'interrupted', 'Partial.')), null)
  assert.equal(codexTurnOutcome(codexTurn('t3', 'failed', '')), null)
  assert.equal(codexTurnOutcome(codexTurn('t4', 'completed', '')), null, 'a turn that said nothing')
  assert.equal(codexTurnOutcome(codexTurn('t5', 'completed', 'NO_REPLY')), null, 'a turn that said only NO_REPLY')
})

function fakeCodex(turnsByThread) {
  const calls = []
  const rpc = async (method, params) => {
    calls.push({ method, ...params })
    assert.equal(method, 'thread/turns/list')
    const turns = turnsByThread[params.threadId]
    if (!turns) throw new Error('thread not found')
    const start = params.cursor ? Number(params.cursor) : 0
    const page = turns.slice(start, start + params.limit)
    const data = params.itemsView === 'notLoaded' ? page.map((turn) => ({ ...turn, items: [], itemsView: 'notLoaded' })) : page
    return { data, nextCursor: start + params.limit < turns.length ? String(start + params.limit) : null }
  }
  return { calls, rpc }
}

test('a Codex chat is read from its turn summaries, newest first, and kept until its newest turn changes', async () => {
  const threads = {
    'codex-a': [codexTurn('a3', 'interrupted', ''), codexTurn('a2', 'failed', ''), codexTurn('a1', 'completed', 'Fixed and restarted the bot.')],
    'codex-old': [...Array.from({ length: 10 }, (_, index) => codexTurn(`o${String(index)}`, 'interrupted', '')), codexTurn('o-done', 'completed', 'Too far back.')],
  }
  const codex = fakeCodex(threads)
  const reader = createThreadOutcomeReader({ locateClaudeTranscript: async () => null, codexRpc: codex.rpc })
  assert.deepEqual(await reader.read(['codex-a', 'codex-old', 'codex-missing']), {
    'codex-a': { body: 'Fixed and restarted the bot.', completedAt: new Date(1_800_000_000_000).toISOString() },
  }, 'turns that did not finish are skipped; ten unfinished turns end the search; an unknown chat is left out')
  assert.ok(codex.calls.filter((call) => call.threadId === 'codex-old' && call.itemsView === 'summary').length <= 2, 'at most two pages')

  codex.calls.length = 0
  await reader.read(['codex-a'])
  assert.deepEqual(codex.calls.map((call) => call.itemsView), ['notLoaded'], 'unchanged: one cheap look at the newest turn')

  threads['codex-a'].unshift(codexTurn('a4', 'completed', 'Now it also restarts on boot.', 1_800_000_100))
  codex.calls.length = 0
  assert.equal((await reader.read(['codex-a']))['codex-a'].body, 'Now it also restarts on boot.')
  assert.deepEqual(codex.calls.map((call) => call.itemsView), ['notLoaded', 'summary'])
})

// --- The reader -----------------------------------------------------------------------

test('Claude outcomes are kept by transcript path, change time and size', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Question')
  chat.reply('Answer AAAA.')
  const path = await writeTranscript(directory, 'cached', chat)
  const changedAt = new Date('2026-12-12T09:00:00.000Z')
  await utimes(path, changedAt, changedAt)
  let located = 0
  const reader = createThreadOutcomeReader({
    locateClaudeTranscript: async (threadId) => {
      located += 1
      return threadId === 'claude-cached' ? { path, endUuid: null } : null
    },
    codexRpc: async () => { throw new Error('no Codex here') },
  })
  assert.equal((await reader.read(['claude-cached']))['claude-cached'].body, 'Answer AAAA.')

  // Same size and change time but other text: the kept answer proves the file was not read again.
  await writeFile(path, chat.toString().replace('AAAA', 'BBBB'))
  await utimes(path, changedAt, changedAt)
  assert.equal((await reader.read(['claude-cached']))['claude-cached'].body, 'Answer AAAA.')

  await appendFile(path, `${JSON.stringify({ type: 'cost-state', costUSD: 2 })}\n`)
  assert.equal((await reader.read(['claude-cached']))['claude-cached'].body, 'Answer BBBB.', 'a grown file is read again')
  assert.equal(located, 3)
})

test('the cache holds a bounded number of chats, forgetting the least recently used', () => {
  const cache = new LruCache(2)
  cache.set('a', 1)
  cache.set('b', 2)
  assert.equal(cache.get('a'), 1, 'reading a keeps it')
  cache.set('c', 3)
  assert.deepEqual([cache.get('a'), cache.get('b'), cache.get('c'), cache.size], [1, undefined, 3, 2])
})

test('a chat that cannot be read is left out, never failing the others', async (t) => {
  const directory = await tempDir(t)
  const chat = transcript()
  chat.prompt('Question')
  chat.reply('The good answer.')
  const good = await writeTranscript(directory, 'good', chat)
  const reader = createThreadOutcomeReader({
    locateClaudeTranscript: async (threadId) => {
      if (threadId === 'claude-throws') throw new Error('store unreadable')
      if (threadId === 'claude-gone') return { path: join(directory, 'deleted.jsonl'), endUuid: null }
      if (threadId === 'claude-slow') return new Promise(() => {})
      return threadId === 'claude-good' ? { path: good, endUuid: null } : null
    },
    codexRpc: async () => { throw new Error('app-server is down') },
    timeoutMs: 50,
  })
  const ids = ['claude-throws', 'claude-gone', 'claude-slow', 'claude-unknown', 'codex-down', 'claude-good']
  assert.deepEqual(Object.keys(await reader.read(ids)), ['claude-good'])
})

// --- The route ------------------------------------------------------------------------

test('ids lists up to 40 distinct chats; malformed ids are left out like unknown ones', () => {
  assert.deepEqual(parseThreadOutcomeIds('claude-a, 019a-b ,claude-a,,'), { threadIds: ['claude-a', '019a-b'] })
  assert.deepEqual(parseThreadOutcomeIds('claude-../../etc/passwd,ok_1,a b,'), { threadIds: ['ok_1'] })
  assert.match(parseThreadOutcomeIds(null).error, /ids is required/u)
  assert.match(parseThreadOutcomeIds(' , ').error, /ids is required/u)
  const many = Array.from({ length: 41 }, (_, index) => `chat-${String(index)}`)
  assert.match(parseThreadOutcomeIds(many.join(',')).error, /at most 40/u)
  assert.equal(parseThreadOutcomeIds(many.slice(0, 40).join(',')).threadIds.length, 40)
})

test('GET /codex-api/thread-outcomes answers { data: { outcomes } } and refuses a bad id list', async (t) => {
  const asked = []
  const route = createThreadOutcomeRoute({
    read: async (threadIds) => {
      asked.push(threadIds)
      return { 'claude-a': { body: 'Fixed it.', completedAt: '2026-12-12T08:00:00.000Z' } }
    },
  })
  const server = createServer((req, res) => {
    route(req, res, new URL(req.url, 'http://localhost')).then((handled) => {
      if (handled) return
      res.statusCode = 404
      res.end(JSON.stringify({ unhandled: true }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${String(server.address().port)}`

  const ok = await fetch(`${base}/codex-api/thread-outcomes?ids=claude-a,codex-b`)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await ok.json(), { data: { outcomes: { 'claude-a': { body: 'Fixed it.', completedAt: '2026-12-12T08:00:00.000Z' } } } })
  assert.deepEqual(asked, [['claude-a', 'codex-b']])

  for (const query of ['', '?ids=', `?ids=${Array.from({ length: 41 }, (_, index) => `c${String(index)}`).join(',')}`]) {
    const refused = await fetch(`${base}/codex-api/thread-outcomes${query}`)
    assert.equal(refused.status, 400, query)
    assert.ok((await refused.json()).error)
  }
  assert.equal(asked.length, 1, 'a refused list reads nothing')
  assert.equal((await fetch(`${base}/codex-api/thread-outcomes?ids=a`, { method: 'POST' })).status, 404, 'only GET')
})

test("a task's line from its reply is the first plain sentence: headings, labels and code skipped, list markers dropped", () => {
  assert.equal(firstPlainSentence('## Job radar, Mon 14 Dec\n\n**New today**\n\n- Six new roles came in overnight. Two fit your brief.\n- One closes Friday.'), 'Six new roles came in overnight.')
  assert.equal(firstPlainSentence('# Daily todo\n\nYour list for the rest of Saturday is ready. It starts with the travel insurance deal.'), 'Your list for the rest of Saturday is ready.')
  assert.equal(firstPlainSentence("Here's what's ready:\n\n1. Your unsubscribe reply to Citibank is ready to send."), "Here's what's ready: Your unsubscribe reply to Citibank is ready to send.", 'a lead-in takes the sentence after it')
  assert.equal(firstPlainSentence('```\nnpm test\n```\n\nAll 1,300 tests pass, e.g. the task ones. Nothing else changed.'), 'All 1,300 tests pass, e.g. the task ones.')
  assert.equal(firstPlainSentence('| a | b |\n|---|---|\n| 1 | 2 |'), '', 'a table is no sentence')
  assert.equal(firstPlainSentence('Six new roles came in\novernight. Two fit your brief.'), 'Six new roles came in overnight.', 'a sentence broken over two lines stays one')
  assert.equal(firstPlainSentence(`The ${'very '.repeat(60)}long sentence.`).length <= 160, true)
})
