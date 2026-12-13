import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, so they share one copy of each class, as they do in the server. */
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

const { createLocalImageRoute, createMadeReader, createMadeRoutes, madePlanOfChannel, madePlanOfTodo, MAX_CHANNEL_CHATS, openMadePreview, MadePreviewError, repeatRunChats, sharedChats } = await loadModules(
  '../src/server/madeFiles.ts',
  '../src/server/madeRoutes.ts',
)

const SANDBOX = "default-src 'none'; sandbox"
const SECONDS = Date.parse('2026-12-12T09:00:00.000Z') / 1000
const add = (path) => ({ path, kind: { type: 'add' }, diff: '' })
const update = (path, movePath = null) => ({ path, kind: { type: 'update', move_path: movePath }, diff: '@@ -1 +1 @@\n-a\n+b\n' })
const remove = (path) => ({ path, kind: { type: 'delete' }, diff: '' })
const fileChange = (status, changes) => ({ type: 'fileChange', id: `item-${String(Math.random())}`, status, changes })
const turn = (index, items) => ({ id: `turn-${String(index)}`, status: 'completed', startedAt: SECONDS + index * 60 - 30, completedAt: SECONDS + index * 60, items })

async function write(path, content) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

/** A folder for the test, removed after it, with HOME put back if the test moved it. */
async function scratch(t) {
  const base = await mkdtemp(join(tmpdir(), 'codexui-made-'))
  const home = process.env.HOME
  t.after(async () => {
    process.env.HOME = home
    await rm(base, { recursive: true, force: true })
  })
  return base
}

/** A thread/read stand-in over threads by id; counts the reads that ask for turns. */
function fakeChats(threads) {
  const fullReads = []
  return {
    threads,
    fullReads,
    readThread: async (threadId, includeTurns) => {
      const thread = threads[threadId]
      if (!thread) throw new Error(`thread ${threadId} not found`)
      if (includeTurns) fullReads.push(threadId)
      return { thread: includeTurns ? thread : { ...thread, turns: [] } }
    },
  }
}

async function listen(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return `http://127.0.0.1:${String(server.address().port)}`
}

/** The made routes over HTTP, as the bridge mounts them. */
async function serveMade(t, options) {
  const routes = createMadeRoutes(options)
  return listen(t, (req, res) => {
    routes(req, res, new URL(req.url, 'http://localhost')).then((handled) => {
      if (!handled) res.writeHead(404).end('not a made route')
    }, (error) => res.writeHead(500).end(String(error)))
  })
}

const headersOf = (response) => ({
  type: response.headers.get('content-type'),
  csp: response.headers.get('content-security-policy'),
  nosniff: response.headers.get('x-content-type-options'),
  disposition: response.headers.get('content-disposition'),
})

