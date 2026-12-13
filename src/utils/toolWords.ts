/**
 * What a tool call did, in plain words, by the server and tool its item names: "Searched Gmail",
 * "Checked Google Calendar", "Used the unslop skill". The work log says it once a step is done and
 * the live step while it runs, so both read the same. A tool's own name ("search_threads",
 * "TeamCreate") or its server's ("claude ai Gmail") never shows. Kept free of Vue so the tests load it.
 */

export type ToolWords = { done: string; running: string }

const words = (done: string, running: string): ToolWords => ({ done, running })

function fileName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? ''
}

/** A skill as people name it: "pstack:unslop" is "unslop", "frontend-design" "frontend design"; '' for anything else. */
function skillName(detail: string): string {
  const name = (detail.split(':').at(-1) ?? '').replace(/[-_]+/gu, ' ').trim()
  return /^[\p{L}\d][\p{L}\d .]*$/u.test(name) ? name : ''
}

/** A server's name as words, lower case: "claude_ai_Gmail" and "claude ai Gmail" are "claude ai gmail". */
function serverWords(server: string): string {
  return server.replace(/[-_\s]+/gu, ' ').trim().toLowerCase()
}

/**
 * Claude's built-in tools, by the label claudeTranscript.ts gives them (with the file, pattern or
 * skill as their detail, where an MCP tool has its server), or by their own name when it gives none.
 */
const CLAUDE_TOOLS: Record<string, (detail: string) => ToolWords> = {
  'Read file': (detail) => (fileName(detail) ? words(`Read ${fileName(detail)}`, `Reading ${fileName(detail)}`) : words('Read a file', 'Reading a file')),
  'Read notebook': () => words('Read a notebook', 'Reading a notebook'),
  'Find files': () => words('Found files', 'Finding files'),
  'Search files': () => words('Searched files', 'Searching files'),
  'List files': () => words('Listed files', 'Listing files'),
  'Update plan': () => words('Updated the plan', 'Updating the plan'),
  'Check plan': () => words('Checked the plan', 'Checking the plan'),
  'Use skill': (detail) => (skillName(detail) ? words(`Used the ${skillName(detail)} skill`, `Using the ${skillName(detail)} skill`) : words('Used a skill', 'Using a skill')),
  'Run command': () => words('Ran a command', 'Running a command'),
  Plan: () => words('Planned', 'Planning'),
  ExitPlanMode: () => words('Planned', 'Planning'),
  'Read command output': () => words('Checked on a command', 'Checking on a command'),
  'Read task output': () => words('Checked on background work', 'Checking on background work'),
  'Stop command': () => words('Stopped a command', 'Stopping a command'),
  'Stop task': () => words('Stopped background work', 'Stopping background work'),
  'List MCP resources': () => words('Looked up resources', 'Looking up resources'),
  'Read MCP resource': () => words('Read a resource', 'Reading a resource'),
  Watch: () => words('Watched for a change', 'Watching for a change'),
  'Schedule wakeup': () => words('Set a time to check back', 'Setting a time to check back'),
  'Enter worktree': () => words('Moved into a worktree', 'Moving into a worktree'),
  'Exit worktree': () => words('Left the worktree', 'Leaving the worktree'),
  SendMessage: () => words('Messaged a helper', 'Messaging a helper'),
}

/** CodexUI's own tools: a chat's task bookkeeping, the cards it posts, Everything's channels. */
const CODEXUI_TOOLS: Record<string, ToolWords> = {
  todo_update: words('Updated your tasks', 'Updating your tasks'),
  inbox_post: words('Posted a card', 'Posting a card'),
  channels: words('Checked your channels', 'Checking your channels'),
}

/** inbox_post when it names a card to close rather than describing one to post. */
const CLOSE_CARD_WORDS = words('Closed a card', 'Closing a card')

