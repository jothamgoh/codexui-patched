import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

/** Bundles the modules together, so they share one copy of each tool spec, as they do in the server. */
async function loadModules(...paths) {
  const { outputFiles } = await build({
    stdin: {
      contents: paths.map((path) => `export * from ${JSON.stringify(fileURLToPath(new URL(path, import.meta.url)))}`).join('\n'),
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const {
  withCodexChatTools,
  CODEX_CHAT_TOOLS,
  EVERYTHING_CODEX_CHAT_TOOLS,
  CHANNELS_DYNAMIC_TOOL_SPEC,
  answerRetiredAutomationTool,
  RETIRED_AUTOMATION_TOOL_TEXT,
  TODO_DYNAMIC_TOOL_SPEC,
  TODO_TOOL_INSTRUCTIONS,
  INBOX_DYNAMIC_TOOL_SPEC,
  INBOX_TOOL_INSTRUCTIONS,
} = await loadModules('../src/server/codexChatTools.ts', '../src/server/automationTool.ts', '../src/server/todoTool.ts', '../src/server/inboxTool.ts', '../src/server/channelsTool.ts')

const names = (params) => params.dynamicTools.map((spec) => spec.name)

test("every Codex chat CodexUI starts gets to-dos and inbox cards, with their instructions after its own", () => {
  const params = withCodexChatTools({
    cwd: '/work/app',
    model: 'gpt-6.1-sol',
    dynamicTools: [{ name: 'other_tool' }, { name: 'inbox_post', description: 'stale copy' }],
    developerInstructions: 'Be brief.',
  })
  assert.deepEqual(names(params), ['other_tool', 'todo_update', 'inbox_post'])
  assert.deepEqual(params.dynamicTools.slice(1), [TODO_DYNAMIC_TOOL_SPEC, INBOX_DYNAMIC_TOOL_SPEC])
  assert.equal(params.developerInstructions, ['Be brief.', TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'))
  assert.deepEqual([params.cwd, params.model], ['/work/app', 'gpt-6.1-sol'])
})

test('a chat started with nothing gets the tools and their instructions alone, and adding them again keeps one of each', () => {
  for (const params of [undefined, null, {}]) {
    const chat = withCodexChatTools(params)
    assert.deepEqual(names(chat), ['todo_update', 'inbox_post'])
    assert.equal(chat.developerInstructions, [TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'))
    assert.deepEqual(names(withCodexChatTools(chat)), ['todo_update', 'inbox_post'])
  }
})

test('new Codex chats no longer get the retired automation_update; an older chat that still calls it is told what to use instead', () => {
  assert.deepEqual(CODEX_CHAT_TOOLS.map(({ spec }) => spec.name), ['todo_update', 'inbox_post'])
  assert.equal(CODEX_CHAT_TOOLS.some(({ instructions }) => /scheduled task|automation_update/iu.test(instructions)), false)
  assert.deepEqual(answerRetiredAutomationTool(), { contentItems: [{ type: 'inputText', text: RETIRED_AUTOMATION_TOOL_TEXT }], success: false })
  assert.equal(RETIRED_AUTOMATION_TOOL_TEXT, 'Retired: set a repeat on a task with todo_update repeat, or start one now with todo_update start.')
})

test('the bridge still answers automation_update on both sides: a handler for older Codex chats, and the tool on the Claude chats\' codexui server', async () => {
  const source = await readFile(new URL('../src/server/codexAppServerBridge.ts', import.meta.url), 'utf8')
  assert.match(source, /appServer\.registerDynamicToolHandler\(RETIRED_AUTOMATION_TOOL_NAME, async \(\) => answerRetiredAutomationTool\(\)\)/u)
  assert.match(source, /tools: \[createRetiredAutomationTool\(\), createClaudeTodoTool\(todoTool\), createClaudeInboxTool\(inboxTool\), createClaudeChannelsTool\(channelsTool\), createClaudeChannelHistoryTool\(channelHistoryTool\)\]/u, "and Everything's channels tool and every channel's history tool beside them")
})

test("Everything's chat on Codex also gets the channels tool, whose description says all it needs", () => {
  const params = withCodexChatTools({ cwd: '/work/home', developerInstructions: 'You are Codex in the user\'s CodexUI channel “Everything”.' }, EVERYTHING_CODEX_CHAT_TOOLS)
  assert.deepEqual(names(params), ['todo_update', 'inbox_post', 'channel_history', 'channels'])
  assert.deepEqual(params.dynamicTools[3], CHANNELS_DYNAMIC_TOOL_SPEC)
  assert.equal(params.developerInstructions, ['You are Codex in the user\'s CodexUI channel “Everything”.', TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'), 'no instructions of its own')
})
