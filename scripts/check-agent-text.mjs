// Checks the text agents load or open: AGENTS.md, skills, and the docs they point to.
// - AGENTS.md and each SKILL.md stay within a byte budget (AGENTS.md is in every session's context).
// - No dated log sections: history belongs in commit messages, not in instructions.
// - Every repo path, relative link, and `npm run` script the text mentions exists.
// Usage: node scripts/check-agent-text.mjs [repo-dir]   (exit 1 when anything is found)
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const BUDGET_BYTES = { 'AGENTS.md': 3500, 'SKILL.md': 8000 }
const AGENT_TEXT = /^(AGENTS\.md|README\.md|SECURITY\.md|PROJECT_SPEC\.md|\.agents\/.*\.md|\.claude\/.*\.md|skills\/.*\.md|docs\/[^/]+\.md|documentation\/.*\.md)$/
const REPO_ROOTS = /^(src|tests|scripts|deployment|docs|documentation|public|skills|\.claude|\.agents|\.github)\//
const SKILL_ROOT = /^((?:\.claude\/|\.agents\/)?skills\/[^/]+)\//
const DATED_HEADING = /^#{1,6} .*\b20\d\d-[01]\d-[0-3]\d\b/

/** Code spans and link targets that name a file or folder in this repo. */
function mentionedPaths(text, tracked) {
  const found = []
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!/^[a-z]+:|^#/.test(target)) found.push({ path: target.replace(/#.*$/, ''), link: true })
  }
  for (const [, span] of text.matchAll(/`([^`\n]+)`/g)) {
    for (const word of span.split(/\s+/)) {
      if (/[*<>{}$]|\.\.\.|^~|^\/|^[a-z]+:\/\/|^output\//.test(word)) continue
      const path = word.replace(/[),.;:'"]+$/, '').replace(/:\d+(-\d+)?$/, '')
      const name = path.split('/').filter(Boolean).at(-1) ?? ''
      const fileOrFolder = /\.\w+$/.test(name) || path.endsWith('/')
      if (!fileOrFolder) continue
      if (REPO_ROOTS.test(path) || path.endsWith('.md') || tracked.has(path)) found.push({ path, link: false })
    }
  }
  return found
}

export function agentTextProblems(root) {
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean))
  const files = [...tracked].filter((file) => AGENT_TEXT.test(file) && existsSync(join(root, file)))
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {}
  const problems = []
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8')
    const budget = BUDGET_BYTES[file.split('/').at(-1)]
    if (budget && Buffer.byteLength(text) > budget) {
      problems.push(`${file}: ${Buffer.byteLength(text)} bytes, over the ${budget}-byte budget; move rules into checks, or cut text that restates code`)
    }
    text.split('\n').forEach((line, index) => {
      if (DATED_HEADING.test(line)) problems.push(`${file}:${index + 1}: dated section; put history in commit messages, not instructions`)
    })
    for (const [, name] of text.matchAll(/\bnpm run ([\w:.-]+)/g)) {
      if (!scripts[name]) problems.push(`${file}: \`npm run ${name}\` is not a package.json script`)
    }
    const bases = [root, join(root, dirname(file))]
    const skill = file.match(SKILL_ROOT)?.[1]
    if (skill) bases.push(join(root, skill))
    for (const { path } of mentionedPaths(text, tracked)) {
      if (!bases.some((base) => existsSync(join(base, path)))) problems.push(`${file}: mentions \`${path}\`, which does not exist`)
    }
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)))
  const problems = agentTextProblems(root)
  for (const problem of problems) console.error(problem)
  process.exit(problems.length ? 1 : 0)
}
