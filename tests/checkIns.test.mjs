import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Inside the checkout, so the Claude SDK that the channel service's imports name resolves from its node_modules.
const linkedCacheDir = new URL('../node_modules/.cache/', import.meta.url).pathname
await mkdir(linkedCacheDir, { recursive: true })
const bundleDir = await mkdtemp(join(await realpath(linkedCacheDir), 'codexui-check-ins-test-'))
test.after(() => rm(bundleDir, { recursive: true, force: true }))

/**
 * Bundles the modules together, so they share one copy of each class, as the server's bundle does.
 * web-push is replaced by a recorder, so no test sends a real push.
 */
async function loadModules(...paths) {
  const outfile = join(bundleDir, 'check-ins.mjs')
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
    plugins: [{
      name: 'recorded-web-push',
      setup(builder) {
        builder.onResolve({ filter: /^web-push$/ }, () => ({ path: 'web-push', namespace: 'recorded' }))
        builder.onLoad({ filter: /.*/, namespace: 'recorded' }, () => ({
          contents: `export default {
            generateVAPIDKeys() { throw new Error('unexpected key generation') },
            async sendNotification(subscription, payload) { globalThis.__recordedPushes.push(JSON.parse(payload)) },
          }`,
        }))
      },
    }],
  })
  return import(pathToFileURL(outfile).href)
}

const {
  createCheckIns, checkInRunsIn, createCheckInRoutes, DEFAULT_CHECK_IN_RULE, DIGEST_TTL_MS, USER_WROTE_WAIT_MS, MORNING_BRIEF_TITLE,
  CHECK_IN_NOTHING_REPLY, checkInPushBody, isNothingReply, parseCheckIn, parseChatMail,
  Scheduler, ScheduleStore, createProcessLease, ChatMailbox, TodoStore, createTodoTool,
  InboxService, InboxStore, INBOX_ALERT_METHOD, ChannelStore, ChannelService, createChannelRoutes,
  createTurnNotificationRouter, createWebPushTurnNotifier, RUN_TURN_TAG, turnAlerts, SCHEDULES_UPDATED_METHOD,
  CHECK_IN_GRACE_MS, taskNoteText, inboxReplyText, FINDINGS_RULE, LEGWORK_RULE, DRAFT_RULE, CALENDAR_RULE, checkInMessage, CHECK_IN_EFFORT,
  plainTaskProgress,
} = await loadModules(
  '../src/server/checkIns.ts',
  '../src/server/taskFollower.ts',
  '../src/server/checkInRoutes.ts',
  '../src/utils/checkIns.ts',
  '../src/utils/chatMail.ts',
  '../src/utils/taskNotes.ts',
  '../src/utils/inbox.ts',
  '../src/server/scheduler.ts',
  '../src/server/schedules.ts',
  '../src/server/scheduleRules.ts',
  '../src/server/processLease.ts',
  '../src/server/chatMailbox.ts',
  '../src/server/todoStore.ts',
  '../src/server/todoTool.ts',
  '../src/server/inboxService.ts',
  '../src/server/inboxStore.ts',
  '../src/server/inboxAlert.ts',
  '../src/server/channelStore.ts',
  '../src/server/channelService.ts',
  '../src/server/channelRoutes.ts',
  '../src/server/turnNotificationRouter.ts',
  '../src/server/webPushTurnNotifier.ts',
  '../src/utils/turnAlerts.ts',
  '../src/types/schedules.ts',
)

const SINGAPORE = 'Asia/Singapore'
/** An instant from a wall-clock time in Singapore, such as '2026-12-14T08:00:00'. */
const sgt = (wall) => Date.parse(`${wall}+08:00`)
const sgtIso = (wall) => new Date(sgt(wall)).toISOString()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const AT_7_30 = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=7;BYMINUTE=30' }
const completed = (threadId, turnId, { reply = '', status = 'completed', error = '' } = {}) => ({
  method: 'turn/completed',
  params: {
    threadId,
    turn: { id: turnId, status, items: reply ? [{ type: 'agentMessage', id: `item-${turnId}`, text: reply }] : [], ...(error ? { error: { message: error } } : {}) },
  },
})

async function eventually(check) {
  let lastError
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      return await check()
    } catch (error) {
      lastError = error
    }
    await delay(5)
  }
  throw lastError
}

/** How a task is going when the test's follower is told nothing about it, as todo_update list says without one. */
/** How a task stands when the follower can't say, as the server works it out: its one state from what is stored. */
function plainProgress(todo) {
  return plainTaskProgress(todo, Date.parse('2026-12-14T00:00:00.000Z'))
}

/** A card as a chat posts it. */
function card(fields) {
  return { kind: 'review', priority: 'normal', title: 'A card', summary: 'Look it over.', recommendation: '', options: [], evidence: [], threadId: 'claude-elsewhere', threadTitle: 'Elsewhere', cwd: '', replacesItemId: '', ...fields }
}

/**
 * Scratch files, a fake clock, and the server's pieces wired as the bridge wires them: channels
 * (their Claude chats faked), the to-do store, the inbox with its check-in gate, a chat mailbox over
 * fake chats, the scheduler with the check-in owner, and a fake follower whose task states a test
 * sets. Turn events reach the scheduler first, then the mailbox, then any notification router.
 */
async function setUp(t, { retryIntervalMs = 60_000 } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'codexui-check-ins-')))
  // node:test runs after-hooks in the order they were added, so one hook stops everything the test
  // started, newest first, before the folder its state files live in is removed.
  const cleanups = []
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(directory, { recursive: true, force: true })
  })
  const clock = { now: sgt('2026-12-13T09:00:00') }
  const at = () => new Date(clock.now)
  const files = Object.fromEntries(['schedules', 'todos', 'channels', 'inbox'].map((name) => [name, join(directory, `codexui-${name}.json`)]))
  /** Bridge notifications go to the router once a test opens one. */
  const listeners = []
  const published = []
  const publish = (method, params) => {
    published.push({ method, params })
    for (const listener of listeners) listener({ method, params, atIso: at().toISOString() })
  }
  const calls = []
  const replying = new Set()
  let turns = 0
  /** Each chat's effort, as Claude chats keep it: medium until a message brings another. */
  const efforts = new Map()
  const rpc = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/resume') return { reasoningEffort: efforts.get(params.threadId) ?? 'medium' }
    if (method !== 'turn/start') return {}
    if (params.effort) efforts.set(params.threadId, params.effort)
    turns += 1
    return { turn: { id: `turn-${String(turns)}` } }
  }
  /** Each channel's chat is named after it: "claude-work-chat". */
  const claudeChats = {
    start: async ({ name }) => ({ threadId: `claude-${name.toLowerCase()}-chat`, turnId: '' }),
    rename: async () => {},
    exists: async () => true,
  }
  const todos = new TodoStore({ stateFilePath: files.todos, now: at })
  const channelStore = new ChannelStore({ stateFilePath: files.channels, defaultCwd: async () => directory, checkFolder: async (path) => path, now: at })
  const holder = { checkIns: null }
  const channels = new ChannelService({
    store: channelStore,
    todos,
    chats: claudeChats,
    checkFolder: async (path) => path,
    publish,
    removed: (channelId) => holder.checkIns.channelRemoved(channelId),
  })
  const mailbox = new ChatMailbox({ rpc, isReplying: (threadId) => replying.has(threadId), settleDelayMs: 0, retryIntervalMs, now: () => clock.now })
  const logs = []
  const scheduler = new Scheduler({
    store: new ScheduleStore({ stateFilePath: files.schedules }),
    lease: createProcessLease(join(directory, 'codexui-scheduler.lock'), { pid: 101, isAlive: () => true }),
    mailbox,
    todos,
    startTask: async () => { throw new Error('check-ins never start new chats') },
    publish,
    timeZone: () => SINGAPORE,
    now: () => clock.now,
    // Only the test moves the clock and checks it.
    timers: { setTimeout: () => ({ unref() {} }), clearTimeout() {} },
    log: (line) => logs.push(line),
  })
  const inboxStore = new InboxStore({ stateFilePath: files.inbox, now: at })
  const inbox = new InboxService({ store: inboxStore, rpc, publish, mailbox, isCheckInTurn: (threadId) => checkInRunsIn(scheduler, threadId) })
  const follower = {
    calls: 0,
    states: new Map(),
    progress: async (list) => {
      follower.calls += 1
      return new Map(list.map((todo) => [todo.id, follower.states.get(todo.id) ?? plainProgress(todo)]))
    },
  }
  /** The cards as the check-ins read them; a test can make the read fail. */
  const cards = { read: () => inbox.read() }
  /** Quiet hours as a test sets them, off at first; and the summary they hold back, which the brief takes. */
  const quiet = { enabled: false, from: '23:00', to: '08:00' }
  const away = { summary: null, taken: 0 }
  const checkIns = createCheckIns({
    scheduler,
    channels,
    todos,
    progress: (list) => follower.progress(list),
    inbox: { read: () => cards.read() },
    lastUserWrite: (threadId) => mailbox.lastUserWrite(threadId),
    timeZone: () => SINGAPORE,
    quietHours: () => quiet,
    takeAwaySummary: async () => {
      const summary = away.summary
      away.summary = null
      if (summary) away.taken += 1
      return summary
    },
    now: () => clock.now,
  })
  holder.checkIns = checkIns
  scheduler.addOwner(checkIns.owner)
  cleanups.push(async () => {
    mailbox.stop()
    scheduler.dispose()
    await Promise.race([scheduler.settled(), delay(500)])
  })
  await scheduler.start()

  /** A turn event as the bridge hands it on: the scheduler first, then the mailbox, then the notifiers. Answers its params. */
  const emit = (notification) => {
    scheduler.handleNotification(notification)
    mailbox.handleNotification(notification)
    for (const listener of listeners) listener({ ...notification, atIso: at().toISOString() })
    return notification.params
  }
  /** One check of the clock at a wall-clock time in Singapore, and the runs it started. */
  const tickAt = async (wall) => {
    clock.now = sgt(wall)
    await scheduler.tick()
    await scheduler.settled()
  }
  const runs = async () => (await scheduler.read()).runs
  /** Every message the chats were sent, in order. */
  const sent = () => calls.filter((call) => call.method === 'turn/start').map((call) => ({ threadId: call.params.threadId, text: call.params.input[0].text, effort: call.params.effort, model: call.params.model }))
  /** A channel with its chat opened. */
  const channel = async (name) => {
    const { channel: made } = name === 'Everything' ? { channel: { id: 'everything' } } : await channels.create({ name, icon: 'briefcase', color: 'blue' })
    const { threadId } = await channels.ensureChat(made.id)
    return { id: made.id, name, threadId }
  }
  /** The open run in a chat once its message went out; ends its reply with `reply`, and answers the reply's params. */
  const finish = async (threadId, options = {}) => {
    const run = await eventually(async () => {
      const found = (await runs()).find((entry) => entry.threadId === threadId && entry.status === 'started')
      assert.ok(found, `no started run in ${threadId}`)
      return found
    })
    const params = emit(completed(threadId, run.turnId, { reply: CHECK_IN_NOTHING_REPLY, ...options }))
    await scheduler.settled()
    await eventually(async () => assert.notEqual((await runs()).find((entry) => entry.id === run.id)?.status, 'started'))
    return params
  }
  const alerts = () => published.filter((entry) => entry.method === INBOX_ALERT_METHOD).map((entry) => entry.params.item.title)
  return { directory, files, clock, todos, channels, channelStore, mailbox, scheduler, inbox, inboxStore, cards, checkIns, follower, quiet, away, listeners, published, calls, replying, efforts, logs, cleanups, emit, tickAt, runs, sent, channel, finish, alerts }
}

