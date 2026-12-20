import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Inside the checkout, so the Claude SDK the backend names resolves from its node_modules.
const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-channels-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/** Bundles the modules together, so they share one copy of each class, as the server's bundle does. */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'channels.mjs')
  await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(new URL(path, import.meta.url).pathname)}`).join('\n'),
      resolveDir: new URL('.', import.meta.url).pathname,
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    external: ['@anthropic-ai/claude-agent-sdk', 'zod'],
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

const {
  ChannelRequestError, ChannelStore, MAX_CHANNEL_NAME_LENGTH, MAX_CHANNEL_PURPOSE_LENGTH,
  ChannelService, channelInstructions, createChannelRoutes,
  CLAUDE_SIGNED_OUT_MESSAGE, ChatUnavailableError, checkHostFolder, TodoStore,
  FILE_NAMES_RULE, TASK_BRIEF_LIFECYCLE, CLOSE_CARD_RULE, INBOX_TOOL_INSTRUCTIONS, FINDINGS_RULE,
  CURATE_RULE, TODO_TOOL_INSTRUCTIONS, LEGWORK_RULE, DRAFT_RULE, COMMITMENTS_RULE, CALENDAR_RULE,
} = await loadModules(
  '../src/server/channelStore.ts',
  '../src/server/channelService.ts',
  '../src/server/channelRoutes.ts',
  '../src/server/proactiveChats.ts',
  '../src/server/proactiveModels.ts',
  '../src/server/hostFolders.ts',
  '../src/server/todoStore.ts',
  '../src/utils/inboxTasks.ts',
  '../src/server/inboxTool.ts',
  '../src/server/todoTool.ts',
)

const NOW = '2026-12-12T09:00:00.000Z'
const NEVER_SAVED = new Date(0).toISOString()
const UPDATED = 'codexui/channels/updated'

/**
 * Chats behind a fake: each start makes a live chat; `live` drops one, as archiving or deleting it
 * does. `setups` keeps what each start was given for a channel's chat.
 */
function fakeChats() {
  const started = []
  const setups = []
  const renamed = []
  const live = new Set()
  let failure = null
  return {
    started,
    setups,
    renamed,
    live,
    failNext(error) { failure = error },
    start: async ({ cwd, name, channel }) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      setups.push(channel)
      if (failure) {
        const error = failure
        failure = null
        throw error
      }
      const threadId = `claude-00000000-0000-4000-8000-${String(started.length + 1).padStart(12, '0')}`
      started.push({ cwd, name })
      live.add(threadId)
      // A channel's chat starts without a message, so no reply.
      return { threadId, model: 'claude-default', turnId: '' }
    },
    rename: async (threadId, name) => {
      renamed.push({ threadId, name })
    },
    exists: async (threadId) => live.has(threadId),
  }
}

/**
 * The channel routes over stores in a temporary folder, on a loopback port. "Everything" defaults
 * to `home`. Requests the routes leave alone answer 404 `{ unhandled: true }`; thrown errors answer
 * 500, as the bridge's catch-all does with its own status.
 */
async function setUp(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-channels-')))
  const home = join(directory, 'home')
  const projects = join(directory, 'projects')
  await mkdir(home)
  await mkdir(projects)
  const files = { channels: join(directory, 'codexui-channels.json'), todos: join(directory, 'codexui-todos.json') }
  const checkFolder = async (path) => {
    try {
      return await checkHostFolder(path, home)
    } catch (error) {
      if (error.statusCode < 500) throw new ChannelRequestError(error.message, 400)
      throw error
    }
  }
  const store = new ChannelStore({ stateFilePath: files.channels, defaultCwd: async () => home, checkFolder, now: () => new Date(NOW) })
  const todos = new TodoStore({ stateFilePath: files.todos, now: () => new Date(NOW) })
  const chats = fakeChats()
  const events = []
  const service = new ChannelService({ store, todos, chats, checkFolder, publish: (method, params) => events.push({ method, params }) })
  const route = createChannelRoutes(service)
  const server = createServer((req, res) => {
    route(req, res, new URL(req.url, 'http://localhost')).then(
      (handled) => {
        if (handled) return
        res.statusCode = 404
        res.end(JSON.stringify({ unhandled: true }))
      },
      (error) => {
        res.statusCode = 500
        res.end(JSON.stringify({ error: error.message }))
      },
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  async function call(method, path, body) {
    const response = await fetch(`${origin}${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    })
    return { status: response.status, body: await response.json() }
  }
  const create = async (fields) => {
    const { status, body } = await call('POST', '/codex-api/channels', { icon: 'plane', color: 'blue', ...fields })
    assert.equal(status, 200, JSON.stringify(body))
    return body.data.channel
  }
  return { call, create, events, files, store, todos, chats, service, directory, home, projects }
}

const exists = (path) => stat(path).then(() => true, () => false)

