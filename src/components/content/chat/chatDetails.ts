import type { TodoUpdate } from '../../../api/chatTasks'
import type { UiMessage } from '../../../types/codex'
import { chatPreviewText } from '../../../utils/chatMail'
import { splitSentences } from '../../../utils/notificationText'
import { isSilentReply } from '../../../utils/silentReplies'
import { capitalized, formatWhen } from '../../../utils/relativeTime'
import type { TurnTimes } from './streamMarks'
import { workStepFor } from './workLog'

/**
 * What the chat details sheet says about a chat, read from its messages: the goal or outcome,
 * the files it changed and a summary of the tools its latest turn used; and for a task's chat, the
 * decisions and updates it noted on the task.
 */

/** Markdown reduced to the words a reader sees. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gmu, '')
    .replace(/(\*\*|__|\*|_)(\S[\s\S]*?\S|\S)\1/gu, '$2')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * The first sentences of a text, kept short enough for one or two lines each. A dot inside a word
 * ("heat-pump.md", "S$7.90") ends no sentence, so nothing before it is lost.
 */
export function firstSentences(text: string, count = 1, maxChars = 220): string {
  const sentences = splitSentences(plainText(text))
  const picked = sentences.slice(0, count).join(' ').replace(/\s+/gu, ' ').trim()
  if (picked.length <= maxChars) return picked
  const cut = picked.slice(0, maxChars)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/u, '')}…`
}

/**
 * Jo's request as the goal: his first message without attached-file lists or quoted selections; a
 * first message CodexUI sent, such as a task's note, as its row in Chats says it.
 */
export function goalFrom(prompt: string): string {
  const shown = chatPreviewText(prompt)
  const withoutAttachments = shown.split(/^#\s*files mentioned by the user/imu)[0] ?? shown
  return firstSentences(withoutAttachments, 3, 320)
}

/**
 * Each turn's answer: its final answer, or the last thing the agent said once the turn ended; never
 * NO_REPLY, which said nothing (silentReplies.ts).
 */
function answersByTurn(messages: readonly UiMessage[], liveTurnId: string | null): Map<string, UiMessage> {
  const answers = new Map<string, UiMessage>()
  const finals = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.turnId || isSilentReply(message.text) || message.asyncQuestions?.length) continue
    if (message.phase === 'final_answer') {
      answers.set(message.turnId, message)
      finals.add(message.turnId)
    } else if (!finals.has(message.turnId) && message.turnId !== liveTurnId && message.phase !== 'commentary') {
      answers.set(message.turnId, message)
    }
  }
  return answers
}

export type DetailsUpdate = { key: string; text: string; time: string }

/**
 * "Decisions and updates", as Duet's task sheet lists them: what the chat noted on the task it
 * works on, newest first, each with when ("Yesterday 4:06 PM"). A plain chat has none: the first
 * sentence of each reply is no decision ("Stopped."), so the sheet shows its plan and changes.
 */
export function taskUpdatesFrom(updates: readonly TodoUpdate[], nowMs: number): DetailsUpdate[] {
  return updates
    .map((update, index) => ({
      key: `${index.toString()}:${update.atIso}`,
      text: update.source ? `${update.text} · ${update.source}` : update.text,
      time: capitalized(formatWhen(update.atIso, nowMs)),
    }))
    .filter((update) => update.text.trim())
    .reverse()
}

/** The latest answer's opening, the outcome a finished chat leads with. */
export function outcomeFrom(messages: readonly UiMessage[], liveTurnId: string | null): string {
  const answers = [...answersByTurn(messages, liveTurnId).values()]
  const latest = answers.at(-1)
  return latest ? firstSentences(latest.text, 2, 320) : ''
}

export type ChangedFile = { path: string; additions: number; deletions: number; messageId: string }

/** Files the chat edited, with their added and removed lines summed over every turn's changes. */
export function changesFrom(messages: readonly UiMessage[]): { files: ChangedFile[]; additions: number; deletions: number } {
  const byPath = new Map<string, ChangedFile>()
  for (const message of messages) {
    if (message.messageType !== 'turnDiff' || !message.reviewChanges) continue
    for (const file of message.reviewChanges.files) {
      const known = byPath.get(file.path)
      byPath.set(file.path, {
        path: file.path,
        additions: (known?.additions ?? 0) + file.additions,
        deletions: (known?.deletions ?? 0) + file.deletions,
        messageId: message.id,
      })
    }
  }
  const files = [...byPath.values()]
  return {
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  }
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`
}

/** "2 min", "1 h 5 min", or "under a minute". */
export function formatSpan(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${String(minutes)} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${String(hours)} h ${String(rest)} min` : `${String(hours)} h`
}

export type WorkSummary = { kind: 'command' | 'web' | 'browser' | 'computer' | 'tool'; text: string }

/** One line for the tools a turn used, as Duet's "Used the cloud browser · 1 min": "Ran 11 commands · 2 min". */
export function workSummaryFor(turnMessages: readonly UiMessage[], times: TurnTimes | undefined, nowMs = Date.now()): WorkSummary | null {
  const counts = { browser: 0, computer: 0, command: 0, web: 0, read: 0, search: 0, tool: 0 }
  let helpers = 0
  for (const message of turnMessages) {
    if (message.subAgentActivity) {
      helpers += 1
      continue
    }
    if (message.planUpdate || message.todoTool || message.inboxPost) continue
    const step = workStepFor(message)
    if (!step || step.category === 'plan' || step.category === 'task' || step.category === 'edit' || step.category === 'other') continue
    counts[step.category] += 1
  }
  const parts = [
    counts.browser ? 'Used the browser' : '',
    counts.computer ? 'Used the computer' : '',
    counts.command ? `Ran ${plural(counts.command, 'command')}` : '',
    counts.web ? (counts.web === 1 ? 'Searched the web' : `Searched the web ${String(counts.web)} times`) : '',
    counts.read ? `Read ${plural(counts.read, 'file')}` : '',
    counts.search ? `Searched ${plural(counts.search, 'time')}` : '',
    counts.tool ? `Used ${plural(counts.tool, 'tool')}` : '',
    helpers ? plural(helpers, 'helper') : '',
  ].filter(Boolean).slice(0, 2)
  if (parts.length === 0) return null
  if (times) parts.push(formatSpan((times.completedAtMs ?? nowMs) - times.startedAtMs))
  const kind = counts.browser ? 'browser' : counts.computer ? 'computer' : counts.command ? 'command' : counts.web ? 'web' : 'tool'
  return { kind, text: parts.join(' · ') }
}

/** "Opus 5.5" for Claude model ids; other ids as they are. */
export function modelLabel(model: string): string {
  const claude = model.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/u)
  if (!claude) return model || 'Default'
  const family = claude[1]!.charAt(0).toUpperCase() + claude[1]!.slice(1)
  return claude[3] ? `${family} ${claude[2]}.${claude[3]}` : `${family} ${claude[2]}`
}
