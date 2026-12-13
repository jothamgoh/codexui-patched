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

const { taskBriefMessage, taskBriefView } = await loadModule('../src/components/content/chat/taskBrief.ts')
const { taskOfChat, todoChatMessage } = await loadModule('../src/utils/inboxTasks.ts')
const { repeatPartText } = await loadModule('../src/utils/scheduleParts.ts')

const TASK_CHAT = 'claude-22222222-2222-4222-8222-000000000002'
const todo = (id, fields) => ({ id, text: id, note: null, createdAtIso: '', updatedAtIso: '', completedAtIso: null, threadId: null, cwd: null, dueAtIso: null, suggestedByThreadId: 'claude-channel', follow: true, steps: [], updates: [], resources: [], ...fields })
const heat = todo('heat', { text: 'Explain how a heat pump works', note: 'You asked how a heat pump works, to read later.', instructions: 'Write it to heat-pump.md.', threadId: TASK_CHAT })
const BRIEF = todoChatMessage(heat)
const user = (id, turnIndex, text) => ({ id, role: 'user', text, messageType: 'userMessage', turnId: `t${String(turnIndex)}`, turnIndex })
const reply = (id, turnIndex, text) => ({ id, role: 'assistant', text, messageType: 'agentMessage', turnId: `t${String(turnIndex)}`, turnIndex })

test("a task's own chat opens with its brief: a marker in the feed, or out of it under the brief its page draws", () => {
  const messages = [user('brief', 0, BRIEF), reply('r0', 0, 'Here is how a heat pump works.'), user('later', 1, 'Make it shorter'), reply('r1', 1, 'Shorter now.')]
  const isTaskChat = taskOfChat(TASK_CHAT, [heat]) !== null
  assert.equal(taskBriefMessage(messages, isTaskChat)?.id, 'brief')
  assert.deepEqual(taskBriefView(messages, { isTaskChat, briefAbove: false }), { message: messages[0], shown: 'marker' })
  assert.deepEqual(taskBriefView(messages, { isTaskChat, briefAbove: true }), { message: messages[0], shown: 'above' }, "the task's page shows the brief above, so the message leaves the feed")
  for (const state of [{ readyAtIso: '2026-12-13T09:00:00.000Z' }, { completedAtIso: '2026-12-13T09:00:00.000Z' }]) {
    assert.equal(taskOfChat(TASK_CHAT, [{ ...heat, ...state }])?.id, 'heat', 'ready or done, the chat is still the task’s own')
  }
})

test('what the user types is never taken for a brief, even word for word', () => {
  const typed = [user('typed', 0, BRIEF), reply('r0', 0, 'Sure.')]
  assert.equal(taskBriefView(typed, { isTaskChat: taskOfChat('claude-ordinary', [heat]) !== null, briefAbove: false }), null, 'an ordinary chat that starts with the same words')
  const here = todo('here', { threadId: 'claude-channel', runHere: true })
  assert.equal(taskOfChat('claude-channel', [here]), null, 'a chat that took a task on itself is no task’s own chat: its first message is the user’s')
  const later = [user('brief', 0, BRIEF), reply('r0', 0, 'Done.'), user('again', 1, BRIEF)]
  assert.equal(taskBriefMessage(later, true)?.id, 'brief', 'only the first message of the first reply')
  const steered = [user('brief', 0, BRIEF), user('steer', 0, 'Use plain words'), reply('r0', 0, 'Done.')]
  assert.equal(taskBriefMessage(steered, true)?.id, 'brief', 'a message sent while the first reply runs is the user’s')
})

test("a chat whose first reply isn't loaded shows no brief, and an unnumbered message is never one", () => {
  assert.equal(taskBriefMessage([user('u5', 5, 'Check again'), reply('r5', 5, 'Checked.')], true), null, 'older replies not loaded yet')
  assert.equal(taskBriefMessage([{ ...user('live', 0, BRIEF), turnIndex: undefined }], true), null)
})

test("a run's chat opens with its [Repeat] part before the brief, and keeps that run's marker in the feed", () => {
  const lead = repeatPartText({ todoId: 'heat', title: 'Find new jobs', when: 'daily at 8:45 AM', run: 3, text: 'Finish with complete.' })
  const messages = [user('run', 0, `${lead}\n\n${BRIEF}`), reply('r0', 0, 'Two new roles today.')]
  assert.equal(taskBriefView(messages, { isTaskChat: true, briefAbove: false }).shown, 'run')
  assert.equal(taskBriefView(messages, { isTaskChat: true, briefAbove: true }).shown, 'above', 'under the brief its page draws, it leaves the feed too')
})