test('"Everything" is there before anything is saved, in the folder new chats default to', async (t) => {
  const { call, events, files, home } = await setUp(t)

  assert.deepEqual(await call('GET', '/codex-api/channels'), {
    status: 200,
    body: {
      data: {
        version: 0,
        channels: [{
          id: 'everything', name: 'Everything', icon: 'layers', color: 'orange', purpose: '', cwd: home,
          threadId: null, chats: [], backupCovers: true, cover: null, createdAtIso: NEVER_SAVED, updatedAtIso: NEVER_SAVED,
        }],
      },
    },
  })
  assert.equal(await exists(files.channels), false, 'reading saves nothing')
  assert.deepEqual(events, [])
})

test('a new channel is checked field by field, and every error says what to fix', async (t) => {
  const { call, events, files, directory } = await setUp(t)
  await writeFile(join(directory, 'notes.txt'), 'Not a folder')
  const valid = { name: 'Japan trip', icon: 'plane', color: 'blue', purpose: 'Plan the ski week.' }
  const cases = [
    ['not json', 400, 'Send the channel as a JSON object.'],
    [{ ...valid, name: '   ' }, 400, 'Give the channel a name.'],
    [{ ...valid, name: undefined }, 400, 'Give the channel a name.'],
    [{ ...valid, name: 'x'.repeat(MAX_CHANNEL_NAME_LENGTH + 1) }, 400, 'Keep the channel name to 40 characters.'],
    [{ ...valid, name: ' EVERYTHING ' }, 409, 'There is already a channel called “Everything”.'],
    [{ ...valid, icon: 'rocket' }, 400, 'Choose one of the channel icons.'],
    [{ ...valid, color: 'teal' }, 400, 'Choose one of the channel colours.'],
    [{ ...valid, purpose: 'p'.repeat(MAX_CHANNEL_PURPOSE_LENGTH + 1) }, 400, 'Keep the purpose to 2,000 characters.'],
    [{ ...valid, purpose: 42 }, 400, 'Write the purpose as text.'],
    [{ ...valid, cwd: 42 }, 400, 'Choose a folder for the channel.'],
    [{ ...valid, cwd: 'relative/projects' }, 400, 'Enter a full folder path, or start from Home.'],
    [{ ...valid, cwd: `${directory}/a\u0000b` }, 400, 'Enter a full folder path, or start from Home.'],
    [{ ...valid, cwd: join(directory, 'missing') }, 400, 'This folder is unavailable. Choose another folder or check the path.'],
    [{ ...valid, cwd: join(directory, 'notes.txt') }, 400, 'Choose a folder, not a file.'],
  ]
  for (const [body, status, error] of cases) {
    assert.deepEqual(await call('POST', '/codex-api/channels', body), { status, body: { error } }, JSON.stringify(body))
  }
  assert.equal(await exists(files.channels), false)
  assert.deepEqual(events, [])
})

test('a new channel is saved, answered and published, after "Everything", in the order channels were made', async (t) => {
  const { call, create, events, files, home, projects } = await setUp(t)

  const made = await call('POST', '/codex-api/channels', { name: '  Japan   trip ', icon: 'plane', color: 'blue', purpose: '  Plan the Nagano ski week.  ', cwd: `${projects}/` })
  assert.equal(made.status, 200)
  const { snapshot, channel } = made.body.data
  assert.match(channel.id, /^ch_[0-9a-f]{12}$/u)
  assert.deepEqual({ ...channel, id: 'ch' }, {
    id: 'ch', name: 'Japan trip', icon: 'plane', color: 'blue', purpose: 'Plan the Nagano ski week.', cwd: projects,
    threadId: null, chats: [], backupCovers: true, cover: null, createdAtIso: NOW, updatedAtIso: NOW,
  })
  assert.equal(snapshot.version, 1)
  assert.deepEqual(snapshot.channels.map((entry) => entry.id), ['everything', channel.id])
  assert.deepEqual(events, [{ method: UPDATED, params: { snapshot } }])

  const work = await create({ name: 'Work', icon: 'briefcase', color: 'grey' })
  assert.equal(work.cwd, home, "a channel without a folder runs in Everything's")
  assert.equal(work.purpose, '')
  const listed = await call('GET', '/codex-api/channels')
  assert.deepEqual(listed.body.data.channels.map((entry) => entry.name), ['Everything', 'Japan trip', 'Work'])
  assert.equal(listed.body.data.version, 2)
  assert.deepEqual(events.at(-1), { method: UPDATED, params: { snapshot: listed.body.data } })
  assert.equal((await stat(files.channels)).mode & 0o777, 0o600)
  assert.deepEqual((await call('POST', '/codex-api/channels', { name: 'japan TRIP', icon: 'home', color: 'pink' })).body, { error: 'There is already a channel called “Japan trip”.' })
})

