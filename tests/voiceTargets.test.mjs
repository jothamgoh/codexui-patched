import assert from 'node:assert/strict'
import test from 'node:test'
import { missedTargets, percentile } from '../scripts/voiceTargets.mjs'

const row = (overrides = {}) => ({ journey: 1, problems: [], wrongChat: false, wrongAuto: 0, misstart: false, ms: 300, trace: { path: 'jev' }, ...overrides })

test('a run that meets every target has no misses', () => {
  const rows = [...Array.from({ length: 19 }, () => row()), row({ journey: 7 }), row({ journey: 8, ms: 2500, trace: { path: 'jev+llm' } })]
  assert.deepEqual(missedTargets(rows, 'fresh'), [])
})

test('reports each missed target', () => {
  const rows = [
    ...Array.from({ length: 8 }, () => row()),
    row({ problems: ['outcome open (want chooser)'], wrongChat: true }),
    row({ journey: 7, problems: ['steps 1 (want 2)'] }),
    row({ journey: 8, misstart: false, wrongAuto: 1 }),
    row({ journey: 9, misstart: true }),
    row({ ms: 1200 }),
    row({ ms: 4100, trace: { path: 'llm' } }),
  ]
  assert.deepEqual(missedTargets(rows, 'holdout'), [
    'holdout set: 86% correct, target 95%',
    'compound requests split into the right steps: 0%, target 85%',
    'chats opened or sends readied for a chat the phrase did not name: 1, target 0',
    'auto-sends to a wrong chat or project: 1, target 0',
    'commands that are not new chats started as a new chat: 1, target 0',
    'jev p95 1200 ms, target under 800 ms',
    'llm p95 4100 ms, target under 3000 ms',
  ])
})

test('the hard set has its own floor, and a mixed run has none', () => {
  const rows = [...Array.from({ length: 9 }, () => row()), row({ problems: ['x'] })]
  assert.deepEqual(missedTargets(rows, 'hard'), [])
  assert.deepEqual(missedTargets(rows, 'tuning'), ['tuning set: 90% correct, target 95%'])
  assert.deepEqual(missedTargets(rows, 'all'), [])
  assert.equal(percentile([5, 1, 3, 2, 4], 95), 5)
})
