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

const { modelChoices } = await loadModule('../src/utils/modelChoices.ts')
const {
  backupChoices, defaultModelLine, defaultProactiveModel, effortChoices, effortOnModel, effortPatch, effortWords, mainModelLine, mainModelOptions, mainModelPatch, modelRow, moveBackup, taskModelOptions, taskStartEffort, taskStartModel,
} = await loadModule('../src/utils/proactiveModelChoices.ts')

const model = (id, label, provider, extra = {}) => ({ id, label, description: '', provider, providerName: '', ...extra })
const GPT = model('gpt-5.5', 'GPT-5.5', 'openai', { description: 'Frontier model' })
const CLAUDE_DEFAULT = model('claude-default', 'Claude · Default (Opus 5.5)', 'anthropic')
const SONNET = model('claude-sonnet', 'Claude Sonnet 5', 'anthropic')
const FLASH = model('opencode:deepseek/deepseek-flash', 'DeepSeek Flash', 'opencode', { description: 'DeepSeek', providerName: 'DeepSeek' })
const PRO = model('opencode:deepseek/deepseek-pro', 'DeepSeek Pro', 'opencode', { description: 'DeepSeek', providerName: 'DeepSeek' })
const ALL = [GPT, CLAUDE_DEFAULT, SONNET, FLASH, PRO]
const CHOICES = modelChoices(ALL.map((entry) => entry.id), ALL)

test('Default runs on CodexUI’s default for new chats when it is a Claude model, else Claude’s default, as the server decides', () => {
  assert.equal(defaultProactiveModel('claude-sonnet', ALL), 'claude-sonnet')
  assert.equal(defaultProactiveModel('gpt-5.5', ALL), 'claude-default', 'a Codex default is not what proactive work runs on')
  assert.equal(defaultProactiveModel(FLASH.id, ALL), 'claude-default')
  assert.equal(defaultProactiveModel('', ALL), 'claude-default')
  assert.equal(defaultProactiveModel('  ', []), 'claude-default')
})

test('Default says which model it is now, in plain words', () => {
  assert.equal(defaultModelLine('claude-default', CHOICES), 'Now Claude Opus 5.5')
  assert.equal(defaultModelLine('claude-sonnet', CHOICES), 'Now Claude Sonnet 5')
  assert.equal(defaultModelLine('claude-default', []), 'Now Claude’s default model', 'before the list has Claude, it still names Claude')
})

test('the main model picker offers Default first, then every model grouped as the composer groups them', () => {
  const options = mainModelOptions(CHOICES, 'Now Claude Opus 5.5')
  assert.deepEqual(options[0], { value: '', label: 'Default', description: 'Now Claude Opus 5.5', group: '' })
  assert.deepEqual(options.slice(1).map((option) => [option.group, option.value]), [
    ['Codex', 'gpt-5.5'],
    ['Claude', 'claude-default'],
    ['Claude', 'claude-sonnet'],
    ['OpenCode · DeepSeek', FLASH.id],
    ['OpenCode · DeepSeek', PRO.id],
  ])
})

test('"Tasks start on" offers the main model first, saying which model that is now, then every model', () => {
  const defaultLine = defaultModelLine('claude-default', CHOICES)
  assert.equal(mainModelLine('', CHOICES, defaultLine), defaultLine, 'Default: the default line')
  assert.equal(mainModelLine(FLASH.id, CHOICES, defaultLine), 'Now DeepSeek Flash')
  assert.equal(mainModelLine('gone-model', CHOICES, defaultLine), 'Now gone-model', 'a model the list lost reads by its id')
  const options = taskModelOptions(CHOICES, 'Now DeepSeek Flash')
  assert.deepEqual(options[0], { value: '', label: 'Main model', description: 'Now DeepSeek Flash', group: '' })
  assert.deepEqual(options.slice(1), CHOICES, 'any model, the main one included')
})

test("the Start sheet shows the model a new task starts on: Tasks start on, else the main model, else Default", () => {
  assert.equal(taskStartModel({ mainModel: SONNET.id, taskModel: FLASH.id }, 'claude-default'), FLASH.id)
  assert.equal(taskStartModel({ mainModel: SONNET.id, taskModel: '' }, 'claude-default'), SONNET.id)
  assert.equal(taskStartModel({ mainModel: ' ', taskModel: '' }, 'claude-default'), 'claude-default')
  assert.equal(taskStartModel(null, 'claude-default'), 'claude-default', 'before the settings load')
})

test('a backup can be any model but the main one and those already backups', () => {
  const offered = (main, backups) => backupChoices(CHOICES, main, backups).map((choice) => choice.value)
  assert.deepEqual(offered(FLASH.id, ['gpt-5.5']), ['claude-default', 'claude-sonnet', PRO.id])
  assert.deepEqual(offered('claude-default', []), ['gpt-5.5', 'claude-sonnet', FLASH.id, PRO.id], 'Default’s own model is the main one')
  assert.deepEqual(offered(FLASH.id, ['gpt-5.5', 'claude-default', 'claude-sonnet', PRO.id]), [], 'nothing is left to add')
})

