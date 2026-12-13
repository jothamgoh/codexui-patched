import type { McpAppResultData, ToolCallData } from '../types/codex'

type ToolCallStatus = ToolCallData['status']

export type McpToolCallPresentation = Pick<
  ToolCallData,
  'label' | 'detail' | 'description' | 'statusLabel' | 'tone'
>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function humanizeActionName(value: string): string {
  const normalized = value
    .split('.')
    .at(-1)
    ?.replace(/_v\d+$/iu, '')
    .replace(/[_-]+/gu, ' ')
    .trim() ?? ''
  if (!normalized) return 'Tool'

  const words = normalized.split(/\s+/u)
  const trailingVerb = words.at(-1)?.toLocaleLowerCase()
  if (
    words.length > 1
    && (trailingVerb === 'search' || trailingVerb === 'list' || trailingVerb === 'read')
  ) {
    words.unshift(words.pop() ?? '')
  }

  const phrase = words.join(' ').toLocaleLowerCase()
  return `${phrase.charAt(0).toLocaleUpperCase()}${phrase.slice(1)}`
}

function readResultMessage(
  item: Record<string, unknown>,
): { message: string; type: string; subjects: string[] } {
  const result = asRecord(item.result)
  const content = Array.isArray(result?.content) ? result.content : []

  for (const entry of content) {
    const block = asRecord(entry)
    const text = readString(block?.text)
    if (!text) continue
    try {
      const parsed = asRecord(JSON.parse(text))
      const message = readString(parsed?.message)
      if (message) {
        return {
          message,
          type: readString(parsed?.type),
          subjects: Array.isArray(parsed?.details)
            ? parsed.details.map(readString).filter(Boolean)
            : [],
        }
      }
    } catch {
      return { message: text, type: '', subjects: [] }
    }
  }

  const structured = asRecord(result?.structuredContent)
  const structuredMessage = readString(structured?.error_message)
    || readString(structured?.errorMessage)
    || readString(structured?.message)
  if (structuredMessage) {
    return {
      message: structuredMessage,
      type: readString(structured?.error_code)
        || readString(structured?.errorCode)
        || readString(structured?.type),
      subjects: [],
    }
  }

  const error = asRecord(item.error)
  return {
    message: readString(item.error) || readString(error?.message),
    type: readString(error?.type) || readString(error?.code),
    subjects: [],
  }
}

function classifyFailure(
  failure: { message: string; type: string },
): Pick<McpToolCallPresentation, 'statusLabel' | 'tone'> {
  const type = failure.type.toLocaleLowerCase()
  const message = failure.message.toLocaleLowerCase()

  if (type.includes('no_availability') || message.includes('no availability')) {
    return { statusLabel: 'Unavailable', tone: 'warning' }
  }
  if (message.includes('pre-sale period') || message.includes('not yet available for sale')) {
    return { statusLabel: 'Not available yet', tone: 'warning' }
  }
  if (
    type.includes('timeout')
    || type.includes('network')
    || type.includes('connection')
    || message.includes('fetch failed')
    || message.includes('failed to fetch')
    || message.includes('network error')
    || message.includes('network request failed')
    || message.includes('connection reset')
    || message.includes('connection refused')
    || message.includes('econnreset')
    || message.includes('econnrefused')
    || message.includes('timed out')
    || message.includes('timeout')
    || message.includes('temporarily unavailable')
    || /\b(?:502|503|504)\b/u.test(message)
  ) {
    return { statusLabel: 'Connection issue', tone: 'warning' }
  }
  if (
    type.includes('not_found')
    || type.includes('not_resolved')
    || type.includes('no_results')
    || type.includes('no_match')
    || message.includes('could not find')
    || message.includes('no results')
    || message.includes('no flights found')
    || message.includes('no trains found')
  ) {
    return { statusLabel: 'No results', tone: 'warning' }
  }
  return { statusLabel: 'Failed', tone: 'error' }
}

