// Lists tracked files that must never be in this public repo: credentials, runtime data,
// machine service definitions, and real home-folder paths.
// Usage: node scripts/check-repo-hygiene.mjs [repo-dir]   (exit 1 when anything is found)
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const FORBIDDEN_FILES = [
  [/(^|\/)\.env(\.(?!example$)[^/]+)?$/, 'environment file'],
  [/(^|\/)auth\.json$/, 'Codex login'],
  [/\.plist$/, 'machine service definition; commit a .plist.example template instead'],
  [/(^|\/)codexui-[^/]+\.json$/, 'CodexUI runtime data'],
  [/\.(sqlite3?|db|pem|p12|key)$/, 'database or key file'],
]
const HOME_PATH = /\/Users\/(?!(?:you|USER|user|username|example)\/)[A-Za-z0-9._-]+\//

export function hygieneProblems(root) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean)
  const problems = []
  for (const file of files) {
    for (const [pattern, what] of FORBIDDEN_FILES) {
      if (pattern.test(file)) problems.push(`${file}: tracked ${what}`)
    }
    let content
    try { content = readFileSync(join(root, file)) } catch { continue }
    if (content.includes(0)) continue
    content.toString().split('\n').forEach((line, index) => {
      if (HOME_PATH.test(line)) {
        problems.push(`${file}:${index + 1}: real home-folder path; use /Users/you/ or a temporary folder`)
      }
    })
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)))
  const problems = hygieneProblems(root)
  for (const problem of problems) console.error(problem)
  process.exit(problems.length ? 1 : 0)
}
