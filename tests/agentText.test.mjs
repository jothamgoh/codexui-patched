import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { agentTextProblems } from '../scripts/check-agent-text.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('agent-facing text stays within budget, keeps no dated logs, and names only things that exist', () => {
  assert.deepEqual(agentTextProblems(root), [])
})

test('flags an oversized AGENTS.md, dated sections, missing paths, and missing scripts', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'codexui-agent-text-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const files = {
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'AGENTS.md': `Run \`npm test\` and \`npm run nope\`. See [the spec](PROJECT_SPEC.md) and \`src/missing.ts:12\`.
Ignore \`~/.codex/config.toml\`, \`config.toml\`, the \`skills/list\` RPC, and \`output/verify/<run>/\`.\n${'x'.repeat(3500)}\n`,
    '.claude/skills/demo/SKILL.md': '# Demo\n\n## Findings: Composer (2026-09-01)\n\nRun `scripts/run.mjs`, not `scripts/gone.mjs`.\n',
    '.claude/skills/demo/scripts/run.mjs': '',
  }
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true })
    writeFileSync(join(repo, name), content)
  }
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['add', '-A'], { cwd: repo })
  assert.deepEqual(agentTextProblems(repo).sort(), [
    '.claude/skills/demo/SKILL.md: mentions `scripts/gone.mjs`, which does not exist',
    '.claude/skills/demo/SKILL.md:3: dated section; put history in commit messages, not instructions',
    'AGENTS.md: 3690 bytes, over the 3500-byte budget; move rules into checks, or cut text that restates code',
    'AGENTS.md: `npm run nope` is not a package.json script',
    'AGENTS.md: mentions `PROJECT_SPEC.md`, which does not exist',
    'AGENTS.md: mentions `src/missing.ts`, which does not exist',
  ])
})