export function formatMcpToolCallPresentation(
  item: Record<string, unknown>,
  status: ToolCallStatus,
): McpToolCallPresentation {
  const appContext = asRecord(item.appContext)
  const appName = readString(appContext?.appName)
  const server = readString(item.server) || 'MCP'
  const tool = readString(item.tool) || 'tool'
  const actionName = readString(appContext?.actionName) || tool
  const failure = status === 'failed'
    ? readResultMessage(item)
    : { message: '', type: '', subjects: [] }
  const failurePresentation = status === 'failed'
    ? classifyFailure(failure)
    : { statusLabel: '', tone: 'neutral' as const }
  const subjectSuffix = failure.subjects.length > 0
    ? ` (${failure.subjects.join(', ')})`
    : ''

  return {
    label: appName || humanizeActionName(tool),
    detail: appName ? humanizeActionName(actionName) : server,
    description: failure.message ? `${failure.message}${subjectSuffix}` : '',
    statusLabel: failurePresentation.statusLabel,
    tone: failurePresentation.tone,
  }
}

export function readMcpAppResult(
  item: Record<string, unknown>,
  status: ToolCallStatus,
): McpAppResultData | undefined {
  if (status !== 'completed') return undefined

  const appContext = asRecord(item.appContext)
  const result = asRecord(item.result)
  const resultMeta = asRecord(result?._meta)
  const resourceUri = readString(appContext?.resourceUri)
    || readString(item.mcpAppResourceUri)
    || readString(resultMeta?.['openai/outputTemplate'])
    || readString(resultMeta?.['ui/resourceUri'])
  if (!resourceUri || !result || result.structuredContent == null) return undefined

  return {
    server: readString(item.server) || 'MCP',
    tool: readString(item.tool) || 'tool',
    appName: readString(appContext?.appName) || humanizeActionName(readString(item.tool)),
    resourceUri,
    toolInput: item.arguments ?? {},
    structuredContent: result.structuredContent,
    resultMeta: resultMeta ?? {},
  }
}

// ── Commands ─────────────────────────────────────────────────────────────

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])
const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl', 'deno', 'bun', 'osascript', ...SHELLS])
const PREFIX_PROGRAMS = new Set(['sudo', 'time', 'nohup', 'exec', 'command', 'env', 'caffeinate'])
const SETUP_PROGRAMS = new Set(['cd', 'pushd', 'popd', 'set', 'export', 'source', '.', 'true', 'unset', 'trap', 'umask'])
/** Commands that rarely say what a chain is for: `echo ----`, `sleep 1`. */
const QUIET_PROGRAMS = new Set(['echo', 'printf', 'sleep', 'exit', 'wait', ':'])
/** Programs whose first word after the name says what they do: `git status`, `npm test`. */
const SUBCOMMAND_PROGRAMS = new Set([
  'git', 'npm', 'pnpm', 'yarn', 'npx', 'cargo', 'go', 'docker', 'kubectl', 'gh', 'brew', 'launchctl',
  'systemctl', 'pip', 'pip3', 'uv', 'make', 'swift', 'xcodebuild', 'xcrun', 'codex', 'claude', 'tailscale',
  'cswap', 'gws', 'wrangler', 'vercel', 'firebase', 'gcloud', 'aws', 'terraform', 'defaults', 'security',
])
const RUN_SUBCOMMANDS = new Set(['run', 'exec', 'x', 'dlx'])
/** Programs whose arguments are output options rather than what they look at. */
const BARE_PROGRAMS = new Set(['ps', 'top', 'uptime', 'who', 'whoami', 'w', 'date', 'hostname', 'vm_stat', 'pwd', 'id'])
const SHELL_KEYWORDS = new Set(['for', 'while', 'until', 'if', 'case', 'select', '[[', '[', 'test'])
/** Options that take the next word as their value, so it is not the subcommand. */
const VALUE_OPTIONS: Record<string, Set<string>> = { git: new Set(['-C', '-c', '--git-dir', '--work-tree']) }

/** Shell text split at top-level `&&`, `||`, `;`, `|` and newlines, with quotes and `$(…)` kept whole. */
function splitShellSegments(script: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote = ''
  let depth = 0
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index]!
    const next = script[index + 1] ?? ''
    if (quote) {
      current += char
      if (char === '\\' && quote === '"') { current += next; index += 1 }
      else if (char === quote) quote = ''
      continue
    }
    if (char === '\'' || char === '"' || char === '`') { quote = char; current += char; continue }
    if (char === '\\') { current += char + next; index += 1; continue }
    if (char === '(') depth += 1
    if (char === ')' && depth > 0) depth -= 1
    if (depth === 0 && (char === ';' || char === '\n' || char === '|' || (char === '&' && next === '&'))) {
      segments.push(current)
      current = ''
      if ((char === '&' || char === '|') && next === char) index += 1
      continue
    }
    current += char
  }
  segments.push(current)
  return segments.map((segment) => segment.trim()).filter(Boolean)
}

