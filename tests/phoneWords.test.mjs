import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { parse } from 'vue/compiler-sfc'

/**
 * Machine words never reach a phone screen. A chat's tools leave identifiers in what CodexUI makes
 * of them: Claude's tool loading ("Load tools · select:mcp__codexui__inbox_post"), MCP and CodexUI
 * tool names, a command's text spliced into a sentence ("Running for run in 1 2 3"), the changes
 * card's internal reason ("…reliable worktree permissions"). This guard runs the calls chats really
 * make through every place that turns them into words on the phone (the work log, its pills and
 * live pill, and the live step the Chats list and the floating card show), and reads every
 * component's template, and fails on any of them.
 */

const root = fileURLToPath(new URL('..', import.meta.url))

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

const { toolUseItem } = await loadModule('../src/server/claudeTranscript.ts')
const { normalizeThreadMessagesV2 } = await loadModule('../src/api/normalizers/v2.ts')
const { buildFoldedConversation, liveActivityLabel, segmentSummary, stepGroupTitle, workPillLabel } = await loadModule('../src/components/content/chat/workLog.ts')
const { readLiveStep } = await loadModule('../src/utils/notificationActivity.ts')

/**
 * A tool's query or machine name, CodexUI's tool names, a claude.ai connector's server name ("Search
 * threads · claude ai Gmail"), CodexUI's own server as a tool's detail ("Automation update ·
 * codexui"), the changes card's internal reason.
 */
