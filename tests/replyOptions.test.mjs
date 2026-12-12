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

const { replyOptions } = await loadModule('../src/components/content/chat/replyOptions.ts')

test('a reply that asks Jo to pick, then lists the choices, offers each choice as an answer', () => {
  const reply = [
    'I recommend the JR Rent-A-Car Honda Fit, at S$419 for the week.',
    '',
    'Which car should I hold for you? Booking it needs your yes on the final price.',
    '',
    '1. JR Fit at S$419',
    '2. Nippon Fit at S$402',
    '3. Keep looking',
  ].join('\n')
  assert.deepEqual(replyOptions(reply), {
    question: 'Which car should I hold for you?',
    options: ['JR Fit at S$419', 'Nippon Fit at S$402', 'Keep looking'],
  })
  assert.deepEqual(replyOptions('Should I go ahead?\n\n- Yes, book it\n- No, wait')?.options, ['Yes, book it', 'No, wait'])
})

test('a list followed by a question that asks for a choice offers the list, by topic when the lines are long', () => {
  const reply = [
    '1. **JR Fit:** S$419, rated 9.9 on Trip.com and 9.5 on Booking.com, confirmed straight away.',
    '2. **Nippon Fit:** S$402, can take up to 20 hours to confirm, free to cancel until 22 Jan.',
    '',
    'Which one should I book?',
  ].join('\n')
  assert.deepEqual(replyOptions(reply), { question: 'Which one should I book?', options: ['JR Fit', 'Nippon Fit'] })
  assert.deepEqual(replyOptions('- Budget Yaris: about S$70 a day with snow tyres, and more room for ski bags in the back\n- ORIX Demio: about S$67 a day, three minutes from the station, snow tyres included too\n\nWhich do you prefer?')?.options,
    ['Budget Yaris', 'ORIX Demio'])
})

test('facts, offers and anything else that is not a choice offer nothing', () => {
  const none = [
    'Done. Anything else?',
    // A list of facts, then an offer: the items are not answers.
    '1. **JR Fit:** S$419, rated 9.9 on Trip.com and 9.5 on Booking.com, confirmed straight away.\n2. **Nippon Fit:** S$402.\n\nWant me to check whether the Fit has a roof carrier?',
    // A question, then the answer's details.
    'Did the Fit fit your skis? Here are the specs:\n\n- Boot: 304 litres\n- Length: 4 m',
    // Items with more than one line, or a list inside.
    'Which?\n\n1. A\n   - nested\n2. B',
    'Which?\n\n1. First line\n\n   Second paragraph\n2. B',
    // Too few, too many, or the same answer twice.
    'Which?\n\n- Only one',
    'Which?\n\n- a\n- b\n- c\n- d\n- e\n- f',
    'Which one?\n\n- Same\n- same',
    // A long line with no topic to offer.
    'Which?\n\n- This option is described in a single long sentence that never names a topic at all\n- So is this one, which also runs on well past the length of a chip',
    // Not the end of the reply.
    'Which car?\n\n- JR Fit\n- Nippon Fit\n\nI will hold it for a day.',
    'Pick one?\n\n```\ncode\n```',
  ]
  for (const reply of none) assert.equal(replyOptions(reply), null, reply)
})

test('a sentence ends at a stop and a space, so a decimal stays in the question', () => {
  assert.equal(replyOptions('Which is cheaper for you, the 3.5 m car or the 4 m one?\n\n- The 3.5 m car\n- The 4 m car')?.question,
    'Which is cheaper for you, the 3.5 m car or the 4 m one?')
  assert.deepEqual(replyOptions('Pick a time. Which works?\n\n- `9 AM`\n- **10 AM**')?.options, ['9 AM', '10 AM'], 'markup drops out of an answer')
})