/** A project a task's chat wrote into, with every kind of file the checks care about. */
async function projectFixture(t) {
  const base = await scratch(t)
  const project = join(base, 'project')
  const outside = join(base, 'outside')
  const files = {
    'report.md': '# Report\n\n<script>alert(1)</script>\n',
    'page.html': "<html><body><script>fetch('/codex-api/todos')</script></body></html>",
    'app.ts': 'export const answer = 42\n',
    'chart.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>',
    'brief.pdf': '%PDF-1.4\n%fake\n',
    'data.md': Buffer.from('looks like text\0but is not'),
    'big.md': 'a'.repeat(1024 * 1024 + 1),
    'notes.unknown': 'no preview for this type',
    '.env.local': 'TOKEN=not-a-real-token\n',
    'keys/prod.pem': 'not a real key\n',
    '.ssh/config': 'Host example\n',
    'node_modules/pkg/index.js': 'module.exports = 1\n',
    'package-lock.json': '{}\n',
    'out.tmp': 'scratch\n',
    'final.md': '# Moved here\n',
  }
  for (const [name, content] of Object.entries(files)) await write(join(project, name), content)
  await write(join(outside, 'secret.md'), 'outside the project\n')
  await write(join(project, 'huge.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await truncate(join(project, 'huge.png'), 15 * 1024 * 1024 + 1)
  await mkdir(join(project, 'folder.md'))
  execFileSync('mkfifo', [join(project, 'pipe.md')])
  await symlink(join(outside, 'secret.md'), join(project, 'escape.md'))
  await symlink(join(project, 'report.md'), join(project, 'inside-link.md'))
  await symlink(join(project, '.env.local'), join(project, 'env-link.md'))
  await symlink(join(project, 'keys/prod.pem'), join(project, 'deploy.md'))

  const made = [
    'report.md', 'page.html', 'chart.png', 'logo.svg', 'brief.pdf', 'data.md', 'big.md', 'huge.png', 'notes.unknown',
    'folder.md', 'pipe.md', 'escape.md', 'inside-link.md', 'env-link.md', 'deploy.md', 'gone.md',
    '.env.local', 'keys/prod.pem', '.ssh/config', 'node_modules/pkg/index.js', 'package-lock.json', 'out.tmp',
  ]
  const thread = {
    id: 'claude-task-chat',
    cwd: project,
    updatedAt: 100,
    status: { type: 'idle' },
    turns: [
      // Claude writes absolute paths; Codex may name them from the chat's folder.
      turn(1, [
        fileChange('completed', made.map((name) => add(join(project, name)))),
        fileChange('completed', [update('app.ts'), add('../outside/secret.md'), add('/Users/you/Desktop/summary.md'), add('/Users/you/.config/tool.md')]),
        fileChange('failed', [add(join(project, 'failed.md'))]),
        fileChange('inProgress', [add(join(project, 'pending.md'))]),
      ]),
      turn(2, [fileChange('completed', [add('draft.md'), update('draft.md', 'final.md'), add('scratch.md'), remove('scratch.md'), update('report.md')])]),
    ],
  }
  return { base, project, outside, thread }
}

test('a chat\'s list: files it made, then files it changed; moves followed, deletes and failed writes left out, and junk and secrets skipped', async (t) => {
  const { base, project, thread } = await projectFixture(t)
  const chats = fakeChats({ 'claude-task-chat': thread })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'codex-home', 'worktrees') })
  const entries = await reader.entries(madePlanOfTodo({ id: 'todo-1', threadId: 'claude-task-chat', cwd: project }))
  const items = entries.map((entry) => entry.item)
  const byLabel = Object.fromEntries(items.map((item) => [item.label, item]))

  assert.deepEqual(items.filter((item) => item.kind === 'made').map((item) => item.label).slice(0, 3), ['report.md', 'final.md', 'summary.md'], 'newest write first, within a turn too')
  assert.deepEqual(items.filter((item) => item.kind === 'made').map((item) => item.label).sort(), [
    'big.md', 'brief.pdf', 'chart.png', 'data.md', 'deploy.md', 'env-link.md', 'escape.md', 'final.md', 'folder.md', 'gone.md',
    'huge.png', 'inside-link.md', 'logo.svg', 'notes.unknown', 'page.html', 'pipe.md', 'report.md', 'summary.md',
  ])
  assert.deepEqual(items.filter((item) => item.kind === 'changed').map((item) => item.label), ['app.ts'], 'changed files come last')
  assert.deepEqual(byLabel['app.ts'], {
    id: byLabel['app.ts'].id,
    kind: 'changed',
    label: 'app.ts',
    path: join(project, 'app.ts'),
    threadId: 'claude-task-chat',
    todoId: 'todo-1',
    atIso: '2026-12-12T09:01:00.000Z',
    preview: 'code',
  })
  assert.equal(byLabel['final.md'].atIso, '2026-12-12T09:02:00.000Z')
  assert.equal(byLabel['report.md'].kind, 'made', 'a file the chat made and then edited stays made')
  assert.deepEqual(
    Object.fromEntries(['report.md', 'page.html', 'chart.png', 'logo.svg', 'brief.pdf', 'notes.unknown', 'summary.md'].map((label) => [label, byLabel[label].preview])),
    { 'report.md': 'markdown', 'page.html': 'html', 'chart.png': 'image', 'logo.svg': 'svg', 'brief.pdf': 'pdf', 'notes.unknown': null, 'summary.md': null },
    'a file outside the task\'s folders is listed without a preview',
  )
  assert.match(byLabel['report.md'].id, /^[0-9a-f]{24}$/u)
  const again = (await reader.entries(madePlanOfTodo({ id: 'todo-1', threadId: 'claude-task-chat', cwd: project }))).map((entry) => entry.item.id)
  assert.deepEqual(again, items.map((item) => item.id), 'ids are stable')
})

test('a chat is read again only when it changes, and every time while it is replying', async (t) => {
  const { base, project, thread } = await projectFixture(t)
  const chats = fakeChats({ 'claude-task-chat': thread })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const sources = { chats: [{ threadId: 'claude-task-chat', folders: [project] }], declared: [] }
  await reader.entries(sources)
  await reader.entries(sources)
  assert.equal(chats.fullReads.length, 1)
  thread.updatedAt = 101
  thread.turns.push(turn(3, [fileChange('completed', [add(join(project, 'later.md'))])]))
  assert.equal((await reader.entries(sources))[0].item.label, 'later.md')
  assert.equal(chats.fullReads.length, 2)
  thread.status = { type: 'active' }
  await reader.entries(sources)
  await reader.entries(sources)
  assert.equal(chats.fullReads.length, 4)
})

