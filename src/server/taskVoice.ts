import { TODO_TOOL_NAME } from '../api/chatTasks'
import { INBOX_TOOL_NAME } from '../api/inbox'
import { RETIRED_AUTOMATION_TOOL_NAME } from './automationTool'

/**
 * What todo_update shows the user as written: a task's title, its note and its steps, on their list
 * and the task's page. A chat writes them to the user, about their outcome; how the task's chat
 * should do the work goes in instructions, which only that chat reads. voiceRefusal says why a
 * call's words don't read that way, so the call can be refused before anything is saved.
 */

/** CodexUI's own tools, which the user never sees by name, even with Claude's MCP prefix. */
const TOOL_NAME = new RegExp(`${[TODO_TOOL_NAME, INBOX_TOOL_NAME, RETIRED_AUTOMATION_TOOL_NAME].join('|')}`, 'iu')

/**
 * todo_update's arguments written as code: a flag with its value ("review: false"), a list or text
 * argument with what opens its value ("made: [", "headline: “"), a camel-case name, or any argument
 * name in backticks. Plain words that share a name ("you made a shortlist", "the headline rate")
 * pass.
 */
const ARGUMENTS = [
  /\b(?:review|here|queue|separate|follow|userDoes)\s*[:=]\s*(?:true|false)\b/u,
  /\b(?:made|steps|updates|resources|headline|instructions|todoId|dueAtIso|queueReason|cwd)\s*[:=]\s*[[{"'“]/u,
  /\b(?:todoId|dueAtIso|queueReason|userDoes|runHere|threadId|turnId)\b/u,
  /`(?:action|todoId|text|note|headline|review|userDoes|separate|dueAtIso|cwd|steps|updates|resources|made|queue|queueReason|here|follow|message|repeat|instructions)\b[^`]*`/u,
]

/**
 * The user in the third person, as a chat writes about them for another chat ("The user wants…").
 * "the users" and things named for users ("the user manual") pass.
 */
const THIRD_PERSON = /\bthe user(?:['’]s)?\b(?!\s+(?:manual|guide|interface|account|accounts|name|id|agreement|base|experience|group|data|settings|profile|forum|community|reviews?)\b)/iu

/** A file path, which a title never needs: "/Users/you/notes", "~/Downloads". */
const PATH = /(?:^|[\s("'“])(?:~\/|\/[\w.-]+\/)/u

/**
 * A file's name, which a title leaves to the work ("in heat-pump.md"): a name with an extension
 * documents, data, pictures and scripts use. Names that are also products or sites, such as
 * "Node.js" or "Booking.com", pass.
 */
const FILE_NAME = /\b[\w-]+\.(?:md|markdown|txt|pdf|html?|csv|tsv|json|ya?ml|toml|xml|log|png|jpe?g|gif|svg|webp|heic|docx?|xlsx?|pptx?|py|sh|ts|tsx|mjs|cjs|vue|swift|sql|ipynb)\b/iu

type Words = { text?: unknown; note?: unknown; steps?: unknown }

/**
 * What one piece of a call's words does that the user shouldn't read, as one clause ("the note says
 * "The user", about them rather than to them, and names todo_update"); [] when nothing.
 */
function problemsIn(where: string, value: string, title: boolean): string[] {
  const found: string[] = []
  const person = THIRD_PERSON.exec(value)
  if (person) found.push(`says "${person[0]}", about them rather than to them`)
  const tool = TOOL_NAME.exec(value)
  if (tool) found.push(`names ${tool[0]}`)
  const argument = tool ? null : ARGUMENTS.map((pattern) => pattern.exec(value)).find(Boolean)
  if (argument) found.push(`gives a tool argument, "${argument[0]}"`)
  const path = title ? PATH.exec(value) : null
  if (path) found.push('has a file path')
  const file = title && !path ? FILE_NAME.exec(value) : null
  if (file) found.push(`names a file, "${file[0]}"`)
  if (found.length === 0) return []
  const last = found.pop()
  return [`${where} ${found.length > 0 ? `${found.join(', ')}, and ${last}` : last}`]
}

/**
 * Why the title (`text`), note or steps a chat gave can't be shown to the user as written, with the
 * fix; '' when they can. Values that aren't text are left to the parsers, which say so.
 */
export function voiceRefusal(words: Words): string {
  const problems: string[] = []
  if (typeof words.text === 'string') problems.push(...problemsIn('the title', words.text, true))
  if (typeof words.note === 'string') problems.push(...problemsIn('the note', words.note, false))
  if (Array.isArray(words.steps)) {
    words.steps.forEach((step: unknown, index) => {
      // A step is its words, or { text, status, result }: the user reads its words and its result.
      const record = step !== null && typeof step === 'object' ? step as Record<string, unknown> : null
      const said = typeof step === 'string' ? [step] : [record?.text, record?.result].filter((value): value is string => typeof value === 'string')
      for (const text of said) problems.push(...problemsIn(`step ${String(index + 1)}`, text, false))
    })
  }
  if (problems.length === 0) return ''
  const fixes = [
    problems.some((problem) => problem.startsWith('the title')) ? 'Write the title as their outcome in plain words, such as "Book the Nagano rental car", with no file names or paths.' : '',
    problems.some((problem) => problem.startsWith('the note')) ? 'Write the note to the user, as "your …": why it matters now, what you\'ll do and what stays theirs.' : '',
    problems.some((problem) => problem.startsWith('step')) ? 'Write each step as what you\'ll do, in plain words.' : '',
  ].filter(Boolean)
  return `Nothing was saved: the user reads a task's title, note and steps as written, and ${problems.join('; ')}. ${fixes.join(' ')} Put instructions for the task's chat in instructions.`
}
