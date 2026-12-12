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

const { plainErrorText } = await loadModule('../src/utils/plainErrors.ts')
const { failedReplyTitle, replyErrorText } = await loadModule('../src/utils/notificationText.ts')

const claude = (status, type, message) => `API Error: ${String(status)} ${JSON.stringify({ type: 'error', error: { type, message } })}`

test("Claude Code's API errors read as what happened and what to do, with the code last", () => {
  assert.equal(plainErrorText(claude(529, 'overloaded_error', 'Overloaded')), 'Claude was too busy to answer (error 529). Try again in a minute.')
  assert.equal(plainErrorText(claude(500, 'api_error', 'Internal server error')), "Claude's servers had a problem (error 500). Try again in a minute.")
  assert.equal(plainErrorText(claude(429, 'rate_limit_error', 'Number of request tokens has exceeded your per-minute rate limit')), 'Claude hit a rate limit (error 429). Try again in a minute.')
  assert.equal(plainErrorText(claude(401, 'authentication_error', 'OAuth token has expired.')), "Claude's sign-in has run out (error 401). Sign in again under Accounts.")
  assert.equal(plainErrorText(claude(400, 'invalid_request_error', 'prompt is too long: 210000 tokens > 200000 maximum')), 'This chat is too long for Claude to read in one go (error 400). Start a new chat to carry on.')
  assert.equal(plainErrorText(claude(400, 'invalid_request_error', 'messages: text content blocks must be non-empty.')), "Claude couldn't take that request (error 400): messages: text content blocks must be non-empty.")
  assert.equal(plainErrorText('API Error (claude-opus-5-5): 503 upstream connect error'), "Claude's servers had a problem (error 503). Try again in a minute.")
  assert.equal(plainErrorText('API Error: Connection error.'), "Lost the connection to Claude's servers. Try again in a minute.")
  assert.equal(plainErrorText('API Error: Request timed out.'), 'Claude took too long to answer. Try again.')
  assert.equal(plainErrorText('API Error: Request was aborted.'), 'The reply was stopped before it finished.')
})

test("Codex's raw errors read the same way, naming Codex", () => {
  assert.equal(plainErrorText('unexpected status 503 Service Unavailable: no healthy upstream'), "Codex's servers had a problem (error 503). Try again in a minute.")
  assert.equal(plainErrorText('exceeded retry limit, last status: 429 Too Many Requests'), 'Codex hit a rate limit (error 429). Try again in a minute.')
  assert.equal(plainErrorText('stream disconnected before completion: error sending request for url'), "Lost the connection to Codex's servers. Try again in a minute.")
})

test('text that is not a raw error comes back as it was, so a reply is never rewritten', () => {
  for (const text of [
    'Claude Code stopped unexpectedly.',
    "Claude isn't signed in on this computer. Sign in under Accounts, then try again.",
    'API errors are handled now: the client retries a 529 three times.',
    'Connection error fixed: the upload client reconnects.',
    'Fixed the login bug. All tests pass.',
  ]) assert.equal(plainErrorText(text), text)
  assert.equal(plainErrorText('  Usage limit  '), 'Usage limit')
})

test('a failed reply alerts as "Failed · <chat>" with its error in plain words, or a stand-in when it has none', () => {
  assert.equal(failedReplyTitle('Fix the login redirect'), 'Failed · Fix the login redirect')
  assert.equal(failedReplyTitle('  '), 'A reply failed')
  assert.equal(replyErrorText(claude(529, 'overloaded_error', 'Overloaded')), 'Claude was too busy to answer (error 529). Try again in a minute.')
  assert.equal(replyErrorText(''), 'Stopped with an error')
})