/**
 * Channels Work and Travel, and their tasks and cards as they stand on Mon 14 Dec at 8 AM (Sunday's
 * check-in of Work, by hand at 6 PM, is set up by the test that needs it):
 * - Work: waiting on the user, finished before and after 6 PM Sunday, overdue, working, suggested,
 *   the user's own to-do not due, an idea and an own to-do due later in the week, done on Sunday
 *   evening and done on Friday.
 * - Travel: a task waiting on the user. Everything: a bill due Monday.
 * - Cards from Work's chat (one snoozed, one answered), from a Work task's chat, from Travel's chat
 *   and from a chat that is no channel's.
 */
async function seed(env) {
  const work = await env.channel('Work')
  const travel = await env.channel('Travel')
  const task = async (text, fields = {}, patch = null) => {
    const { todo } = await env.todos.create({ text, note: null, cwd: null, dueAtIso: null, ...fields })
    return patch ? (await env.todos.update(todo.id, patch)).todo : todo
  }
  const finishedAt = (wall, outcome) => ({ state: 'idle', atIso: sgtIso(wall), outcome })
  const ids = {
    waiting: await task('Fix the upload test', { channelId: work.id }, { threadId: 'claude-task-upload' }),
    flights: await task('Book flights to Tokyo', { channelId: work.id }, { threadId: 'claude-task-flights' }),
    report: await task('Write the quarterly report', { channelId: work.id }, { threadId: 'claude-task-report' }),
    passport: await task('Renew the passport', { channelId: work.id, dueAtIso: sgtIso('2026-12-13T12:00:00') }),
    newsletter: await task('Draft the newsletter', { channelId: work.id }, { threadId: 'claude-task-newsletter' }),
    tyres: await task('Compare winter tyres', { channelId: work.id, suggestedByThreadId: work.threadId }),
    plants: await task('Water the plants', { channelId: work.id }),
    lessons: await task('Book the ski lessons', { channelId: work.id, userDoes: true, dueAtIso: sgtIso('2026-12-20T12:00:00') }),
    insurance: await task('Compare travel insurance', { channelId: work.id, suggestedByThreadId: work.threadId, dueAtIso: sgtIso('2026-12-17T12:00:00') }),
    kyoto: await task('Book the Kyoto hotel', { channelId: travel.id }, { threadId: 'claude-task-kyoto' }),
    bill: await task('Pay the phone bill', { dueAtIso: sgtIso('2026-12-14T12:00:00') }),
  }
  env.clock.now = sgt('2026-12-11T10:00:00')
  ids.errand = await task('Post the old parcel', { channelId: work.id }, { completed: true })
  env.clock.now = sgt('2026-12-13T20:00:00')
  ids.deposit = await task('Pay the deposit', { channelId: work.id }, { completed: true })
  env.follower.states.set(ids.waiting.id, { state: 'needs_input', atIso: null, outcome: '' })
  env.follower.states.set(ids.flights.id, finishedAt('2026-12-13T21:14:00', 'Found three options under S$900.'))
  env.follower.states.set(ids.report.id, finishedAt('2026-12-13T17:30:00', 'The report is in the shared folder.'))
  env.follower.states.set(ids.newsletter.id, { state: 'working', atIso: null, outcome: '' })
  env.follower.states.set(ids.kyoto.id, { state: 'needs_input', atIso: null, outcome: '' })

  env.clock.now = sgt('2026-12-13T10:00:00')
  await env.inboxStore.post(card({ kind: 'decision', title: 'Ryokan or hotel?', options: ['Ryokan', 'Hotel'], threadId: travel.threadId, threadTitle: 'Travel' }))
  env.clock.now = sgt('2026-12-13T11:00:00')
  await env.inboxStore.post(card({ title: 'Dark mode', threadId: 'claude-elsewhere', threadTitle: 'Dark mode' }))
  const { item: snoozed } = await env.inboxStore.post(card({ title: 'Expense report', threadId: work.threadId, threadTitle: 'Work' }))
  await env.inboxStore.snooze(snoozed.id, sgtIso('2026-12-15T09:00:00'))
  const { item: answered } = await env.inboxStore.post(card({ title: 'Slide deck', threadId: work.threadId, threadTitle: 'Work' }))
  await env.inboxStore.resolve(answered.id, { verdict: 'approve' })
  // Its answer reached Work's chat at once, as it does when the chat is idle.
  await env.inboxStore.recordDelivery([answered.id], '')
  env.clock.now = sgt('2026-12-13T21:15:00')
  await env.inboxStore.post(card({ title: 'Flight options', threadId: 'claude-task-flights', threadTitle: 'Book flights to Tokyo' }))
  env.clock.now = sgt('2026-12-14T07:40:00')
  await env.inboxStore.post(card({ kind: 'decision', priority: 'urgent', title: 'Which hotel?', options: ['Hilton', 'Marriott'], recommendation: 'The Hilton, by the venue.', threadId: work.threadId, threadTitle: 'Work' }))
  return { work, travel, ids }
}

const link = (todo) => `[${todo.text}](#/?todo=${todo.id})`
const REPLY_RULES = `How to reply:
- Make any tool calls first, then write your reply.
- Start with one line of at most 80 characters on what needs the user, such as "Two things need you: the hotel choice and the visa form."
- Then at most 5 bullets, the most pressing first, one task each, with the task's link as written above.
- Say what each has ready or needs in plain words ("Your heat pump note is ready to read"), never its state on the list ("Ready for review") or how to clear it. Where one needs a decision, say what you suggest and why.
- Use judgment with what you find on your own: add what the user clearly has to do by a date (a deadline, a payment, a booking at risk, a reply they owe) as their own to-do (todo_update add with userDoes: true), grouping several that serve one goal into one checklist (one to-do whose steps are its items, each with its dueAtIso), and suggest (add without userDoes) only what's optional or what you're unsure they want. When a look finds many things, group the ones that belong together; put what matters now first, say in one line what you added, and don't repeat what's already on their list. Never add your own steps or checks; you can't start tasks during a check-in.
- For anything that needs the user, do the part you can first (compare, check, draft, prepare), then bring them a decision with your recommendation, not a bare to-do. Only a step they alone can do, such as paying, signing, turning up or collecting a document, becomes their to-do, with everything else for it ready. Do quick legwork, such as a draft, now; suggest longer legwork as a task whose note says what you'll do once they start it, such as "Once you start, I'll compare winter cars and leave the booking to you."
- When something they said they'd do comes due, remind them, with a draft ready when one helps.
- Post a decision card with inbox_post only for a choice only the user can make, with your recommendation.
- If you have mail or calendar tools, use them to find what needs the user today.
- If nothing needs the user, reply exactly: Nothing needs you right now.`
/** What every morning brief does as it reads mail and the calendar. */
const MAIL_RULES = `Read the calendar with the mail: flag a clash ahead of time, such as a meeting during a flight or a trip, and for a trip or event in the coming weeks, check what's still unbooked or undone, such as "Japan trip in 40 days; the rental car isn't booked yet". If a search fails, try a simpler query; if it still fails, your reply's first line says what you couldn't check. Write down facts worth keeping, such as flight times, in the user's notes: add to an existing note on the topic; don't start a new one. Draft, don't send: for a reply the user owes, create a draft reply in its thread, in the mail account it came to, with a create-draft call (send, reply and forward commands send at once), and add their to-do to send it, such as "Send the reply to Isabel (draft ready)". Never send, archive or delete anything without their explicit OK.`
/** The morning brief's mail and calendar part before any brief ran: the first look. */
const FIRST_LOOK = `Mail and calendar: take a first look with your mail and calendar tools, in every account you can reach:
- the last 6 months of mail, for anything still ahead: bookings, itineraries, tickets, reservations, renewals, bills, deadlines and appointments. Search by kind of mail, such as "booking confirmation" or "itinerary", not only by date;
- the last 4 weeks of mail from people, for any still waiting for the user's reply;
- the next 3 months of the calendar.
${MAIL_RULES}`
/** The morning brief's mail and calendar part after that: only what's new, then what's coming up. */
const LATER_LOOK = `Mail and calendar: with your mail and calendar tools, in every account you can reach, read only what's new since the last check-in. Then remind the user of what's coming up, from their calendar, the tasks due later and their notes.
${MAIL_RULES}`

// ── The digest ──────────────────────────────────────────────────────────────

