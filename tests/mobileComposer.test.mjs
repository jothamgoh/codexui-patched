import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const threadComposerSource = await readFile(
  new URL('../src/components/content/ThreadComposer.vue', import.meta.url),
  'utf8',
)

async function loadTypeScriptModule(sourcePath) {
  const source = await readFile(sourcePath, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
}

const mobileFocusModule = await loadTypeScriptModule(
  new URL('../src/utils/mobileComposerFocus.ts', import.meta.url),
)
/** A module that imports others, bundled with them. */
async function loadBundledModule(sourcePath) {
  const { build } = await import('esbuild')
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(sourcePath)], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const composerKeyboardModule = await loadBundledModule(
  new URL('../src/utils/composerKeyboard.ts', import.meta.url),
)
const wakeLockModule = await loadTypeScriptModule(
  new URL('../src/utils/screenWakeLock.ts', import.meta.url),
)
const visibilityIntervalModule = await loadTypeScriptModule(
  new URL('../src/utils/visibilityAwareInterval.ts', import.meta.url),
)
const phoneChromeModule = await loadTypeScriptModule(
  new URL('../src/utils/phoneChrome.ts', import.meta.url),
)

const {
  settleComposerFocusAfterSubmit,
  shouldDismissComposerKeyboardAfterSubmit,
} = mobileFocusModule
const { shouldSubmitComposerWithCommandEnter } = composerKeyboardModule
const { createScreenWakeLockController } = wakeLockModule
const { createVisibilityAwareInterval } = visibilityIntervalModule
const {
  chatHeaderStatus,
  claudeLimitWindowMinutes,
  composerActions,
  composerLook,
  usageWarning,
  composerPlaceholder,
  displayFolderPath,
  repliedModelLabel,
  shortModelLabel,
  skillDisplayName,
} = phoneChromeModule

test('the phone model chip drops the provider and the default wrapper from model names', () => {
  assert.equal(shortModelLabel('Claude · Default (Opus 5.5)'), 'Opus 5.5')
  assert.equal(shortModelLabel('Claude Opus 5.5'), 'Opus 5.5')
  assert.equal(shortModelLabel('Claude Opus 5 (1M context)'), 'Opus 5 (1M context)')
  assert.equal(shortModelLabel('GPT-6-Luna'), 'GPT-6-Luna')
  assert.equal(shortModelLabel('  Claude  '), 'Claude')
})

test('the model chip names the model that answered while the chat stays on the choice it ran under', () => {
  const reply = { model: 'claude-opus-5-5', chosen: 'claude-default' }
  assert.equal(shortModelLabel(repliedModelLabel(reply, 'claude-default')), 'Opus 5.5')
  assert.equal(repliedModelLabel(reply, 'claude-opus'), '', 'a newly picked model shows until its first reply')
  assert.equal(repliedModelLabel({ model: 'claude-haiku-4-5-20251001', chosen: 'x' }, 'x'), 'Claude Haiku 4.5')
  assert.equal(repliedModelLabel({ model: 'claude-sonnet-5', chosen: 'x' }, 'x'), 'Claude Sonnet 5')
  assert.equal(repliedModelLabel({ model: 'gpt-6-luna', chosen: 'x' }, 'x'), '')
  assert.equal(repliedModelLabel(null, 'claude-default'), '')
})

test("a wide screen gives a channel's or a task's chat Duet's calm pill, without the Skills chip or the @ hint; other chats keep the card", () => {
  assert.deepEqual(composerLook({ phone: false, calm: true }), { pill: true, skillsChip: false, mentionHint: false })
  assert.deepEqual(composerLook({ phone: false, calm: false }), { pill: false, skillsChip: true, mentionHint: true }, 'a coding chat keeps its chips and the hint')
  assert.deepEqual(composerLook({ phone: true, calm: true }), { pill: true, skillsChip: false, mentionHint: false })
  assert.deepEqual(composerLook({ phone: true, calm: false }), { pill: true, skillsChip: false, mentionHint: false }, 'a phone always has the pill')
  assert.deepEqual(composerLook({ phone: false, calm: false, skills: false }), { pill: false, skillsChip: false, mentionHint: true }, 'an OpenCode chat has no skills to pick')
  assert.match(threadComposerSource, /v-if="look\.skillsChip"/, 'the Skills chip follows the look')
  assert.match(threadComposerSource, /look\.value\.mentionHint && composerWidth\.value >= 560/, 'so does the hint')
})

test('the phone placeholder names the agent of the chosen model', () => {
  assert.equal(composerPlaceholder('anthropic'), 'Message Claude')
  assert.equal(composerPlaceholder('openai'), 'Message Codex')
  assert.equal(composerPlaceholder('opencode'), 'Message OpenCode')
})

test('the phone composer shows Send only with something to send, and Stop while a turn runs', () => {
  const state = (overrides = {}) => ({ hasContent: false, isDictating: false, isTurnInProgress: false, ...overrides })
  assert.deepEqual(composerActions(state()), { send: false, stop: false, quietStop: false }, 'an empty idle composer is the field and the mic')
  assert.deepEqual(composerActions(state({ hasContent: true })), { send: true, stop: false, quietStop: false })
  assert.deepEqual(composerActions(state({ isTurnInProgress: true })), { send: false, stop: true, quietStop: false }, 'Send turns into Stop')
  assert.deepEqual(composerActions(state({ isTurnInProgress: true, hasContent: true })), { send: true, stop: true, quietStop: true }, 'a steering message makes Send the filled button and keeps Stop in reach')
  assert.deepEqual(composerActions(state({ isDictating: true })), { send: true, stop: false, quietStop: false }, 'Send transcribes a recording')
})

test('a wide composer keeps Send in place until a turn runs with nothing to steer', () => {
  const state = (overrides = {}) => ({ hasContent: false, isDictating: false, isTurnInProgress: false, ...overrides })
  const wide = { keepSend: true }
  assert.deepEqual(composerActions(state(), wide), { send: true, stop: false, quietStop: false }, 'an empty idle composer shows a dimmed Send')
  assert.deepEqual(composerActions(state({ isTurnInProgress: true }), wide), { send: false, stop: true, quietStop: false }, 'Send turns into Stop')
  assert.deepEqual(composerActions(state({ isTurnInProgress: true, hasContent: true }), wide), { send: true, stop: true, quietStop: true })
})

test('the chat header puts a chat waiting on the person before its running turn', () => {
  assert.deepEqual(chatHeaderStatus({ needsInput: true, inProgress: true }), { label: 'Needs input', tone: 'attention' }, 'the word its row, its task and its channel use')
  assert.deepEqual(chatHeaderStatus({ needsInput: false, inProgress: true }), { label: 'Working', tone: 'working' })
  assert.deepEqual(chatHeaderStatus({ needsInput: false, inProgress: false, hasBackgroundTasks: true }), { label: 'Working', tone: 'working' })
})

test('a chat at rest says nothing under its title: never Ready for review, never Done', () => {
  assert.equal(chatHeaderStatus({ needsInput: false, inProgress: false }), null)
  assert.equal(chatHeaderStatus({ needsInput: false, inProgress: false, hasBackgroundTasks: false }), null)
})

test('the usage line names the most used limit once it passes 80%', () => {
  assert.equal(usageWarning([]), null, 'no data, no line')
  assert.equal(usageWarning([{ windowMinutes: 300, usedPercent: 79.4 }]), null)
  assert.deepEqual(usageWarning([{ windowMinutes: 300, usedPercent: 90.2 }, { windowMinutes: 10080, usedPercent: 40 }]), { percent: 90, window: '5-hour' })
  assert.deepEqual(usageWarning([{ windowMinutes: 300, usedPercent: 85 }, { windowMinutes: 10080, usedPercent: 97 }]), { percent: 97, window: 'weekly' })
  assert.deepEqual(usageWarning([{ windowMinutes: null, usedPercent: 120 }]), { percent: 100, window: '' })
  assert.deepEqual(usageWarning([{ windowMinutes: 1440, usedPercent: 80 }]), { percent: 80, window: 'daily' })
})

test('Claude usage windows read as minutes', () => {
  assert.equal(claudeLimitWindowMinutes('5 hours'), 300)
  assert.equal(claudeLimitWindowMinutes('7 days'), 10080)
  assert.equal(claudeLimitWindowMinutes('Opus'), null)
})

test('the phone skill list names a plugin skill without its plugin prefix', () => {
  assert.equal(skillDisplayName('app-1f2e3d:activities-search'), 'activities-search')
  assert.equal(skillDisplayName('frontend-design'), 'frontend-design')
  assert.equal(skillDisplayName('broken:'), 'broken:')
})

test('folder paths under the home folder read from ~', () => {
  assert.equal(displayFolderPath('/Users/you/workspace/repos/app', '/Users/you'), '~/workspace/repos/app')
  assert.equal(displayFolderPath('/Users/you/', '/Users/you'), '~')
  assert.equal(displayFolderPath('/home/younger/app', '/home/you'), '/home/younger/app', 'a sibling folder that shares the prefix stays whole')
  assert.equal(displayFolderPath('/srv/app', ''), '/srv/app')
})

test('the composer sends with Command+Enter while plain Enter remains a newline', () => {
  assert.match(threadComposerSource, /<form class="thread-composer"[^>]*@submit\.prevent>/)
  assert.match(threadComposerSource, /class="thread-composer-submit"[\s\S]*?@click="onSubmit\('steer'\)"/)
  assert.match(threadComposerSource, /shouldSubmitComposerWithCommandEnter\(event, SHORTCUT_PLATFORM\)[\s\S]*?onSubmit\('steer'\)/)
  assert.doesNotMatch(threadComposerSource, /event\.key === 'Enter' && !event\.shiftKey/)

  const keyEvent = (overrides = {}) => ({
    altKey: false,
    ctrlKey: false,
    isComposing: false,
    key: 'Enter',
    metaKey: false,
    shiftKey: false,
    ...overrides,
  })

  // A Mac: ⌘↩, as it always was.
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ metaKey: true }), 'mac'), true)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent(), 'mac'), false)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ ctrlKey: true }), 'mac'), false)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ metaKey: true, shiftKey: true }), 'mac'), false)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ metaKey: true, isComposing: true }), 'mac'), false)
  // Linux (Omarchy) and Windows: Ctrl+Enter.
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ ctrlKey: true }), 'other'), true)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ metaKey: true }), 'other'), false)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent(), 'other'), false)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ ctrlKey: true, shiftKey: true }), 'other'), false)
  assert.equal(shouldSubmitComposerWithCommandEnter(keyEvent({ ctrlKey: true, isComposing: true }), 'other'), false)
})