test('an edit changes only what it sets; "Everything" can be renamed but not deleted', async (t) => {
  const { call, create, events, files, projects } = await setUp(t)
  const trip = await create({ name: 'Japan trip' })

  const renamed = await call('PATCH', '/codex-api/channels/everything', { name: 'Main', purpose: ' Run my week. ' })
  assert.equal(renamed.status, 200)
  assert.deepEqual(renamed.body.data.channels[0], {
    id: 'everything', name: 'Main', icon: 'layers', color: 'orange', purpose: 'Run my week.', cwd: renamed.body.data.channels[0].cwd,
    threadId: null, chats: [], backupCovers: true, cover: null, createdAtIso: NOW, updatedAtIso: NOW,
  })
  assert.deepEqual(JSON.parse(await readFile(files.channels, 'utf8')).channels.map((entry) => entry.id), ['everything', trip.id], 'saved once changed')

  const iconOnly = await call('PATCH', `/codex-api/channels/${trip.id}`, { icon: 'heart', color: 'pink', cwd: projects })
  assert.deepEqual(iconOnly.body.data.channels[1], { ...trip, icon: 'heart', color: 'pink', cwd: projects })
  assert.equal((await call('PATCH', `/codex-api/channels/${trip.id}`, { name: 'JAPAN trip' })).body.data.channels[1].name, 'JAPAN trip', 'its own name in another case is free')

  const version = iconOnly.body.data.version + 1
  const published = events.length
  const unchanged = await call('PATCH', `/codex-api/channels/${trip.id}`, { name: 'JAPAN trip', icon: 'heart' })
  assert.equal(unchanged.body.data.version, version, 'an edit that changes nothing saves nothing')
  assert.equal(events.length, published, 'and publishes nothing')

  assert.deepEqual(await call('PATCH', `/codex-api/channels/${trip.id}`, { name: 'main' }), { status: 409, body: { error: 'There is already a channel called “Main”.' } })
  assert.deepEqual(await call('PATCH', `/codex-api/channels/${trip.id}`, { cwd: ' ' }), { status: 400, body: { error: 'Choose a folder for the channel.' } })
  assert.deepEqual(await call('PATCH', `/codex-api/channels/${trip.id}`, 'nope'), { status: 400, body: { error: 'Send the changes as a JSON object.' } })
  assert.deepEqual(await call('PATCH', '/codex-api/channels/ch_000000000000', { name: 'Gone' }), { status: 404, body: { error: 'This channel no longer exists.' } })
  assert.deepEqual(await call('DELETE', '/codex-api/channels/everything'), { status: 400, body: { error: '“Everything” is the main channel, so it can’t be deleted.' } })
  assert.deepEqual(await call('DELETE', '/codex-api/channels/ch_000000000000'), { status: 404, body: { error: 'This channel no longer exists.' } })
  assert.deepEqual(await call('PUT', '/codex-api/channels'), { status: 404, body: { unhandled: true } })
  assert.deepEqual(await call('GET', `/codex-api/channels/${trip.id}/chat`), { status: 404, body: { unhandled: true } })
})

test('deleting a channel keeps its chat and moves its tasks to Everything', async (t) => {
  const { call, create, events, todos, chats } = await setUp(t)
  const trip = await create({ name: 'Japan trip' })
  const work = await create({ name: 'Work', icon: 'briefcase' })
  const { threadId } = (await call('POST', `/codex-api/channels/${trip.id}/chat`)).body.data
  const tripTask = (await todos.create({ text: 'Book the rental car', note: null, cwd: null, dueAtIso: null, channelId: trip.id })).todo
  const workTask = (await todos.create({ text: 'Send the invoice', note: null, cwd: null, dueAtIso: null, channelId: work.id })).todo
  const ownTask = (await todos.create({ text: 'Water the plants', note: null, cwd: null, dueAtIso: null })).todo
  events.length = 0

  const removed = await call('DELETE', `/codex-api/channels/${trip.id}`)
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.body.data.channels.map((entry) => entry.id), ['everything', work.id])
  const after = new Map((await todos.list()).map((todo) => [todo.id, todo]))
  assert.equal('channelId' in after.get(tripTask.id), false, 'its task is in Everything')
  assert.equal(after.get(workTask.id).channelId, work.id)
  assert.deepEqual(after.get(ownTask.id), ownTask)
  assert.deepEqual(events.map((event) => event.method), ['codexui/todos/updated', UPDATED])
  assert.deepEqual(events[0].params, { todos: await todos.list() })
  assert.deepEqual(events[1].params, { snapshot: removed.body.data })
  assert.equal(chats.live.has(threadId), true, 'the chat stays')

  events.length = 0
  await call('DELETE', `/codex-api/channels/${work.id}`)
  await call('DELETE', `/codex-api/channels/${(await create({ name: 'Empty' })).id}`)
  assert.deepEqual(events.map((event) => event.method), ['codexui/todos/updated', UPDATED, UPDATED, UPDATED], 'no to-do broadcast when none moved')
})