test("a check-in sends its channel's chat what the channel has now, in the Tasks list's groups: what needs input and what's ready (cards with them), what's due, what finished since the last check-in, what's in progress, suggested and due later", async (t) => {
  const env = await setUp(t)
  const { work, ids } = await seed(env)
  // Sunday's check-in, run by hand at 6 PM, is the last one that finished.
  env.clock.now = sgt('2026-12-13T18:00:00')
  await env.checkIns.runNow(work.id)
  await env.finish(work.threadId)
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })

  await env.tickAt('2026-12-14T08:00:00.050')
  await eventually(() => assert.equal(env.sent().length, 2))
  const message = env.sent()[1]
  assert.deepEqual([message.threadId, message.model], [work.threadId, undefined], "the channel's own chat, on its own model")
  assert.deepEqual([env.sent()[0].effort, message.effort, env.efforts.get(work.threadId)], ['high', undefined, 'high'], 'at high effort: Sunday\'s check-in raised it, and nothing since brought its own back')
  assert.equal(message.text, `[Check-in] Mon 14 Dec, 8:00 AM
This is the scheduled check-in for “Work”, sent by CodexUI, not typed by the user. Their phone shows the first line of your reply as the alert. The last check-in ran on Sun 13 Dec at 6:00 PM.

What the channel has now:

Needs input (2):
- “Which hotel?” needs the user's answer, from “Work”, posted at 7:40 AM, urgent. Options: Hilton; Marriott. Recommended: The Hilton, by the venue.
- ${link(ids.waiting)}: its chat needs the user's input: an answer, an OK or a decision.

Ready for review (1):
- “Flight options” is ready for the user's review, from “Book flights to Tokyo”, posted on Sun 13 Dec at 9:15 PM.

Due today or overdue (1):
- ${link(ids.passport)}: overdue since Sun 13 Dec; their own to-do.

Finished or failed since the last check-in (2):
- ${link(ids.flights)}: finished on Sun 13 Dec at 9:14 PM. Its last reply: “Found three options under S$900.”
- ${link(ids.deposit)}: marked done on Sun 13 Dec at 8:00 PM.

In progress (1):
- ${link(ids.newsletter)}: its chat is working on it.

Suggested (1):
- ${link(ids.tyres)}: an idea, waiting for the user to start it.

Later (2):
- ${link(ids.insurance)}: due Thu 17 Dec; an idea, waiting for the user to start it.
- ${link(ids.lessons)}: due Sun 20 Dec; their own to-do.

${REPLY_RULES}`)
  // The page reads it back as one check-in, however many blank lines it holds.
  assert.deepEqual(parseChatMail(message.text).map((part) => [part.kind, part.checkIn?.time]), [['checkIn', '8:00 AM']])
})

test("Everything's check-in, the morning brief, covers every channel grouped by channel, and names a channel that checks in by itself in one line", async (t) => {
  const env = await setUp(t)
  const { work, travel, ids } = await seed(env)
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })
  await env.checkIns.set(travel.id, { enabled: false, rule: AT_7_30 })

  env.clock.now = sgt('2026-12-14T08:00:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 1))
  const [message] = env.sent()
  assert.equal(message.threadId, 'claude-everything-chat')
  assert.equal(message.text, `[Check-in] Mon 14 Dec, 8:00 AM
This is the scheduled check-in for “Everything”, sent by CodexUI, not typed by the user. Their phone shows the first line of your reply as the alert. It covers every channel, grouped by channel, this one first. No check-in has run before, so this one takes a first look at mail and the calendar.

Channel “Everything”, the main channel, this chat:

Ready for review (1):
- “Dark mode” is ready for the user's review, from “Dark mode”, posted on Sun 13 Dec at 11:00 AM.

Due today or overdue (1):
- ${link(ids.bill)}: due today; their own to-do.

Channel “Travel”, linked as [Travel](#/thread/claude-travel-chat):

Needs input (2):
- “Ryokan or hotel?” needs the user's answer, from “Travel”, posted on Sun 13 Dec at 10:00 AM. Options: Ryokan; Hotel.
- ${link(ids.kyoto)}: its chat needs the user's input: an answer, an OK or a decision.

“Work” checks in by itself daily at 8:00 AM, so what it has isn't listed here.

${FIRST_LOOK}

How to reply:
- Make any tool calls first, then write your reply.
- Start with one line of at most 80 characters on what needs the user, such as "Two things need you: the hotel choice and the visa form."
- Then at most 5 bullets in all, one task each, with the task's link as written above, grouped by channel: each group under its channel's name, linked as written above, this channel's first, and the most pressing first in each. Leave out a channel with nothing for the user.
- Unless nothing needs the user, end with one line naming each channel that checks in by itself, and when, as written above.
- Say what each has ready or needs in plain words ("Your heat pump note is ready to read"), never its state on the list ("Ready for review") or how to clear it. Where one needs a decision, say what you suggest and why.
- Use judgment with what you find on your own: add what the user clearly has to do by a date (a deadline, a payment, a booking at risk, a reply they owe) as their own to-do (todo_update add with userDoes: true), grouping several that serve one goal into one checklist (one to-do whose steps are its items, each with its dueAtIso), and suggest (add without userDoes) only what's optional or what you're unsure they want. When a look finds many things, group the ones that belong together; put what matters now first, say in one line what you added, and don't repeat what's already on their list. Never add your own steps or checks; you can't start tasks during a check-in.
- For anything that needs the user, do the part you can first (compare, check, draft, prepare), then bring them a decision with your recommendation, not a bare to-do. Only a step they alone can do, such as paying, signing, turning up or collecting a document, becomes their to-do, with everything else for it ready. Do quick legwork, such as a draft, now; suggest longer legwork as a task whose note says what you'll do once they start it, such as "Once you start, I'll compare winter cars and leave the booking to you."
- When something they said they'd do comes due, remind them, with a draft ready when one helps.
- Post a decision card with inbox_post only for a choice only the user can make, with your recommendation.
- If nothing needs the user and every search worked, reply exactly: Nothing needs you right now.`, "Travel's check-in is off, so its tasks are here under its name; Work's is on, so it gets one line")
  for (const left of [ids.waiting, ids.flights, ids.passport, ids.newsletter, ids.tyres, ids.deposit]) assert.equal(message.text.includes(left.id), false, `${left.text} is Work's`)
  assert.deepEqual(parseChatMail(message.text).map((part) => part.kind), ['checkIn'], 'still one part')
})

test('a card its chat closed is no longer in the morning brief, and its channel lists only what is still open', async (t) => {
  const env = await setUp(t)
  const { travel, ids } = await seed(env)
  const ryokan = (await env.inbox.read()).items.find((item) => item.title === 'Ryokan or hotel?')
  assert.equal((await env.inbox.close(travel.threadId, ryokan.id, 'You answered in chat')).closed, true)
  env.clock.now = sgt('2026-12-14T08:00:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 1))
  const text = env.sent()[0].text
  assert.equal(text.includes('Ryokan or hotel?'), false, text)
  assert.ok(text.includes(`Channel “Travel”, linked as [Travel](#/thread/claude-travel-chat):\n\nNeeds input (1):\n- ${link(ids.kyoto)}: its chat needs the user's input: an answer, an OK or a decision.\n\n`), text)
  assert.ok(text.includes('Ready for review (1):\n- “Dark mode” is ready for the user\'s review'), 'the cards still open stay')
})

test("Everything's brief names the channels with nothing open in one line, links only a channel with a chat, and says so when nothing is open anywhere", async (t) => {
  const env = await setUp(t)
  const garden = await env.channel('Garden')
  const { channel: home } = await env.channels.create({ name: 'Home', icon: 'home', color: 'green' })
  const { todo } = await env.todos.create({ text: 'Fix the gate', note: null, cwd: null, dueAtIso: null, channelId: home.id, suggestedByThreadId: 'claude-elsewhere' })
  env.clock.now = sgt('2026-12-14T08:00:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 1))
  const text = env.sent()[0].text
  assert.ok(text.includes('Channel “Everything”, the main channel, this chat:\n\nNothing is open here.\n\nChannel “Home”:\n\n'), 'a channel without a chat has no link')
  assert.ok(text.includes(`[Fix the gate](#/?todo=${todo.id})`))
  assert.ok(text.includes(`\n\nNothing is open in “Garden”.\n\n${FIRST_LOOK}\n\nHow to reply:`))
  assert.equal(text.includes('checks in by itself'), false)

  await env.todos.delete(todo.id)
  await env.finish('claude-everything-chat')
  env.clock.now = sgt('2026-12-14T09:30:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 2))
  assert.ok(env.sent()[1].text.includes(`\n\nNothing is open in any channel: no task is waiting, due, working or suggested, and no card is open.\n\n${LATER_LOOK}\n\nHow to reply:`))
  assert.equal(garden.threadId.length > 0, true)
})

test("a check-in whose digest can't read the cards or how tasks are going says so, and still goes", async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  const { todo } = await env.todos.create({ text: 'Draft the newsletter', note: null, cwd: null, dueAtIso: null, channelId: work.id })
  await env.todos.update(todo.id, { threadId: 'claude-task-newsletter' })
  env.follower.progress = async () => { throw new Error('the follower is restarting') }
  env.cards.read = async () => { throw new Error('codexui-inbox.json is not valid inbox state; fix it or move it aside.') }
  // Started a while ago, so not "just started": with no word from its chat, it shows only as started.
  env.clock.now += 10 * 60_000

  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 1))
  const { text } = env.sent()[0]
  assert.ok(text.includes("No check-in has run before, so this covers the last 24 hours. CodexUI couldn't read how the tasks' chats are going (the follower is restarting), so a started task shows only as started. CodexUI couldn't read the cards (codexui-inbox.json is not valid inbox state; fix it or move it aside.), so none are listed.\n"), text)
  assert.ok(text.includes(`In progress (1):\n- ${link({ ...todo, text: 'Draft the newsletter' })}: started; its chat hasn't reported back yet.`), text)
})

test('a waiting check-in builds its digest once a minute, however often the mailbox asks', async (t) => {
  const env = await setUp(t)
  const { work } = await seed(env)
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })
  env.replying.add(work.threadId)
  await env.tickAt('2026-12-14T08:00:00.050')
  const before = env.follower.calls
  // Mail for other chats makes the mailbox ask every source what waits.
  for (let index = 0; index < 5; index += 1) {
    env.mailbox.wake(`claude-other-${String(index)}`)
    await delay(5)
  }
  await eventually(() => assert.equal(env.follower.calls, before + 1))
  await delay(20)
  assert.equal(env.follower.calls, before + 1, 'built once')
  env.clock.now += DIGEST_TTL_MS
  env.mailbox.wake('claude-other-later')
  await eventually(() => assert.equal(env.follower.calls, before + 2, 'a minute later it is built again'))
  assert.equal(env.sent().length, 0, "nothing goes to the channel's chat while it replies")

  env.replying.clear()
  env.emit(completed(work.threadId, 'turn-jo'))
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.match(env.sent()[0].text, /^\[Check-in\] Mon 14 Dec, 8:00 AM\n/u)
})

// ── The push ────────────────────────────────────────────────────────────────

