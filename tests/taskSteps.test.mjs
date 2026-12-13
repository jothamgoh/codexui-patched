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

const { stepsHeading, stepsPhase, stepViews } = await loadModule('../src/components/content/tasks/taskSteps.ts')
const { mergeSteps, readSteps } = await loadModule('../src/utils/taskSteps.ts')

const step = (text, status = 'todo', result) => ({ text, status, ...(result ? { result } : {}) })
const plan = (...statuses) => ({ steps: statuses.map((status, index) => ({ text: `Plan step ${String(index + 1)}`, activeText: `Doing plan step ${String(index + 1)}`, status })), explanation: '', turnId: 't1' })
const shown = (views) => views.map((view) => [view.text, view.state, view.result])

test('the steps say "Suggested steps" before the start, "What Claude is doing" while it runs, and "What Claude did" once it is over', () => {
  const phase = (started, state, done = false) => stepsHeading(stepsPhase({ started, state, done }))
  assert.equal(phase(false, null), 'Suggested steps')
  assert.equal(phase(false, null, true), 'Suggested steps', 'ticked off without starting: nothing was done by Claude')
  for (const state of ['working', 'needs_answer', 'needs_ok']) assert.equal(phase(true, state), 'What Claude is doing', state)
  for (const state of ['ready', 'idle', 'failed', 'done']) assert.equal(phase(true, state), 'What Claude did', state)
  assert.equal(phase(true, 'working', true), 'What Claude did', 'a done task is over')
  assert.equal(stepsHeading('doing', 'Codex'), 'What Codex is doing')
})

test("the chat's ticks show: done steps with their result, the one at work spinning while it works, amber while it waits on Jo", () => {
  const steps = [step('Compare winter cars', 'done', 'The JR Fit is cheapest, S$419'), step('Pick the pickup point', 'doing'), step('Check the excess', 'skipped'), step('Book the car')]
  assert.deepEqual(shown(stepViews({ steps, plan: plan('completed', 'completed', 'completed', 'completed'), phase: 'doing', tone: 'working' })), [
    ['Compare winter cars', 'done', 'The JR Fit is cheapest, S$419'],
    ['Pick the pickup point', 'working', ''],
    ['Check the excess', 'skipped', ''],
    ['Book the car', 'todo', ''],
  ], 'its own ticks win over the chat’s plan')
  assert.equal(stepViews({ steps, plan: null, phase: 'doing', tone: 'attention' })[1].state, 'waiting')
  assert.equal(stepViews({ steps, plan: null, phase: 'did', tone: 'quiet' })[1].state, 'current', 'a step left at work when the chat stopped rests')
  assert.deepEqual(shown(stepViews({ steps, plan: null, phase: 'suggested', tone: null })).map(([, state, result]) => [state, result]), steps.map(() => ['todo', '']), 'before the start every step is a suggestion')
  assert.equal(stepViews({ steps: [step('Write it', 'todo', 'left over')], plan: null, phase: 'doing', tone: 'working' })[0].result, '', 'only a done step shows its result')
})

test("failing ticks, a started task's steps follow its chat's plan: onto its own steps when it has as many, else the plan's own", () => {
  const steps = [step('Compare winter cars'), step('Pick the pickup point'), step('Book the car')]
  assert.deepEqual(shown(stepViews({ steps, plan: plan('completed', 'inProgress', 'pending'), phase: 'doing', tone: 'working' })), [
    ['Compare winter cars', 'done', ''],
    ['Pick the pickup point', 'working', ''],
    ['Book the car', 'todo', ''],
  ], "the steps keep Jo's words; the plan says where they stand")
  assert.deepEqual(shown(stepViews({ steps, plan: plan('completed', 'inProgress'), phase: 'doing', tone: 'working' })), [
    ['Plan step 1', 'done', ''],
    ['Doing plan step 2', 'working', ''],
  ], 'a plan of another length shows as it is')
  assert.deepEqual(shown(stepViews({ steps, plan: null, phase: 'did', tone: 'quiet' })).map(([, state]) => state), ['todo', 'todo', 'todo'], 'no ticks and no plan: honest dotted rings, never made-up ticks')
  assert.deepEqual(stepViews({ steps: [], plan: plan('pending'), phase: 'suggested', tone: null }), [], 'a plan is never shown before the start')
})

test('steps saved as their words alone read as still to do, and merge by their words', () => {
  assert.deepEqual(readSteps(['Compare cars', { text: 'Book it', status: 'done', result: 'Booked for S$419' }, { text: ' ' }, 7, { text: 'Pay', status: 'later' }]), [
    step('Compare cars'), step('Book it', 'done', 'Booked for S$419'), step('Pay'),
  ])
  const current = [step('Compare cars', 'done', 'JR Fit'), step('Book it')]
  assert.deepEqual(mergeSteps(current, [{ text: 'BOOK  it', status: 'doing' }]), [step('Compare cars', 'done', 'JR Fit'), step('Book it', 'doing')], 'one step alone changes alone')
  assert.deepEqual(mergeSteps(current, [{ text: 'Compare cars' }, { text: 'Pay the deposit' }]), [step('Compare cars', 'done', 'JR Fit'), step('Pay the deposit')], 'a new list keeps the status of steps with the same words')
  assert.deepEqual(mergeSteps(current, []), [], 'an empty list clears them')
})
