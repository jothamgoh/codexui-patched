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

const { hasPrimaryModifier, primaryModifierKey, shortcutLabel, shortcutPlatform } = await loadModule('../src/utils/shortcutKeys.ts')

test('a Mac, iPhone or iPad uses ⌘; Linux (Omarchy) and Windows use Ctrl, by the browser’s platform', () => {
  assert.equal(shortcutPlatform({ platform: 'MacIntel' }), 'mac')
  assert.equal(shortcutPlatform({ platform: 'iPhone' }), 'mac')
  assert.equal(shortcutPlatform({ platform: 'iPad' }), 'mac')
  assert.equal(shortcutPlatform({ platform: 'Linux x86_64' }), 'other')
  assert.equal(shortcutPlatform({ platform: 'Win32' }), 'other')
  assert.equal(shortcutPlatform({ userAgentData: { platform: 'macOS' }, platform: 'Linux x86_64' }), 'mac', 'the newer userAgentData wins')
  assert.equal(shortcutPlatform({ userAgentData: { platform: 'Linux' }, platform: 'MacIntel' }), 'other')
  assert.equal(shortcutPlatform({ userAgentData: { platform: '' }, platform: 'MacIntel' }), 'mac', 'an empty userAgentData platform falls back')
  assert.equal(shortcutPlatform(null), 'other')
})

test('the shortcut key is ⌘ alone on a Mac and Ctrl alone elsewhere, and holding it is what shows the chats’ numbers', () => {
  const keys = (metaKey, ctrlKey) => ({ metaKey, ctrlKey })
  assert.equal(hasPrimaryModifier(keys(true, false), 'mac'), true)
  assert.equal(hasPrimaryModifier(keys(false, true), 'mac'), false, 'a Mac’s Ctrl is not ⌘')
  assert.equal(hasPrimaryModifier(keys(true, true), 'mac'), false)
  assert.equal(hasPrimaryModifier(keys(false, true), 'other'), true, 'Ctrl on Omarchy')
  assert.equal(hasPrimaryModifier(keys(true, false), 'other'), false, 'Super belongs to Hyprland')
  assert.equal(hasPrimaryModifier(keys(true, true), 'other'), false)
  assert.equal(primaryModifierKey('mac'), 'Meta')
  assert.equal(primaryModifierKey('other'), 'Control')
})

test('hints and tooltips write the shortcut the way the computer does', () => {
  assert.equal(shortcutLabel('K', 'mac'), '⌘K')
  assert.equal(shortcutLabel('3', 'mac'), '⌘3')
  assert.equal(shortcutLabel(']', 'mac', { alt: true }), '⌘⌥]')
  assert.equal(shortcutLabel('Enter', 'mac'), '⌘↩')
  assert.equal(shortcutLabel('K', 'other'), 'Ctrl+K')
  assert.equal(shortcutLabel('3', 'other'), 'Ctrl+3')
  assert.equal(shortcutLabel(']', 'other', { alt: true }), 'Ctrl+Alt+]')
  assert.equal(shortcutLabel('Enter', 'other'), 'Ctrl+Enter')
})