/** The notification router as the server runs it, with the real Web Push notifier on a scratch state file and one device. */
async function openRouter(env, t) {
  const pushState = join(env.directory, 'codexui-web-push.json')
  const names = ['CODEX_HOME', 'CODEXUI_WEB_PUSH_STATE_FILE', 'CODEXUI_WEB_PUSH_PUBLIC_KEY', 'CODEXUI_WEB_PUSH_PRIVATE_KEY']
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  Object.assign(process.env, { CODEX_HOME: env.directory, CODEXUI_WEB_PUSH_STATE_FILE: pushState, CODEXUI_WEB_PUSH_PUBLIC_KEY: '', CODEXUI_WEB_PUSH_PRIVATE_KEY: '' })
  globalThis.__recordedPushes = []
  t.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  })
  await writeFile(pushState, JSON.stringify({
    vapid: { publicKey: 'test-public', privateKey: 'test-private' },
    subscriptions: [{ subscription: { endpoint: 'https://push.example.test/device', keys: { p256dh: 'test', auth: 'test' } }, mode: 'always' }],
    history: [],
    dismissals: [],
  }))
  const webPush = createWebPushTurnNotifier()
  const quiet = { on: false }
  const held = []
  const router = createTurnNotificationRouter({
    bridge: {
      listThreads: async () => ({ data: [], nextCursor: null }),
      readThread: async () => ({ thread: {} }),
      subscribeNotifications: (listener) => {
        env.listeners.push(listener)
        return () => env.listeners.splice(env.listeners.indexOf(listener), 1)
      },
    },
    telegramTurnNotifier: { handleNotification() {}, sendScheduledMessage: async () => {} },
    webPushTurnNotifier: webPush,
    quietHours: { isQuiet: () => quiet.on, hold: (push) => held.push(push) },
    backfillRequestTimeoutMs: 20,
  })
  env.cleanups.push(() => router.dispose())
  const pushes = () => globalThis.__recordedPushes.map(({ title, body }) => [title, body])
  const history = async () => (await webPush.readHistory()).items.map((item) => [item.title, item.body])
  return { quiet, held, pushes, history }
}

test("every check-in's reply runs at high effort, or the chat's own when that is more; the chat's next message brings its own effort back", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const work = await env.channel('Work')
  assert.equal(CHECK_IN_EFFORT, 'high')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.equal(env.sent()[0].effort, 'high', 'the morning brief')
  await env.finish(BRIEF_CHAT)

  // A card's answer, the next message to Everything's chat, brings its medium back.
  const { item } = await env.inboxStore.post(card({ title: 'Lift passes', threadId: BRIEF_CHAT, threadTitle: 'Everything' }))
  await env.inbox.answer(item.id, { verdict: 'approve' })
  await eventually(() => assert.equal(env.sent().length, 2))
  assert.deepEqual([env.sent()[1].effort, env.efforts.get(BRIEF_CHAT)], ['medium', 'medium'])

  env.efforts.set(work.threadId, 'max')
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 3))
  assert.deepEqual([env.sent()[2].threadId, env.sent()[2].effort], [work.threadId, undefined], 'a chat at max keeps it')
})

test("a check-in's reply alerts once, as \"Check-in · <channel>\" with its first line; a card it posts doesn't alert unless urgent", async (t) => {
  const env = await setUp(t)
  const { work, ids } = await seed(env)
  const router = await openRouter(env, t)
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })
  await env.tickAt('2026-12-14T08:00:00.050')
  await eventually(() => assert.equal(env.sent().length, 1))

  // Mid check-in, the chat posts a decision card: it waits in the Tasks list, and the check-in's push names it.
  await env.inbox.post(work.threadId, card({ kind: 'decision', title: 'Hilton or Marriott?', options: ['Hilton', 'Marriott'] }))
  const reply = `Two things need you: the hotel choice and the passport.\n\n- ${link(ids.waiting)} waits for your OK.\n- ${link(ids.passport)} is overdue.`
  const params = await env.finish(work.threadId, { reply })
  assert.deepEqual(params[RUN_TURN_TAG], { notify: 'always', title: 'Check-in · Work', body: 'Two things need you: the hotel choice and the passport.' })
  await eventually(() => assert.deepEqual(router.pushes(), [['Check-in · Work', 'Two things need you: the hotel choice and the passport.']]))
  await delay(30)
  assert.equal(router.pushes().length, 1, 'one push: the card did not alert')
  assert.deepEqual(env.alerts(), [])
  assert.deepEqual(await router.history(), [['Check-in · Work', 'Two things need you: the hotel choice and the passport.']])
})

test("\"Nothing needs you right now.\" sends nothing; quiet hours hold a check-in's push; a failed check-in alerts as failed", async (t) => {
  const env = await setUp(t)
  const { work } = await seed(env)
  const router = await openRouter(env, t)
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })

  await env.tickAt('2026-12-14T08:00:00.050')
  const nothing = await env.finish(work.threadId, { reply: '**Nothing needs you right now**' })
  assert.deepEqual(nothing[RUN_TURN_TAG], { notify: 'failure', title: 'Check-in · Work' })
  assert.equal(turnAlerts(nothing, 'completed'), false)
  await delay(40)
  assert.deepEqual(router.pushes(), [])
  assert.deepEqual(await router.history(), [], 'not in the push history either')

  // Overnight quiet hours hold it, as any finished reply.
  router.quiet.on = true
  await env.tickAt('2026-12-15T08:00:00.050')
  await env.finish(work.threadId, { reply: 'One thing needs you: the visa form.\n\n- It is due Friday.' })
  await eventually(() => assert.deepEqual(router.held.map(({ kind, title }) => [kind, title]), [['finished', 'Check-in · Work']]))
  assert.deepEqual(router.pushes(), [], 'held for the summary')
  assert.deepEqual(await router.history(), [['Check-in · Work', 'One thing needs you: the visa form.']])

  router.quiet.on = false
  await env.tickAt('2026-12-16T08:00:00.050')
  await env.finish(work.threadId, { status: 'failed', error: 'Claude hit its usage limit.', reply: CHECK_IN_NOTHING_REPLY })
  await eventually(() => assert.deepEqual(router.pushes(), [['Failed · Check-in · Work', 'Claude hit its usage limit.']]))
  assert.deepEqual((await env.runs()).map((run) => run.status), ['finished', 'finished', 'failed'])
})

// ── Guards while a check-in runs ────────────────────────────────────────────

test("while a check-in's reply runs in its chat, todo_update start refuses there and its cards alert only when urgent", async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  const started = []
  const tool = createTodoTool({
    store: env.todos,
    publish() {},
    readThreadCwd: async () => env.directory,
    readChannels: async () => (await env.channelStore.read()).channels,
    taskChats: {
      ready: async () => {},
      checkFolder: async (cwd) => cwd,
      start: async ({ name }) => {
        started.push(name)
        return { threadId: `claude-task-${String(started.length)}`, turnId: 'turn-task' }
      },
      send: async () => {},
      chatTitle: async () => '',
    },
    isCheckInTurn: (threadId) => checkInRunsIn(env.scheduler, threadId),
  })
  await env.checkIns.runNow(work.id)
  const run = await eventually(async () => {
    const [found] = await env.runs()
    assert.equal(found?.status, 'started')
    return found
  })
  assert.equal(env.scheduler.activeRun(work.threadId).owner, 'checkIn')

  await assert.rejects(tool.run(work.threadId, { action: 'start', text: 'Book the rental car' }, run.turnId), { message: "A check-in doesn't start tasks: suggest the work with add instead, for the user to start." })
  await assert.rejects(tool.run(work.threadId, { action: 'start', text: 'Book the rental car', here: true }, run.turnId), /A check-in doesn't start tasks/u)
  assert.match(await tool.run(work.threadId, { action: 'add', text: 'Book the rental car' }), /^Added "Book the rental car"/u, 'a check-in suggests work')
  assert.match(await tool.run('claude-other-chat', { action: 'start', text: 'Renew the visa' }, 'turn-other'), /^Started "Renew the visa"/u, 'another chat starts tasks as before')
  assert.deepEqual(started, ['Renew the visa'])

  await env.inbox.post(work.threadId, card({ kind: 'decision', title: 'Which hotel?', options: ['A', 'B'] }))
  await env.inbox.post(work.threadId, card({ title: 'Visa form', priority: 'high' }))
  await env.inbox.post(work.threadId, card({ kind: 'decision', title: 'Pay the deposit today?', priority: 'urgent', options: ['Yes', 'No'] }))
  await env.inbox.post('claude-other-chat', card({ title: 'Dark mode' }))
  assert.deepEqual(env.alerts(), ['Pay the deposit today?', 'Dark mode'])

  await env.finish(work.threadId, { reply: 'Three things need you: the hotel, the visa form and the deposit.' })
  assert.equal(env.scheduler.activeRun(work.threadId), null)
  assert.match(await tool.run(work.threadId, { action: 'start', text: 'Book the airport taxi' }, 'turn-jo'), /^Started "Book the airport taxi"/u, 'once the check-in is over, its chat starts tasks again')
  await env.inbox.post(work.threadId, card({ kind: 'decision', title: 'Window or aisle?', options: ['Window', 'Aisle'] }))
  assert.equal(env.alerts().at(-1), 'Window or aisle?')
})

test('a check-in that comes due waits while the user writes in its channel, up to its grace; Run now goes at once', async (t) => {
  const env = await setUp(t, { retryIntervalMs: 5 })
  const work = await env.channel('Work')
  await env.mailbox.start()
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })

  env.clock.now = sgt('2026-12-14T07:55:00')
  env.mailbox.userWrote(work.threadId)
  await env.tickAt('2026-12-14T08:00:00.050')
  await delay(40)
  assert.deepEqual(env.sent(), [], 'the user wrote 5 minutes ago')
  env.clock.now = sgt('2026-12-14T08:04:59')
  await delay(40)
  assert.deepEqual(env.sent(), [], 'still within 10 minutes of it')
  env.clock.now = sgt('2026-12-14T07:55:00') + USER_WROTE_WAIT_MS
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.match(env.sent()[0].text, /^\[Check-in\] Mon 14 Dec, 8:00 AM\n/u)
  await env.finish(work.threadId)

  // Writing on and off all morning, past the check-in's grace: it is skipped, not sent late.
  for (const wall of ['2026-12-15T07:58:00', '2026-12-15T08:06:00', '2026-12-15T08:15:00', '2026-12-15T09:05:00', '2026-12-15T09:55:00']) {
    env.clock.now = sgt(wall)
    env.mailbox.userWrote(work.threadId)
    if (wall === '2026-12-15T07:58:00') await env.tickAt('2026-12-15T08:00:00.050')
    await delay(20)
  }
  assert.equal(CHECK_IN_GRACE_MS, 2 * 60 * 60_000)
  await env.tickAt('2026-12-15T10:00:00.050')
  await delay(20)
  assert.deepEqual((await env.runs()).map((run) => [run.status, run.reason]), [['finished', ''], ['skipped', 'Its chat stayed busy until it was too late to start.']])
  assert.equal(env.sent().length, 1)

  // The user asks for one while writing there: it goes now.
  env.clock.now = sgt('2026-12-15T10:30:00')
  env.mailbox.userWrote(work.threadId)
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 2))
  assert.match(env.sent()[1].text, /^\[Check-in\] Tue 15 Dec, 10:30 AM\n/u)
})

