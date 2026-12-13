import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** One bundle for the rules, the composable and Vue, so the test's refs are the composable's. */
async function loadModules(source) {
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  chatPipCandidates,
  computed,
  dismissChatPips,
  keepDismissals,
  nextTick,
  pickChatPip,
  pipPlacement,
  ref,
  selectNotificationActivity,
  useChatPip,
} = await loadModules(`
  export { chatPipCandidates, dismissChatPips, keepDismissals, pickChatPip, pipPlacement } from '../src/utils/chatPip.ts'
  export { useChatPip } from '../src/components/content/inbox/useChatPip.ts'
  export { selectNotificationActivity } from '../src/utils/notificationActivity.ts'
  export { computed, nextTick, ref } from 'vue'
`)

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

function waiting(threadId, overrides = {}) {
  return { threadId, requestId: 1, label: 'Approval needed', title: `Chat ${threadId}`, receivedAtIso: minutesAgo(5), ...overrides }
}

function decision(id, threadId, minutes, overrides = {}) {
  return { id, threadId, title: `Card ${id}`, createdAtIso: minutesAgo(minutes), ...overrides }
}

/** Every chat that may have the card in this state of the world, newest ask first. */
function candidatesFor(state) {
  return chatPipCandidates({ waiting: [], ...state })
}

/** The card for this state of the world, as the floating card would pick it. */
function card(state, { activeThreadId = '', dismissed = {} } = {}) {
  return pickChatPip(candidatesFor(state), { activeThreadId, dismissed })
}

function thread(id, overrides = {}) {
  return { id, title: `Chat ${id}`, projectName: 'web-app', cwd: '/work/web-app', hasWorktree: false, createdAtIso: minutesAgo(60), updatedAtIso: minutesAgo(30), preview: '', unread: false, inProgress: false, ...overrides }
}

function approval(id, threadId, minutes = 0) {
  return { id, method: 'item/commandExecution/requestApproval', threadId, receivedAtIso: minutesAgo(minutes), params: { command: 'npm run build' } }
}

/** The floating card over the app's own live state, as App wires it; Jo starts in `openChat`. */
function liveCard(openChat) {
  const threads = ref([])
  const history = ref([])
  const pendingRequests = ref([])
  const activity = computed(() => selectNotificationActivity({
    threads: threads.value,
    history: history.value,
    pendingRequests: pendingRequests.value,
    dismissedActivityByThreadId: {},
  }))
  const activeThreadId = ref(openChat)
  const pip = useChatPip({ activity, activeThreadId, decisionCards: ref([]) })
  return { threads, history, pendingRequests, activity, activeThreadId, pip }
}

test('a chat at work, or one that just finished or failed, gets no card; once it asks, it does', async () => {
  // Jo starts chat a and watches it, then reads chat b while a works.
  const live = liveCard('claude-a')
  live.threads.value = [thread('claude-a', { inProgress: true }), thread('claude-b')]
  await nextTick()
  live.activeThreadId.value = 'claude-b'
  await nextTick()
  assert.deepEqual(live.activity.value.runningActivity.map((item) => item.threadId), ['claude-a'], 'the inbox has it at work')
  assert.equal(live.pip.card.value, null, 'a chat at work gets no card')

  live.threads.value = [thread('claude-a', { updatedAtIso: minutesAgo(0) }), thread('claude-b')]
  live.history.value = [{ id: 'h1', threadId: 'claude-a', turnId: 't1', status: 'completed', title: 'Chat claude-a', body: 'Done', completedAt: minutesAgo(0), readAt: null }]
  await nextTick()
  assert.deepEqual(live.activity.value.runningActivity, [], 'it has stopped')
  assert.equal(live.pip.card.value, null, 'a chat that just finished gets no card')

  live.threads.value = [thread('claude-a', { inProgress: true }), thread('claude-b')]
  await nextTick()
  live.threads.value = [thread('claude-a', { updatedAtIso: minutesAgo(0) }), thread('claude-b')]
  live.history.value = [{ id: 'h2', threadId: 'claude-a', turnId: 't2', status: 'failed', title: 'Chat claude-a', body: 'Failed', completedAt: minutesAgo(0), readAt: null }]
  await nextTick()
  assert.equal(live.pip.card.value, null, 'nor one whose reply failed')

  live.pendingRequests.value = [approval(7, 'claude-a')]
  await nextTick()
  assert.deepEqual(live.pip.card.value, {
    threadId: 'claude-a',
    key: 'needs:7',
    title: 'Chat claude-a',
    lead: 'Claude needs you',
    detail: 'Give your OK',
    cardId: '',
  })
})

