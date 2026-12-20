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

const { connectOptions, formAnswer, formQuestions, integrationLine, providerNames, questionApplies, visibleIntegrations } = await loadModule('../src/utils/opencodeIntegrations.ts')
const { providerHealthProblems } = await loadModule('../src/utils/providerHealth.ts')

const integration = (id, name, extra = {}) => ({ id, name, methods: [{ type: 'key' }], connections: [], ...extra })
const DEEPSEEK = integration('deepseek', 'DeepSeek', {
  methods: [{ type: 'key' }, { type: 'env', names: ['DEEPSEEK_API_KEY'] }],
  connections: [{ id: 'cred_1', label: 'DeepSeek', method: 'key', active: true }],
})
const LIST = [
  integration('openrouter', 'OpenRouter'),
  integration('anthropic', 'Anthropic', { methods: [{ type: 'oauth', id: 'claude-max', label: 'Claude Pro/Max' }, { type: 'key' }] }),
  DEEPSEEK,
  integration('deepinfra', 'Deep Infra'),
  integration('amazon-bedrock', 'Amazon Bedrock', { methods: [{ type: 'external' }] }),
  integration('azure', 'azure'),
]

test('the Providers list leads with connected providers, then the rest by name, ignoring case', () => {
  assert.deepEqual(visibleIntegrations(LIST).map((entry) => entry.name), ['DeepSeek', 'Amazon Bedrock', 'Anthropic', 'azure', 'Deep Infra', 'OpenRouter'])
})

test('a search keeps providers whose name or id holds it, those starting with it first', () => {
  assert.deepEqual(visibleIntegrations(LIST, 'deep').map((entry) => entry.id), ['deepseek', 'deepinfra'])
  assert.deepEqual(visibleIntegrations(LIST, '  ROUTER ').map((entry) => entry.id), ['openrouter'], 'trimmed, any case')
  assert.deepEqual(visibleIntegrations(LIST, 'bedrock').map((entry) => entry.id), ['amazon-bedrock'], 'inside the name')
  assert.deepEqual(visibleIntegrations(LIST, 'amazon bedrock').map((entry) => entry.id), ['amazon-bedrock'], 'a space matches the id hyphen')
  assert.deepEqual(visibleIntegrations(LIST, 'nothing like it'), [])
  assert.deepEqual(visibleIntegrations(LIST, 'e').slice(0, 1).map((entry) => entry.id), ['deepseek'], 'connected still leads')
})

test('a provider offers its key and sign-ins, and says plainly what only works outside CodexUI', () => {
  assert.deepEqual(connectOptions(DEEPSEEK), [
    { kind: 'key', label: 'API key' },
    { kind: 'elsewhere', label: 'Environment variable', detail: "OpenCode also reads DEEPSEEK_API_KEY from this Mac's environment. That can't be set from here." },
  ])
  assert.deepEqual(connectOptions(LIST[1]).map((option) => [option.kind, option.label]), [['oauth', 'Claude Pro/Max'], ['key', 'API key']])
  assert.deepEqual(connectOptions(LIST[4]), [{
    kind: 'elsewhere',
    label: 'In the OpenCode app',
    detail: "Connect Amazon Bedrock this way in the OpenCode app on this Mac. It can't be done from here.",
  }])
  assert.deepEqual(connectOptions(integration('x', 'X', { methods: [{ type: 'oauth' }] })), [], 'a sign-in without an id cannot start')
})