test('a deleted channel is reported once it is gone, so what it owned goes too; a failure there still deletes it', async (t) => {
  const { create, store, todos, chats } = await setUp(t)
  const heard = []
  const service = new ChannelService({
    store,
    todos,
    chats,
    checkFolder: async (path) => path,
    publish() {},
    removed: async (channelId) => {
      heard.push({ channelId, stillThere: (await store.read()).channels.some((channel) => channel.id === channelId) })
      if (heard.length === 2) throw new Error('the scheduler runs in another process')
    },
  })
  const trip = await create({ name: 'Japan trip' })
  const work = await create({ name: 'Work', icon: 'briefcase' })
  await service.remove(trip.id)
  const snapshot = await service.remove(work.id)
  assert.deepEqual(heard, [{ channelId: trip.id, stillThere: false }, { channelId: work.id, stillThere: false }])
  assert.deepEqual(snapshot.channels.map((channel) => channel.id), ['everything'])
  await assert.rejects(service.remove(work.id), { message: 'This channel no longer exists.' })
  assert.equal(heard.length, 2, 'a channel that was not there is not reported')
})

test("opening a channel makes its Claude chat once, in the channel's folder and named after it", async (t) => {
  const { call, create, events, chats, home, projects } = await setUp(t)

  const opened = await call('POST', '/codex-api/channels/everything/chat')
  assert.equal(opened.status, 200)
  const { threadId, snapshot } = opened.body.data
  assert.deepEqual(chats.started, [{ cwd: home, name: 'Everything' }])
  assert.equal(snapshot.channels[0].threadId, threadId)
  assert.deepEqual(events, [{ method: UPDATED, params: { snapshot } }])

  assert.deepEqual(await call('POST', '/codex-api/channels/everything/chat'), { status: 200, body: { data: { threadId, snapshot } } })
  assert.equal(chats.started.length, 1, 'idempotent')
  assert.equal(events.length, 1, 'nothing changed, nothing published')

  const trip = await create({ name: 'Japan trip', cwd: projects })
  const [first, second] = await Promise.all([
    call('POST', `/codex-api/channels/${trip.id}/chat`),
    call('POST', `/codex-api/channels/${trip.id}/chat`),
  ])
  assert.equal(first.body.data.threadId, second.body.data.threadId, 'two opens at once make one chat')
  assert.deepEqual(chats.started.slice(1), [{ cwd: projects, name: 'Japan trip' }])

  chats.live.delete(threadId)
  const remade = await call('POST', '/codex-api/channels/everything/chat')
  assert.notEqual(remade.body.data.threadId, threadId, 'an archived or deleted chat is replaced')
  assert.equal(remade.body.data.snapshot.channels[0].threadId, remade.body.data.threadId)
  assert.equal(chats.started.length, 3)
  assert.deepEqual(await call('POST', '/codex-api/channels/ch_000000000000/chat'), { status: 404, body: { error: 'This channel no longer exists.' } })
})

test("a channel's chat that can't start says why, as the page shows it", async (t) => {
  const { call, create, events, chats, directory } = await setUp(t)
  chats.failNext(new ChatUnavailableError(CLAUDE_SIGNED_OUT_MESSAGE))
  assert.deepEqual(await call('POST', '/codex-api/channels/everything/chat'), { status: 503, body: { error: "Claude isn't signed in on this computer. Sign in under Accounts, then try again." } })
  assert.equal((await call('GET', '/codex-api/channels')).body.data.channels[0].threadId, null)
  assert.deepEqual(events, [])

  const folder = join(directory, 'gone-soon')
  await mkdir(folder)
  const trip = await create({ name: 'Japan trip', cwd: folder })
  await rm(folder, { recursive: true })
  assert.deepEqual(await call('POST', `/codex-api/channels/${trip.id}/chat`), {
    status: 400,
    body: { error: `The channel’s folder, ${folder}, can’t be used: This folder is unavailable. Choose another folder or check the path.` },
  })
  assert.equal(chats.started.length, 0)
})