test('the newest ask has the card, even over a chat Jo opened before; never the open chat', async () => {
  const live = liveCard('claude-a')
  live.threads.value = [thread('claude-a', { inProgress: true }), thread('claude-b', { inProgress: true }), thread('claude-c')]
  await nextTick()
  live.activeThreadId.value = 'claude-c'
  live.pendingRequests.value = [approval(1, 'claude-a', 10), approval(2, 'claude-b', 1)]
  await nextTick()
  assert.equal(live.pip.card.value.threadId, 'claude-b')
  live.activeThreadId.value = 'claude-b'
  await nextTick()
  assert.equal(live.pip.card.value.threadId, 'claude-a', 'in chat b, the card is the next newest ask')
})

test('✕ through the composable: hidden until the chat asks something new', async () => {
  const live = liveCard('')
  live.threads.value = [thread('claude-a', { inProgress: true })]
  live.pendingRequests.value = [approval(1, 'claude-a')]
  await nextTick()
  live.pip.dismiss()
  assert.equal(live.pip.card.value, null)
  live.pendingRequests.value = []
  await nextTick()
  live.pendingRequests.value = [approval(2, 'claude-a')]
  await nextTick()
  assert.equal(live.pip.card.value.key, 'needs:2')
})

test('no card while no chat waits on Jo', () => {
  assert.equal(card({}), null)
  assert.equal(card({ decisions: [] }), null)
})

test('an approval or a question gets the card, whichever chat asks', () => {
  assert.deepEqual(card({ waiting: [waiting('claude-z', { label: 'Answer needed', title: 'Pick a plan' })] }), {
    threadId: 'claude-z',
    key: 'needs:1',
    title: 'Pick a plan',
    lead: 'Claude needs you',
    detail: 'Answer a question',
    cardId: '',
  })
  const asking = card({ waiting: [waiting('codex-thread', { requestId: 7 })] })
  assert.equal(asking.lead, 'Codex needs you')
  assert.equal(asking.detail, 'Give your OK')
  assert.equal(asking.key, 'needs:7')
})

test('an open decision card needs Jo as a request does, and opens the card', () => {
  assert.deepEqual(card({ decisions: [decision('ibx_new', 'codex-d', 2)] }), {
    threadId: 'codex-d',
    key: 'card:ibx_new',
    title: 'Card ibx_new',
    lead: 'Codex needs you',
    detail: 'Answer a question',
    cardId: 'ibx_new',
  })
})

test('a card names the chat that posted it, since it may float over another chat', () => {
  const shown = card({ decisions: [decision('ibx_q', 'claude-x', 2, { title: 'Which change should I build next?', threadTitle: 'Explore Claude Duet mobile UX', priority: 'normal' })] }, { activeThreadId: 'claude-gp' })
  assert.equal(shown.title, 'Which change should I build next?')
  assert.equal(shown.lead, 'Explore Claude Duet mobile UX', 'not "Claude needs you", which reads as the open chat')
  assert.equal(shown.detail, 'Answer a question')
})

test('a low-priority card waits on Tasks without floating, as it alerts nowhere else; normal and higher float', () => {
  assert.equal(card({ decisions: [decision('ibx_low', 'claude-x', 2, { priority: 'low' })] }), null)
  for (const priority of ['normal', 'high', 'urgent']) {
    assert.equal(card({ decisions: [decision('ibx_p', 'claude-x', 2, { priority })] })?.cardId, 'ibx_p', priority)
  }
  const both = { waiting: [waiting('claude-a', { receivedAtIso: minutesAgo(9) })], decisions: [decision('ibx_low', 'claude-b', 1, { priority: 'low' })] }
  assert.equal(card(both).threadId, 'claude-a', 'an older approval still floats past a newer low card')
})

test('of several chats waiting, the newest request or card comes first, and each chat once', () => {
  const state = {
    waiting: [
      waiting('claude-old', { requestId: 1, receivedAtIso: minutesAgo(30) }),
      waiting('claude-new', { requestId: 2, receivedAtIso: minutesAgo(1) }),
      waiting('claude-c', { requestId: 3, receivedAtIso: minutesAgo(60) }),
    ],
    decisions: [decision('ibx_c', 'claude-c', 10), decision('ibx_d', 'codex-d', 5)],
  }
  assert.deepEqual(candidatesFor(state).map((pip) => pip.key), ['needs:2', 'card:ibx_d', 'card:ibx_c', 'needs:1'], 'chat c counts once, by its newer card')
})

