import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, as the page's bundle does. */
async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  repeatPartBody, repeatPartText, parseRepeatPart, ruleWords, clockWords, dayTimeWords, parseChatMail, taskNoteText, RUN_PART_HEADS,
} = await loadModules('../src/utils/scheduleParts.ts', '../src/utils/chatMail.ts', '../src/utils/taskNotes.ts', '../src/types/schedules.ts')

const SINGAPORE = 'Asia/Singapore'
const repeat = { todoId: '4f1c2b9e-0000-4000-8000-000000000001', title: 'Check the job boards', when: 'daily at 8:45 AM', run: 3, text: 'Look for new roles since yesterday.\nWhen the work is complete, mark it done.' }
const daily = (rrule) => ruleWords({ kind: 'repeat', rrule }, SINGAPORE)

test('a [Repeat] part names the task, when it repeats and which run it is, and reads back as written', () => {
  const text = repeatPartText(repeat)
  assert.equal(text, `[Repeat] “Check the job boards” repeats daily at 8:45 AM; this is run 3 (task ${repeat.todoId}):\nLook for new roles since yesterday.\nWhen the work is complete, mark it done.`)
  assert.equal(`${RUN_PART_HEADS.task} ${repeatPartBody(repeat)}`, text, 'the scheduler adds the head to the body an owner hands it')
  assert.deepEqual(parseRepeatPart(text), repeat)
  assert.deepEqual(parseRepeatPart(repeatPartText({ ...repeat, text: '' })), { ...repeat, text: '' }, 'a head alone, when the brief that follows says what to do')
  assert.equal(parseRepeatPart('[Repeat] water the plants every day'), null)
  assert.equal(parseRepeatPart(text.replace('run 3', 'run 0')), null, 'runs count from 1')
})

test('parseChatMail shows a [Repeat] part as a run, alone or with notes and answers, and a typed [Repeat] as typed', () => {
  assert.deepEqual(parseChatMail(repeatPartText(repeat)), [{ kind: 'repeat', repeat }])

  const finished = { event: 'finished', todoId: 'td-car', title: 'Book the car', chatId: 'claude-car', excerpt: 'Booked the JR Fit.' }
  const mixed = [taskNoteText(finished), repeatPartText(repeat), '[Inbox] Read your note “Rain on Saturday” (card ibx_0123456789ab).'].join('\n\n')
  assert.deepEqual(parseChatMail(mixed).map((part) => part.kind), ['task', 'repeat', 'inbox'])
  assert.deepEqual(parseChatMail(mixed)[1], { kind: 'repeat', repeat })

  // A run's first message in a new chat: the part, then the task's brief, blank lines and all.
  const brief = 'Check the job boards\n\nNew roles since yesterday.\n\nSuggested steps:\n1. Read the boards'
  const first = `${repeatPartText({ ...repeat, run: 1, text: '' })}\n\n${brief}`
  assert.deepEqual(parseChatMail(first), [{ kind: 'repeat', repeat: { ...repeat, run: 1, text: brief } }])

  // A channel's chat that works on a task itself can get its check-in and the task's run together.
  const checkIn = '[Check-in] Mon 14 Dec, 9:00 AM\nTasks in this channel: one waiting on you.'
  assert.deepEqual(parseChatMail(`${checkIn}\n\n${repeatPartText(repeat)}`).map((part) => part.kind), ['checkIn', 'repeat'])
  assert.deepEqual(parseChatMail(`${repeatPartText(repeat)}\n\n${checkIn}`).map((part) => part.kind), ['repeat', 'checkIn'])

  assert.deepEqual(parseChatMail('[Repeat] water the plants every day'), [], 'what the user typed is theirs')
  assert.deepEqual(parseChatMail(`${taskNoteText(finished)}\n\n[Repeat] not a run`), [], 'a message with a part that does not read shows as typed')
})

test('a rule in plain words, on the home clock', () => {
  assert.equal(daily('FREQ=DAILY;BYHOUR=8;BYMINUTE=45'), 'daily at 8:45 AM')
  assert.equal(daily('RRULE:freq=daily;byhour=20;byminute=5;bysecond=0;interval=1'), 'daily at 8:05 PM')
  assert.equal(daily('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0'), 'every weekday at 9:00 AM')
  assert.equal(daily('FREQ=DAILY;BYDAY=FR,TH,WE,TU,MO;BYHOUR=9;BYMINUTE=0'), 'every weekday at 9:00 AM')
  assert.equal(daily('FREQ=WEEKLY;BYDAY=MO;BYHOUR=12;BYMINUTE=0'), 'every Monday at 12:00 PM')
  assert.equal(daily('FREQ=WEEKLY;BYDAY=TH,MO;BYHOUR=0;BYMINUTE=30'), 'every Monday and Thursday at 12:30 AM')
  assert.equal(daily('FREQ=WEEKLY;BYDAY=SU,WE,MO;BYHOUR=7;BYMINUTE=0'), 'every Monday, Wednesday and Sunday at 7:00 AM')
  assert.equal(daily('FREQ=HOURLY;BYMINUTE=30'), 'every hour at :30')
  assert.equal(daily('FREQ=HOURLY;BYMINUTE=0'), 'every hour at :00')
  assert.equal(ruleWords({ kind: 'once', atIso: '2026-12-14T01:00:00.000Z' }, SINGAPORE), 'once, on Mon 14 Dec, 9:00 AM')
  for (const rrule of [
    'FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0',
    'FREQ=DAILY;INTERVAL=2;BYHOUR=9;BYMINUTE=0',
    'FREQ=DAILY;BYHOUR=9,17;BYMINUTE=0',
    'FREQ=HOURLY;INTERVAL=2;BYMINUTE=0',
    'FREQ=HOURLY;BYHOUR=9,10;BYMINUTE=0',
    'FREQ=WEEKLY;BYHOUR=9;BYMINUTE=0',
    'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;COUNT=3',
  ]) assert.equal(daily(rrule), `by the rule ${rrule}`, 'a rule plain words would get wrong is named as it is')
})

test('times and days read as the writing guide asks', () => {
  assert.deepEqual([clockWords(0, 0), clockWords(9, 5), clockWords(12, 0), clockWords(23, 59)], ['12:00 AM', '9:05 AM', '12:00 PM', '11:59 PM'])
  assert.equal(dayTimeWords('2026-12-14T00:45:00.000Z', SINGAPORE), 'Mon 14 Dec, 8:45 AM')
  assert.equal(dayTimeWords('2026-12-14T00:45:00.000Z', 'Europe/London'), 'Mon 14 Dec, 12:45 AM')
})