/** Words of one shell command, unquoted, with `$(…)` kept as one word and redirections dropped. */
function shellWords(segment: string): string[] {
  const words: string[] = []
  let current = ''
  let started = false
  let quote = ''
  let depth = 0
  const push = () => {
    if (started) words.push(current)
    current = ''
    started = false
  }
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index]!
    if (quote) {
      if (char === quote) quote = ''
      else if (char === '\\' && quote === '"' && index + 1 < segment.length) { current += segment[index + 1]; index += 1 }
      else current += char
      continue
    }
    if (depth > 0) {
      current += char
      if (char === '(') depth += 1
      if (char === ')') depth -= 1
      continue
    }
    if (char === '\'' || char === '"') { quote = char; started = true; continue }
    if (char === '$' && segment[index + 1] === '(') { depth = 1; current += '$('; index += 1; started = true; continue }
    if (/\s/u.test(char)) { push(); continue }
    current += char
    started = true
  }
  push()
  return words.filter((word) => !/^(?:\d*>>?|<<?<?|&>|\d*>&\d*)/u.test(word))
}

function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/u, '')
  const leaf = trimmed.split('/').at(-1) ?? trimmed
  return path.endsWith('/') && leaf ? `${leaf}/` : leaf || path
}

function looksLikePath(word: string): boolean {
  return /^(?:~|\.{1,2}|\$\w+)?(?:\/[\w.@+$~-]+)+\/?$/u.test(word)
    || /^[\w.@+$~-]+(?:\/[\w.@+$~-]+)+\/?$/u.test(word)
    || /^[\w@+$~-][\w.@+$~-]*\.[A-Za-z][\w]{0,7}$/u.test(word)
}

function clip(text: string, limit = 40): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function summarizeWords(words: string[], depth: number): string {
  let rest = [...words]
  while (rest.length > 0 && (PREFIX_PROGRAMS.has(rest[0]!) || /^[A-Za-z_]\w*=/u.test(rest[0]!))) {
    if (rest[0] === 'env') {
      rest = rest.slice(1)
      while (rest.length > 0 && (/^[A-Za-z_]\w*=/u.test(rest[0]!) || rest[0]!.startsWith('-'))) rest = rest.slice(1)
      continue
    }
    rest = rest.slice(1)
  }
  if (rest.length === 0) return clip(words.join(' '))
  const program = baseName(rest[0]!)
  const args = rest.slice(1)
  const scriptFlag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/u.test(arg))
  if (SHELLS.has(program) && scriptFlag >= 0 && args[scriptFlag + 1] && depth < 2) {
    return summarizeShellScript(args[scriptFlag + 1]!, depth + 1)
  }
  if (INTERPRETERS.has(program)) {
    const inline = args.find((arg) => arg === '-' || arg === '-c' || arg === '-e' || arg === '--eval')
    if (inline) return inline === '-' ? `${program} script` : `${program} ${inline}`
  }
  if (SUBCOMMAND_PROGRAMS.has(program)) {
    const valueOptions = VALUE_OPTIONS[program]
    const positional = args.filter((arg, index) => !arg.startsWith('-') && !valueOptions?.has(args[index - 1] ?? ''))
    const [subcommand, target] = positional
    if (!subcommand) return clip(`${program}${args[0] ? ` ${args[0]}` : ''}`)
    const label = RUN_SUBCOMMANDS.has(subcommand) && target && program !== 'git' ? `${program} ${subcommand} ${target}` : `${program} ${subcommand}`
    return clip(label, 48)
  }
  if (BARE_PROGRAMS.has(program)) return program
  // Bare numbers are usually option values (`kill -9 123`), which say little.
  const positional = args.filter((arg) => !arg.startsWith('-') && arg.length > 0 && !/^\d+$/u.test(arg))
  const target = positional.find(looksLikePath) ?? positional[0] ?? args.find((arg) => arg.startsWith('--'))
  if (!target) return program
  return clip(`${program} ${looksLikePath(target) ? baseName(target) : target}`)
}