test("a renamed channel renames its chat, and the chat's instructions follow the channel", async (t) => {
  const { call, create, chats, service } = await setUp(t)
  const trip = await create({ name: 'Japan trip', purpose: 'Plan the ski week.' })
  await call('PATCH', `/codex-api/channels/${trip.id}`, { purpose: 'Only the lifts are left.' })
  assert.deepEqual(chats.renamed, [], 'a channel without a chat renames nothing')
  const { threadId } = (await call('POST', `/codex-api/channels/${trip.id}/chat`)).body.data
  assert.match(await service.instructionsFor(threadId), /^You are Claude in the user's CodexUI channel “Japan trip”\./u)

  await call('PATCH', `/codex-api/channels/${trip.id}`, { name: 'Ski week', purpose: 'Book the lifts by Friday.' })
  assert.deepEqual(chats.renamed, [{ threadId, name: 'Ski week' }])
  const instructions = await service.instructionsFor(threadId)
  assert.match(instructions, /channel “Ski week”/u)
  assert.match(instructions, /\nBook the lifts by Friday\.\n/u)
  assert.doesNotMatch(instructions, /lifts are left/u)
  assert.equal(await service.instructionsFor('claude-some-other-chat'), null, 'an ordinary chat gets none')
  assert.equal(await service.instructionsFor(''), null)
})

test("a channel's chat on any agent starts with the channel's instructions in that agent's name, and Everything's alone reads other channels", async (t) => {
  const { call, create, chats, service, store } = await setUp(t)
  const trip = await create({ name: 'Japan trip', purpose: 'Plan the ski week.' })
  await call('POST', '/codex-api/channels/everything/chat')
  const { threadId } = (await call('POST', `/codex-api/channels/${trip.id}/chat`)).body.data
  const [everything, sub] = chats.setups
  assert.deepEqual([everything.readsChannels, sub.readsChannels], [true, false])
  for (const agent of ['Codex', 'OpenCode']) {
    const text = await sub.instructions(agent)
    assert.match(text, new RegExp(`^You are ${agent} in the user's CodexUI channel “Japan trip”\\.`, 'u'))
    assert.equal(text, channelInstructions(trip, 'Everything', [], agent), "the same words a Claude chat reads, in the agent's name")
  }
  assert.match(await everything.instructions('Codex'), /Every other channel sits under you/u)

  // A chat CodexUI keeps in the channel store is told by its agent's name too, at each reply.
  await store.putOnDuty(trip.id, { threadId: 'opencode-ses_trip', model: 'opencode:deepseek/deepseek-flash' })
  assert.match(await service.instructionsFor('opencode-ses_trip'), /^You are OpenCode in the user's CodexUI channel “Japan trip”\./u)
  await store.putOnDuty(trip.id, { threadId: '019b0000-0000-7000-8000-codexchat001', model: 'gpt-6.1-sol' })
  assert.match(await service.instructionsFor('019b0000-0000-7000-8000-codexchat001'), /^You are Codex in /u)
  assert.match(await service.instructionsFor(threadId), /^You are Claude in the user's CodexUI channel “Japan trip”\./u, 'an earlier chat of the channel keeps its instructions, for a reply it finishes off duty')
})

test("a channel's instructions name it, carry its purpose, and say how it coordinates the topic's work", () => {
  const text = channelInstructions({ id: 'ch_0123456789ab', name: 'Japan trip', purpose: 'Plan the Nagano ski week, 23 to 30 Jan.' })
  assert.equal(text, [
    "You are Claude in the user's CodexUI channel “Japan trip”. A channel is one topic's place for messages and tasks, and you coordinate this topic's work.",
    'What the user wants you to know about this channel:\nPlan the Nagano ski week, 23 to 30 Jan.',
    '- Answer quick questions yourself.',
    "- You're part of Everything, the user's main channel. Everything can read your tasks and recent replies, and may hand you work: a task it puts here, which you follow, or a message headed [From channel “Everything”], which you act on as the user's ask.",
    "- Tasks are the user's: one for each thing they ask for that's worth tracking, their own to-dos, and ideas for them. Your own steps, checks and follow-ups go in the task you're working on, not in new tasks.",
    '- Run work the user asks for yourself, as a task: start it in its own chat with todo_update start (you follow it), work on it here with start and here: true, or queue it with add, queue: true and a reason, and start it once it can go.',
    "- The user reads a task's title and note as written: title it as their outcome in plain words, with no file names or paths, and write the note to them (\"your …\"). Put how its chat should do the work in instructions, which only that chat reads.",
    "- Route the user's follow-ups about a started task to its chat with todo_update message, instead of doing that work here.",
    "- Add an idea with todo_update add only for work nobody asked for that the user would want. When something needs the user's explicit permission (spending money, sending messages for them, anything that can't be undone), suggest it and say why in its note, or post a decision card.",
    "- When the user asks you to check their mail or what they have to do, check their calendar too. Retry a failed search with a simpler query, and start your reply with anything you still couldn't check.",
    '- Read the calendar with the mail: flag a clash ahead of time, such as a meeting during a flight or a trip, and for a trip or event in the coming weeks, check what\'s still unbooked or undone, such as "Japan trip in 40 days; the rental car isn\'t booked yet".',
    '- Draft, don\'t send: for a reply the user owes, create a draft reply in its thread, in the mail account it came to, with a create-draft call (send, reply and forward commands send at once), and add their to-do to send it, such as "Send the reply to Isabel (draft ready)". Never send, archive or delete anything without their explicit OK.',
    "- Use judgment with what you find on your own: add what the user clearly has to do by a date (a deadline, a payment, a booking at risk, a reply they owe) as their own to-do (todo_update add with userDoes: true), grouping several that serve one goal into one checklist (one to-do whose steps are its items, each with its dueAtIso), and suggest (add without userDoes) only what's optional or what you're unsure they want. When a look finds many things, group the ones that belong together; put what matters now first, say in one line what you added, and don't repeat what's already on their list.",
    "- Act on your judgment, then tell: add what the user clearly needs, and ask first only for a real choice between options, for anything that spends, sends or can't be undone, or when you're unsure they want it at all. Lead your reply with what matters now and say in one line what you added, such as \"I added the 3 things due this week and a Japan checklist for the rest\"; never add what's already on their list. When the user lists items, add them, as one checklist if they serve one goal, and confirm in one line. Things weeks away go in a checklist with their dates, which brings each one up as it comes due.",
    "- For anything that needs the user, do the part you can first (compare, check, draft, prepare), then bring them a decision with your recommendation, not a bare to-do. Only a step they alone can do, such as paying, signing, turning up or collecting a document, becomes their to-do, with everything else for it ready. Run real legwork, such as comparing rental cars, as a task with todo_update start, whose instructions say to end with a decision card and a recommendation; don't do long work in this chat.",
    '- When the user says they\'ll do something by a time, such as "I\'ll send it tomorrow", add it as their own to-do due then (userDoes: true with dueAtIso) and say so in one line, so they\'re reminded when it\'s due.',
    "- todo_update list shows each task's channel; tasks you add or start here belong to this channel.",
    "- Post decisions and reviews with inbox_post. When the user answers a card's question in chat, or it no longer applies, close the card with a few words why instead of leaving it open. Never close a card the user still has to decide, and never answer a card for them.",
    "- A [Task] note shows the user the task's reply as a card in this chat, so never restate it, re-check the task's work, or say that you checked it. Write only to add what the card doesn't give, such as a decision, a review card or a next step; otherwise reply with only NO_REPLY, which the user never sees.",
    '- Every message from the user gets an answer: NO_REPLY is only for [Task] notes. When a message looks meant for another chat, say so and offer to pass it on.',
    "- Reply with the result, not the bookkeeping: when you start or add a task, say so in one line with its link; never describe the Tasks list, task states (Working, Ready for review) or clearing a task.",
    '- Keep replies short and easy to read on a phone, in plain everyday words. Lead with the outcome in one sentence ("Your list for today is ready, led by the insurance deal that ends Monday."), then give one item per line as "Topic: plain sentence" with the real numbers, dates and deadlines.',
    '- In replies, name a file by its name alone, such as "heat-pump.md", and leave out its folder unless the user asks where it is: the files you make show as cards they can open.',
    '- Say who does what ("buying it is yours to do") and what you didn\'t do or couldn\'t see ("I didn\'t send anything." "Your calendar isn\'t connected, so it\'s not in here."). Suggest as "I suggest X, since Y", and offer more as "I can check whether…".',
    '- When you ask the user to choose, say which you suggest and why, then end the reply with the question and the choices as a short numbered list: each shows as a button the user taps to answer.',
  ].join('\n'))
  const main = channelInstructions({ id: 'everything', name: 'Everything', purpose: '' })
  assert.match(main, /^You are Claude in the user's CodexUI channel “Everything”, their main channel\./u)
  assert.doesNotMatch(main, /wants you to know/u, 'no purpose, no purpose section')
  assert.match(main, /\n- Every other channel sits under you, one topic each\. The channels tool lists them with their tasks, cards and last activity, and reads their recent replies/u)
  assert.match(main, /\n- When the user asks for something that belongs to a topic with its own channel, hand it to that channel: put the task there with todo_update add or start and channel, or send its chat a message with the channels tool\. Say so in one line, such as "I've handed this to holiday plans\."/u)
  assert.match(main, /\n- When a new topic looks likely to keep coming back, suggest a channel for it, with a name and a one-line purpose\./u)
  assert.match(main, /tasks you add or start here stay in this channel unless you hand them to another\./u)
  assert.doesNotMatch(main, /You're part of/u)
  assert.match(main, /\n- A \[Task\] note shows the user the task's reply as a card in this chat, so never restate it/u, "Everything's chat hears its tasks' notes the same way")
  assert.match(main, /which the user never sees\.\n- Every message from the user gets an answer: NO_REPLY is only for \[Task\] notes\. When a message looks meant for another chat, say so and offer to pass it on\.\n/u, 'and answers every message from the user, offering to pass on one meant for another chat')
  assert.ok(main.includes("\n- When the user asks you to check their mail or what they have to do, check their calendar too and read mail since you last looked here, such as at the last [Check-in]; if you never have, take a first look: 6 months back for anything still ahead, 4 weeks back for mail awaiting their reply, and the calendar 3 months ahead. Retry a failed search with a simpler query, and start your reply with anything you still couldn't check.\n"), 'Everything, whose check-in is the morning brief, looks back as far as its last look, or takes the first look')
  assert.match(channelInstructions({ id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }, 'Main'), /- You're part of Main, the user's main channel\. Main can read your tasks and recent replies, and may hand you work: .+\[From channel “Main”\]/u, 'Everything by the name it has')
  assert.doesNotMatch(channelInstructions({ id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }), /channels tool/u, 'a channel under Everything reads only itself')
})

test('channel chats and task chats are told the same one rule for files: name them, and leave out their folders', () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.ok(channelInstructions(channel).includes(`\n- ${FILE_NAMES_RULE}\n`), channel.name)
  }
  assert.ok(TASK_BRIEF_LIFECYCLE.includes(` ${FILE_NAMES_RULE} `), "a task's brief")
  assert.match(FILE_NAMES_RULE, /^[^.!?]+"heat-pump\.md"[^.!?]+\.$/u, 'one sentence, with a file name and no path')
})

test('channel chats and every chat with the card tool are told the same rule for closing a card the user settled in chat', () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.ok(channelInstructions(channel).includes(`\n- Post decisions and reviews with inbox_post. ${CLOSE_CARD_RULE}\n`), channel.name)
  }
  assert.ok(INBOX_TOOL_INSTRUCTIONS.includes(` ${CLOSE_CARD_RULE} `), "the card tool's own instructions")
  assert.match(CLOSE_CARD_RULE, /^When the user answers a card's question in chat, or it no longer applies, close the card[^.]*\. Never close a card the user still has to decide, and never answer a card for them\.$/u, 'two sentences: when to close, and what never to do')
})

test('channel chats and the morning brief are told the same judgment for what they find on their own: own to-dos for what has a date, suggestions only for the optional', () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.ok(channelInstructions(channel).includes(`\n- ${FINDINGS_RULE}\n`), channel.name)
  }
  assert.match(FINDINGS_RULE, /^Use judgment with what you find on your own: [^.]+ as their own to-do \(todo_update add with userDoes: true\), grouping several that serve one goal into one checklist \(one to-do whose steps are its items, each with its dueAtIso\), and suggest \(add without userDoes\) only what's optional or what you're unsure they want\. [^.]+\.$/u, 'two sentences: to-dos, a goal as one checklist with dated items, and suggestions; then grouping, when to ask and how to curate')
  assert.match(FINDINGS_RULE, /\. When a look finds many things, group the ones that belong together;/u, 'a sweep groups what belongs together, rather than a row per find')
  assert.doesNotMatch(FINDINGS_RULE, /\b\d+\b/u, 'curated by judgment, not by a fixed number')
})

test("a channel's chat is told its place in the tree: Everything's over the others, each other one part of Everything by the name it has", async (t) => {
  const { service } = await setUp(t)
  const travel = (await service.create({ name: 'Travel', icon: 'plane', color: 'blue', purpose: 'Trips.' })).channel
  await service.update('everything', { name: 'Main' })
  const { threadId: travelChat } = await service.ensureChat(travel.id)
  const { threadId: mainChat } = await service.ensureChat('everything')
  assert.match(await service.instructionsFor(travelChat), /You're part of Main, the user's main channel\./u)
  assert.match(await service.instructionsFor(mainChat), /^You are Claude in the user's CodexUI channel “Main”, their main channel\.[\s\S]+Every other channel sits under you/u)
  assert.equal(await service.instructionsFor('claude-ordinary'), null)
  assert.equal(await service.instructionsFor(''), null)
})

test('a damaged channels file is reported and never overwritten', async (t) => {
  const { call, files } = await setUp(t)
  await writeFile(files.channels, '{ "channels": "nope" }')
  assert.deepEqual(await call('GET', '/codex-api/channels'), { status: 500, body: { error: 'codexui-channels.json is not valid channel state; fix it or move it aside.' } })
  assert.equal((await call('POST', '/codex-api/channels', { name: 'Work', icon: 'briefcase', color: 'grey' })).status, 500)
  assert.equal(await readFile(files.channels, 'utf8'), '{ "channels": "nope" }')
})

test('stored channels that no longer fit are dropped one by one, and the rest still read', async (t) => {
  const { call, files, home } = await setUp(t)
  const kept = { id: 'ch_0123456789ab', name: 'Work', icon: 'briefcase', color: 'grey', purpose: '', cwd: home, threadId: 'claude-x', createdAtIso: NOW, updatedAtIso: NOW }
  await writeFile(files.channels, JSON.stringify({
    version: 7,
    channels: [kept, { ...kept, id: 'ch_bad', icon: 'rocket' }, { ...kept, id: '' }, kept, { name: 'No id' }],
  }))
  const { body } = await call('GET', '/codex-api/channels')
  assert.equal(body.data.version, 7)
  assert.deepEqual(body.data.channels.slice(1), [{ ...kept, chats: [{ threadId: 'claude-x', model: '', startedAtIso: NOW, offDutyAtIso: null, seenUntilIso: NOW }], backupCovers: true, cover: null }])
})

test("channel chats and every chat with the to-do tool are told one rule for adding: act on judgment, then tell in one line, ask only when it must, and no number caps it", () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.ok(channelInstructions(channel).includes(`\n- ${FINDINGS_RULE}\n- ${CURATE_RULE}\n`), `${channel.name}: right after the judgment for what it finds`)
  }
  assert.ok(TODO_TOOL_INSTRUCTIONS.includes(` ${CURATE_RULE} `), "the to-do tool's own instructions, which every chat with the tool reads")
  assert.match(CURATE_RULE, /^Act on your judgment, then tell: add what the user clearly needs, and ask first only for a real choice between options, for anything that spends, sends or can't be undone, or when you're unsure they want it at all\. /u)
  assert.match(CURATE_RULE, / Lead your reply with what matters now and say in one line what you added, such as "I added the 3 things due this week and a Japan checklist for the rest"; never add what's already on their list\. /u)
  assert.match(CURATE_RULE, / When the user lists items, add them, as one checklist if they serve one goal, and confirm in one line\. /u)
  assert.match(CURATE_RULE, / Things weeks away go in a checklist with their dates, which brings each one up as it comes due\.$/u)
  for (const rule of [CURATE_RULE, FINDINGS_RULE]) assert.doesNotMatch(rule, /\b(?:at most|no more than|up to|only) \d/u, 'no number caps what a chat adds')
  assert.doesNotMatch(FINDINGS_RULE, /\bask\b/u, 'when to ask is said once, in the rule for adding')
})

test('channel chats read the calendar with the mail: a clash flagged ahead of time, and what a coming trip still needs', () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.match(channelInstructions(channel), /anything you still couldn't check\.\n- Read the calendar with the mail: /u, `${channel.name}: right after how it reads mail`)
    assert.ok(channelInstructions(channel).includes(`\n- ${CALENDAR_RULE}\n`), channel.name)
  }
  assert.match(CALENDAR_RULE, /flag a clash ahead of time, such as a meeting during a flight or a trip,/u)
  assert.match(CALENDAR_RULE, /for a trip or event in the coming weeks, check what's still unbooked or undone/u)
})

test("channel chats draft a reply the user owes, in its thread and the account it came to, with a to-do to send it, and never send it themselves", () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    const text = channelInstructions(channel)
    assert.ok(text.includes(`\n- ${CALENDAR_RULE}\n- Draft, don't send: `), `${channel.name}: with how it reads mail and the calendar`)
    assert.ok(text.includes(`\n- ${DRAFT_RULE}\n`), channel.name)
    assert.doesNotMatch(text, /never send, reply to/u, 'drafting a reply is wanted now; sending it is not')
  }
  assert.match(DRAFT_RULE, /create a draft reply in its thread, in the mail account it came to, with a create-draft call \(send, reply and forward commands send at once\)/u)
  assert.match(DRAFT_RULE, /add their to-do to send it, such as "Send the reply to Isabel \(draft ready\)"\./u)
  assert.match(DRAFT_RULE, /Never send, archive or delete anything without their explicit OK\.$/u)
  assert.doesNotMatch(DRAFT_RULE, /@|gmail\.com|gws/iu, 'no account or machine tool is named: the repo is public, and each folder says how it reaches mail')
})

