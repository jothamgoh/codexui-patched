import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function loadTypeScriptModule(sourcePath) {
  const source = await readFile(sourcePath, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
}

const { THEME_PREFERENCES, nextThemePreference, parseThemePreference, resolveTheme } = await loadTypeScriptModule(
  new URL('../src/utils/themePreference.ts', import.meta.url),
)

test('System is the default when nothing, or something unknown, is stored', () => {
  assert.equal(parseThemePreference(null), 'system')
  assert.equal(parseThemePreference(undefined), 'system')
  assert.equal(parseThemePreference(''), 'system')
  assert.equal(parseThemePreference('sepia'), 'system')
})

test('a stored Light or Dark choice is kept, so existing settings survive', () => {
  assert.equal(parseThemePreference('light'), 'light')
  assert.equal(parseThemePreference('dark'), 'dark')
  assert.equal(parseThemePreference('system'), 'system')
})

test('System follows the device, and Light or Dark ignore it', () => {
  assert.equal(resolveTheme('system', true), 'dark')
  assert.equal(resolveTheme('system', false), 'light')
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(resolveTheme('dark', false), 'dark')
})

test('the quick toggle cycles Light, Dark and System', () => {
  assert.deepEqual([...THEME_PREFERENCES], ['light', 'dark', 'system'])
  assert.equal(nextThemePreference('light'), 'dark')
  assert.equal(nextThemePreference('dark'), 'system')
  assert.equal(nextThemePreference('system'), 'light')
})