function summarizeShellScript(script: string, depth: number): string {
  // Group openers start a segment: `(sleep 5; …)`, `{ echo x; }`.
  const segments = splitShellSegments(script)
    .map((segment) => segment.replace(/^[({]\s*/u, '').trim())
    .filter((segment) => segment && !/^(?:[)}]+|done|fi|esac|then|do|else)$/u.test(segment))
  const doesWork = (segment: string) => {
    const words = shellWords(segment)
    return words.length > 0 && !SETUP_PROGRAMS.has(words[0]!) && !words.every((word) => /^[A-Za-z_]\w*=/u.test(word))
  }
  const meaningful = segments.find((segment) => doesWork(segment) && !QUIET_PROGRAMS.has(shellWords(segment)[0]!))
    ?? segments.find(doesWork) ?? segments[0] ?? ''
  const words = shellWords(meaningful)
  if (words.length === 0) return clip(script.trim())
  if (SHELL_KEYWORDS.has(words[0]!)) return clip(meaningful.replace(/\s+/gu, ' '), 44)
  return summarizeWords(words, depth)
}

/**
 * A short label for a command that has no description (Codex commands): the
 * program and the argument that says what it works on, with paths cut to the
 * file name, such as `git status`, `npm run build` or `sed App.vue`.
 */
export function summarizeShellCommand(command: string): string {
  const text = command.trim()
  if (!text) return 'Command'
  return summarizeShellScript(text, 0)
}

const IRREGULAR_PAST: Record<string, string> = {
  run: 'ran', rerun: 'reran', 're-run': 're-ran', find: 'found', read: 'read', reread: 'reread', get: 'got',
  make: 'made', write: 'wrote', rewrite: 'rewrote', build: 'built', rebuild: 'rebuilt', set: 'set', reset: 'reset',
  put: 'put', send: 'sent', resend: 'resent', take: 'took', give: 'gave', hit: 'hit', keep: 'kept', split: 'split',
  cut: 'cut', shut: 'shut', do: 'did', redo: 'redid', undo: 'undid', see: 'saw', spin: 'spun', begin: 'began',
  feed: 'fed', bring: 'brought', hold: 'held', show: 'showed', seek: 'sought', draw: 'drew', tell: 'told',
  quit: 'quit',
}
const DOUBLED_PAST = new Set([
  'stop', 'grep', 'plan', 'drop', 'tag', 'skip', 'strip', 'ship', 'trim', 'scan', 'map', 'zip', 'unzip',
  'commit', 'submit', 'swap', 'clip', 'flag', 'snap', 'step', 'wrap', 'unwrap', 'prep', 'pin', 'unpin', 'sum', 'log',
  'grab', 'stat',
])
const REGULAR_VERBS = new Set([
  'list', 'check', 'count', 'search', 'test', 'install', 'uninstall', 'create', 'remove', 'delete', 'update',
  'fetch', 'print', 'display', 'view', 'inspect', 'verify', 'compare', 'copy', 'move', 'rename', 'push', 'pull',
  'start', 'restart', 'kill', 'open', 'close', 'load', 'reload', 'unload', 'download', 'upload', 'extract', 'parse',
  'look', 'locate', 'confirm', 'validate', 'format', 'lint', 'clean', 'add', 'watch', 'wait', 'measure', 'diff',
  'apply', 'revert', 'stage', 'unstage', 'merge', 'rebase', 'checkout', 'switch', 'clone', 'sync', 'generate',
  'convert', 'compile', 'deploy', 'query', 'ping', 'probe', 'sort', 'filter', 'kick', 'enable', 'disable', 'save',
  'archive', 'compress', 'mount', 'unmount', 'edit', 'replace', 'append', 'insert', 'touch', 'link', 'unlink',
  'export', 'import', 'preview', 'render', 'capture', 'record', 'retry', 'recheck', 'try', 'call', 'post', 'patch',
  'trace', 'profile', 'benchmark', 'simulate', 'exercise', 'dump', 'peek', 'determine', 'identify', 'detect',
  'collect', 'gather', 'summarize', 'analyze', 'audit', 'review', 'examine', 'explore', 'survey', 'tally',
  'compute', 'calculate', 'estimate', 'resolve', 'fix', 'unpack', 'tail', 'note', 'mark', 'scrape', 'bump',
  'boot', 'bootstrap', 'reboot', 'kickstart', 'refresh', 'repair', 'register', 'sign', 'mirror', 'hash',
  'decode', 'encode', 'encrypt', 'decrypt', 'match', 'prune', 'echo', 'focus',
  // What a chat does in a browser or an app.
  'type', 'click', 'scroll', 'press', 'navigate', 'visit', 'browse', 'fill', 'select', 'pick', 'hover', 'zoom',
  'enter', 'pair', 'play', 'pause', 'resume', 'tap', 'drag',
])

