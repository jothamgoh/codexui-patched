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

const { changesShownAsMade, latestMadeByTask, madeCardsByMessage, madeItemForPath, madeItemLine, madeKind, madeTileKind } = await loadModule('../src/components/content/chat/madeFiles.ts')

const DIR = '/Users/you/trip'
const made = (label, preview, kind = 'made') => ({ id: `id-${label}`, kind, label, path: `${DIR}/${label}`, threadId: 'claude-1', atIso: null, preview })
const reply = (id, turnId, text) => ({ id, role: 'assistant', text, messageType: 'agentMessage', turnId })
const changes = (turnId, files) => ({
  id: `${turnId}:turn-diff`, role: 'system', text: '', messageType: 'turnDiff', turnId,
  reviewChanges: { files: files.map(([path, kind]) => ({ path, kind, additions: 1, deletions: 0, lines: [], totalLines: 1, isTruncated: false })), fileCount: files.length },
})

test("a file card goes under the reply of the turn that made the file, for what a reply hands over", () => {
  const items = [
    made('nagano-cars.html', 'html'), made('trip-notes.md', 'markdown'), made('chart.png', 'image'),
    made('runner.sh', 'code'), made('helper.ts', 'code'), made('old.md', 'markdown'), made('edited.md', 'markdown', 'changed'),
    made('archive.zip', null),
  ]
  const rows = [
    reply('a1', 't1', 'Started on the notes in old.md.'),
    changes('t1', [['old.md', 'add']]),
    { id: 'u2', role: 'user', text: 'Compare the cars', turnId: 't2' },
    reply('n2', 't2', 'Comparing now.'),
    reply('a2', 't2', 'I put them in nagano-cars.html, with runner.sh to refresh it.'),
    changes('t2', [['nagano-cars.html', 'add'], ['trip-notes.md', 'add'], ['chart.png', 'add'], ['runner.sh', 'add'], ['helper.ts', 'add'], ['edited.md', 'update'], ['archive.zip', 'add']]),
  ]
  const cards = madeCardsByMessage(rows, items)
  assert.deepEqual([...cards.keys()], ['a1', 'a2'], 'the last thing each turn said')
  assert.deepEqual(cards.get('a1').map((item) => item.label), ['old.md'])
  assert.deepEqual(cards.get('a2').map((item) => item.label), ['nagano-cars.html', 'trip-notes.md', 'chart.png', 'runner.sh'],
    'code only when the reply names it; changed files and files with no preview get none; at most four')
  assert.equal(madeCardsByMessage(rows, []).size, 0)
})

test("a link finds its file in the chat's list by path, from home or relative to the chat's folder", () => {
  const items = [made('nagano-cars.html', 'html'), made('docs/plan.md', 'markdown')]
  assert.equal(madeItemForPath(items, `${DIR}/nagano-cars.html`)?.label, 'nagano-cars.html')
  assert.equal(madeItemForPath(items, 'docs/plan.md')?.label, 'docs/plan.md')
  assert.equal(madeItemForPath(items, './nagano-cars.html')?.label, 'nagano-cars.html')
  assert.equal(madeItemForPath(items, '~/trip/nagano-cars.html')?.label, 'nagano-cars.html')
  assert.equal(madeItemForPath(items, `${DIR}/nagano-cars.html#top`)?.label, 'nagano-cars.html')
  assert.equal(madeItemForPath(items, '/elsewhere/nagano-cars.html'), null, 'an absolute path must match whole')
  assert.equal(madeItemForPath(items, 'cars.html'), null, 'a relative path matches whole segments')
})

test("a made item says its kind in words, once: a Made row and the card under a task's row alike", () => {
  const listed = (detail, fields = {}) => ({ label: 'Tea haiku', path: '/work/tea-haiku.md', preview: 'markdown', detail, ...fields })
  assert.equal(madeKind(listed('Markdown, 2 lines')), 'Document · 2 lines', "the chat's count stays; its word for the kind gives way to one word")
  assert.equal(madeKind(listed('Markdown, 2 sentences')), 'Document · 2 sentences')
  assert.equal(madeKind(listed('A Markdown file, 1,200 words')), 'Document · 1,200 words')
  assert.equal(madeKind(listed('MD · 4 lines')), 'Document · 4 lines')
  assert.equal(madeKind(listed('Document')), 'Document')
  assert.equal(madeKind(listed('Markdown notes, 2 lines')), 'Document · Markdown notes, 2 lines', 'words that say more than the kind stay')
  assert.equal(madeKind(listed('PDF, 3 pages')), 'Document · PDF, 3 pages', 'another kind is not its own, so it stays')
  assert.equal(madeKind(listed('PDF, 3 pages', { label: 'Car comparison', path: '/work/trip/cars.pdf', preview: 'pdf' })), 'PDF · 3 pages')
  assert.equal(madeKind(listed('PNG image, 1200 × 800', { label: 'Car chart', path: '/work/trip/cars.png', preview: 'image' })), 'Picture · 1200 × 800')
  assert.equal(madeKind(listed('Rendered from the prices', { label: 'Car chart', path: '/work/trip/cars.png', preview: 'image' })), 'Picture · Rendered from the prices')
  assert.equal(madeKind(listed('Live on Vercel', { label: 'Booking page', path: '', url: 'https://www.cars.example.com/plan', preview: null })), 'Web page · Live on Vercel')
  assert.equal(madeKind(listed(null, { label: 'cars.example.com', path: '', url: 'https://cars.example.com/', preview: null })), 'Web page')

  const now = Date.parse('2026-12-12T12:00:00.000Z')
  const item = (fields) => ({ id: 'x', kind: 'made', label: 'trip-notes.md', path: '/work/trip/trip-notes.md', threadId: 'claude-1', todoId: 'todo-1', atIso: '2026-12-12T10:00:00.000Z', preview: 'markdown', ...fields })
  assert.equal(madeItemLine(item({}), now), 'Document · 2 h ago', 'never the extension again')
  assert.equal(madeItemLine(item({ detail: 'Markdown, 2 lines', atIso: '2026-12-11T09:00:00.000Z' }), now), 'Document · 2 lines · yesterday', 'a row says what the card says, then when')
  assert.equal(madeItemLine(item({ atIso: null }), now), 'Document', 'no time when the chat did not say')
})