test('no backup is offered once there are 5', () => {
  const five = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(backupChoices(CHOICES, FLASH.id, five), [])
  assert.equal(backupChoices(CHOICES, FLASH.id, five.slice(0, 4)).length, 4)
})

test('a new main model leaves the backups in the same save, so it never backs itself up', () => {
  assert.deepEqual(mainModelPatch(FLASH.id, ['gpt-5.5', FLASH.id, PRO.id], 'claude-default'), { mainModel: FLASH.id, backupModels: ['gpt-5.5', PRO.id] })
  assert.deepEqual(mainModelPatch(FLASH.id, ['gpt-5.5'], 'claude-default'), { mainModel: FLASH.id }, 'backups it is not among stay as they are')
  assert.deepEqual(mainModelPatch('', ['claude-default', 'gpt-5.5'], 'claude-default'), { mainModel: '', backupModels: ['gpt-5.5'] }, 'Default leaves its own model out')
})

test('a backup moves up or down one place, and stays put at either end', () => {
  const list = ['gpt-5.5', FLASH.id, PRO.id]
  assert.deepEqual(moveBackup(list, 2, -1), ['gpt-5.5', PRO.id, FLASH.id])
  assert.deepEqual(moveBackup(list, 0, 1), [FLASH.id, 'gpt-5.5', PRO.id])
  assert.deepEqual(moveBackup(list, 0, -1), list)
  assert.deepEqual(moveBackup(list, 2, 1), list)
  assert.deepEqual(list, ['gpt-5.5', FLASH.id, PRO.id], 'the saved list is never changed in place')
})

test('a saved model reads by its name and who runs it, or by its id once the list shows it is gone', () => {
  assert.deepEqual(modelRow(FLASH.id, CHOICES, true), { title: 'DeepSeek Flash', line: 'OpenCode · DeepSeek' })
  assert.deepEqual(modelRow('gpt-5.5', CHOICES, true), { title: 'GPT-5.5', line: 'Codex' })
  assert.deepEqual(modelRow('opencode:groq/llama-4', CHOICES, true), { title: 'opencode:groq/llama-4', line: 'Not in the model list now' })
  assert.deepEqual(modelRow(FLASH.id, [], false), { title: FLASH.id, line: '' }, 'nothing is said while the list loads')
  const onlyDeepSeek = modelChoices([FLASH.id], [FLASH])
  assert.deepEqual(modelRow(FLASH.id, onlyDeepSeek, true), { title: 'DeepSeek Flash', line: 'DeepSeek' }, 'with one group, its description says who runs it')
})

const EFFORTS = [
  { id: 'claude-default', reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: FLASH.id, reasoningEfforts: ['none', 'low', 'high', 'max'] },
  { id: 'claude-haiku', reasoningEfforts: [] },
]

test('an effort is offered and shown only where the model takes it; otherwise the chat starts at the model’s default', () => {
  assert.deepEqual(effortChoices(['low', 'xhigh']).map((row) => [row.value, row.label]), [['low', 'Low'], ['xhigh', 'Extra high']])
  assert.equal(effortWords(effortOnModel('xhigh', 'claude-default', EFFORTS)), 'Extra high')
  assert.equal(effortWords(effortOnModel('xhigh', FLASH.id, EFFORTS)), 'Model’s default')
  assert.equal(effortOnModel('high', 'claude-haiku', EFFORTS), '')
})

test("a new task starts at the tasks' effort, else the main model's, else CodexUI's default", () => {
  assert.equal(taskStartEffort({ mainEffort: 'max', taskEffort: 'low' }, 'high'), 'low')
  assert.equal(taskStartEffort({ mainEffort: 'max', taskEffort: '' }, 'high'), 'max')
  assert.equal(taskStartEffort({ mainEffort: '', taskEffort: '' }, 'high'), 'high')
  assert.equal(taskStartEffort(null, 'high'), 'high', 'before the settings load')
})

test('picking a model clears a saved effort it does not take, and only then', () => {
  const saved = { mainModel: '', taskModel: '', mainEffort: 'xhigh', taskEffort: 'medium' }
  const after = (change, from = saved) => effortPatch(change, from, 'claude-default', EFFORTS)
  assert.deepEqual(after({ mainModel: FLASH.id }), { mainEffort: '', taskEffort: '' }, 'tasks run on the main model too')
  assert.deepEqual(after({ mainModel: FLASH.id }, { ...saved, taskModel: 'claude-default' }), { mainEffort: '' }, 'tasks on a model of their own keep theirs')
  assert.deepEqual(after({ taskModel: FLASH.id }), { taskEffort: '' })
  assert.deepEqual(after({ taskModel: FLASH.id }, { ...saved, taskEffort: 'high' }), {})
  assert.deepEqual(after({ mainModel: 'gone-model' }), {}, 'a model not in the list says nothing about its efforts')
})