function pastTense(verb: string): string | null {
  const lower = verb.toLowerCase()
  let past = IRREGULAR_PAST[lower]
  if (!past && DOUBLED_PAST.has(lower)) past = `${lower}${lower.at(-1)}ed`
  if (!past && REGULAR_VERBS.has(lower)) {
    if (lower.endsWith('e')) past = `${lower}d`
    else if (/[^aeiou]y$/u.test(lower)) past = `${lower.slice(0, -1)}ied`
    else past = `${lower}ed`
  }
  if (!past) return null
  return verb[0] === verb[0]?.toUpperCase() ? `${past[0]!.toUpperCase()}${past.slice(1)}` : past
}

/**
 * A step titled as it happens, in the past tense once it is done: "Checking the pairing screen"
 * becomes "Checked the pairing screen", "Running the tests" "Ran the tests". A title whose verb
 * is unknown is kept as it is.
 */
export function describeFinishedActivity(title: string): string {
  const match = title.match(/^([A-Za-z]+)ing\b(.*)$/su)
  if (!match) return describeFinishedCommand(title)
  const stem = match[1]!
  // open-ing, close-ing (the e dropped), run-n-ing (the consonant doubled).
  for (const verb of [stem, `${stem}e`, /(.)\1$/u.test(stem) ? stem.slice(0, -1) : '']) {
    const past = verb ? pastTense(verb) : null
    if (past) return `${past}${match[2]}`
  }
  return title
}

/** Verbs whose last consonant doubles before -ing, as before -ed, and the irregular ones that do too. */
const DOUBLED_PRESENT = new Set([...DOUBLED_PAST, 'run', 'rerun', 'get', 'set', 'reset', 'put', 'hit', 'cut', 'shut', 'split', 'spin', 'begin', 'quit'])

/** A known verb as it reads while it happens ("run" → "running", "write" → "writing"); null for one CodexUI doesn't know. */
function presentParticiple(verb: string): string | null {
  const lower = verb.toLowerCase()
  if (!(lower in IRREGULAR_PAST) && !DOUBLED_PAST.has(lower) && !REGULAR_VERBS.has(lower)) return null
  const present = DOUBLED_PRESENT.has(lower) ? `${lower}${lower.at(-1)}ing`
    : lower.endsWith('ie') ? `${lower.slice(0, -2)}ying`
      : lower.endsWith('e') && !lower.endsWith('ee') ? `${lower.slice(0, -1)}ing`
        : `${lower}ing`
  return verb[0] === verb[0]?.toUpperCase() ? `${present[0]!.toUpperCase()}${present.slice(1)}` : present
}

/**
 * A running command's description as it happens: "Run the test suite" becomes "Running the test
 * suite", "Count .vue files" "Counting .vue files". A description whose verb is unknown is kept.
 */
export function describeRunningCommand(description: string): string {
  const match = description.match(/^([A-Za-z][\w-]*)(.*)$/su)
  if (!match) return description
  const present = presentParticiple(match[1]!)
  return present ? `${present}${match[2]}` : description
}

/** A finished command's description in the past tense: "List launchd jobs" becomes "Listed launchd jobs". */
export function describeFinishedCommand(description: string): string {
  const match = description.match(/^([A-Za-z][\w-]*)(.*)$/su)
  if (!match) return description
  const past = pastTense(match[1]!)
  return past ? `${past}${match[2]}` : description
}