test("a sign-in's questions become text boxes and choices, in OpenCode's form shape", () => {
  // GitHub Copilot's and GitLab's forms, as OpenCode 2.6 lists them.
  const questions = formQuestions([
    { key: 'deploymentType', title: 'Select GitHub deployment type', required: true, type: 'string', options: [{ value: 'github.com', label: 'GitHub.com', description: 'Public' }, { value: 'enterprise', label: 'GitHub Enterprise' }] },
    { key: 'enterpriseUrl', title: 'Enter your GitHub Enterprise URL or domain', required: true, when: [{ key: 'deploymentType', op: 'eq', value: 'enterprise' }], type: 'string', placeholder: 'company.ghe.com' },
    { key: 'instanceUrl', title: 'GitLab instance URL', type: 'string', placeholder: 'https://gitlab.com', default: 'https://gitlab.com' },
    { key: 'server', hidden: true, type: 'string', default: 'https://opencode.ai/console' },
    { key: 'profile', title: 'AWS profile', type: 'string', options: [], custom: true },
    { title: 'no key' },
    'nonsense',
  ])
  assert.deepEqual(questions.map((question) => [question.kind, question.key, question.label]), [
    ['select', 'deploymentType', 'Select GitHub deployment type'],
    ['text', 'enterpriseUrl', 'Enter your GitHub Enterprise URL or domain'],
    ['text', 'instanceUrl', 'GitLab instance URL'],
    ['text', 'profile', 'AWS profile'],
  ])
  assert.equal(questions[0].initial, 'github.com')
  assert.equal(questions[2].initial, 'https://gitlab.com')
  const answers = { deploymentType: 'github.com' }
  assert.equal(questionApplies(questions[1], answers), false)
  assert.deepEqual(formAnswer(questions.slice(0, 2), answers), { deploymentType: 'github.com' })
  answers.deploymentType = 'enterprise'
  answers.enterpriseUrl = 'acme.ghe.com'
  assert.deepEqual(formAnswer(questions.slice(0, 2), answers), { deploymentType: 'enterprise', enterpriseUrl: 'acme.ghe.com' })
  assert.deepEqual(formQuestions(undefined), [])
})

test("a provider's row says whether it is connected, or how it connects", () => {
  assert.equal(integrationLine(DEEPSEEK), 'Connected')
  assert.equal(integrationLine({ ...DEEPSEEK, connections: [...DEEPSEEK.connections, { id: 'cred_2', label: 'Work', method: 'key', active: false }] }), 'Connected · 2 connections, using DeepSeek')
  assert.equal(integrationLine(LIST[1]), 'API key or sign-in')
  assert.equal(integrationLine(LIST[0]), 'API key')
  assert.equal(integrationLine(LIST[4]), 'Connect in the OpenCode app')
})

test('connected providers read as a short list of names', () => {
  assert.equal(providerNames([]), '')
  assert.equal(providerNames([{ name: 'DeepSeek' }]), 'DeepSeek')
  assert.equal(providerNames([{ name: 'DeepSeek' }, { name: 'OpenRouter' }]), 'DeepSeek and OpenRouter')
  assert.equal(providerNames([{ name: 'A' }, { name: 'B' }, { name: 'C' }]), 'A, B and C')
  assert.equal(providerNames([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]), 'A, B and 2 more')
})

function status(id, overrides = {}) {
  return { id, label: id, connected: true, email: 'jo@example.com', organization: null, plan: null, authMethod: null, apiProvider: null, ...overrides }
}

test("This Mac warns when OpenCode isn't running, only once Jo has OpenCode chats", () => {
  const opencode = { id: 'opencode', label: 'OpenCode', connected: false, version: null, notice: null, providers: [] }
  const statuses = { claude: status('claude'), codex: status('codex'), opencode }
  assert.deepEqual(providerHealthProblems({ statuses, accounts: null, inUse: { claude: true, codex: true, opencode: true } }), [
    { provider: 'opencode', title: "OpenCode isn't running", detail: 'Open the OpenCode app on this Mac' },
  ])
  assert.deepEqual(providerHealthProblems({ statuses, accounts: null, inUse: { claude: true, codex: true, opencode: false } }), [], 'no OpenCode chats, no problem')
  assert.deepEqual(
    providerHealthProblems({ statuses: { ...statuses, opencode: { ...opencode, notice: 'The OpenCode service stopped answering. It restarts by itself.' } }, accounts: null, inUse: { claude: false, codex: false, opencode: true } }),
    [{ provider: 'opencode', title: "OpenCode isn't running", detail: 'The OpenCode service stopped answering' }],
  )
  assert.deepEqual(providerHealthProblems({ statuses: { ...statuses, opencode: { ...opencode, connected: true } }, accounts: null, inUse: { claude: true, codex: true, opencode: true } }), [])
  assert.deepEqual(providerHealthProblems({ statuses: { claude: status('claude'), codex: status('codex') }, accounts: null, inUse: { claude: true, codex: true, opencode: true } }), [], 'a server without OpenCode says nothing')
})