/** A call's arguments, which arrive as an object, or as JSON text from some runtimes; {} when there are none. */
export function toolArguments(item: Record<string, unknown> | null): Record<string, unknown> {
  let value = item?.arguments
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown
    } catch {
      return {}
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * Calls that are no step of the work: Claude loading a tool's definition (its ToolSearch, "Load
 * tools", with a machine query), and the retired automation_update, which does nothing but answer
 * that it is retired.
 */
export function isPlumbingToolCall(server: string, tool: string): boolean {
  return tool === 'Load tools' || (serverWords(server) === 'codexui' && tool === 'automation_update')
}

/** What a server drives, by its name: Chrome or another browser, or the Mac itself; null for anything else. */
export function drivenBy(server: string): 'browser' | 'computer' | null {
  const spaced = serverWords(server)
  if (/\b(?:browser|playwright|chrome|devtools)\b/u.test(spaced)) return 'browser'
  return /\b(?:computer|cua)\b/u.test(spaced) ? 'computer' : null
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
 * The product an MCP server is: a claude.ai connector by its name ("claude ai Google Calendar" is
 * Google Calendar), or a product people know; '' for any other server, whose name is an identifier.
 */
export function mcpProductName(server: string): string {
  const connector = /^claude ai (.+)$/iu.exec(server.replace(/[-_\s]+/gu, ' ').trim())?.[1]
  if (connector && /^[\p{L}\d][\p{L}\d .]*$/u.test(connector)) return connector
  const spaced = serverWords(server)
  return PRODUCT_NAMES.find(([key]) => spaced === key || spaced.endsWith(` ${key}`))?.[1] ?? ''
}

/** What a tool does, by its first word: finding, reading, adding, sending, replying, changing or deleting something. */
type Action = 'search' | 'read' | 'add' | 'send' | 'reply' | 'change' | 'delete'

const ACTIONS: Readonly<Record<string, Action>> = Object.fromEntries(([
  ['search', ['search', 'find', 'query']],
  ['read', ['get', 'read', 'fetch', 'list', 'view', 'open', 'show', 'describe', 'retrieve', 'download', 'check', 'inspect', 'load', 'export', 'browse', 'lookup', 'look', 'count']],
  ['add', ['create', 'add', 'new', 'insert', 'make', 'generate', 'write', 'compose', 'upload', 'save', 'append', 'schedule', 'book', 'import', 'copy', 'duplicate']],
  ['send', ['send', 'forward', 'post', 'share']],
  ['reply', ['reply', 'respond', 'answer', 'comment']],
  ['change', ['update', 'edit', 'modify', 'patch', 'set', 'change', 'move', 'rename', 'label', 'archive', 'mark', 'assign', 'close', 'resolve', 'complete', 'apply', 'merge', 'star', 'pin', 'tag', 'toggle', 'enable', 'disable']],
  ['delete', ['delete', 'remove', 'trash', 'cancel', 'clear', 'discard', 'unsubscribe']],
] as const).flatMap(([action, verbs]) => verbs.map((verb) => [verb, action])))

/** Words a tool's name may put between its verb and its object: "respond_to_event" is about an event. */
const LINKING_WORDS = new Set(['to', 'for', 'by', 'in', 'on', 'of', 'from', 'with', 'a', 'an', 'the', 'my'])

/** "an event", "a draft", "pages": what a tool acts on, as a phrase; '' when its name doesn't say plainly. */
function objectPhrase(rest: readonly string[]): string {
  const object = rest.filter((word, index) => index > 0 || !LINKING_WORDS.has(word))
  if (object.length === 0 || object.length > 3) return ''
  if (object.some((word) => !/^[a-z]+$/u.test(word) || ACTIONS[word] !== undefined || LINKING_WORDS.has(word))) return ''
  const phrase = object.join(' ')
  if (/[^s]s$/u.test(object.at(-1) ?? '')) return phrase
  return `${/^[aeio]/u.test(phrase) ? 'an' : 'a'} ${phrase}`
}

/**
 * An MCP tool of a product by what it did there: "Searched Gmail", "Checked Google Calendar", "Added
 * an event to Google Calendar", "Updated a page in Notion"; "Used Slack" when its name says no more.
 */
function productToolWords(serverProduct: string, tool: string): ToolWords {
  const parts = tool.replace(/([a-z\d])([A-Z])/gu, '$1 $2').toLowerCase().split(/[^a-z\d]+/u).filter(Boolean)
  // A connector for several products names the one a tool is for: "getJiraIssue" is Jira's, under Atlassian.
  const spaced = ` ${parts.join(' ')} `
  const product = PRODUCT_NAMES.find(([key]) => spaced.includes(` ${key} `))?.[1] ?? serverProduct
  // A tool named after its product, as "slack_send_message" or "notion-search", says what it does around it.
  const productWords = new Set(`${serverProduct} ${product}`.toLowerCase().split(/\s+/u))
  const named = parts.filter((part) => !productWords.has(part))
  const object = objectPhrase(named.slice(1))
  switch (named[0] ? ACTIONS[named[0]] : undefined) {
    case 'search': return words(`Searched ${product}`, `Searching ${product}`)
    case 'read': return words(`Checked ${product}`, `Checking ${product}`)
    case 'add': return object ? words(`Added ${object} to ${product}`, `Adding ${object} to ${product}`) : words(`Added to ${product}`, `Adding to ${product}`)
    case 'send': return object ? words(`Sent ${object} in ${product}`, `Sending ${object} in ${product}`) : words(`Sent from ${product}`, `Sending from ${product}`)
    case 'reply': return words(`Replied in ${product}`, `Replying in ${product}`)
    case 'change': return object ? words(`Updated ${object} in ${product}`, `Updating ${object} in ${product}`) : words(`Updated ${product}`, `Updating ${product}`)
    case 'delete': return object ? words(`Deleted ${object} from ${product}`, `Deleting ${object} from ${product}`) : words(`Deleted from ${product}`, `Deleting from ${product}`)
    default: return words(`Used ${product}`, `Using ${product}`)
  }
}

/**
 * What one tool call did, by its item's server and tool: Claude's built-in tools by their own words,
 * CodexUI's tools by what they do (with `args`, the call's arguments: inbox_post closing a card is
 * not posting one), and a product's MCP tool by the product and what it did there. Null for
 * anything else: a call that drives the browser or the computer (drivenBy; browserSteps.ts words
 * each one), a server whose name is an identifier, which names no product, and another of Claude's
 * tools that has no words of its own here.
 */
export function toolCallWords(server: string, tool: string, args: Record<string, unknown> = {}): ToolWords | null {
  const claude = CLAUDE_TOOLS[tool]
  if (claude) return claude(server)
  if (!tool) return null
  if (serverWords(server) === 'codexui') {
    if (tool === 'inbox_post' && typeof args.closeItemId === 'string' && args.closeItemId.trim()) return CLOSE_CARD_WORDS
    return CODEXUI_TOOLS[tool] ?? null
  }
  if (drivenBy(server)) return null
  // Claude's other built-in tools come by their own PascalCase name, with a detail where an MCP tool
  // has its server, so a name such as Xcode's "BuildProject" counts only from a product's server.
  const product = mcpProductName(server)
  return product ? productToolWords(product, tool) : null
}