// ── Switching on, running by hand, deleting ─────────────────────────────────

test('a check-in starts switched off and never runs by itself until it is on; switched on, it runs at its time', async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  assert.deepEqual(await env.checkIns.read(work.id), { channelId: work.id, scheduleId: null, enabled: false, rule: DEFAULT_CHECK_IN_RULE, prompt: null, atQuietHoursEnd: false })
  const set = await env.checkIns.set(work.id, { rule: AT_7_30 })
  assert.equal(set.enabled, false, 'set for the first time without enabled, it is off')
  for (const day of ['14', '15', '16']) await env.tickAt(`2026-12-${day}T07:30:00.050`)
  assert.deepEqual(await env.runs(), [])
  assert.deepEqual(env.sent(), [])

  env.clock.now = sgt('2026-12-16T09:00:00')
  assert.equal((await env.checkIns.set(work.id, { enabled: true })).enabled, true)
  await env.tickAt('2026-12-16T09:01:00')
  assert.deepEqual(await env.runs(), [], "7:30 passed while it was off: it doesn't run late")
  await env.tickAt('2026-12-17T07:30:00.050')
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.deepEqual((await env.runs()).map((run) => [run.trigger, run.occurrenceIso]), [['schedule', sgtIso('2026-12-17T07:30:00')]])
})

/** The channel and check-in routes on a loopback port, as the bridge mounts them. */
async function openRoutes(env, t) {
  const channelRoute = createChannelRoutes(env.channels)
  const checkInRoute = createCheckInRoutes(env.checkIns)
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const route = async () => (await channelRoute(req, res, url)) || (await checkInRoute(req, res, url))
    route().then(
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
  env.cleanups.push(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  const origin = `http://127.0.0.1:${String(server.address().port)}`
  return async (method, path, body) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }
}

test("a channel's check-in is read and set over HTTP, its rule checked, and every change published", async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  const call = await openRoutes(env, t)
  const path = `/codex-api/channels/${work.id}/check-in`

  assert.deepEqual(await call('GET', path), { status: 200, body: { data: { channelId: work.id, scheduleId: null, enabled: false, rule: DEFAULT_CHECK_IN_RULE, prompt: null, atQuietHoursEnd: false } } })
  assert.deepEqual(await call('GET', '/codex-api/channels/ch_000000000000/check-in'), { status: 404, body: { error: 'This channel no longer exists.' } })
  assert.equal((await call('GET', '/codex-api/channels/everything/check-in')).body.data.enabled, false, 'Everything has one too')
  const refused = await call('PUT', path, { enabled: true, rule: { kind: 'repeat', rrule: 'FREQ=MINUTELY' } })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /hour/u, 'checkNewRule says why')
  assert.deepEqual(await call('PUT', path, {}), { status: 400, body: { error: 'Send enabled, rule, prompt or atQuietHoursEnd.' } })
  assert.deepEqual(await call('PUT', path, 'not json'), { status: 400, body: { error: 'Send the check-in as a JSON object: { enabled, rule, prompt, atQuietHoursEnd }.' } })
  assert.deepEqual(await call('PUT', path, { enabled: 'yes' }), { status: 400, body: { error: 'enabled is true or false.' } })
  assert.deepEqual(await call('PUT', path, { atQuietHoursEnd: 'yes' }), { status: 400, body: { error: 'atQuietHoursEnd is true or false.' } })
  assert.deepEqual(await call('PUT', path, { prompt: 42 }), { status: 400, body: { error: 'prompt is text, or null for the default.' } })
  assert.deepEqual((await env.scheduler.read()).schedules, [], 'nothing was saved')

  const on = await call('PUT', path, { enabled: true, rule: AT_7_30 })
  assert.equal(on.status, 200)
  const { scheduleId } = on.body.data
  assert.deepEqual(on.body.data, { channelId: work.id, scheduleId, enabled: true, rule: AT_7_30, prompt: null, atQuietHoursEnd: false })
  const [schedule] = (await env.scheduler.read()).schedules
  assert.deepEqual([schedule.id, schedule.owner, schedule.chat, schedule.notify, schedule.effort], [scheduleId, { kind: 'checkIn', channelId: work.id }, 'same', 'always', null])
  const events = () => env.published.filter((entry) => entry.method === SCHEDULES_UPDATED_METHOD)
  assert.deepEqual(events().at(-1).params.snapshot, await env.scheduler.read(), 'open pages hear of it')

  const off = await call('PUT', path, { enabled: false })
  assert.deepEqual(off.body.data, { channelId: work.id, scheduleId, enabled: false, rule: AT_7_30, prompt: null, atQuietHoursEnd: false }, 'the time stays')
  assert.equal(events().at(-1).params.snapshot.schedules[0].enabled, false)
  assert.equal((await env.scheduler.read()).schedules.length, 1, 'one check-in per channel')
  assert.deepEqual(await call('DELETE', path), { status: 404, body: { unhandled: true } })
})

test('Run now runs a check-in at once, switched off or never set, and refuses while one is still going', async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  const call = await openRoutes(env, t)
  env.clock.now = sgt('2026-12-14T14:37:00')

  const first = await call('POST', `/codex-api/channels/${work.id}/check-in/run`)
  assert.equal(first.status, 200)
  assert.deepEqual([first.body.data.run.trigger, first.body.data.run.status, first.body.data.run.occurrenceIso], ['manual', 'waiting', sgtIso('2026-12-14T14:37:00')])
  assert.deepEqual(first.body.data.checkIn, { channelId: work.id, scheduleId: first.body.data.run.scheduleId, enabled: false, rule: DEFAULT_CHECK_IN_RULE, prompt: null, atQuietHoursEnd: false }, 'never set: it is made, off')
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.match(env.sent()[0].text, /^\[Check-in\] Mon 14 Dec, 2:37 PM\n/u)
  assert.deepEqual(await call('POST', `/codex-api/channels/${work.id}/check-in/run`), { status: 409, body: { error: 'Its last run is still going.' } })
  assert.deepEqual(await call('GET', `/codex-api/channels/${work.id}/check-in/run`), { status: 404, body: { unhandled: true } })

  await env.finish(work.threadId)
  // Asked for while its chat replies, it waits for the chat through the clock's checks, though it is off.
  env.replying.add(work.threadId)
  env.clock.now = sgt('2026-12-14T15:00:00')
  assert.equal((await call('POST', `/codex-api/channels/${work.id}/check-in/run`)).status, 200)
  await env.tickAt('2026-12-14T15:01:00')
  assert.deepEqual((await env.runs()).map((run) => [run.trigger, run.status]), [['manual', 'finished'], ['manual', 'waiting']])
  env.replying.clear()
  env.emit(completed(work.threadId, 'turn-jo'))
  await eventually(() => assert.equal(env.sent().length, 2))
  await eventually(async () => assert.deepEqual((await env.runs()).map((run) => [run.trigger, run.status]), [['manual', 'finished'], ['manual', 'started']]))
  await env.tickAt('2026-12-15T08:00:00.050')
  assert.equal((await env.runs()).length, 2, 'still off: the clock never runs it')
  assert.deepEqual(await call('POST', '/codex-api/channels/ch_000000000000/check-in/run'), { status: 404, body: { error: 'This channel no longer exists.' } })
})