const MACHINE_WORDS = /select:|mcp__|todo_update|automation_update|\bclaude ai\b|· codexui\b|worktree permissions/giu
/** A command's own text: what a sentence on the phone must never splice in. */
const SHELL_TEXT = /;|&&|\|\||\$\(|\bfor \w+ in\b/u

/**
 * What is wrong with the words each screen shows, naming the fix; [] when they are plain. `sentence`
 * marks words read as a sentence (a live step, a pill), which never quote a command.
 */
function phoneWordProblems(screens) {
  return screens.flatMap(({ where, text, sentence = false }) => {
    const words = [...new Set(text.match(MACHINE_WORDS) ?? [])]
    return [
      ...(words.length > 0 ? [`${where} "${text}" shows machine words (${words.join(', ')}): leave the call out, or say what it did in plain words`] : []),
      ...(sentence && SHELL_TEXT.test(text) ? [`${where} "${text}" splices a command's text into a sentence: say what it does in plain words, or "a command"`] : []),
    ]
  })
}

/**
 * The calls a Claude chat makes, as its transcript records them: tool loading, CodexUI's tools, MCP
 * servers, commands. `hides` names what a call leaves behind that no screen may show: its tool's
 * own name, as written or as CodexUI once spelled it out, and its server's.
 */
const CLAUDE_CALLS = [
  { name: 'ToolSearch', input: { query: 'select:mcp__codexui__todo_update,mcp__codexui__inbox_post', max_results: 2 }, hides: ['Load tools'] },
  { name: 'mcp__codexui__todo_update', input: { action: 'list' } },
  { name: 'mcp__codexui__todo_update', input: { action: 'update', todoId: 'td-1', headline: 'Comparing winter cars' } },
  { name: 'mcp__codexui__inbox_post', input: { kind: 'fyi', title: 'Backup finished', summary: 'Nothing failed.' } },
  { name: 'mcp__codexui__channels', input: { action: 'read', channel: 'holiday plans' } },
  { name: 'mcp__codexui__automation_update', input: { mode: 'create', name: 'Saturday errands' }, fails: true, hides: ['automation'] },
  { name: 'mcp__claude_ai_Gmail__search_threads', input: { query: 'from:bank' }, hides: ['search threads', 'claude ai'] },
  { name: 'mcp__claude_ai_Google_Calendar__list_events', input: { timeMin: '2026-12-19' }, hides: ['list events', 'claude ai'] },
  { name: 'mcp__acme_internal__lookup_v2', input: { id: 'x' }, hides: ['lookup', 'acme'] },
  { name: 'Bash', input: { command: 'for run in 1 2 3; do npm test; done' }, fails: true },
  { name: 'Bash', input: { command: 'npm test -- upload.spec.ts', description: 'Run the upload test' } },
  { name: 'Skill', input: { skill: 'pstack:unslop' }, hides: ['pstack', 'use skill'] },
  { name: 'SendMessage', input: { to: 'researcher', message: 'Check the prices' }, hides: ['sendmessage'] },
  { name: 'TeamCreate', input: { name: 'trip' }, hides: ['teamcreate'] },
]

/** The same as a Codex chat's own items: a loop with no description that failed, and one declined. */
const CODEX_ITEMS = [
  { type: 'commandExecution', id: 'cx-loop', command: "/bin/zsh -lc 'for run in 1 2 3; do npm test; done'", cwd: '/w', status: 'failed', aggregatedOutput: 'FAIL', exitCode: 1 },
  { type: 'commandExecution', id: 'cx-rm', command: 'rm -rf build && npm run build', cwd: '/w', status: 'declined', aggregatedOutput: '', exitCode: null },
]

/** Each call as the thread item the server sends: finished (the loop failing), or still running. */
function itemsOf(running) {
  return [
    ...CLAUDE_CALLS.map((call, index) => toolUseItem({ id: `toolu_${String(index)}`, name: call.name, input: call.input }, '/w', running ? null : { text: call.fails ? 'FAIL upload.spec.ts' : 'ok', isError: Boolean(call.fails), structured: null })),
    ...(running ? [] : CODEX_ITEMS),
  ]
}

/** Every word the phone shows for these items: the work log, its pills and live pill, and the live step. */
function phoneScreens(running) {
  const items = itemsOf(running)
  const messages = normalizeThreadMessagesV2({ thread: { cwd: '/w', turns: [{ id: 't1', status: running ? 'inProgress' : 'completed', items: [
    { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Fix the upload test' }] },
    ...items,
    ...(running ? [] : [{ type: 'agentMessage', id: 'a1', text: 'Fixed it.', phase: 'final_answer' }]),
  ] }] } })
  const folded = buildFoldedConversation({ messages, shownIds: null, isTurnInProgress: running, pendingQuestionMessageIds: new Set(), answeredApprovals: [] })
  const screens = []
  for (const run of folded.runs.values()) {
    for (const part of run.parts) {
      if (part.kind === 'pill') {
        screens.push({ where: 'work log pill', text: workPillLabel(part.pill), sentence: true })
        continue
      }
      screens.push({ where: 'work log summary', text: segmentSummary(part.segment) })
      for (const entry of part.segment.entries.filter((candidate) => candidate.kind === 'steps')) {
        screens.push({ where: 'work log group', text: stepGroupTitle(entry.category, entry.steps) })
        // A command without a description shows as code, by design; every other label is words.
        for (const step of entry.steps.filter((candidate) => !candidate.code)) screens.push({ where: 'work log step', text: step.label })
      }
    }
  }
  if (running) {
    messages.forEach((_, index) => screens.push({ where: 'live pill', text: liveActivityLabel(messages.slice(0, index + 1), 'Thinking'), sentence: true }))
    for (const item of items) {
      const step = readLiveStep({ method: 'item/started', params: { threadId: 'claude-chat', turnId: 't1', item } })?.step
      if (step) screens.push({ where: 'live step', text: step, sentence: true })
    }
  }
  return screens
}

test('no phone screen shows a tool\'s machine name or query, or puts a command\'s text in a sentence', () => {
  const screens = [...phoneScreens(false), ...phoneScreens(true)]
  assert.deepEqual(phoneWordProblems(screens), [])
  // The calls reached every place, so the sweep checked something.
  const said = (where, text) => screens.some((screen) => screen.where === where && screen.text === text)
  assert.ok(said('work log pill', 'Ran a command'), 'the failed loop, seen as "Ran for run in 1 2 3"')
  assert.ok(said('work log pill', 'Declined · a command'))
  assert.ok(said('work log step', 'Looked at your tasks'))
  assert.ok(said('live pill', 'Running a command'), 'the running loop, seen as "Running: for run in 1 2 3"')
  assert.ok(said('live pill', 'Posting a card'))
  assert.ok(said('live step', 'Running a command'))
  assert.ok(said('live step', 'Searching Gmail'))
  assert.ok(said('work log step', 'Searched Gmail'), 'seen as "Search threads · claude ai Gmail"')
  assert.ok(said('work log step', 'Checked Google Calendar'))
  assert.ok(!screens.some((screen) => /^Load tools/u.test(screen.text)), 'loading a tool is no step at all')
})

test("no phone screen names a call's own tool or its server: each says what the call did, or leaves it out", () => {
  const screens = [...phoneScreens(false), ...phoneScreens(true)]
  const shown = CLAUDE_CALLS.flatMap((call) => (call.hides ?? []).flatMap((hidden) =>
    screens.filter((screen) => screen.text.toLowerCase().includes(hidden)).map((screen) => `${screen.where} "${screen.text}" shows ${call.name}'s "${hidden}"`)))
  assert.deepEqual(shown, [])
})

/** Every component's template, with each text node and fixed attribute (title, aria-label, placeholder…) it shows. */
function templateWords(directory = join(root, 'src')) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return templateWords(path)
    if (!entry.name.endsWith('.vue')) return []
    const ast = parse(readFileSync(path, 'utf8'), { filename: path }).descriptor.template?.ast
    const words = []
    const visit = (node) => {
      if (node.type === 2) words.push({ where: `${relative(root, path)}:${String(node.loc.start.line)}`, text: node.content.trim() })
      for (const prop of node.props ?? []) {
        if (prop.type === 6 && prop.value) words.push({ where: `${relative(root, path)}:${String(prop.loc.start.line)} ${prop.name}`, text: prop.value.content })
      }
      for (const child of node.children ?? []) visit(child)
    }
    if (ast) visit(ast)
    return words.filter((word) => word.text)
  })
}

