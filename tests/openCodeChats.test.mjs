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

const { agentNameForThreadId, effortTitle, providerForModelId, providerForThreadId } = await loadModule('../src/utils/chatProvider.ts')
const { modelChoices } = await loadModule('../src/utils/modelChoices.ts')
const { formatCostUsd, latestCostUsd } = await loadModule('../src/utils/chatCost.ts')
const { composerPlaceholder } = await loadModule('../src/utils/phoneChrome.ts')

const CODEX_CHAT = '019b1e2f-3a4b-7c5d-8e6f-7a8b9c0d1e2f'
const CLAUDE_CHAT = 'claude-5f1c2d3e-0000-4000-8000-000000000000'
const OPENCODE_CHAT = 'opencode-ses_d6d8a1b2c3'

test('an OpenCode chat is known by its id and named OpenCode wherever a chat names its agent', () => {
  assert.equal(providerForThreadId(OPENCODE_CHAT), 'opencode')
  assert.equal(providerForThreadId(CLAUDE_CHAT), 'anthropic')
  assert.equal(providerForThreadId(CODEX_CHAT), 'openai')
  assert.deepEqual([CODEX_CHAT, CLAUDE_CHAT, OPENCODE_CHAT].map(agentNameForThreadId), ['Codex', 'Claude', 'OpenCode'])
  assert.deepEqual(['openai', 'anthropic', 'opencode'].map(composerPlaceholder), ['Message Codex', 'Message Claude', 'Message OpenCode'])
  assert.deepEqual(['openai', 'anthropic', 'opencode'].map(effortTitle), ['Thinking', 'Effort', 'Effort'])
})

test('an OpenCode model is known by its opencode: id even before the model list has loaded', () => {
  assert.equal(providerForModelId('opencode:deepseek/deepseek-flash', []), 'opencode')
  assert.equal(providerForModelId('claude-opus-5-5', []), 'anthropic')
  assert.equal(providerForModelId('gpt-5.5', []), 'openai')
  assert.equal(providerForModelId('x', [{ id: 'x', provider: 'opencode' }]), 'opencode', 'the list wins over the id')
})

const model = (id, label, provider, extra = {}) => ({ id, label, description: '', provider, providerName: '', ...extra })
const DEEPSEEK_FLASH = model('opencode:deepseek/deepseek-flash', 'DeepSeek Flash', 'opencode', { description: 'DeepSeek', providerName: 'DeepSeek' })
const DEEPSEEK_PRO = model('opencode:deepseek/deepseek-pro', 'DeepSeek Pro', 'opencode', { description: 'DeepSeek', providerName: 'DeepSeek' })
const GROQ = model('opencode:groq/llama-4', 'Llama 4', 'opencode', { description: 'Groq', providerName: 'Groq' })
const GPT = model('gpt-5.5', 'GPT-5.5', 'openai', { description: 'Frontier model' })
const OPUS = model('claude-opus-5-5', 'Claude Opus 5.5', 'anthropic')
const ALL = [GPT, DEEPSEEK_FLASH, OPUS, GROQ, DEEPSEEK_PRO]

test("a new chat's picker groups models by who runs them, OpenCode's by provider, Codex and Claude first", () => {
  const rows = modelChoices(ALL.map((entry) => entry.id), ALL)
  assert.deepEqual(rows.map((row) => [row.group, row.label]), [
    ['Codex', 'GPT-5.5'],
    ['Claude', 'Claude Opus 5.5'],
    ['OpenCode · DeepSeek', 'DeepSeek Flash'],
    ['OpenCode · DeepSeek', 'DeepSeek Pro'],
    ['OpenCode · Groq', 'Llama 4'],
  ])
  assert.equal(rows[2].description, '', "a description that only repeats the provider goes, since the group says it")
  assert.equal(rows[0].description, 'Frontier model')
})

test("an OpenCode chat's picker offers its providers by name, and one provider alone needs no label", () => {
  const openCode = [DEEPSEEK_FLASH, GROQ, DEEPSEEK_PRO]
  assert.deepEqual(modelChoices(openCode.map((entry) => entry.id), openCode).map((row) => row.group), ['DeepSeek', 'DeepSeek', 'Groq'])
  const deepSeek = modelChoices([DEEPSEEK_FLASH.id, DEEPSEEK_PRO.id], [DEEPSEEK_FLASH, DEEPSEEK_PRO])
  assert.deepEqual(deepSeek.map((row) => [row.group, row.description]), [['', 'DeepSeek'], ['', 'DeepSeek']])
  assert.deepEqual(modelChoices([GPT.id, OPUS.id], [GPT, OPUS]).map((row) => row.group), ['Codex', 'Claude'], 'Codex and Claude keep their groups')
})

test('a model the list has not described yet still lands in its provider group', () => {
  const rows = modelChoices([GPT.id, 'opencode:openrouter/some-model'], [GPT])
  assert.deepEqual(rows.map((row) => row.group), ['Codex', 'OpenCode · openrouter'])
})

test('a chat cost reads as dollars: cents from 10 cents up, two digits that matter below, nothing when free', () => {
  assert.equal(formatCostUsd(0.0023), '$0.0023')
  assert.equal(formatCostUsd(0.0567), '$0.057')
  assert.equal(formatCostUsd(0.0996), '$0.10')
  assert.equal(formatCostUsd(1.2391), '$1.24')
  assert.equal(formatCostUsd(1234.5), '$1,234.50')
  assert.equal(formatCostUsd(0.00004), '<$0.0001')
  for (const none of [0, -1, null, undefined, Number.NaN]) assert.equal(formatCostUsd(none), '', String(none))
})

test("a chat's cost is the larger of its row and its latest update, since a total only grows", () => {
  assert.equal(latestCostUsd(0.01, 0.02), 0.02)
  assert.equal(latestCostUsd(0.03, undefined), 0.03)
  assert.equal(latestCostUsd(undefined, null), null)
  assert.equal(latestCostUsd(0), 0)
})