class FakeVisibilityDocument extends EventTarget {
  visibilityState = 'visible'
}

class FakeWakeLockSentinel extends EventTarget {
  releaseCalls = 0

  async release() {
    this.releaseCalls += 1
    this.dispatchEvent(new Event('release'))
  }
}

test('dismisses the composer keyboard after submit on phones and touch iPads', () => {
  assert.equal(shouldDismissComposerKeyboardAfterSubmit({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)',
    platform: 'iPhone',
    maxTouchPoints: 5,
  }), true)
  assert.equal(shouldDismissComposerKeyboardAfterSubmit({
    userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 10)',
    platform: 'Linux armv8l',
    maxTouchPoints: 5,
  }), true)
  assert.equal(shouldDismissComposerKeyboardAfterSubmit({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  }), true)
  assert.equal(shouldDismissComposerKeyboardAfterSubmit({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  }), false)
})

test('blurs the composer after mobile submit and restores focus on desktop', () => {
  const calls = []
  const input = {
    blur() { calls.push('blur') },
    focus() { calls.push('focus') },
  }

  settleComposerFocusAfterSubmit(input, {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)',
    platform: 'iPhone',
    maxTouchPoints: 5,
  })
  settleComposerFocusAfterSubmit(input, {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  })

  assert.deepEqual(calls, ['blur', 'focus'])
})