test('previews by id: text as text/plain, images by type, SVG and text sandboxed, PDFs downloaded, all never sniffed', async (t) => {
  const { base, project, thread } = await projectFixture(t)
  const chats = fakeChats({ 'claude-task-chat': thread })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const todos = { 'todo-1': { id: 'todo-1', threadId: 'claude-task-chat', cwd: project }, 'todo-plain': { id: 'todo-plain', threadId: null, cwd: null } }
  const origin = await serveMade(t, { reader, todoPlan: async (id) => (todos[id] ? madePlanOfTodo(todos[id]) : null), channelPlan: async () => null })
  const items = (await (await fetch(`${origin}/codex-api/made?todo=todo-1`)).json()).data.items
  const preview = (label) => fetch(`${origin}/codex-api/made/preview?todo=todo-1&item=${items.find((item) => item.label === label).id}`)

  for (const [label, type] of [['report.md', 'text/plain; charset=utf-8'], ['page.html', 'text/plain; charset=utf-8'], ['app.ts', 'text/plain; charset=utf-8'], ['inside-link.md', 'text/plain; charset=utf-8']]) {
    const response = await preview(label)
    assert.equal(response.status, 200, label)
    assert.deepEqual(headersOf(response), { type, csp: SANDBOX, nosniff: 'nosniff', disposition: null }, label)
  }
  assert.equal(await (await preview('page.html')).text(), "<html><body><script>fetch('/codex-api/todos')</script></body></html>")
  assert.equal(await (await preview('inside-link.md')).text(), '# Report\n\n<script>alert(1)</script>\n', 'a link inside the folder is followed')

  const png = await preview('chart.png')
  assert.deepEqual([png.status, headersOf(png)], [200, { type: 'image/png', csp: null, nosniff: 'nosniff', disposition: null }])
  assert.deepEqual([...new Uint8Array(await png.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const svg = await preview('logo.svg')
  assert.deepEqual([svg.status, headersOf(svg)], [200, { type: 'image/svg+xml', csp: SANDBOX, nosniff: 'nosniff', disposition: null }])
  const pdf = await preview('brief.pdf')
  assert.deepEqual([pdf.status, headersOf(pdf)], [200, { type: 'application/pdf', csp: SANDBOX, nosniff: 'nosniff', disposition: 'attachment; filename="brief.pdf"; filename*=UTF-8\'\'brief.pdf' }])
  const head = await fetch(`${origin}/codex-api/made/preview?todo=todo-1&item=${items.find((item) => item.label === 'logo.svg').id}`, { method: 'HEAD' })
  assert.deepEqual([head.status, head.headers.get('content-security-policy'), await head.text()], [200, SANDBOX, ''])

  const refused = {}
  for (const label of ['escape.md', 'env-link.md', 'deploy.md', 'folder.md', 'pipe.md', 'big.md', 'huge.png', 'data.md', 'notes.unknown', 'gone.md', 'summary.md']) {
    const response = await preview(label)
    await response.body?.cancel()
    refused[label] = response.status
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8', label)
  }
  assert.deepEqual(refused, {
    'escape.md': 403, // a link out of the task's folder
    'env-link.md': 403, // a link to a hidden secret
    'deploy.md': 403, // a link to a key
    'folder.md': 403, // a folder with a file's name
    'pipe.md': 403, // a pipe: refused without blocking
    'big.md': 413, // text over 1 MB
    'huge.png': 413, // an image over 15 MB
    'data.md': 415, // binary under a text name
    'notes.unknown': 415, // no preview for the type
    'gone.md': 404, // listed, then removed
    'summary.md': 404, // outside the task's folders, and not there
  })
})

test('the preview takes ids only: no path, no other task\'s file, and nothing outside the task\'s folders', async (t) => {
  const { base, project, outside, thread } = await projectFixture(t)
  const other = { id: 'other-chat', cwd: outside, updatedAt: 1, status: { type: 'idle' }, turns: [turn(1, [fileChange('completed', [add(join(outside, 'secret.md'))])])] }
  const chats = fakeChats({ 'claude-task-chat': thread, 'other-chat': other })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const todos = { 'todo-1': { id: 'todo-1', threadId: 'claude-task-chat', cwd: project }, 'todo-2': { id: 'todo-2', threadId: 'other-chat', cwd: outside }, 'todo-plain': { id: 'todo-plain', threadId: null, cwd: null } }
  const origin = await serveMade(t, { reader, todoPlan: async (id) => (todos[id] ? madePlanOfTodo(todos[id]) : null), channelPlan: async (id) => (id === 'everything' ? { chats: [], declared: [] } : null) })
  const get = async (query, init) => {
    const response = await fetch(`${origin}/codex-api/made${query}`, init)
    const json = response.headers.get('content-type')?.startsWith('application/json')
    return [response.status, json ? await response.json() : await response.text()]
  }

  const otherItem = (await get('?todo=todo-2'))[1].data.items[0]
  assert.equal(otherItem.label, 'secret.md')
  assert.deepEqual((await get(`/preview?todo=todo-1&item=${otherItem.id}`))[0], 404, "another task's file is not in this task's list")
  assert.deepEqual(await get(`/preview?todo=todo-2&item=${otherItem.id}`), [200, 'outside the project\n'], 'it is in its own')
  for (const item of ['../../outside/secret.md', encodeURIComponent(join(outside, 'secret.md')), '']) {
    assert.deepEqual(await get(`/preview?todo=todo-1&item=${item}`), [404, { error: 'That file is not in the list.' }], item)
  }
  assert.deepEqual(await get(`/preview?todo=todo-1&path=${encodeURIComponent(join(project, 'report.md'))}`), [404, { error: 'That file is not in the list.' }], 'a path parameter means nothing')
  assert.deepEqual(await get('?todo=missing'), [404, { error: 'There is no such task.' }])
  assert.deepEqual(await get('?todo=todo-plain'), [200, { data: { items: [] } }], 'a task without a chat made nothing yet')
  assert.deepEqual(await get('?channel=everything'), [200, { data: { items: [] } }], 'a channel whose chats made nothing lists nothing')
  assert.deepEqual(await get('?channel=gone'), [404, { error: 'There is no such channel.' }])
  assert.equal((await get(''))[0], 400)
  assert.equal((await get('?todo=todo-1&channel=everything'))[0], 400)
  assert.equal((await get('?todo=todo-1', { method: 'POST' }))[0], 405)

  // Lower down, the check itself: a path that climbs out of its root is refused even if listed.
  const climbing = { item: { id: 'x', kind: 'made', label: 'secret.md', path: join(project, '..', 'outside', 'secret.md'), threadId: 'c', atIso: null, preview: 'markdown' }, roots: [project] }
  await assert.rejects(openMadePreview(climbing), (error) => error instanceof MadePreviewError && error.status === 403)
})

test("a chat's own list: its files only, previewed by id from its folders, for the cards under its replies", async (t) => {
  const { base, project, outside, thread } = await projectFixture(t)
  const other = { id: 'other-chat', cwd: outside, updatedAt: 1, status: { type: 'idle' }, turns: [turn(1, [fileChange('completed', [add(join(outside, 'secret.md'))])])] }
  const chats = fakeChats({ 'claude-task-chat': thread, 'other-chat': other })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const origin = await serveMade(t, { reader, todoPlan: async () => null, channelPlan: async () => null })
  const list = async (query) => {
    const response = await fetch(`${origin}/codex-api/made${query}`)
    return [response.status, await response.json()]
  }

  const [status, { data }] = await list('?thread=claude-task-chat')
  assert.equal(status, 200)
  const byLabel = Object.fromEntries(data.items.map((item) => [item.label, item]))
  assert.deepEqual(['report.md', 'page.html', 'chart.png', 'app.ts'].map((label) => [byLabel[label].kind, byLabel[label].preview]),
    [['made', 'markdown'], ['made', 'html'], ['made', 'image'], ['changed', 'code']])
  assert.equal(byLabel['summary.md'].preview, null, "a file outside the chat's folder has no preview")
  assert.equal(byLabel['.env.local'], undefined, 'secrets are not listed')
  const page = data.items.find((item) => item.label === 'page.html')
  const preview = await fetch(`${origin}/codex-api/made/preview?thread=claude-task-chat&item=${page.id}`)
  assert.equal(preview.status, 200)
  assert.equal(preview.headers.get('content-type'), 'text/plain; charset=utf-8', 'a page arrives as text, never as a page of this origin')
  assert.equal(preview.headers.get('content-security-policy'), "default-src 'none'; sandbox")

  const otherItem = (await list('?thread=other-chat'))[1].data.items[0]
  assert.equal((await fetch(`${origin}/codex-api/made/preview?thread=claude-task-chat&item=${otherItem.id}`)).status, 404, "another chat's file is not in this chat's list")
  assert.deepEqual(await list('?thread=no-such-chat'), [200, { data: { items: [] } }], 'a chat that cannot be read made nothing')
  assert.equal((await list('?thread=claude-task-chat&todo=todo-1'))[0], 400, 'one scope at a time')
  assert.equal((await list(`?thread=${'x'.repeat(201)}`))[0], 400)
})

test("a channel lists its own chat's files and its tasks' lists; a file two chats wrote is listed once", async (t) => {
  const { base, project, thread } = await projectFixture(t)
  const channelChat = { id: 'channel-chat', cwd: project, updatedAt: 5, status: { type: 'idle' }, turns: [turn(5, [fileChange('completed', [update(join(project, 'final.md')), add(join(project, 'plan.md'))])])] }
  const otherChat = { id: 'other-task-chat', cwd: project, updatedAt: 5, status: { type: 'idle' }, turns: [turn(6, [fileChange('completed', [add(join(project, 'elsewhere.md'))])])] }
  const chats = fakeChats({ 'claude-task-chat': thread, 'channel-chat': channelChat, 'other-task-chat': otherChat })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const work = { id: 'ch_work', threadId: 'channel-chat', cwd: project }
  const todos = [
    { id: 'todo-work', channelId: 'ch_work', threadId: 'claude-task-chat', cwd: project, updatedAtIso: '2026-12-12T09:00:00.000Z' },
    { id: 'todo-other', channelId: 'ch_other', threadId: 'other-task-chat', cwd: project, updatedAtIso: '2026-12-12T09:05:00.000Z' },
    { id: 'todo-everything', threadId: null, cwd: null, updatedAtIso: '2026-12-12T09:06:00.000Z', made: [{ label: 'Live site', detail: null, link: { kind: 'url', target: 'https://example.com/' }, atIso: '2026-12-12T09:06:00.000Z', byThreadId: 'everything-chat' }] },
  ]
  const origin = await serveMade(t, {
    reader,
    todoPlan: async () => null,
    channelPlan: async (id) => (id === 'ch_work' ? madePlanOfChannel(work, todos) : id === 'everything' ? madePlanOfChannel({ id: 'everything', threadId: null, cwd: project }, todos) : null),
  })
  const list = async (id) => (await (await fetch(`${origin}/codex-api/made?channel=${id}`)).json()).data.items

  const items = await list('ch_work')
  assert.deepEqual([items[0].label, items[0].kind, items[0].threadId, items[0].todoId], ['plan.md', 'made', 'channel-chat', null], "the channel's own chat's files belong to no task")
  assert.deepEqual(items.filter((item) => item.label === 'final.md').map((item) => [item.kind, item.threadId, item.todoId]), [['made', 'claude-task-chat', 'todo-work']], 'listed once, as made by the task chat, though the channel chat edited it later')
  assert.equal(items.some((item) => item.label === 'elsewhere.md' || item.url), false, "another channel's tasks are not in it")
  const everything = await list('everything')
  assert.deepEqual(['elsewhere.md', 'final.md', 'https://example.com/'].map((key) => everything.some((item) => item.label === key || item.url === key)), [true, true, true], "Everything's list has every task's")
  assert.equal((await fetch(`${origin}/codex-api/made?channel=ch_gone`)).status, 404)

  // A channel with many tasks reads its own chat and the chats of the tasks changed most recently.
  const many = Array.from({ length: MAX_CHANNEL_CHATS + 5 }, (_, index) => ({ id: `todo-${String(index)}`, channelId: 'ch_work', threadId: `chat-${String(index)}`, cwd: null, updatedAtIso: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() }))
  const plan = madePlanOfChannel(work, [...many, { ...many[0], id: 'todo-same-chat', threadId: 'channel-chat' }])
  assert.equal(plan.chats.length, MAX_CHANNEL_CHATS)
  assert.deepEqual(plan.chats.slice(0, 3).map((source) => [source.threadId, source.todoId]), [['channel-chat', undefined], [`chat-${String(MAX_CHANNEL_CHATS + 4)}`, `todo-${String(MAX_CHANNEL_CHATS + 4)}`], [`chat-${String(MAX_CHANNEL_CHATS + 3)}`, `todo-${String(MAX_CHANNEL_CHATS + 3)}`]], 'its own chat once, then the newest tasks')
})

test("a task worked on in a chat that does other work lists only what it listed as made, never that chat's files or changed files", async (t) => {
  const { base, project, thread } = await projectFixture(t)
  // The coordinator works in the project: it writes briefs and edits code for other work while the task is open.
  const coordinator = {
    id: 'coordinator', cwd: project, updatedAt: 9, status: { type: 'idle' },
    turns: [
      turn(1, [fileChange('completed', [add(join(project, 'ROUND-BRIEF.md')), update(join(project, 'app.ts'))])]),
      turn(2, [fileChange('completed', [add(join(project, 'CHANNEL-HIERARCHY.md')), update(join(project, 'final.md'))])]),
    ],
  }
  const chats = fakeChats({ 'claude-task-chat': thread, coordinator, 'pair-chat': { ...coordinator, id: 'pair-chat' }, 'channel-chat': { ...coordinator, id: 'channel-chat' } })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const result = { label: 'Show more under Recent', detail: 'Markdown, 2 lines', link: { kind: 'file', target: join(project, 'report.md') }, atIso: '2026-12-12T10:00:00.000Z', byThreadId: 'coordinator' }
  const here = { id: 'todo-here', channelId: 'ch_work', threadId: 'coordinator', runHere: true, cwd: null, updatedAtIso: '2026-12-12T10:00:00.000Z', made: [result] }
  const plain = { id: 'todo-here-plain', channelId: 'ch_work', threadId: 'coordinator', runHere: true, cwd: null, updatedAtIso: '2026-12-12T09:00:00.000Z' }
  const own = { id: 'todo-own', channelId: 'ch_work', threadId: 'claude-task-chat', cwd: project, updatedAtIso: '2026-12-12T08:00:00.000Z' }
  const pairs = [{ id: 'todo-a', threadId: 'pair-chat', cwd: project }, { id: 'todo-b', threadId: 'pair-chat', cwd: project }]
  const inChannelChat = { id: 'todo-c', threadId: 'channel-chat', cwd: project }
  const channels = [{ id: 'ch_work', threadId: 'channel-chat', cwd: project }]
  const todos = [here, plain, own, ...pairs, inChannelChat]
  const shared = sharedChats(todos, channels)
  assert.deepEqual([...shared].sort(), ['channel-chat', 'coordinator', 'pair-chat'], 'worked on here, two tasks in one chat, a task in a channel\'s chat')

  const todoById = Object.fromEntries(todos.map((todo) => [todo.id, todo]))
  const origin = await serveMade(t, {
    reader,
    todoPlan: async (id) => (todoById[id] ? madePlanOfTodo(todoById[id], [], shared) : null),
    channelPlan: async (id) => (id === 'ch_work' ? madePlanOfChannel(channels[0], todos, new Map(), shared) : null),
  })
  const list = async (query) => (await (await fetch(`${origin}/codex-api/made?${query}`)).json()).data.items

  const items = await list('todo=todo-here')
  assert.deepEqual(items.map((item) => [item.label, item.kind, item.detail, item.threadId]), [['Show more under Recent', 'made', 'Markdown, 2 lines', 'coordinator']],
    "only what it listed: none of the coordinator's briefs or code, and no Changed files")
  assert.equal(items[0].preview, 'markdown', "the coordinator's folder still counts for what it listed")
  const preview = await fetch(`${origin}/codex-api/made/preview?todo=todo-here&item=${items[0].id}`)
  assert.deepEqual([preview.status, await preview.text()], [200, '# Report\n\n<script>alert(1)</script>\n'])
  assert.deepEqual(await list('todo=todo-here-plain'), [], 'a task worked on here that listed nothing made nothing')
  assert.equal(chats.fullReads.includes('coordinator'), false, "the coordinator's replies are never read for a task worked on in it")
  assert.equal(madePlanOfTodo(here).chats.length, 0, 'worked on here holds without the shared chats too')

  for (const id of ['todo-a', 'todo-b', 'todo-c']) assert.deepEqual(await list(`todo=${id}`), [], `${id}: its chat holds other work`)
  const ownItems = await list('todo=todo-own')
  assert.equal(ownItems.some((item) => item.label === 'ROUND-BRIEF.md'), false)
  assert.deepEqual(ownItems.filter((item) => item.kind === 'changed').map((item) => item.label), ['app.ts'], 'a task with its own chat keeps its files and Changed files')

  const channelItems = await list('channel=ch_work')
  assert.equal(channelItems.some((item) => item.todoId === 'todo-here' && item.label !== 'Show more under Recent'), false, "in the channel's list too")
  assert.equal(channelItems.some((item) => item.label === 'CHANNEL-HIERARCHY.md' && item.todoId === null), true, "the channel's own chat still lists its files as its own")
})

test('what chats listed joins a task\'s list: named as listed, previewed only under the task\'s folders, asked of the chat that made it', async (t) => {
  const { base, project, outside, thread } = await projectFixture(t)
  await write(join(project, 'renders', 'cars.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await write(join(project, 'renders', 'cars.pdf'), '%PDF-1.4\n%fake\n')
  await write(join(base, 'chat-folder', 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const chatThread = { ...thread, cwd: join(base, 'chat-folder') }
  const chats = fakeChats({ 'claude-task-chat': chatThread })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const listed = (target, fields = {}) => ({ label: null, detail: null, link: { kind: target.startsWith('http') ? 'url' : 'file', target }, atIso: '2026-12-12T10:00:00.000Z', byThreadId: 'claude-task-chat', ...fields })
  const todo = {
    id: 'todo-1',
    threadId: 'claude-task-chat',
    cwd: project,
    made: [
      listed(join(project, 'renders', 'cars.png'), { label: 'Car comparison chart', detail: 'Rendered from the prices' }),
      listed(join(project, 'report.md'), { label: 'The report, as listed', atIso: '2026-12-12T08:00:00.000Z' }),
      listed('https://cars.example.com/plan', { detail: 'Live on Vercel', byThreadId: 'follower-chat' }),
      listed(join(base, 'chat-folder', 'shot.png')),
      listed(join(outside, 'secret.md')),
      listed(join(project, '.env.local')),
      listed(join(project, 'keys', 'prod.pem')),
      listed(join(project, 'renders', 'cars.pdf'), { byThreadId: null }),
    ],
  }
  const origin = await serveMade(t, { reader, todoPlan: async (id) => (id === 'todo-1' ? madePlanOfTodo(todo) : null), channelPlan: async () => null })
  const items = (await (await fetch(`${origin}/codex-api/made?todo=todo-1`)).json()).data.items
  const byLabel = Object.fromEntries(items.map((item) => [item.label, item]))

  assert.deepEqual(byLabel['Car comparison chart'], {
    id: byLabel['Car comparison chart'].id,
    kind: 'made',
    label: 'Car comparison chart',
    path: join(project, 'renders', 'cars.png'),
    detail: 'Rendered from the prices',
    threadId: 'claude-task-chat',
    todoId: 'todo-1',
    atIso: '2026-12-12T10:00:00.000Z',
    preview: 'image',
  })
  assert.deepEqual(byLabel['cars.example.com'], {
    id: byLabel['cars.example.com'].id,
    kind: 'made',
    label: 'cars.example.com',
    path: '',
    url: 'https://cars.example.com/plan',
    detail: 'Live on Vercel',
    threadId: 'claude-task-chat',
    todoId: 'todo-1',
    atIso: '2026-12-12T10:00:00.000Z',
    preview: null,
  }, "a page another chat listed is asked of the task's chat")
  assert.equal(byLabel['cars.pdf'].threadId, 'claude-task-chat', 'listed by nobody known: asked of the task\'s chat')
  assert.deepEqual(items.filter((item) => item.path === join(project, 'report.md')).map((item) => item.label), ['The report, as listed'], 'a file a chat wrote and listed is listed once, as listed')
  assert.equal(byLabel['The report, as listed'].preview, 'markdown')
  assert.equal(byLabel['shot.png'].preview, 'image', "the task's chat's own folder counts")
  assert.equal(byLabel['secret.md'].preview, null, "outside the task's folders: listed, never previewed")
  assert.equal(items.some((item) => ['.env.local', 'prod.pem'].includes(item.label)), false, 'hidden and secret-looking files are never listed')
  assert.deepEqual(items.slice(0, 2).map((item) => item.atIso), ['2026-12-12T10:00:00.000Z', '2026-12-12T10:00:00.000Z'], 'newest first')

  const preview = (label) => fetch(`${origin}/codex-api/made/preview?todo=todo-1&item=${byLabel[label].id}`)
  assert.deepEqual([(await preview('Car comparison chart')).status, (await preview('shot.png')).headers.get('content-type')], [200, 'image/png'])
  const page = await preview('cars.example.com')
  assert.deepEqual([page.status, await page.json()], [415, { error: 'This is a page online: open it instead.' }])
  assert.equal((await preview('secret.md')).status, 403)
  const again = (await (await fetch(`${origin}/codex-api/made?todo=todo-1`)).json()).data.items.map((item) => item.id)
  assert.deepEqual(again, items.map((item) => item.id), 'ids are stable')
})

test("a task's list has the files of the chats its repeats ran in, newest first", async (t) => {
  const { base, project } = await projectFixture(t)
  const run = (id, name, minute) => ({ id, cwd: project, updatedAt: minute, status: { type: 'idle' }, turns: [turn(minute, [fileChange('completed', [add(join(project, name))])])] })
  const chats = fakeChats({ 'run-1': run('run-1', 'monday.md', 1), 'run-2': run('run-2', 'tuesday.md', 2), 'run-3': run('run-3', 'wednesday.md', 3) })
  const schedule = (id, owner) => ({ id, owner })
  const runOf = (scheduleId, threadId) => ({ scheduleId, threadId })
  const snapshot = {
    schedules: [schedule('s-task', { kind: 'task', todoId: 'todo-daily' }), schedule('s-check', { kind: 'checkIn', channelId: 'everything' })],
    runs: [runOf('s-task', 'run-1'), runOf('s-check', 'channel-chat'), runOf('s-task', null), runOf('s-task', 'run-2'), runOf('s-task', 'run-2'), runOf('s-task', 'run-3')],
  }
  const runChats = repeatRunChats(snapshot)
  assert.deepEqual([...runChats], [['todo-daily', ['run-3', 'run-2', 'run-1']]], 'task repeats only, each chat once, newest first')
  assert.deepEqual(repeatRunChats(null), new Map())

  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: join(base, 'worktrees') })
  const daily = { id: 'todo-daily', threadId: 'run-3', cwd: project }
  const entries = await reader.entries(madePlanOfTodo(daily, runChats.get('todo-daily')))
  assert.deepEqual(entries.map((entry) => [entry.item.label, entry.item.threadId, entry.item.todoId]), [
    ['wednesday.md', 'run-3', 'todo-daily'], ['tuesday.md', 'run-2', 'todo-daily'], ['monday.md', 'run-1', 'todo-daily'],
  ])
  assert.deepEqual(madePlanOfTodo(daily, Array.from({ length: 20 }, (_, index) => `old-${String(index)}`)).chats.length, 9, 'its chat and the newest 8 runs')
})

test('worktrees under CODEX_HOME preview, though a chat folder inside ~/.codex or ~/.claude is no root', async (t) => {
  const base = await scratch(t)
  const home = join(base, 'home')
  process.env.HOME = home
  const worktrees = join(home, '.codex', 'worktrees')
  const tree = join(worktrees, 'repo', '1765530000-abcd1234')
  await write(join(tree, 'src', 'feature.ts'), 'export const feature = true\n')
  await write(join(tree, '.git', 'config'), '[core]\n')
  await write(join(home, '.codex', 'auth.json'), '{"note":"not a real login"}')
  await symlink(join(home, '.codex', 'auth.json'), join(tree, 'notes.md'))
  await write(join(home, '.claude', 'project', 'notes.md'), 'in the Claude folder\n')
  const chats = fakeChats({
    'worktree-chat': { id: 'worktree-chat', cwd: tree, updatedAt: 1, status: { type: 'idle' }, turns: [turn(1, [fileChange('completed', [add('src/feature.ts'), add('.git/config'), add('notes.md')])])] },
    'claude-folder-chat': { id: 'claude-folder-chat', cwd: join(home, '.claude', 'project'), updatedAt: 1, status: { type: 'idle' }, turns: [turn(1, [fileChange('completed', [add('notes.md')])])] },
  })
  const reader = createMadeReader({ readThread: chats.readThread, worktreesRoot: worktrees })
  const entries = await reader.entries({ chats: [{ threadId: 'worktree-chat', folders: [] }, { threadId: 'claude-folder-chat', folders: [join(home, '.claude', 'project')] }], declared: [] })
  assert.deepEqual(entries.map((entry) => [entry.item.label, entry.item.preview]).sort(), [['feature.ts', 'code'], ['notes.md', 'markdown']])
  const feature = await openMadePreview(entries.find((entry) => entry.item.label === 'feature.ts'))
  await feature.handle.close()
  assert.equal(feature.size, 'export const feature = true\n'.length)
  await assert.rejects(openMadePreview(entries.find((entry) => entry.item.label === 'notes.md')), (error) => error.status === 403, 'a link from the worktree to the Codex login')
})

test('/codex-local-image serves image types only, never sniffed, and SVG sandboxed', async (t) => {
  const base = await scratch(t)
  await write(join(base, 'chart.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await write(join(base, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  await write(join(base, 'notes.txt'), 'not an image\n')
  await mkdir(join(base, 'folder.png'))
  execFileSync('mkfifo', [join(base, 'pipe.png')])
  const route = createLocalImageRoute()
  const origin = await listen(t, (req, res) => route(req, res, () => res.writeHead(418).end('next')))
  const image = (path, init) => fetch(`${origin}/codex-local-image?path=${encodeURIComponent(path)}`, init)

  const svg = await image(join(base, 'logo.svg'))
  assert.deepEqual([svg.status, headersOf(svg), svg.headers.get('cache-control')], [200, { type: 'image/svg+xml', csp: SANDBOX, nosniff: 'nosniff', disposition: null }, 'private, max-age=300'])
  assert.equal(await svg.text(), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const png = await image(`file://${join(base, 'chart.png')}`)
  assert.deepEqual([png.status, headersOf(png)], [200, { type: 'image/png', csp: null, nosniff: 'nosniff', disposition: null }])
  const head = await image(join(base, 'logo.svg'), { method: 'HEAD' })
  assert.deepEqual([head.status, head.headers.get('content-security-policy'), await head.text()], [200, SANDBOX, ''])
  const statuses = {}
  for (const path of ['relative/chart.png', join(base, 'notes.txt'), join(base, 'missing.png'), join(base, 'folder.png'), join(base, 'pipe.png')]) {
    const response = await image(path)
    statuses[path.replace(base, '<base>')] = response.status
    await response.body?.cancel()
  }
  assert.deepEqual(statuses, { 'relative/chart.png': 400, '<base>/notes.txt': 415, '<base>/missing.png': 404, '<base>/folder.png': 404, '<base>/pipe.png': 404 })
  assert.equal((await fetch(`${origin}/codex-api/other`)).status, 418, 'other requests pass through')
})
