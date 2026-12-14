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

const { calmSteps, checklistCountWords, checklistItemViews, LATEST_DONE_SHOWN, stepLandedLabel, stepsFolded, stepsHeading, stepsPhase, STEPS_SHOWN_WHOLE, stepViews } = await loadModule('../src/components/content/tasks/taskSteps.ts')
const { mergeSteps, readSteps, tickedSteps } = await loadModule('../src/utils/taskSteps.ts')

/** When a change in these tests is saved: Mon 14 Dec 2026, 9:00 AM in Singapore. */
const SAVED_AT = '2026-12-14T01:00:00.000Z'

const step = (text, status = 'todo', result) => ({ text, status, ...(result ? { result } : {}) })
const plan = (...statuses) => ({ steps: statuses.map((status, index) => ({ text: `Plan step ${String(index + 1)}`, activeText: `Doing plan step ${String(index + 1)}`, status })), explanation: '', turnId: 't1' })
const shown = (views) => views.map((view) => [view.text, view.state, view.result])

test('the steps say "Suggested steps" before the start, "What Claude is doing" while it runs, and "What Claude did" once it is over', () => {
  const phase = (started, state, done = false) => stepsHeading(stepsPhase({ started, state, done }))
  assert.equal(phase(false, null), 'Suggested steps')
  assert.equal(phase(false, null, true), 'Suggested steps', 'ticked off without starting: nothing was done by Claude')
  for (const state of ['working', 'paused', 'needs_input']) assert.equal(phase(true, state), 'What Claude is doing', state)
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
  assert.deepEqual(mergeSteps(current, [{ text: 'BOOK  it', status: 'doing' }], SAVED_AT), [step('Compare cars', 'done', 'JR Fit'), step('Book it', 'doing')], 'one step alone changes alone')
  assert.deepEqual(mergeSteps(current, [{ text: 'Compare cars' }, { text: 'Pay the deposit' }], SAVED_AT), [step('Compare cars', 'done', 'JR Fit'), step('Pay the deposit')], 'a new list keeps the status of steps with the same words')
  assert.deepEqual(mergeSteps(current, [], SAVED_AT), [], 'an empty list clears them')
})

const item = (text, dueAtIso, status = 'todo') => ({ text, status, ...(dueAtIso ? { dueAtIso } : {}) })