test("deleting a channel deletes its check-in and its runs: a check-in waiting for the channel's chat goes nowhere", async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  const travel = await env.channel('Travel')
  const call = await openRoutes(env, t)
  env.clock.now = sgt('2026-12-14T07:00:00')
  await call('PUT', `/codex-api/channels/${work.id}/check-in`, { enabled: true })
  const kept = (await call('PUT', `/codex-api/channels/${travel.id}/check-in`, { enabled: true, rule: { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' } })).body.data
  env.replying.add(work.threadId)
  await env.tickAt('2026-12-14T08:00:00.050')
  assert.deepEqual((await env.runs()).map((run) => [run.status, run.delivery?.state]), [['waiting', 'waiting']], "Work's check-in waits for its chat")

  assert.equal((await call('DELETE', `/codex-api/channels/${work.id}`)).status, 200)
  assert.deepEqual((await env.scheduler.read()).schedules.map((schedule) => schedule.id), [kept.scheduleId], "only Travel's check-in is left")
  assert.deepEqual(await env.runs(), [], 'and no run of Work’s')
  assert.deepEqual(await call('GET', `/codex-api/channels/${work.id}/check-in`), { status: 404, body: { error: 'This channel no longer exists.' } })
  env.replying.clear()
  env.emit(completed(work.threadId, 'turn-jo'))
  await delay(30)
  assert.deepEqual(env.sent(), [], "nothing goes to Work's old chat")
})

test("a check-in whose channel went without it, as in another CodexUI process, is deleted at its time instead of running", async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  env.clock.now = sgt('2026-12-14T07:00:00')
  await env.checkIns.set(work.id, { enabled: true })
  // The channel goes straight from the store, as another process would delete it.
  await env.channelStore.remove(work.id)
  await env.tickAt('2026-12-14T08:00:00.050')
  assert.deepEqual(await env.scheduler.read().then((snapshot) => [snapshot.schedules, snapshot.runs]), [[], []])
  assert.equal(env.published.some((entry) => entry.method === 'codexui/schedule/alert'), false, 'nobody is alerted')
  assert.deepEqual(env.sent(), [])
})

// ── The morning brief ───────────────────────────────────────────────────────

const AT_6_45 = { kind: 'repeat', rrule: 'FREQ=DAILY;BYHOUR=6;BYMINUTE=45' }
const BRIEF_CHAT = 'claude-everything-chat'

test("the morning brief is switched on once: Everything's check-in, daily at 8:00 AM as quiet hours end; switching it off sticks", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const made = await env.checkIns.applyBriefDefault()
  assert.deepEqual([made.owner, made.enabled, made.atQuietHoursEnd, made.rule], [{ kind: 'checkIn', channelId: 'everything' }, true, true, DEFAULT_CHECK_IN_RULE])
  assert.deepEqual(await env.checkIns.read('everything'), { channelId: 'everything', scheduleId: made.id, enabled: true, rule: DEFAULT_CHECK_IN_RULE, prompt: null, atQuietHoursEnd: true })
  await env.tickAt('2026-12-14T08:00:00.050')
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.match(env.sent()[0].text, /^\[Check-in\] Mon 14 Dec, 8:00 AM\nThis is the scheduled check-in for “Everything”/u)
  await env.finish(BRIEF_CHAT)

  // Jo switches it off: the next start leaves it off, and it never runs by itself again.
  await env.checkIns.set('everything', { enabled: false })
  assert.equal(await env.checkIns.applyBriefDefault(), null)
  assert.equal((await env.checkIns.read('everything')).enabled, false)
  await env.tickAt('2026-12-15T08:00:00.050')
  assert.equal((await env.runs()).length, 1)

  // A brief Jo set before the default came stays as he set it.
  const before = await setUp(t)
  await before.checkIns.set('everything', { rule: AT_7_30 })
  assert.equal(await before.checkIns.applyBriefDefault(), null)
  assert.deepEqual(await before.checkIns.read('everything').then(({ enabled, rule, atQuietHoursEnd }) => [enabled, rule, atQuietHoursEnd]), [false, AT_7_30, false])
})

test('a check-in that comes when quiet hours end moves with them, at 8:00 AM while they are off; one at a set time stays', async (t) => {
  const env = await setUp(t)
  const rrule = async () => (await env.checkIns.read('everything')).rule.rrule
  await env.checkIns.set('everything', { enabled: true, atQuietHoursEnd: true })
  assert.equal(await rrule(), 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', 'quiet hours are off: 8:00 AM')

  Object.assign(env.quiet, { enabled: true, from: '23:30', to: '07:15' })
  await env.checkIns.quietHoursChanged()
  assert.equal(await rrule(), 'FREQ=DAILY;BYHOUR=7;BYMINUTE=15')
  // Days picked while it follows quiet hours keep their days and take quiet hours' time.
  await env.checkIns.set('everything', { rule: { kind: 'repeat', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0' } })
  assert.equal(await rrule(), 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=15')
  env.quiet.enabled = false
  await env.checkIns.quietHoursChanged()
  assert.equal(await rrule(), 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0')

  // A set time stays where Jo put it whatever quiet hours do.
  await env.checkIns.set('everything', { atQuietHoursEnd: false, rule: AT_6_45 })
  Object.assign(env.quiet, { enabled: true, to: '09:00' })
  await env.checkIns.quietHoursChanged()
  assert.deepEqual(await env.checkIns.read('everything').then(({ rule, atQuietHoursEnd }) => [rule, atQuietHoursEnd]), [AT_6_45, false])
  const refused = await env.checkIns.set('everything', { atQuietHoursEnd: true, rule: { kind: 'repeat', rrule: 'FREQ=MINUTELY' } }).catch((error) => error.message)
  assert.match(refused, /hour/u, 'a rule the scheduler refuses is refused, not quietly replaced')
})

test("the user's own wishes for a check-in reach its [Check-in] part, which stays one part", async (t) => {
  const env = await setUp(t)
  const work = await env.channel('Work')
  const set = await env.checkIns.set(work.id, { enabled: true, prompt: '  Include my calendar; skip job radar.  ' })
  assert.equal(set.prompt, 'Include my calendar; skip job radar.')
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 1))
  const { text } = env.sent()[0]
  assert.ok(text.includes('No check-in has run before, so this covers the last 24 hours. The user\'s own wishes for this check-in, in their words: “Include my calendar; skip job radar.” Follow them over the steps below where the two differ.\n'), text)
  assert.deepEqual(parseChatMail(text).map((part) => part.kind), ['checkIn'])
  await env.finish(work.threadId)

  assert.equal((await env.checkIns.set(work.id, { prompt: '' })).prompt, null, 'cleared')
  env.clock.now = sgt('2026-12-13T10:00:00')
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 2))
  assert.equal(env.sent()[1].text.includes('wishes'), false)
})

test("the morning brief takes a first look at mail and the calendar, then reads only what's new and says what's coming up; the user's wishes still win", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const work = await env.channel('Work')
  await env.checkIns.set('everything', { prompt: 'Leave out my work mail.' })
  env.clock.now = sgt('2026-12-14T08:00:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 1))
  const first = env.sent()[0].text
  assert.ok(first.includes(' No check-in has run before, so this one takes a first look at mail and the calendar. The user\'s own wishes for this check-in, in their words: “Leave out my work mail.” Follow them over the steps below where the two differ.\n'), first)
  assert.ok(first.includes(`\n\n${FIRST_LOOK}\n\nHow to reply:\n`), 'the first look comes before how to reply, so its searches come first')
  assert.ok(first.includes(`\n- ${FINDINGS_RULE} Never add your own steps or checks; you can't start tasks during a check-in.\n`), "the judgment a channel's instructions give, word for word")
  assert.equal(first.includes('the last 24 hours'), false, 'mail and the calendar get the first look, not the last day')
  assert.ok(first.includes(` don't start a new one. ${DRAFT_RULE}\n`), "a reply the user owes becomes a draft, in the words a channel's instructions use")
  await env.finish(BRIEF_CHAT)

  env.clock.now = sgt('2026-12-15T08:00:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 2))
  const later = env.sent()[1].text
  assert.ok(later.includes(' The last check-in ran on Mon 14 Dec at 8:00 AM. '), later)
  assert.ok(later.includes(`\n\n${LATER_LOOK}\n\nHow to reply:\n`), later)
  for (const look of [first, later]) assert.ok(look.includes(`\n${CALENDAR_RULE} If a search fails, `), "the first look and every later one read the calendar with the mail, in a channel's words")
  assert.equal(later.includes('first look'), false)
  assert.ok(later.endsWith('\n- If nothing needs the user and every search worked, reply exactly: Nothing needs you right now.'), 'a search that failed is never hidden behind "nothing"')
  assert.deepEqual(parseChatMail(later).map((part) => part.kind), ['checkIn'], 'still one part')

  // A channel's own check-in doesn't read mail by itself: it keeps the one line it had.
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 3))
  const own = env.sent()[2].text
  assert.equal(own.includes('Mail and calendar:'), false, own)
  assert.ok(own.endsWith(`\n${REPLY_RULES.split('\n').slice(-4).join('\n')}`), own)
})

test("the morning brief tells what quiet hours held back in place of their summary, when it comes as they end", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const work = await env.channel('Work')
  await env.checkIns.applyBriefDefault()
  const summary = { title: 'While you were away', body: '3 chats finished: Blog post, Tax form, CPU check · 1 chat failed: Backup', url: '/#/chats', tag: 'codexui-away-summary' }

  env.clock.now = sgt('2026-12-14T07:59:00')
  assert.equal(await env.checkIns.takesAway(), true, 'due within two minutes')
  env.clock.now = sgt('2026-12-14T12:00:00')
  assert.equal(await env.checkIns.takesAway(), false, 'not due for hours: the summary goes out itself')

  env.away.summary = summary
  await env.tickAt('2026-12-15T08:00:00.050')
  await eventually(() => assert.equal(env.sent().length, 1))
  assert.ok(env.sent()[0].text.includes('The user\'s quiet hours just ended. Instead of a separate summary, this check-in tells them what happened while they were away: 3 chats finished: Blog post, Tax form, CPU check · 1 chat failed: Backup.'))
  assert.ok(env.sent()[0].text.includes('- Mention what happened while they were away only where it needs them.\n'))
  assert.equal(env.away.taken, 1)

  // Another channel's check-in never takes it.
  env.away.summary = summary
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 2))
  assert.deepEqual([env.away.taken, env.sent()[1].text.includes('away')], [1, false])
})

test('the morning brief\'s push is its greeting with its first line, by the hour it was due; a failed one says Morning brief', async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const router = await openRouter(env, t)
  await env.checkIns.applyBriefDefault()
  await env.tickAt('2026-12-14T08:00:00.050')
  const morning = await env.finish(BRIEF_CHAT, { reply: 'Two things need you: the rental car and the insurance.\n\n- [Book the car](#/?todo=1): pick one.' })
  assert.deepEqual(morning[RUN_TURN_TAG], { notify: 'always', title: 'Good morning', body: 'Two things need you: the rental car and the insurance.' })
  await eventually(() => assert.deepEqual(router.pushes(), [['Good morning', 'Two things need you: the rental car and the insurance.']]))

  env.clock.now = sgt('2026-12-14T14:37:00')
  await env.checkIns.runNow('everything')
  const afternoon = await env.finish(BRIEF_CHAT, { reply: 'One thing needs you: the visa form.' })
  assert.equal(afternoon[RUN_TURN_TAG].title, 'Good afternoon', 'run by hand after lunch')

  await env.tickAt('2026-12-15T08:00:00.050')
  const failed = await env.finish(BRIEF_CHAT, { status: 'failed', error: 'Claude hit its usage limit.', reply: '' })
  assert.equal(failed[RUN_TURN_TAG].title, MORNING_BRIEF_TITLE)
  await eventually(() => assert.deepEqual(router.pushes().at(-1), ['Failed · Morning brief', 'Claude hit its usage limit.']))
})

// ── The words ───────────────────────────────────────────────────────────────

test('a [Check-in] part reads back as a check-in with its time, alone or with other mail; one the user typed shows as typed', () => {
  const part = '[Check-in] Mon 14 Dec, 8:00 AM\nThis is the scheduled check-in for “Work”.\n\nWhat the channel has now:\n\nWaiting on the user (1):\n- [Fix it](#/?todo=1): its chat waits.'
  assert.deepEqual(parseCheckIn(part), { when: 'Mon 14 Dec, 8:00 AM', time: '8:00 AM', text: part.split('\n').slice(1).join('\n') })
  const note = { event: 'finished', todoId: 'td-1', title: 'Book the car', chatId: 'claude-task', excerpt: 'Booked it.' }
  const answer = inboxReplyText({ id: 'ibx_0123456789ab', kind: 'fyi', title: 'Lift passes', status: 'resolved', resolution: { verdict: 'ack', choice: '', comment: '', resolvedAtIso: '' } })
  assert.deepEqual(parseChatMail([taskNoteText(note), part, answer].join('\n\n')).map((entry) => entry.kind), ['task', 'checkIn', 'inbox'])
  assert.deepEqual(parseChatMail('[Check-in] how is it going?'), [])
  assert.equal(parseCheckIn('[Check-in] 8:00 AM'), null, 'the scheduler always writes the day')
})