test('holds a screen wake lock only until recording releases it', async () => {
  const document = new FakeVisibilityDocument()
  const sentinel = new FakeWakeLockSentinel()
  let requestCalls = 0
  const controller = createScreenWakeLockController({
    document,
    navigator: {
      wakeLock: {
        async request(type) {
          assert.equal(type, 'screen')
          requestCalls += 1
          return sentinel
        },
      },
    },
  })

  await controller.acquire()
  await controller.acquire()
  assert.equal(requestCalls, 1)

  await controller.release()
  assert.equal(sentinel.releaseCalls, 1)
})

test('reacquires the recording wake lock after returning to a visible page', async () => {
  const document = new FakeVisibilityDocument()
  const sentinels = [new FakeWakeLockSentinel(), new FakeWakeLockSentinel()]
  let requestCalls = 0
  const controller = createScreenWakeLockController({
    document,
    navigator: {
      wakeLock: {
        async request() {
          const sentinel = sentinels[requestCalls]
          requestCalls += 1
          return sentinel
        },
      },
    },
  })

  await controller.acquire()
  document.visibilityState = 'hidden'
  await sentinels[0].release()
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(requestCalls, 2)
  await controller.release()
  assert.equal(sentinels[1].releaseCalls, 1)
})

test('releases a wake lock that resolves after recording already stopped', async () => {
  const document = new FakeVisibilityDocument()
  const sentinel = new FakeWakeLockSentinel()
  let resolveRequest
  const controller = createScreenWakeLockController({
    document,
    navigator: {
      wakeLock: {
        request() {
          return new Promise((resolve) => { resolveRequest = resolve })
        },
      },
    },
  })

  const pendingAcquire = controller.acquire()
  await controller.release()
  resolveRequest(sentinel)
  await pendingAcquire

  assert.equal(sentinel.releaseCalls, 1)
})