test('no component template writes machine words onto a screen', () => {
  const words = templateWords()
  assert.ok(words.length > 1000, `read ${String(words.length)} template words`)
  assert.deepEqual(phoneWordProblems(words), [])
})

test('the words seen on the phone fail, each naming the fix', () => {
  assert.deepEqual(phoneWordProblems([
    { where: 'work log step', text: 'Load tools · select:mcp__codexui__inbox_post' },
    { where: 'live step', text: 'Running for run in 1 2 3', sentence: true },
    { where: 'work log pill', text: 'Ran for run in 1 2 3', sentence: true },
    { where: 'changes card', text: 'Undo is unavailable because saved file additions and deletions do not include reliable worktree permissions.' },
    { where: 'work log step', text: 'Called todo_update' },
  ]), [
    'work log step "Load tools · select:mcp__codexui__inbox_post" shows machine words (select:, mcp__): leave the call out, or say what it did in plain words',
    'live step "Running for run in 1 2 3" splices a command\'s text into a sentence: say what it does in plain words, or "a command"',
    'work log pill "Ran for run in 1 2 3" splices a command\'s text into a sentence: say what it does in plain words, or "a command"',
    'changes card "Undo is unavailable because saved file additions and deletions do not include reliable worktree permissions." shows machine words (worktree permissions): leave the call out, or say what it did in plain words',
    'work log step "Called todo_update" shows machine words (todo_update): leave the call out, or say what it did in plain words',
  ])
  assert.deepEqual(phoneWordProblems([{ where: 'work log step', text: 'Ran npm test', sentence: false }, { where: 'live step', text: 'Running the test suite', sentence: true }]), [], 'plain words pass')
})
