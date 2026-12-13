import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { parse } from 'vue/compiler-sfc'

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

const { checklistCountWords, checklistItemViews, stepsFolded, stepsHeading, stepsPhase, stepViews } = await loadModule('../src/components/content/tasks/taskSteps.ts')
const { mergeSteps, readSteps, tickedSteps } = await loadModule('../src/utils/taskSteps.ts')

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

test('"What Claude did" heads only steps its chat ticked: a finished task\'s unticked steps fold into "What Claude was asked"', () => {
  const unticked = [step('Write a three-line poem about Singapore rain'), step('Save it as rain-poem.md and list it under Made')]
  const views = (steps, phase, { plan: chatPlan = null, tone = 'quiet' } = {}) => stepViews({ steps, plan: chatPlan, phase, tone })
  for (const state of ['ready', 'idle', 'failed', 'done']) {
    const phase = stepsPhase({ started: true, done: state === 'done', state })
    assert.equal(stepsFolded(phase, views(unticked, phase)), true, `${state}, never ticked: not "What Claude did"`)
  }
  assert.equal(stepsFolded('did', views([step('Write the poem', 'done', 'Written'), step('Save it')], 'did')), false, 'one tick, and the section says what Claude did')
  assert.equal(stepsFolded('did', views(unticked, 'did', { plan: plan('completed', 'pending') })), false, 'its chat\'s plan says where they stood')
  assert.equal(stepsFolded('doing', views(unticked, 'doing', { tone: 'working' })), false, 'at work: what Claude is doing')
  assert.equal(stepsFolded('suggested', views(unticked, 'suggested')), false, 'before the start, and ticked off unstarted: suggested steps')
  assert.equal(stepsFolded('did', []), false, 'no steps, nothing to fold')

  const brief = parse(readFileSync(fileURLToPath(new URL('../src/components/content/tasks/TaskBrief.vue', import.meta.url)), 'utf8')).descriptor.template.content
  assert.match(brief, /v-for="step in shownSteps"/u, 'the section leaves them out')
  assert.match(brief, /<details v-if="asked \|\| folded"/u, 'the fold holds them, even where the brief that started it isn\'t loaded')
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

const item = (text, dueAtIso, status = 'todo') => ({ text, status, ...(dueAtIso ? { dueAtIso } : {}) })

test("a checklist item keeps its date when a list repeats it, a null date clears it, and of two items with the same words only the one ticked changes", () => {
  const due = '2026-12-20T12:00:00.000Z'
  assert.deepEqual(readSteps([{ text: 'Book the car', dueAtIso: '2026-12-20T20:00:00+08:00' }, { text: 'Pack', dueAtIso: 'soon' }]), [item('Book the car', due), item('Pack')], 'a date reads as its instant; one that is no date is left out')
  const list = [item('Book the car', due), item('Milk'), item('Milk')]
  assert.deepEqual(mergeSteps(list, [{ text: 'Book the car' }, { text: 'Milk' }, { text: 'Milk' }, { text: 'Eggs' }]), [...list, item('Eggs')], 'an item added at the end leaves the dates as they were')
  assert.deepEqual(mergeSteps(list, [{ text: 'Book the car', dueAtIso: null }]), [item('Book the car'), item('Milk'), item('Milk')], 'a null date clears it')
  assert.deepEqual(mergeSteps(list, [{ text: 'Book the car', dueAtIso: '2026-12-21T04:00:00.000Z' }]), [item('Book the car', '2026-12-21T04:00:00.000Z'), item('Milk'), item('Milk')], 'a new date replaces it')
  const ticked = tickedSteps(list, 2, true)
  assert.deepEqual(ticked, [item('Book the car', due), item('Milk'), item('Milk', null, 'done')], 'only the item ticked')
  assert.deepEqual(mergeSteps(list, ticked), ticked, 'saved as given, in place: the other milk is still to buy')
  assert.deepEqual(tickedSteps(ticked, 2, false), list, 'unticked, it is still to do')
  assert.deepEqual(tickedSteps(list, 7, true), list, 'no such item: nothing changes')
})

test("the checklist on its to-do's page: each item with its date in words, amber once it has passed, done ones quiet, and how far it has got", () => {
  const now = new Date(2026, 11, 14, 9)
  const day = (offset) => new Date(2026, 11, 14 + offset, 12).toISOString()
  const views = checklistItemViews([item('Check the flight time', day(-2)), item('Book the car', day(6)), item('Pay the bill', day(0)), item('Order the cake', day(1), 'done'), item('Skip the tour', day(3), 'skipped'), item('Pack')], now)
  assert.deepEqual(views.map((view) => [view.index, view.text, view.done, view.due, view.overdue]), [
    [0, 'Check the flight time', false, 'Was due Sat 12 Dec', true],
    [1, 'Book the car', false, 'Due Sun 20 Dec', false],
    [2, 'Pay the bill', false, 'Due today', false],
    [3, 'Order the cake', true, 'Tue 15 Dec', false],
    [4, 'Skip the tour', false, 'Skipped', false],
    [5, 'Pack', false, '', false],
  ])
  assert.equal(checklistCountWords({ done: 1, total: 8, next: item('Book the car') }), '1 of 8 done')
  assert.equal(checklistCountWords({ done: 8, total: 8, next: null }), 'All 8 done', 'every item ticked')
})