test('channel chats ask with a recommendation: a question in a reply says which choice they suggest and why', () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.match(channelInstructions(channel), /\n- When you ask the user to choose, say which you suggest and why, then end the reply with the question and the choices as a short numbered list/u, channel.name)
  }
})

test("channel chats note what the user says they'll do by a time as their own to-do due then, which brings it up when it's due", () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.match(channelInstructions(channel), /don't do long work in this chat\.\n- When the user says they'll do something by a time, /u, `${channel.name}: after the legwork`)
    assert.ok(channelInstructions(channel).includes(`\n- ${COMMITMENTS_RULE}\n`), channel.name)
  }
  assert.match(COMMITMENTS_RULE, /^When the user says they'll do something by a time, such as "I'll send it tomorrow", add it as their own to-do due then \(userDoes: true with dueAtIso\) and say so in one line/u)
})

test('channel chats do the legwork before they bring the user anything, and run real legwork as a task that ends in a decision card', () => {
  for (const channel of [{ id: 'everything', name: 'Everything', purpose: '' }, { id: 'ch_0123456789ab', name: 'Japan trip', purpose: '' }]) {
    assert.ok(channelInstructions(channel).includes(`\n- ${CURATE_RULE}\n- ${LEGWORK_RULE} Run real legwork, such as comparing rental cars, as a task with todo_update start, whose instructions say to end with a decision card and a recommendation; don't do long work in this chat.\n`), `${channel.name}: next to the rules for what it finds and adds`)
  }
  assert.match(LEGWORK_RULE, /^For anything that needs the user, do the part you can first \(compare, check, draft, prepare\), then bring them a decision with your recommendation, not a bare to-do\. /u)
  assert.match(LEGWORK_RULE, / Only a step they alone can do, such as paying, signing, turning up or collecting a document, becomes their to-do, with everything else for it ready\.$/u)
  assert.doesNotMatch(LEGWORK_RULE, /todo_update start/u, 'how to run legwork differs between a channel and a check-in, which cannot start tasks')
})
