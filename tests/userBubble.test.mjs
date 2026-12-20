import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../src/components/content/ThreadConversation.vue', import.meta.url), 'utf8')
/** The declarations of the first rule written exactly as `selector {`. */
const rule = (selector) => {
  const start = source.indexOf(`${selector} {`)
  return start === -1 ? '' : source.slice(start, source.indexOf('}', start))
}

test("a user bubble's width cap sits on the full-width row, never as a share of its own shrink-to-fit box", () => {
  // 85% of a box that is as wide as the bubble made "hi" wrap to "h" over "i" (20 Dec).
  assert.match(rule(".message-body[data-role='user']"), /max-width:\s*min\(85%, 600px\)/u)
  assert.match(rule(".message-card[data-role='user']"), /max-width:\s*100%/u)
})
