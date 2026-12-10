import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('..', import.meta.url))
const scripts = JSON.parse(readFileSync(`${root}package.json`, 'utf8')).scripts

/** The commands `npm run <name>` reaches, following nested `npm run` calls. */
function reachable(name, seen = new Set()) {
  if (seen.has(name) || !scripts[name]) return ''
  seen.add(name)
  const command = scripts[name]
  return [command, ...[...command.matchAll(/npm run ([\w:.-]+)/g)].map(([, next]) => reachable(next, seen))].join('\n')
}

test('every test file runs from a package.json script, and every unit test runs in npm test', () => {
  const files = readdirSync(`${root}tests`).filter((name) => /\.(test|e2e|native)\.mjs$/.test(name)).map((name) => `tests/${name}`)
  const everyScript = Object.values(scripts).join('\n')
  const npmTest = reachable('test')
  assert.deepEqual({
    noScript: files.filter((file) => !everyScript.includes(file)),
    unitTestsOutsideNpmTest: files.filter((file) => file.endsWith('.test.mjs') && !npmTest.includes(file)),
  }, { noScript: [], unitTestsOutsideNpmTest: [] }, 'add a package.json script for the file (unit tests: in the `npm test` chain)')
})