test('treats unsupported or denied wake locks as nonfatal', async () => {
  const document = new FakeVisibilityDocument()
  const synchronousFailure = createScreenWakeLockController({
    document,
    navigator: {
      wakeLock: {
        request() { throw new DOMException('Denied', 'NotAllowedError') },
      },
    },
  })
  const asynchronousFailure = createScreenWakeLockController({
    document,
    navigator: {
      wakeLock: {
        async request() { throw new DOMException('Denied', 'NotAllowedError') },
      },
    },
  })

  await synchronousFailure.acquire()
  await asynchronousFailure.acquire()
  await synchronousFailure.release()
  await asynchronousFailure.release()
})

test('pauses nonessential UI clocks while the page is hidden', () => {
  const document = new FakeVisibilityDocument()
  const scheduledCallbacks = new Map()
  const clearedTimers = []
  let nextTimer = 1
  let callbackCalls = 0
  const interval = createVisibilityAwareInterval(
    () => { callbackCalls += 1 },
    1000,
    {
      document,
      setInterval(callback, intervalMs) {
        assert.equal(intervalMs, 1000)
        const timer = nextTimer
        nextTimer += 1
        scheduledCallbacks.set(timer, callback)
        return timer
      },
      clearInterval(timer) {
        clearedTimers.push(timer)
        scheduledCallbacks.delete(timer)
      },
    },
  )

  interval.start()
  assert.equal(callbackCalls, 1)
  assert.deepEqual([...scheduledCallbacks.keys()], [1])

  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(callbackCalls, 2)
  assert.deepEqual(clearedTimers, [1])
  assert.equal(scheduledCallbacks.size, 0)

  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(callbackCalls, 3)
  assert.deepEqual([...scheduledCallbacks.keys()], [2])

  interval.stop()
  assert.deepEqual(clearedTimers, [1, 2])
})