test('a check-in reply that says nothing needs the user is told apart from one that says more, and its push says its first line', () => {
  for (const reply of [CHECK_IN_NOTHING_REPLY, 'Nothing needs you right now', '  nothing needs you right now!\n', '**Nothing needs you right now.**', '“Nothing needs you right now.”']) {
    assert.equal(isNothingReply(reply), true, reply)
  }
  for (const reply of ['', 'Nothing needs you right now. Your calendar is clear until 3 PM.', 'Two things need you.']) assert.equal(isNothingReply(reply), false, reply)
  assert.equal(checkInPushBody('\n## Two things need you: the **hotel** and the [visa form](#/?todo=1).\n\n- More'), 'Two things need you: the hotel and the visa form.')
  assert.equal(checkInPushBody(`${'a'.repeat(300)}\nmore`).length, 180)
})

test('the bridge runs check-ins: their owner is added, start and card alerts ask the scheduler, a deleted channel takes its check-in', async () => {
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  const shared = source.slice(source.indexOf('function getSharedBridgeState()'), source.indexOf('export function createCodexBridgeMiddleware()'))
  /** The text of one constructor or factory call in getSharedBridgeState, up to its closing line. */
  const call = (start) => {
    const from = shared.indexOf(start)
    assert.notEqual(from, -1, start)
    return shared.slice(from, shared.indexOf('\n  })', from))
  }
  const gate = 'isCheckInTurn: (threadId) => checkInRunsIn(scheduler, threadId),'
  assert.ok(call('new InboxService({').includes(gate), 'card alerts ask the scheduler')
  assert.ok(call('createTodoTool({').includes(gate), 'todo_update start asks the scheduler')
  assert.ok(call('new ChannelService({').includes('removed: (channelId) => checkIns.channelRemoved(channelId),'))
  assert.ok(call('createCheckIns({').includes('lastUserWrite: (threadId) => mailbox.lastUserWrite(threadId),'))
  assert.ok(call('createCheckIns({').includes('progress: (todos) => taskFollower.progress(todos),'))
  assert.ok(shared.indexOf('scheduler.addOwner(checkIns.owner)') > shared.indexOf('const checkIns = createCheckIns('))
  assert.ok(shared.indexOf('scheduler.addOwner(checkIns.owner)') < shared.indexOf('scheduler.start()'), 'the owner is added before the scheduler starts')
  assert.match(source, /const handleCheckInRoute = createCheckInRoutes\(shared\.checkIns\)/u)
  assert.match(source, /if \(await handleCheckInRoute\(req, res, url\)\) return/u)
  // The morning brief: quiet hours' times and summary reach it, and it is switched on once, after the scheduler starts.
  assert.ok(call('createCheckIns({').includes('quietHours: () => readQuietHours(getCodexHomeDir()),'))
  assert.ok(call('createCheckIns({').includes('takeAwaySummary: () => awaySummary.take(),'))
  assert.ok(shared.indexOf('.then(() => checkIns.applyBriefDefault())') > shared.indexOf('.then(() => scheduler.start())'), 'the brief is switched on once the scheduler holds the schedules')
  assert.match(source, /middleware\.morningBrief = shared\.morningBrief/u)
  const quiet = await readFile(new URL('../src/server/notificationScheduler.ts', import.meta.url), 'utf8')
  assert.match(quiet, /brief: bridge\.morningBrief,/u, 'quiet hours ask the brief before they send their summary')
  assert.match(quiet, /bridge\.morningBrief\.useQuietHours\(scheduler\)/u, 'and hand it their summary to take')
})

test("the brief brings up the user's checklist when its next item comes due, naming that item and how far the list has got", () => {
  const at = Date.parse('2026-12-20T00:00:00.000Z')
  const item = (text, dueAtIso, status = 'todo') => ({ text, status, ...(dueAtIso ? { dueAtIso } : {}) })
  const todo = (id, text, steps) => ({ id, text, note: null, createdAtIso: '2026-12-13T14:33:00.000Z', updatedAtIso: '2026-12-13T14:33:00.000Z', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything-chat', userDoes: true, follow: true, steps, updates: [], resources: [] })
  const japan = todo('japan', 'Get ready for Japan', [item('Check the flight time', '2026-12-20T12:00:00.000Z', 'done'), item('Book the Nagano rental car', '2026-12-20T12:00:00.000Z'), item('Pay at check-in', '2027-01-23T06:00:00.000Z')])
  const party = todo('party', "Plan Mum's dinner", [item('Book the room', '2027-01-24T04:00:00.000Z'), item('Order the cake')])
  const progress = { state: 'todo', atIso: null, outcome: '' }
  const text = checkInMessage({
    channel: { id: 'everything', name: 'Everything' }, chatThreadId: 'claude-everything-chat', subChannels: [], atMs: at, nowMs: at, timeZone: 'Asia/Singapore',
    lastCheckInMs: at - 24 * 3600_000, tasks: [{ todo: japan, progress }, { todo: party, progress }], cards: [], gaps: [], wishes: '', away: '',
  })
  assert.match(text, /\nDue today or overdue \(1\):\n- \[Get ready for Japan\]\(#\/\?todo=japan\): due today; their own to-do; their checklist, 1 of 3 done, next “Book the Nagano rental car” \(due Sun 20 Dec\)\.\n/u)
  assert.match(text, /\nLater \(1\):\n- \[Plan Mum's dinner\]\(#\/\?todo=party\): due Sun 24 Jan; their own to-do; their checklist, 0 of 2 done, next “Book the room” \(due Sun 24 Jan\)\.\n/u)
})

test('every check-in, not only the morning brief, uses the judgment rule for what it finds, with no number capping its ideas', async (t) => {
  const env = await setUp(t)
  const { work } = await seed(env)
  env.clock.now = sgt('2026-12-14T08:00:00')
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 1))
  const [message] = env.sent()
  assert.ok(message.text.includes(`\n- ${FINDINGS_RULE} Never add your own steps or checks; you can't start tasks during a check-in.\n`))
  assert.doesNotMatch(message.text, /at most \d+ new ideas/u)
})

test("every check-in reminds the user of what they said they'd do when it comes due, with a draft when one helps", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const work = await env.channel('Work')
  await env.checkIns.runNow('everything')
  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 2))
  for (const message of env.sent()) {
    assert.ok(message.text.includes("leave the booking to you.\"\n- When something they said they'd do comes due, remind them, with a draft ready when one helps.\n"), message.threadId)
  }
})

test("every check-in does the legwork a channel's chat does before it brings the user anything; what it can't start, it suggests with what it will do", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const work = await env.channel('Work')
  const legwork = `\n- ${LEGWORK_RULE} Do quick legwork, such as a draft, now; suggest longer legwork as a task whose note says what you'll do once they start it, such as "Once you start, I'll compare winter cars and leave the booking to you."\n`
  for (const channelId of ['everything', work.id]) {
    await env.checkIns.runNow(channelId)
    await eventually(() => assert.ok(env.sent().some((message) => message.threadId === (channelId === 'everything' ? BRIEF_CHAT : work.threadId))))
  }
  for (const message of env.sent()) {
    assert.ok(message.text.includes(`you can't start tasks during a check-in.${legwork}`), `${message.threadId}: the words a channel's instructions use, right after the judgment for what it finds`)
  }
})