test('the open chat never gets the card; the next newest ask does', () => {
  const state = { waiting: [waiting('claude-a', { requestId: 1, receivedAtIso: minutesAgo(1) }), waiting('claude-b', { requestId: 2, receivedAtIso: minutesAgo(9) })] }
  assert.equal(card(state).threadId, 'claude-a')
  assert.equal(card(state, { activeThreadId: 'claude-a' }).threadId, 'claude-b')
  assert.equal(card({ waiting: [waiting('claude-a')] }, { activeThreadId: 'claude-a' }), null)
})

test('✕ hides the card and every ask queued behind it, until one of them changes', () => {
  const asking = { waiting: [waiting('claude-a', { requestId: 1, receivedAtIso: minutesAgo(1) })], decisions: [decision('ibx_b', 'claude-b', 5)] }
  const shown = candidatesFor(asking)
  const dismissed = dismissChatPips({}, shown, '')
  assert.deepEqual(dismissed, { 'claude-a': 'needs:1', 'claude-b': 'card:ibx_b' })
  assert.equal(pickChatPip(shown, { activeThreadId: '', dismissed }), null, 'not the ask queued behind')

  // Chat a's request is answered and it asks again: a new ask, so its card is back; b's stays hidden.
  const askedAgain = candidatesFor({ ...asking, waiting: [waiting('claude-a', { requestId: 2, label: 'Answer needed', receivedAtIso: minutesAgo(0) })] })
  const kept = keepDismissals(dismissed, askedAgain)
  assert.deepEqual(kept, { 'claude-b': 'card:ibx_b' })
  assert.equal(pickChatPip(askedAgain, { activeThreadId: '', dismissed: kept }).key, 'needs:2')

  // Another chat asking is news too.
  const another = candidatesFor({ ...asking, waiting: [...asking.waiting, waiting('claude-c', { requestId: 3, receivedAtIso: minutesAgo(0) })] })
  assert.equal(pickChatPip(another, { activeThreadId: '', dismissed: keepDismissals(dismissed, another) }).threadId, 'claude-c')
})

test('✕ leaves the open chat alone: leaving it while it asks shows its card', () => {
  const candidates = candidatesFor({ waiting: [waiting('claude-a', { requestId: 1 }), waiting('claude-b', { requestId: 2 })] })
  const dismissed = dismissChatPips({}, candidates, 'claude-b')
  assert.deepEqual(dismissed, { 'claude-a': 'needs:1' })
  assert.equal(pickChatPip(candidates, { activeThreadId: '', dismissed }).threadId, 'claude-b')
})

test('a dismissal ends once its chat no longer asks', () => {
  const dismissed = dismissChatPips({}, candidatesFor({ waiting: [waiting('claude-z', { requestId: 4 })] }), '')
  assert.deepEqual(keepDismissals(dismissed, candidatesFor({})), {})
})

test('phones: the card stays top-right, and hides rather than reach the composer', () => {
  const phone = { phone: true, viewportWidth: 412, viewportHeight: 915, chatRight: 412, cardTop: 68, cardHeight: 130 }
  assert.deepEqual(pipPlacement({ ...phone, composerTop: 800 }), { visible: true, right: null, bottom: null })
  assert.equal(pipPlacement({ ...phone, composerTop: 205 }).visible, false, 'a raised keyboard in a short window')
  assert.equal(pipPlacement({ ...phone, composerTop: null }).visible, true)
})

test('desktop: bottom-right of the chat area, above the composer, and hidden when the window is too short', () => {
  const desktop = { phone: false, viewportWidth: 1440, viewportHeight: 900, cardTop: 0, cardHeight: 100 }
  assert.deepEqual(pipPlacement({ ...desktop, chatRight: 1440, composerTop: 776 }), { visible: true, right: 20, bottom: 136 })
  assert.equal(pipPlacement({ ...desktop, chatRight: 900, composerTop: 776 }).right, 560, 'clear of a side panel')
  assert.equal(pipPlacement({ ...desktop, viewportHeight: 300, chatRight: 1440, composerTop: 190 }).visible, true, 'just fits under the header')
  assert.equal(pipPlacement({ ...desktop, viewportHeight: 260, chatRight: 1440, composerTop: 160 }).visible, false)
  assert.deepEqual(pipPlacement({ ...desktop, chatRight: null, composerTop: null }), { visible: true, right: 20, bottom: null })
})
