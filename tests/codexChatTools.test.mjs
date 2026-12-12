import assert from 'node:assert/strict'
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
  AUTOMATION_DYNAMIC_TOOL_SPEC,
  AUTOMATION_TOOL_INSTRUCTIONS,
  TODO_DYNAMIC_TOOL_SPEC,
  TODO_TOOL_INSTRUCTIONS,
  INBOX_DYNAMIC_TOOL_SPEC,
  INBOX_TOOL_INSTRUCTIONS,
} = await loadModules('../src/server/codexChatTools.ts', '../src/server/automationTool.ts', '../src/server/todoTool.ts', '../src/server/inboxTool.ts')

const names = (params) => params.dynamicTools.map((spec) => spec.name)

test("every Codex chat CodexUI starts gets scheduled tasks, to-dos and inbox cards, with their instructions after its own", () => {
  const params = withCodexChatTools({
    cwd: '/work/app',
    model: 'gpt-6.1-sol',
    dynamicTools: [{ name: 'other_tool' }, { name: 'inbox_post', description: 'stale copy' }],
    developerInstructions: 'Be brief.',
  })
  assert.deepEqual(names(params), ['other_tool', 'automation_update', 'todo_update', 'inbox_post'])
  assert.deepEqual(params.dynamicTools.slice(1), [AUTOMATION_DYNAMIC_TOOL_SPEC, TODO_DYNAMIC_TOOL_SPEC, INBOX_DYNAMIC_TOOL_SPEC])
  assert.equal(params.developerInstructions, ['Be brief.', AUTOMATION_TOOL_INSTRUCTIONS, TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'))
  assert.deepEqual([params.cwd, params.model], ['/work/app', 'gpt-6.1-sol'])
})

test('a chat started with nothing gets the tools and their instructions alone, and adding them again keeps one of each', () => {
  for (const params of [undefined, null, {}]) {
    const chat = withCodexChatTools(params)
    assert.deepEqual(names(chat), ['automation_update', 'todo_update', 'inbox_post'])
    assert.equal(chat.developerInstructions, [AUTOMATION_TOOL_INSTRUCTIONS, TODO_TOOL_INSTRUCTIONS, INBOX_TOOL_INSTRUCTIONS].join('\n\n'))
    assert.deepEqual(names(withCodexChatTools(chat)), ['automation_update', 'todo_update', 'inbox_post'])
  }
})