test('the brief leaves out what the user put off until later, and lists what is back today under its own name', () => {
  const at = Date.parse('2026-12-14T00:00:00.000Z')
  const todo = (id, text, fields = {}) => ({ id, text, note: null, createdAtIso: '2026-12-10T01:00:00.000Z', updatedAtIso: '2026-12-10T01:00:00.000Z', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything-chat', follow: true, steps: [], updates: [], resources: [], ...fields })
  const later = todo('later', 'Find newsletters you no longer read', { snoozedUntilIso: '2026-12-21T01:00:00.000Z' })
  const back = todo('back', 'Compare ski passes', { snoozedUntilIso: '2026-12-13T23:00:00.000Z' })
  const text = checkInMessage({
    channel: { id: 'everything', name: 'Everything' }, chatThreadId: 'claude-everything-chat', subChannels: [], atMs: at, nowMs: at, timeZone: 'Asia/Singapore',
    lastCheckInMs: at - 24 * 3600_000, cards: [], gaps: [], wishes: '', away: '',
    tasks: [{ todo: later, progress: { state: 'not_yet', atIso: null, outcome: '' } }, { todo: back, progress: { state: 'suggested', atIso: null, outcome: '' } }],
  })
  assert.doesNotMatch(text, /Find newsletters you no longer read/u, 'put off until later: left out')
  assert.match(text, /\nBack today \(1\):\n- \[Compare ski passes\]\(#\/\?todo=back\): back today, put off until 7:00 AM; an idea, waiting for the user to start it\.\n/u)
})

test("the brief's words for a task worked on here stay right in each state its chat is in: this chat's own, or another chat's at work, waiting, paused, failed or at rest", () => {
  const at = Date.parse('2026-12-14T00:00:00.000Z')
  const ME = 'claude-everything-chat'
  const OTHER = 'claude-gp-ai-chat'
  const todo = (id, threadId) => ({ id, text: `Task ${id}`, note: null, createdAtIso: '2026-12-10T01:00:00.000Z', updatedAtIso: '2026-12-10T01:00:00.000Z', completedAtIso: null, threadId, runHere: true, cwd: null, dueAtIso: null, suggestedByThreadId: threadId, follow: true, steps: [], updates: [], resources: [] })
  const progress = (state, atIso = null, outcome = '') => ({ state, atIso, outcome })
  const text = checkInMessage({
    channel: { id: 'everything', name: 'Everything' }, chatThreadId: ME, subChannels: [], atMs: at, nowMs: at, timeZone: SINGAPORE,
    lastCheckInMs: at - 24 * 3600_000, cards: [], gaps: [], wishes: '', away: '',
    tasks: [
      { todo: todo('mine-working', ME), progress: progress('working') },
      { todo: todo('mine-resting', ME), progress: progress('idle') },
      { todo: todo('working', OTHER), progress: progress('working') },
      { todo: todo('resting', OTHER), progress: progress('idle') },
      { todo: todo('asking', OTHER), progress: progress('needs_input') },
      { todo: todo('paused', OTHER), progress: progress('paused') },
      { todo: todo('failed', OTHER), progress: progress('failed', '2026-12-13T22:00:00.000Z', 'Claude is overloaded.') },
    ],
  })
  const lineOf = (id) => text.split('\n').find((line) => line.includes(`(#/?todo=${id})`))
  assert.equal(lineOf('mine-working'), '- [Task mine-working](#/?todo=mine-working): you work on it in this chat.')
  assert.equal(lineOf('mine-resting'), '- [Task mine-resting](#/?todo=mine-resting): you work on it in this chat.', "at rest it is still this chat's, never \"its chat finished\" or \"hasn't reported back yet\"")
  assert.equal(lineOf('working'), '- [Task working](#/?todo=working): a chat works on it itself.')
  assert.equal(lineOf('resting'), '- [Task resting](#/?todo=resting): a chat works on it itself, at rest now.')
  assert.equal(lineOf('asking'), "- [Task asking](#/?todo=asking): a chat works on it itself, and that chat waits for the user's input: an answer, an OK or a decision.")
  assert.equal(lineOf('paused'), '- [Task paused](#/?todo=paused): a chat works on it itself; that chat stopped at a usage limit and goes on once usage is back.')
  assert.equal(lineOf('failed'), '- [Task failed](#/?todo=failed): a chat works on it itself; stopped with an error at 6:00 AM: “Claude is overloaded.”')
  assert.match(text, /\nNeeds input \(2\):\n/u, 'waiting on the user, and failed, need the user')
  assert.match(text, /\nIn progress \(5\):\n/u, 'the rest are in progress, Idle ones too')
})

test("the brief lists the milestones each task reached since the last check-in, whatever its state, with when and what came of each; the reply tells them as what got built or launched", () => {
  const at = Date.parse('2026-12-14T00:00:00.000Z')
  const lastMs = Date.parse('2026-12-13T04:00:00.000Z')
  const landed = (text, wall, result) => ({ text, status: 'done', ...(result ? { result } : {}), doneAtIso: sgtIso(wall) })
  const open = (text) => ({ text, status: 'todo' })
  const todo = (id, text, steps, fields = {}) => ({ id, text, note: null, createdAtIso: '2026-12-10T01:00:00.000Z', updatedAtIso: '2026-12-13T12:00:00.000Z', completedAtIso: null, threadId: `claude-${id}`, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-everything-chat', follow: true, steps, updates: [], resources: [], ...fields })
  const progress = (state, atIso = null) => ({ state, atIso, outcome: '' })
  const dark = todo('dark', 'Add a dark mode to gp-ai', [
    landed('Pick the colours', '2026-12-12T11:05:00', 'Matched the soft greys you liked'),
    landed('Run every test', '2026-12-13T17:50:00', 'All 412 pass'),
    landed('Put it on staging', '2026-12-14T07:40:00', 'Live on staging for you to try'),
    { text: 'Check staging with you', status: 'doing' },
    open('Put it live'),
  ], { runHere: true, threadId: 'claude-gp-ai-chat', suggestedByThreadId: 'claude-gp-ai-chat' })
  const cars = todo('cars', 'Book the Nagano rental car', [landed('Compare winter cars', '2026-12-13T20:10:00', 'The JR Fit is cheapest, S$419'), open('Book the car')], { completedAtIso: '2026-12-13T21:00:00.000Z' })
  const long = todo('long', 'Move the notes site to the new host', Array.from({ length: 7 }, (_, index) => landed(`Move part ${String(index + 1)}`, `2026-12-13T1${String(index + 3)}:00:00`)))
  const japan = todo('japan', 'Get ready for Japan', [landed('Book the rental car', '2026-12-13T19:00:00'), open('Pack the skis')], { threadId: null, suggestedByThreadId: null, userDoes: true, follow: false })
  const quiet = todo('quiet', 'Compare ski passes', [landed('Compare the passes', '2026-12-12T09:00:00', 'Madarao is cheapest')])
  const party = todo('party', "Plan Mum's dinner", [landed('Book the room', '2026-12-13T15:00:00', 'Imperial Treasure, 7 PM')], { channelId: 'ch_family' })
  const digest = (lastCheckInMs) => checkInMessage({
    channel: { id: 'everything', name: 'Everything' }, chatThreadId: 'claude-everything-chat', atMs: at, nowMs: at, timeZone: SINGAPORE,
    lastCheckInMs, cards: [], gaps: [], wishes: '', away: '',
    tasks: [{ todo: dark, progress: progress('idle') }, { todo: cars, progress: progress('done', cars.completedAtIso) }, { todo: long, progress: progress('working') }, { todo: japan, progress: progress('todo') }, { todo: quiet, progress: progress('idle') }],
    subChannels: [{ channel: { id: 'ch_family', name: 'Family', threadId: 'claude-family-chat' }, checksIn: null, tasks: [{ todo: party, progress: progress('idle') }], cards: [] }],
  })
  const text = digest(lastMs)
  assert.ok(text.includes(`\nMilestones done since the last check-in (3):
- [Add a dark mode to gp-ai](#/?todo=dark): “Run every test”, done on Sun 13 Dec at 5:50 PM: “All 412 pass”; “Put it on staging”, done at 7:40 AM: “Live on staging for you to try”
- [Book the Nagano rental car](#/?todo=cars): “Compare winter cars”, done on Sun 13 Dec at 8:10 PM: “The JR Fit is cheapest, S$419”
- [Move the notes site to the new host](#/?todo=long): “Move part 3”, done on Sun 13 Dec at 3:00 PM; “Move part 4”, done on Sun 13 Dec at 4:00 PM; “Move part 5”, done on Sun 13 Dec at 5:00 PM; “Move part 6”, done on Sun 13 Dec at 6:00 PM; “Move part 7”, done on Sun 13 Dec at 7:00 PM; and 2 earlier ones.
`), 'the latest milestone first; each told oldest first, the latest 5 of a busy one; a task done since too, idle or at work')
  assert.ok(text.includes(`Channel “Family”, linked as [Family](#/thread/claude-family-chat):

Milestones done since the last check-in (1):
- [Plan Mum's dinner](#/?todo=party): “Book the room”, done on Sun 13 Dec at 3:00 PM: “Imperial Treasure, 7 PM”`), "a channel's tasks under that channel")
  assert.doesNotMatch(text, /Pick the colours|Compare the passes/u, 'what landed before the last check-in was told then')
  assert.doesNotMatch(text, /“Book the rental car”/u, "the user's own checklist is theirs to tick, not a chat's milestone")
  assert.ok(text.includes("\n- Then say in a line or two what got built or launched since the last check-in, from the milestones above, in plain words with each task's link, such as \"Dark mode for gp-ai is on staging for you to try.\" Never a state or the list's bookkeeping. When nothing needs the user, lead with it.\n"))
  assert.doesNotMatch(text, /reply exactly: Nothing needs you right now/u, 'milestones are news: never that nothing needs the user')
  assert.match(digest(null), /\nMilestones done in the last 24 hours \(3\):\n/u, 'the first brief looks back 24 hours')
  assert.match(digest(null), /what got built or launched in the last 24 hours/u)
  const none = checkInMessage({ channel: { id: 'everything', name: 'Everything' }, chatThreadId: 'claude-everything-chat', subChannels: [], atMs: at, nowMs: at, timeZone: SINGAPORE, lastCheckInMs: at - 3600_000, tasks: [{ todo: quiet, progress: progress('idle') }], cards: [], gaps: [], wishes: '', away: '' })
  assert.doesNotMatch(none, /Milestones done|got built or launched/u, 'none since: no section and no rule')
  assert.match(none, /reply exactly: Nothing needs you right now\.$/u)
})

test("Everything's brief tells the milestones of a task a coding chat works on, which has no channel; a channel's own check-in tells its own tasks', stamped as each landed", async (t) => {
  const env = await setUp(t)
  await env.channel('Everything')
  const work = await env.channel('Work')
  env.clock.now = sgt('2026-12-13T09:00:00')
  const { todo: dark } = await env.todos.create({ text: 'Add a dark mode to gp-ai', note: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-gp-ai-chat', steps: [{ text: 'Pick the colours' }, { text: 'Put it on staging' }, { text: 'Put it live' }] })
  await env.todos.update(dark.id, { threadId: 'claude-gp-ai-chat', runHere: true }, 'claude-gp-ai-chat')
  const { todo: report } = await env.todos.create({ text: 'Write the quarterly report', note: null, cwd: null, dueAtIso: null, channelId: work.id, suggestedByThreadId: work.threadId, steps: [{ text: 'Draft it' }, { text: 'Check the numbers' }] })
  await env.todos.update(report.id, { threadId: 'claude-task-report' })
  env.clock.now = sgt('2026-12-13T10:00:00')
  await env.todos.update(dark.id, { steps: [{ text: 'Pick the colours', status: 'done', result: 'Soft greys' }] }, 'claude-gp-ai-chat')
  // The last brief ran at noon, and told what landed before it.
  env.clock.now = sgt('2026-12-13T12:00:00')
  await env.checkIns.runNow('everything')
  await env.finish(BRIEF_CHAT)
  env.clock.now = sgt('2026-12-13T18:40:00')
  await env.todos.update(dark.id, { steps: [{ text: 'Put it on staging', status: 'done', result: 'Live on staging for you to try' }] }, 'claude-gp-ai-chat')
  await env.todos.update(report.id, { steps: [{ text: 'Draft it', status: 'done', result: 'Four pages' }] }, 'claude-task-report')

  env.clock.now = sgt('2026-12-14T08:00:00')
  await env.checkIns.runNow('everything')
  await eventually(() => assert.equal(env.sent().length, 2))
  const brief = env.sent()[1].text
  assert.ok(brief.includes(`Channel “Everything”, the main channel, this chat:\n\nMilestones done since the last check-in (1):\n- ${link(dark)}: “Put it on staging”, done on Sun 13 Dec at 6:40 PM: “Live on staging for you to try”\n`), brief)
  assert.ok(brief.includes(`Channel “Work”, linked as [Work](#/thread/${work.threadId}):\n\nMilestones done since the last check-in (1):\n- ${link(report)}: “Draft it”, done on Sun 13 Dec at 6:40 PM: “Four pages”\n`), brief)
  assert.doesNotMatch(brief, /Pick the colours/u, 'told by the brief before')
  await env.finish(BRIEF_CHAT)

  await env.checkIns.runNow(work.id)
  await eventually(() => assert.equal(env.sent().length, 3))
  const own = env.sent()[2]
  assert.equal(own.threadId, work.threadId)
  assert.ok(own.text.includes(`\nMilestones done in the last 24 hours (1):\n- ${link(report)}: “Draft it”, done on Sun 13 Dec at 6:40 PM: “Four pages”\n`), "its first check-in: the last 24 hours of its own tasks'")
  assert.doesNotMatch(own.text, /Add a dark mode/u, "Everything's task isn't Work's")
})
