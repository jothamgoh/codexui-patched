import { describeRunningCommand } from '../api/toolCallPresentation'
import { clipAtWord } from './clipText'
import { drivenBy, isPlumbingToolCall, toolArguments, toolCallWords } from './toolWords'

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

/**
 * An MCP tool's step as it runs, in the words the work log says it in once done (toolWords.ts):
 * Claude's and CodexUI's own tools, a claude.ai connector or a known product by what it does
 * ("Searching Gmail"), a browser or the computer as such, and any other tool as "Working", since
 * its name is an identifier. Null for loading a tool and the retired automation_update, which are
 * no step, so the step stays as it was.
 */
function mcpStep(server: string, tool: string, item: Record<string, unknown> | null): string | null {
  if (isPlumbingToolCall(server, tool)) return null
  const known = toolCallWords(server, tool, toolArguments(item))
  if (known) return known.running
  const driven = /^[A-Z][A-Za-z]*$/u.test(tool) ? null : drivenBy(server)
  return driven ? `Using the ${driven}` : WORKING_STEP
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
      if (!server && !tool) return null
      return mcpStep(server, tool, item)
    }
    case 'dynamicToolCall':
      // CodexUI's own tools, as a Codex chat calls them.
      return mcpStep('codexui', readString(item?.tool), item)
    case 'subAgentActivity':
    case 'collabAgentToolCall':
      return 'Working with helpers'
    case 'plan':
      return 'Planning'
    default:
      return null
  }
}
