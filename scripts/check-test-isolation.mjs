// A shell inside a CodexUI chat inherits production's settings: the Claude host socket, Telegram
// alerts, the env file with their credentials, and ~/.codex and ~/.claude by default. So a test that
// starts Vite, a server or a child process, or loads app server code, does it in the environment
// tests/helpers/isolatedEnv.mjs builds. Unit tests (*.test.mjs) call server modules in this process
// with temporary paths, so only their Vite is checked.
// Usage: node scripts/check-test-isolation.mjs [repo-dir]   (exit 1 when a test starts one without it)
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HELPER = 'tests/helpers/isolatedEnv.mjs'
const VITE = /\bfrom\s*['"]vite['"]|\bimport\(\s*['"]vite['"]\s*\)/
const CHILD_PROCESS = /\bfrom\s*['"](?:node:)?child_process['"]|\brequire\(\s*['"](?:node:)?child_process['"]\s*\)/
const SERVER = /\bfrom\s*['"](?:node:)?(?:http|https|http2|net)['"]|\bfrom\s*['"]express['"]/
/** A path to the bridge, the CLI or the dev config, imported or handed to a call such as import(). */
const SERVER_CODE = /(?:\bfrom\s*|\(\s*)['"][^'"]*(?:\/src\/(?:server|cli)\/|\/dist-cli\/|vite\.config)/
const HELPER_CALL = /\b(?:isolatedEnv|isolateProcessEnv|startIsolatedVite)\(/
/** Bare calls only: `.exec(` is a regular expression's. */
const CHILD_CALL = /(?<![.\w$])(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/g
/** An `env` option, `{ env }` included; and one that hands over process.env, whole or spread. */
const PASSES_ENV = /\benv\s*[:,}]/
const INHERITS_ENV = /(?:\benv\s*:\s*|\.\.\.\s*)process\.env\b(?!\s*\.)/

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(path)
    return /\.(?:mjs|cjs|js|ts)$/.test(entry.name) ? [path] : []
  })
}

const lineOf = (source, index) => source.slice(0, index).split('\n').length
const listed = (items) => items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]

/** A call's arguments, from just after its `(` to the matching `)`, stepping over strings. */
function callArguments(source, open) {
  let depth = 0
  let quote = ''
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'" || char === '`') quote = char
    else if (char === '(') depth += 1
    else if (char === ')' && (depth -= 1) === 0) return source.slice(open + 1, index)
  }
  return source.slice(open + 1)
}

/** Whether the file at `path` imports the helper, by any relative path. */
function importsHelper(root, path, source) {
  return [...source.matchAll(/(?:\bfrom\s*|\bimport\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)]
    .some(([, specifier]) => resolve(dirname(path), specifier) === resolve(root, HELPER))
}

/** Each test file that starts something outside the helper's environment, with how to fix it. */
export function testIsolationProblems(root) {
  const problems = []
  for (const path of filesUnder(join(root, 'tests'))) {
    const file = relative(root, path)
    if (file === HELPER) continue
    const source = readFileSync(path, 'utf8')
    if (VITE.test(source)) {
      problems.push(`${file}: imports vite. Start it with startIsolatedVite() from ${HELPER}, which isolates the environment and leaves out vite.config.ts (the real bridge).`)
    }
    if (file.endsWith('.test.mjs')) continue
    const starts = [
      CHILD_PROCESS.test(source) && 'a child process',
      SERVER.test(source) && 'a server',
      SERVER_CODE.test(source) && 'app server code',
    ].filter(Boolean)
    if (starts.length > 0 && !(importsHelper(root, path, source) && HELPER_CALL.test(source))) {
      problems.push(`${file}: starts ${listed(starts)} in the inherited environment. Use ${HELPER}: isolatedEnv() for a child's env, isolateProcessEnv() before loading a server here, startIsolatedVite() for Vite.`)
      continue
    }
    const serverCode = source.search(SERVER_CODE)
    const firstHelperCall = source.search(HELPER_CALL)
    if (serverCode >= 0 && serverCode < firstHelperCall) {
      problems.push(`${file}:${String(lineOf(source, serverCode))}: loads app server code before the environment is isolated. Call isolateProcessEnv() from ${HELPER} first, then import() the server.`)
    }
    for (const match of source.matchAll(CHILD_CALL)) {
      const args = callArguments(source, match.index + match[0].length - 1)
      if (!PASSES_ENV.test(args) || INHERITS_ENV.test(args)) {
        problems.push(`${file}:${String(lineOf(source, match.index))}: ${match[1]}() gives its child the inherited environment. Pass { env } from isolatedEnv() in ${HELPER}.`)
      }
    }
  }
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))
  const problems = testIsolationProblems(root)
  for (const problem of problems) console.log(problem)
  process.exit(problems.length > 0 ? 1 : 0)
}