test("a checklist item keeps its date when a list repeats it, a null date clears it, and of two items with the same words only the one ticked changes", () => {
  const due = '2026-12-20T12:00:00.000Z'
  assert.deepEqual(readSteps([{ text: 'Book the car', dueAtIso: '2026-12-20T20:00:00+08:00' }, { text: 'Pack', dueAtIso: 'soon' }]), [item('Book the car', due), item('Pack')], 'a date reads as its instant; one that is no date is left out')
  const list = [item('Book the car', due), item('Milk'), item('Milk')]
  assert.deepEqual(mergeSteps(list, [{ text: 'Book the car' }, { text: 'Milk' }, { text: 'Milk' }, { text: 'Eggs' }], SAVED_AT), [...list, item('Eggs')], 'an item added at the end leaves the dates as they were')
  assert.deepEqual(mergeSteps(list, [{ text: 'Book the car', dueAtIso: null }], SAVED_AT), [item('Book the car'), item('Milk'), item('Milk')], 'a null date clears it')
  assert.deepEqual(mergeSteps(list, [{ text: 'Book the car', dueAtIso: '2026-12-21T04:00:00.000Z' }], SAVED_AT), [item('Book the car', '2026-12-21T04:00:00.000Z'), item('Milk'), item('Milk')], 'a new date replaces it')
  const ticked = tickedSteps(list, 2, true)
  assert.deepEqual(ticked, [item('Book the car', due), item('Milk'), item('Milk', null, 'done')], 'only the item ticked')
  assert.deepEqual(mergeSteps(list, ticked, SAVED_AT), [item('Book the car', due), item('Milk'), { ...item('Milk', null, 'done'), doneAtIso: SAVED_AT }], 'saved as given, in place: the other milk is still to buy, and this one landed as it was ticked')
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

test('a step lands as it turns done: stamped then, kept while it stays done, gone once it is not, and never taken from what is sent', () => {
  const later = '2026-12-15T03:00:00.000Z'
  const landed = (text, doneAtIso, result) => ({ text, status: 'done', ...(result ? { result } : {}), doneAtIso })
  const current = [landed('Write the rule', '2026-12-12T01:00:00.000Z', 'Every chat reads it'), step('Date each milestone', 'doing'), step('Put it live')]
  assert.deepEqual(mergeSteps(current, [{ text: 'Date each milestone', status: 'done', result: 'Dates show' }], SAVED_AT)[1], landed('Date each milestone', SAVED_AT, 'Dates show'), 'turned done: landed as it was saved')
  assert.deepEqual(mergeSteps(current, [{ text: 'Write the rule', status: 'done', result: 'Every chat and channel reads it' }], later)[0], landed('Write the rule', '2026-12-12T01:00:00.000Z', 'Every chat and channel reads it'), 'still done, with a new result: the first stamp stays')
  assert.deepEqual(mergeSteps(current, [{ text: 'Write the rule' }, { text: 'Check it on the phone' }], later)[0], current[0], 'a new list keeps it with the step')
  for (const status of ['todo', 'doing', 'skipped']) {
    assert.deepEqual(mergeSteps(current, [{ text: 'Write the rule', status }], later)[0], { text: 'Write the rule', status, result: 'Every chat reads it' }, `${status}: it has not landed`)
  }
  assert.deepEqual(mergeSteps([], [{ text: 'Already done', status: 'done', doneAtIso: '2020-01-01T00:00:00.000Z' }], SAVED_AT), [landed('Already done', SAVED_AT)], 'added done: landed as it was saved, whatever date came with it')
  assert.deepEqual(tickedSteps(current, 0, false)[0], { text: 'Write the rule', status: 'todo', result: 'Every chat reads it' }, 'unticked on the page: no longer landed')
  assert.deepEqual(tickedSteps(current, 0, true)[0], current[0], 'ticked again: as it was')
  assert.deepEqual(readSteps([
    { text: 'Landed', status: 'done', doneAtIso: '2026-12-14T09:00:00+08:00' },
    { text: 'Open', status: 'todo', doneAtIso: SAVED_AT },
    { text: 'No date', status: 'done', doneAtIso: 'Monday' },
  ]), [landed('Landed', SAVED_AT), step('Open'), step('No date', 'done')], 'as the server sends them: an instant, only on a done step')
})

test("a done milestone shows the day it landed beside its result; a step not done, or ticked only by its chat's plan, shows none", () => {
  // Mon 14 Dec 2026 at noon in Singapore; each time below falls on the same day in Singapore and UTC.
  const now = Date.parse('2026-12-14T12:00:00+08:00')
  const steps = [
    { text: 'Write the rule', status: 'done', result: 'Every chat reads it', doneAtIso: '2026-12-12T01:00:00.000Z' },
    { text: 'Date each milestone', status: 'done', doneAtIso: '2026-12-14T02:00:00.000Z' },
    { text: 'Done before steps were dated', status: 'done', result: 'Older' },
    { text: 'Put it live', status: 'doing' },
  ]
  const shownAs = (views) => views.map((view) => [view.state, view.result, stepLandedLabel(view.landedAtIso, now)])
  assert.deepEqual(shownAs(stepViews({ steps, plan: null, phase: 'doing', tone: 'working' })), [
    ['done', 'Every chat reads it', 'Sat 12 Dec'],
    ['done', '', 'Mon 14 Dec'],
    ['done', 'Older', ''],
    ['working', '', ''],
  ])
  assert.equal(stepLandedLabel('2025-12-30T02:00:00.000Z', now), 'Tue 30 Dec 2025', 'another year says which')
  assert.deepEqual(stepViews({ steps, plan: null, phase: 'suggested', tone: null }).map((view) => view.landedAtIso), ['', '', '', ''], 'before the start nothing has landed')
  const unticked = steps.map((entry) => ({ ...entry, status: 'todo' }))
  assert.deepEqual(stepViews({ steps: unticked, plan: plan('completed', 'completed', 'pending', 'pending'), phase: 'doing', tone: 'working' }).map((view) => [view.state, view.landedAtIso]), [['done', ''], ['done', ''], ['working', ''], ['todo', '']], "the plan's ticks carry no day")

  const brief = parse(readFileSync(fileURLToPath(new URL('../src/components/content/tasks/TaskBrief.vue', import.meta.url)), 'utf8')).descriptor.template.content
  assert.match(brief, /<span v-if="step\.result \|\| step\.landedAtIso" class="task-step-result">\{\{ step\.result \}\}<span v-if="step\.landedAtIso" class="task-step-landed"[^>]*><span v-if="step\.result" aria-hidden="true"> · <\/span>\{\{ stepLandedLabel\(step\.landedAtIso, now\) \}\}<\/span><\/span>/u, 'the day on the result line, after a dot when there is a result')
})

test('a long project keeps the page calm: its open milestones and the latest few done, then "Show all N"; a short list shows whole', () => {
  const view = (index, state, landedAtIso = '') => ({ key: `step:${String(index)}`, text: `Milestone ${String(index)}`, result: '', state, landedAtIso })
  const day = (date) => new Date(Date.UTC(2026, 11, date, 2)).toISOString()
  const project = [...Array.from({ length: 20 }, (_, index) => view(index, 'done', day(index + 1))), view(20, 'working'), view(21, 'todo'), view(22, 'todo'), view(23, 'todo')]
  const calm = calmSteps(project)
  assert.deepEqual(calm.shown.map((entry) => entry.text), ['Milestone 17', 'Milestone 18', 'Milestone 19', 'Milestone 20', 'Milestone 21', 'Milestone 22', 'Milestone 23'], 'the latest 3 done, then every open one')
  assert.equal(calm.hidden, 17)
  assert.deepEqual([LATEST_DONE_SHOWN, STEPS_SHOWN_WHOLE], [3, 8])

  const ticked = [view(0, 'done', day(9)), view(1, 'done', day(2)), view(2, 'skipped', day(3)), view(3, 'done', day(4)), view(4, 'done'), view(5, 'todo'), view(6, 'current'), view(7, 'done', day(1)), view(8, 'todo')]
  assert.deepEqual(calmSteps(ticked).shown.map((entry) => entry.key), ['step:0', 'step:2', 'step:3', 'step:5', 'step:6', 'step:8'], 'the latest by when they landed (one undated counts as oldest), skipped ones as done, in the list\'s order')
  assert.equal(calmSteps(ticked).hidden, 3)

  const whole = (views) => { const { shown, hidden } = calmSteps(views); return shown.length === views.length && hidden === 0 }
  assert.ok(whole(Array.from({ length: STEPS_SHOWN_WHOLE }, (_, index) => view(index, 'done'))), `${String(STEPS_SHOWN_WHOLE)} steps: whole`)
  assert.ok(whole([view(0, 'done'), view(1, 'done'), view(2, 'done'), view(3, 'done'), ...Array.from({ length: 5 }, (_, index) => view(index + 4, 'todo'))]), 'one step behind Show all: whole')
  assert.ok(whole(Array.from({ length: 20 }, (_, index) => view(index, 'todo'))), 'nothing done yet: whole')

  const brief = parse(readFileSync(fileURLToPath(new URL('../src/components/content/tasks/TaskBrief.vue', import.meta.url)), 'utf8'))
  assert.match(brief.descriptor.template.content, /<button v-if="calm\.hidden > 0" type="button" class="task-steps-more" :aria-expanded="allSteps" data-task-steps-more @click="allSteps = !allSteps">\s*\{\{ allSteps \? 'Show fewer' : `Show all \$\{steps\.length\.toString\(\)\}` \}\}\s*<\/button>/u)
  assert.match(brief.descriptor.scriptSetup.content, /const shownSteps = computed\(\(\) => \(folded\.value \? \[\] : allSteps\.value \? steps\.value : calm\.value\.shown\)\)/u, 'the calm list until Show all')
})
