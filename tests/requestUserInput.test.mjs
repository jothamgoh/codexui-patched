import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/api/requestUserInput.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
})
const moduleUnderTest = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
const { readRequestQuestions, requestQuestionAnswerValues, normalizeAsyncQuestions, encodeAsyncQuestionReply, readAsyncQuestionReplies, normalizeAskedQuestions } = moduleUnderTest

test('native async questions preserve source indices and support legacy free-text messages', () => {
  const item = { id: 'question-call', delivery: 'async', text: 'Fallback', questions: [null, { title: 'Choose an approach', options: ['Small', null, 'Large'] }] }
  assert.deepEqual(normalizeAsyncQuestions(item), [{ id: JSON.stringify(['request_user_input_async', 'question-call', 1]), title: 'Choose an approach', options: ['Small', 'Large'] }])
  assert.equal(normalizeAsyncQuestions({ ...item, delivery: null }), undefined)
  assert.deepEqual(normalizeAsyncQuestions({ id: 'legacy', delivery: 'async', text: 'Anything else?' }), [{ id: 'legacy', title: 'Anything else?', options: [] }])
})

test('async answer envelopes round-trip native IDs and cannot mistake ordinary prose for a reply', () => {
  const question = { id: '["request_user_input_async","call",0]', title: 'Which "approach"?\nDetails?', options: [] }
  const text = encodeAsyncQuestionReply(question, '  First line\nSecond line  ')
  assert.deepEqual(readAsyncQuestionReplies(text), [{ questionItemId: question.id, question: question.title, answer: 'First line\nSecond line' }])
  assert.deepEqual(readAsyncQuestionReplies(`Here is an example:\n${text}`), [])
  assert.deepEqual(readAsyncQuestionReplies('<send_user_message_question_reply>invalid</send_user_message_question_reply>'), [])
})

test('retains question descriptions, free-text and secret input protocol fields', () => {
  const questions = readRequestQuestions({ questions: [
    { id: 'choice', header: 'Approach', question: 'Which approach?', isOther: true, options: [{ label: 'Small fix (Recommended)', description: 'Keeps the change focused.' }] },
    { id: 'free', question: 'Anything else?', options: null },
    { id: 'secret', question: 'Enter the secret', isSecret: true, options: null },
  ] })
  assert.equal(questions[0].options[0].description, 'Keeps the change focused.')
  assert.equal(questions[0].isOther, true)
  assert.deepEqual(questions[1].options, [])
  assert.equal(questions[2].isSecret, true)
})

test('does not silently select the first option, or send a stale Other answer alongside a choice', () => {
  const [question] = readRequestQuestions({ questions: [{ id: 'choice', isOther: true, options: [{ label: 'Small fix (Recommended)' }, { label: 'Broader change' }] }] })
  assert.deepEqual(requestQuestionAnswerValues(question), [])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: null, text: '' }), [])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: 0, text: 'An old custom answer' }), ['Small fix (Recommended)'])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: -1, text: '  My answer  ' }), ['My answer'])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: -1, text: '  ' }), [])
})

test('accepts free-text-only questions and ignores malformed rows', () => {
  const [question] = readRequestQuestions({ questions: [null, { id: '' }, { id: 'free', options: null }] })
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: null, text: 'Keep this instruction.' }), ['Keep this instruction.'])
  assert.deepEqual(readRequestQuestions(null), [])
})

test('a multi-select question sends every picked option, in option order, plus an Other answer', () => {
  const [question] = readRequestQuestions({ questions: [{ id: 'q0', question: 'Which should I clear?', isOther: true, multiSelect: true, options: [
    { label: 'Old worktrees', description: '', preview: '  ├─ a\n  └─ b' },
    { label: 'Caches' },
    { label: 'Logs' },
  ] }] })
  assert.equal(question.multiSelect, true)
  assert.equal(question.options[0].preview, '  ├─ a\n  └─ b', 'previews keep their leading whitespace')
  assert.equal(question.options[1].preview, '')
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: null, choices: [], text: '' }), [])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: null, choices: [2, 0], text: 'stale text' }), ['Old worktrees', 'Logs'])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: null, choices: [1, -1], text: '  Downloads  ' }), ['Caches', 'Downloads'])
  assert.deepEqual(requestQuestionAnswerValues(question, { choice: null, choices: [-1], text: ' ' }), [], 'an empty Other is not an answer')
  const [single] = readRequestQuestions({ questions: [{ id: 'q1', options: [{ label: 'Yes' }] }] })
  assert.equal(single.multiSelect, false)
})

test('reads when an agent carries on without an answer, and nothing when it waits', () => {
  const { readRequestDeadline } = moduleUnderTest
  assert.equal(readRequestDeadline({ expiresAtIso: '2026-10-12T12:52:00.000Z' })?.toISOString(), '2026-10-12T12:52:00.000Z')
  assert.equal(readRequestDeadline({ questions: [] }), null)
  assert.equal(readRequestDeadline({ expiresAtIso: 'soon' }), null)
  const { requestWaitNote } = moduleUnderTest
  const now = new Date(2026, 9, 12, 20, 0).getTime()
  assert.equal(requestWaitNote({ expiresAtIso: new Date(2026, 9, 12, 20, 52).toISOString() }, 'Claude', now), 'No answer by 8:52 PM? Claude carries on with its best guess.')
  assert.equal(requestWaitNote({ expiresAtIso: new Date(2026, 9, 13, 8, 5).toISOString() }, 'Codex', now), 'No answer by tomorrow 8:05 AM? Codex carries on with its best guess.')
  assert.equal(requestWaitNote({ questions: [] }, 'Claude', now), 'Claude will continue after you answer.')
})

test('shows a Claude question with the answer it got, and drops malformed rows', () => {
  const item = { type: 'askedQuestions', id: 'toolu_ask', status: 'completed', questions: [
    { header: 'Budget', question: 'Which budget?', answer: 'High' },
    null,
    { header: 'Empty', question: '  ', answer: 'ignored' },
    { question: 'Anything else?', answer: 7 },
  ] }
  assert.deepEqual(normalizeAskedQuestions(item), {
    id: 'toolu_ask',
    role: 'system',
    text: 'Which budget?\nHigh\n\nAnything else?',
    messageType: 'askedQuestions',
    askedQuestions: { status: 'answered', questions: [
      { header: 'Budget', question: 'Which budget?', answer: 'High' },
      { header: '', question: 'Anything else?', answer: '' },
    ] },
  })
  assert.equal(normalizeAskedQuestions({ ...item, status: 'failed' }).askedQuestions.status, 'unanswered')
  assert.equal(normalizeAskedQuestions({ ...item, status: 'inProgress' }).askedQuestions.status, 'waiting')
  assert.equal(normalizeAskedQuestions({ ...item, type: 'mcpToolCall' }), null)
  assert.equal(normalizeAskedQuestions({ ...item, id: '' }), null)
})
