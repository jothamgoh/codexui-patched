import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { hygieneProblems } from '../scripts/check-repo-hygiene.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('tracked files hold no credentials, runtime data, machine service files, or home-folder paths', () => {
  assert.deepEqual(hygieneProblems(root), [])
})

test('flags each kind of problem and allows templates and placeholder paths', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'codexui-hygiene-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const files = {
    '.env': 'TOKEN=x', '.env.local': 'TOKEN=x', '.env.example': 'TOKEN=',
    'auth.json': '{}', 'com.codexui.user.plist': '<plist/>', 'com.codexui.user.plist.example': '<plist/>',
    'codexui-automations.json': '[]', 'state.sqlite': '',
    'fixture.test.mjs': `const cwd = '/Users/${'somebody'}/repo'\n`,
    'placeholders.md': '/Users/you/project and /Users/USER/.config\n',
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(repo, name), content)
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['add', '-A'], { cwd: repo })
  assert.deepEqual(hygieneProblems(repo).sort(), [
    '.env.local: tracked environment file',
    '.env: tracked environment file',
    'auth.json: tracked Codex login',
    'codexui-automations.json: tracked CodexUI runtime data',
    'com.codexui.user.plist: tracked machine service definition; commit a .plist.example template instead',
    'fixture.test.mjs:1: real home-folder path; use /Users/you/ or a temporary folder',
    'state.sqlite: tracked database or key file',
  ])
})

test('CI scans for secrets and runs the tests and the build on pushes to main and pull requests', () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
  assert.match(ci, /^\s+pull_request:/m)
  assert.match(ci, /^\s+push:\s*\n\s+branches:\s*\n\s+- main$/m)
  assert.match(ci, /uses: gitleaks\/gitleaks-action@/)
  assert.match(ci, /run: npm test$/m)
  assert.match(ci, /run: npm run build$/m)
})
