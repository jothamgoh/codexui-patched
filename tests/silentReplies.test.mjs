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

const { SILENT_REPLY, isSilentReply, isSilentTurn, mayBeSilentReply } = await loadModule('../src/utils/silentReplies.ts')

test('NO_REPLY is silent however a model wraps it: spaces, backticks, asterisks, quotes, a full stop, any case', () => {
  assert.equal(SILENT_REPLY, 'NO_REPLY')
  const silent = [
    'NO_REPLY', '  NO_REPLY\n', '`NO_REPLY`', '```\nNO_REPLY\n```', '**NO_REPLY**', '*NO_REPLY*', '_NO_REPLY_',
    '"NO_REPLY"', '“NO_REPLY”', "'NO_REPLY'", '‘NO_REPLY’', 'NO_REPLY.', '`NO_REPLY`.', '**NO_REPLY.**', 'no_reply',
    'No_Reply.', 'NO\\_REPLY', '', '   \n ',
  ]
  assert.deepEqual(silent.filter((text) => !isSilentReply(text)), [])
})

test('a reply with anything more than NO_REPLY speaks, and shows', () => {
  const speaking = [
    'NO_REPLY, the card says it all.', 'NO REPLY', 'NOREPLY', 'Your birthday toast is ready.', 'NO_REPLY\n\nThanks!',
    'Thanks!\nNO_REPLY', 'NO_REPLY_NEEDED', 'no', 'Reply with only NO_REPLY when a note adds nothing.',
  ]
  assert.deepEqual(speaking.filter((text) => isSilentReply(text)), [])
})

test('a reply still streaming in shows nothing while it may yet be only NO_REPLY', () => {
  for (const start of ['N', 'No', 'NO_', '`NO_RE', '**no_rep', 'NO_REPLY', 'NO_REPLY.', '']) assert.equal(mayBeSilentReply(start), true, start)
  for (const start of ['No,', 'Nope', 'Not yet', 'NO_REPLY needed', 'Your toast']) assert.equal(mayBeSilentReply(start), false, start)
})

test('a finished reply is silent when it says only NO_REPLY, or, answering notes alone, nothing at all', () => {
  assert.equal(isSilentTurn('NO_REPLY', true), true)
  assert.equal(isSilentTurn('`NO_REPLY`', false), true, 'NO_REPLY is silent in any reply')
  assert.equal(isSilentTurn('', true), true, 'a reply to notes alone that wrote nothing')
  assert.equal(isSilentTurn('', false), false, 'any other reply that wrote nothing still did the work asked for')
  assert.equal(isSilentTurn('Booked.', true), false)
})