test("a file's kind comes from its name, whether or not CodexUI can preview it", () => {
  const file = (label, preview, path = `/work/${label}`) => ({ label, path, preview })
  assert.deepEqual([
    file('nagano-cars.html', 'html'), file('finance-sync-runner.sh', 'code'), file('brief.pdf', 'pdf'), file('Makefile', 'code'),
    file('chart.png', 'image'), file('logo.svg', 'svg'), file('notes.txt', 'text'), file('prices.csv', 'text'),
    file('budget.xlsx', null), file('deck.key', null), file('archive.zip', null), file('memo.docx', null), file('blob.bin', null),
  ].map(madeKind), ['Web page', 'Code', 'PDF', 'Code', 'Picture', 'Picture', 'Text', 'Spreadsheet', 'Spreadsheet', 'Slides', 'Archive', 'Document', 'File'])
  // Outside the task's folders a file has no preview, yet it is still what its name says, in words and in its tile.
  assert.equal(madeKind(file('ROUND-BRIEF.md', null)), 'Document')
  assert.equal(madeKind(file('chatTasks.ts', null)), 'Code')
  assert.deepEqual([file('chatTasks.ts', null), file('chart.png', null), file('blob.bin', null)].map(madeTileKind), ['code', 'image', 'file'])
  assert.equal(madeTileKind({ label: 'Booking page', path: '', url: 'https://cars.example.com/', preview: null }), 'page')
})

test("a task chat's changes card folds away only when every file it lists shows as a Made card under the same reply", () => {
  const items = [made('heat-pump.md', 'markdown'), made('notes.md', 'markdown'), made('edited.md', 'markdown', 'changed'), made('runner.sh', 'code')]
  const rows = [
    { id: 'u1', role: 'user', text: 'Explain how a heat pump works', turnId: 't1' },
    reply('a1', 't1', 'Here is how a heat pump works.'),
    changes('t1', [['heat-pump.md', 'add']]),
    { id: 'u2', role: 'user', text: 'Add notes, and fix the old file', turnId: 't2' },
    reply('a2', 't2', 'Added notes and fixed the old file.'),
    changes('t2', [['notes.md', 'add'], ['edited.md', 'update']]),
    { id: 'u3', role: 'user', text: 'Write a script', turnId: 't3' },
    reply('a3', 't3', 'Done.'),
    changes('t3', [['runner.sh', 'add']]),
    { id: 'u4', role: 'user', text: 'Make lots of files', turnId: 't4' },
    reply('a4', 't4', 'I made heat-pump.md and more.'),
    { ...changes('t4', [['heat-pump.md', 'add']]), reviewChanges: { ...changes('t4', [['heat-pump.md', 'add']]).reviewChanges, fileCount: 40, filesTruncated: true } },
  ]
  const cards = madeCardsByMessage(rows, items)
  assert.deepEqual([...changesShownAsMade(rows, cards)], ['t1:turn-diff'], 'only the card whose one file has its Made card above')
  assert.deepEqual([...changesShownAsMade(rows, new Map())], [], 'no Made cards, nothing folds')
})

test("a task's row in Tasks shows the newest page, document or picture it made, never a file it only changed or code", () => {
  const item = (todoId, label, preview, atIso, fields = {}) => ({ id: `${todoId}:${label}`, kind: 'made', label, path: `${DIR}/${label}`, threadId: 'claude-1', todoId, atIso, preview, ...fields })
  const items = [
    item('xmas', 'christmas-ideas.md', 'markdown', '2026-12-12T08:00:00.000Z'),
    item('xmas', 'shortlist.html', 'html', '2026-12-12T09:00:00.000Z'),
    item('xmas', 'runner.sh', 'code', '2026-12-12T10:00:00.000Z'),
    item('xmas', 'notes.md', 'markdown', '2026-12-12T11:00:00.000Z', { kind: 'changed' }),
    item('car', 'Nagano car comparison', null, '2026-12-12T07:00:00.000Z', { path: '', url: 'https://cars.example.com/nagano' }),
    item('bill', 'statement.zip', null, '2026-12-12T07:00:00.000Z'),
    item(null, 'channel-notes.md', 'markdown', '2026-12-12T12:00:00.000Z'),
  ]
  const latest = latestMadeByTask(items)
  assert.deepEqual([...latest].map(([todoId, made]) => [todoId, made.label, madeKind(made)]), [
    ['xmas', 'shortlist.html', 'Web page'],
    ['car', 'Nagano car comparison', 'Web page'],
  ], "a newer code file or a changed file doesn't take the card; a zip has none; the channel's own files belong to no row")
  assert.equal(madeKind({ label: 'christmas-ideas.md', preview: 'markdown' }), 'Document')
  assert.equal(madeKind({ label: 'chart.png', preview: 'image' }), 'Picture')
})
