import { describeRunningCommand } from '../api/toolCallPresentation'
import { clipAtWord } from './clipText'

/**
 * What a running reply is doing, in plain words, for the live step Chats rows and the floating
 * card show: "Running the test suite", "Reading a page", "Messaging a helper". A tool's own name
 * ("SendMessage", "mcp__…") or a command's text ("for run in 1 2 3") never shows: a command reads
 * as Claude described it, or as what Codex read it does, else "Running a command"; a tool CodexUI
 * doesn't know reads "Working". Kept free of Vue so the tests load it.
 */

/** What a step says when its only words would be a tool's own name. */
export const WORKING_STEP = 'Working'

/** Claude describes each command in a few words; a longer description is cut at a word. */
const MAX_DESCRIPTION_LENGTH = 80

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function fileName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? ''
}

/** A skill as people name it: "pstack:unslop" is "unslop", "frontend-design" "frontend design"; '' for anything else. */
function skillName(detail: string): string {
  const name = (detail.split(':').at(-1) ?? '').replace(/[-_]+/gu, ' ').trim()
  return /^[\p{L}\d][\p{L}\d .]*$/u.test(name) ? name : ''
}

/**
 * Claude's built-in tools, by the label claudeTranscript.ts gives them (with the file, pattern or
 * skill as their detail), or by their own name when it gives none. Null keeps the step as it was.
 */
const CLAUDE_TOOL_STEPS: Record<string, (detail: string) => string | null> = {
  'Read file': (detail) => (fileName(detail) ? `Reading ${fileName(detail)}` : 'Reading a file'),
  'Read notebook': () => 'Reading a notebook',
  'Find files': () => 'Finding files',
  'Search files': () => 'Searching files',
  'List files': () => 'Listing files',
  'Update plan': () => 'Updating the plan',
  'Check plan': () => 'Checking the plan',
  'Use skill': (detail) => (skillName(detail) ? `Using the ${skillName(detail)} skill` : 'Using a skill'),
  'Run command': () => 'Running a command',
  Plan: () => 'Planning',
  ExitPlanMode: () => 'Planning',
  'Read command output': () => 'Checking on a command',
  'Read task output': () => 'Checking on background work',
  'Stop command': () => 'Stopping a command',
  'Stop task': () => 'Stopping background work',
  // Loading a tool's definition is plumbing, not a step.
  'Load tools': () => null,
  'List MCP resources': () => 'Looking up resources',
  'Read MCP resource': () => 'Reading a resource',
  Watch: () => 'Watching for a change',
  'Schedule wakeup': () => 'Setting a time to check back',
  'Enter worktree': () => 'Moving into a worktree',
  'Exit worktree': () => 'Leaving the worktree',
  SendMessage: () => 'Messaging a helper',
}

/** CodexUI's own tools: a chat's task bookkeeping and the cards it posts. */
const CODEXUI_TOOL_STEPS: Record<string, string> = {
  todo_update: 'Updating your tasks',
  automation_update: 'Updating your tasks',
  inbox_post: 'Posting a card',
  channels: 'Checking your channels',
}

/** MCP servers people know by a product's name, matched on the server's last words: "plugin github github" is GitHub. */
const PRODUCT_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['google calendar', 'Google Calendar'], ['google drive', 'Google Drive'], ['google docs', 'Google Docs'],
  ['google sheets', 'Google Sheets'], ['google slides', 'Google Slides'], ['gmail', 'Gmail'], ['github', 'GitHub'],
  ['xcode', 'Xcode'], ['blender', 'Blender'], ['slack', 'Slack'], ['notion', 'Notion'], ['linear', 'Linear'],
  ['figma', 'Figma'], ['cloudflare', 'Cloudflare'], ['stripe', 'Stripe'], ['asana', 'Asana'], ['canva', 'Canva'],
  ['hubspot', 'HubSpot'], ['atlassian', 'Atlassian'], ['jira', 'Jira'], ['confluence', 'Confluence'],
  ['intercom', 'Intercom'], ['box', 'Box'], ['monday', 'monday.com'], ['telegram', 'Telegram'],
]

/**
 * An MCP tool's step, by its server: CodexUI's own tools by what they do, a browser or the computer
 * as such, a claude.ai connector or a known product by its name ("Using Google Calendar"), and any
 * other server as "Working", since its name is an identifier.
 */
function mcpStep(server: string, tool: string): string {
  const words = server.toLowerCase().replace(/[-_\s]+/gu, ' ').trim()
  if (words === 'codexui') return CODEXUI_TOOL_STEPS[tool] ?? WORKING_STEP
  if (/\b(?:browser|playwright|chrome|devtools)\b/u.test(words)) return 'Using the browser'
  if (/\b(?:computer|cua)\b/u.test(words)) return 'Using the computer'
  const connector = /^claude ai (.+)$/iu.exec(server.replace(/[-_\s]+/gu, ' ').trim())?.[1]
  if (connector && /^[\p{L}\d][\p{L}\d .]*$/u.test(connector)) return `Using ${connector}`
  const product = PRODUCT_NAMES.find(([key]) => words === key || words.endsWith(` ${key}`))?.[1]
  return product ? `Using ${product}` : WORKING_STEP
}

/**
 * A command's step: Claude's description of it as it happens ("Running the test suite"), else what
 * Codex read it does (reading a file, listing or searching files), else "Running a command". Never
 * the command's own text.
 */
function commandStep(item: Record<string, unknown> | null): string {
  const description = readString(item?.description).split('\n')[0]?.trim() ?? ''
  if (description) return describeRunningCommand(clipAtWord(description, MAX_DESCRIPTION_LENGTH))
  const actions = Array.isArray(item?.commandActions) ? item.commandActions.map(asRecord) : []
  for (const action of actions) {
    const type = readString(action?.type)
    const name = fileName(readString(action?.name))
    if (type === 'read') return name ? `Reading ${name}` : 'Reading a file'
    if (type === 'listFiles') return 'Listing files'
    if (type === 'search') return 'Searching files'
  }
  return 'Running a command'
}

/** The step one started item stands for, in plain words; null when it is no step, which keeps the last one. */
export function itemStep(item: Record<string, unknown> | null): string | null {
  switch (readString(item?.type)) {
    case 'reasoning':
      return 'Thinking'
    case 'agentMessage':
      return 'Writing a reply'
    case 'commandExecution':
      return commandStep(item)
    case 'fileChange': {
      const changes = Array.isArray(item?.changes) ? item.changes : []
      const path = readString(asRecord(changes[0])?.path)
      return path ? `Editing ${fileName(path)}` : 'Editing files'
    }
    case 'webSearch':
      return readString(asRecord(item?.action)?.type) === 'openPage' ? 'Reading a page' : 'Searching the web'
    case 'mcpToolCall': {
      const tool = readString(item?.tool)
      const server = readString(item?.server)
      const claudeStep = CLAUDE_TOOL_STEPS[tool]
      if (claudeStep) return claudeStep(server)
      if (!server && !tool) return null
      // Claude's other built-in tools come by their own PascalCase name, with a detail where an MCP tool has its server.
      if (/^[A-Z][A-Za-z]*$/u.test(tool)) return WORKING_STEP
      return server ? mcpStep(server, tool) : WORKING_STEP
    }
    case 'dynamicToolCall':
      // CodexUI's own tools, as a Codex chat calls them.
      return CODEXUI_TOOL_STEPS[readString(item?.tool)] ?? WORKING_STEP
    case 'subAgentActivity':
    case 'collabAgentToolCall':
      return 'Working with helpers'
    case 'plan':
      return 'Planning'
    default:
      return null
  }
}
