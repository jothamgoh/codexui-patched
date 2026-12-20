import type { ReviewChangesData, ToolCallData, UiMessage, UiTodoToolCall } from '../../../types/codex'
import { describeFinishedCommand, summarizeShellCommand } from '../../../api/toolCallPresentation'
import { isTaskNotesOnly, parseChatMail } from '../../../utils/chatMail'
import { itemStep, WORKING_STEP } from '../../../utils/liveSteps'
import { isSilentReply, mayBeSilentReply } from '../../../utils/silentReplies'
import { isPlumbingToolCall, toolArguments, toolCallWords } from '../../../utils/toolWords'
import { browserStep, mcpCall, spanLabel } from './browserSteps'

/**
 * The conversation, modelled on Claude Duet's session view: user messages
 * and final answers stand alone, and everything a turn did in between folds into
 * a work log. A work log is split at pills, the things that stay visible while it
 * is collapsed: failures, declined commands, questions and answered approvals.
 */

export type WorkStepCategory = 'command' | 'read' | 'search' | 'web' | 'browser' | 'computer' | 'plan' | 'task' | 'tool' | 'edit' | 'other'
export type WorkStepStatus = 'running' | 'done' | 'failed' | 'declined' | 'interrupted'

export type WorkStep = {
  id: string
  category: WorkStepCategory
  /** What the step did, such as "Listed launchd jobs" or `git status`. */
  label: string
  /** The label is a piece of a command rather than words. */
  code: boolean
  status: WorkStepStatus
  message: UiMessage
}

export type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'

/** An approval the user answered in this page; the server forgets requests once answered. */
export type AnsweredApproval = {
  key: string
  threadId: string
  turnId: string
  itemId: string
  /** What was asked about, such as the command. */
  subject: string
  decision: ApprovalDecision
}

export type WorkPill =
  | { kind: 'failure'; key: string; step: WorkStep }
  | { kind: 'declined'; key: string; step: WorkStep }
  | { kind: 'question'; key: string; topic: string; message: UiMessage }
  | { kind: 'approval'; key: string; approval: AnsweredApproval }

export type WorkEntry =
  | { kind: 'narration'; key: string; message: UiMessage }
  | { kind: 'steps'; key: string; category: WorkStepCategory; steps: WorkStep[] }
  | { kind: 'helper'; key: string; message: UiMessage }

export type WorkSegment = {
  key: string
  entries: WorkEntry[]
  steps: number
  replies: number
  helpers: number
  /** "Worked for 1m 5s", on the first segment of a turn's first log. */
  duration: string
  /** What most of its steps drove, which its summary leads with: "Used the browser for 4m 0s". */
  drove: 'browser' | 'computer' | null
}

export type WorkPart = { kind: 'segment'; segment: WorkSegment } | { kind: 'pill'; pill: WorkPill }

export type WorkRun = {
  key: string
  turnId: string | null
  turnIndex: number | undefined
  parts: WorkPart[]
  /** The run of the turn that is still working. */
  live: boolean
}

export const WORK_LOG_MESSAGE_TYPE = 'workLog'

export type FoldedConversation = {
  /** Standalone messages plus one placeholder message per work log, in order. Tasks a turn added or started, and its cards, follow its reply. */
  rows: UiMessage[]
  runs: Map<string, WorkRun>
  /** Answered approvals no work log could place, shown after the conversation. */
  unplacedApprovals: AnsweredApproval[]
}

export type FoldedConversationInput = {
  messages: UiMessage[]
  /** Messages the page shows by itself; the rest only appear inside work logs. Null shows all. */
  shownIds: ReadonlySet<string> | null
  isTurnInProgress: boolean
  /** Async questions still waiting for an answer. They are shown after the conversation. */
  pendingQuestionMessageIds: ReadonlySet<string>
  answeredApprovals: AnsweredApproval[]
}

const READ_TOOLS = new Set(['read file', 'read notebook', 'list files', 'read command output', 'read task output', 'read mcp resource', 'list mcp resources'])
const SEARCH_TOOLS = new Set(['search files', 'find files'])
const PLAN_TOOLS = new Set(['update plan', 'check plan', 'plan'])
const HIDDEN_TYPES = new Set(['turnActivity.live', 'turnError.live', 'agentReasoning.live', 'fileChange', 'reasoning'])

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

function baseName(path: string): string {
  const trimmed = path.trim().replace(/\/+$/u, '')
  return trimmed.split('/').at(-1) || trimmed
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

function isUrl(text: string): boolean {
  return /^https?:\/\//iu.test(text.trim())
}

function hostOf(url: string): string {
  try {
    return new URL(url.trim()).hostname.replace(/^www\./u, '')
  } catch {
    return url
  }
}

export function toolCategory(message: UiMessage): WorkStepCategory {
  const toolCall = message.toolCall
  if (!toolCall) return 'other'
  if (toolCall.kind === 'web') return 'web'
  if (toolCall.kind === 'collab') return 'tool'
  const driven = browserStep(message)
  if (driven) return driven.kind
  const label = toolCall.label.trim().toLowerCase()
  if (READ_TOOLS.has(label)) return 'read'
  if (SEARCH_TOOLS.has(label)) return 'search'
  if (PLAN_TOOLS.has(label)) return 'plan'
  return 'tool'
}

function commandStatus(message: UiMessage): WorkStepStatus {
  const command = message.commandExecution!
  if (command.status === 'inProgress') return 'running'
  if (command.status === 'declined') return 'declined'
  if (command.status === 'interrupted') return 'interrupted'
  if (command.status === 'failed') return 'failed'
  return command.exitCode === null || command.exitCode === 0 ? 'done' : 'failed'
}

/** A command's label: its description, in the past tense once done, or a summary of the command. */
export function commandLabel(message: UiMessage): { label: string; code: boolean } {
  const command = message.commandExecution
  const description = command?.description?.trim() ?? ''
  if (description) {
    return { label: command?.status === 'inProgress' ? description : describeFinishedCommand(description), code: false }
  }
  return { label: summarizeShellCommand(command?.command ?? message.text), code: true }
}

function toolLabel(message: UiMessage, category: WorkStepCategory, running: boolean): string {
  const toolCall = message.toolCall!
  const detail = firstLine(toolCall.detail)
  const name = toolCall.label.trim().toLowerCase()
  switch (category) {
    case 'read':
      if (name === 'list files') return `${running ? 'Listing' : 'Listed'} ${detail ? baseName(detail) : 'files'}`
      if (name === 'read file' || name === 'read notebook') return `${running ? 'Reading' : 'Read'} ${detail ? baseName(detail) : 'a file'}`
      return plainToolLabel(message, running)
    case 'search': {
      const [pattern, where] = detail.split(/ in (?=[^ ]+$)/u)
      if (name === 'find files') return `${running ? 'Finding' : 'Found'} files matching ${pattern || 'a pattern'}`
      return `${running ? 'Searching' : 'Searched'} for ${pattern || 'text'}${where ? ` in ${baseName(where)}` : ''}`
    }
    case 'web':
      if (isUrl(detail)) return `${running ? 'Reading' : 'Read'} ${hostOf(detail)}`
      return detail ? `${running ? 'Searching' : 'Searched'} the web for ${detail}` : `${running ? 'Searching' : 'Searched'} the web`
    case 'plan':
      if (name === 'check plan') return 'Checked the plan'
      return `${running ? 'Updating' : 'Updated'} the plan${detail ? ` · ${detail}` : ''}`
    case 'browser':
    case 'computer': {
      const driven = browserStep(message)
      if (driven) return running ? driven.running : driven.done
      return detail ? `${toolCall.label} · ${detail}` : toolCall.label
    }
    default:
      return channelsCallLabel(message, running) || plainToolLabel(message, running)
  }
}

/**
 * Any other tool by what it did, in the words the live step uses while it runs (toolWords.ts):
 * "Searched Gmail", "Checked Google Calendar", "Used the unslop skill", "Messaged a helper"; "Used
 * a tool" when only its name would say more. Never a tool's or its server's own name, such as
 * "Search threads · claude ai Gmail": the step's sheet keeps those.
 */
function plainToolLabel(message: UiMessage, running: boolean): string {
  const item = sourceItem(message)
  const words = toolCallWords(textOf(item?.server), textOf(item?.tool), toolArguments(item))
  if (words) return running ? words.running : words.done
  return running ? 'Using a tool' : 'Used a tool'
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Everything's channels tool by what it did, never by its name: "Read holiday plans", "Messaged
 * holiday plans", "Checked your channels"; '' for any other call.
 */
function channelsCallLabel(message: UiMessage, running: boolean): string {
  const call = mcpCall(message)
  if (!call || call.server !== 'codexui' || call.tool !== 'channels') return ''
  const channel = typeof call.args.channel === 'string' ? call.args.channel.replace(/\s+/gu, ' ').trim() : ''
  if (call.args.action === 'read') return `${running ? 'Reading' : 'Read'} ${channel || 'a channel'}`
  if (call.args.action === 'message') return `${running ? 'Messaging' : 'Messaged'} ${channel || 'a channel'}`
  return running ? 'Checking your channels' : 'Checked your channels'
}

/**
 * Which tool a call used, for telling a retry from other work: a to-do call by its tool, an inbox
 * call by whether it posts or closes a card, another tool by its name and server, a command by its
 * exact text. Null for anything else.
 */
function retryKey(message: UiMessage): string | null {
  if (message.todoTool) return 'todo_update'
  if (message.inboxPost) return `inbox_post:${message.inboxPost.action}`
  if (message.commandExecution) return `command:${message.commandExecution.command.trim()}`
  if (message.toolCall) return `${message.toolCall.kind}:${message.toolCall.label}:${message.toolCall.detail}`
  return null
}

function callFailed(message: UiMessage): boolean {
  if (message.todoTool) return message.todoTool.status === 'failed'
  if (message.inboxPost) return message.inboxPost.status === 'failed'
  if (message.commandExecution) return commandStatus(message) === 'failed'
  return message.toolCall?.status === 'failed'
}

function callSucceeded(message: UiMessage): boolean {
  if (message.todoTool) return message.todoTool.status === 'completed'
  if (message.inboxPost) return message.inboxPost.status === 'completed'
  if (message.commandExecution) return commandStatus(message) === 'done'
  return message.toolCall?.status === 'completed'
}

/**
 * Failed calls a later call of the same tool in the same reply made good, as when a chat fixes
 * its arguments and tries again. Looking up the to-dos makes good only a failed look-up.
 */
export function recoveredFailureIds(messages: readonly UiMessage[]): Set<string> {
  const recovered = new Set<string>()
  const waiting = new Map<string, UiMessage[]>()
  for (const message of messages) {
    const key = message.turnId ? retryKey(message) : null
    if (!key) continue
    const turnKey = `${message.turnId ?? ''}\n${key}`
    if (callFailed(message)) {
      waiting.set(turnKey, [...(waiting.get(turnKey) ?? []), message])
      continue
    }
    if (!callSucceeded(message)) continue
    const failed = waiting.get(turnKey) ?? []
    const lookUp = message.todoTool?.action === 'list'
    for (const failure of failed) {
      if (!lookUp || failure.todoTool?.action === 'list') recovered.add(failure.id)
    }
    waiting.set(turnKey, failed.filter((failure) => !recovered.has(failure.id)))
  }
  return recovered
}

/**
 * Whether a to-do tool call is the chat's own bookkeeping: a look at the list, an update, finishing,
 * reopening or deleting a task, a follow-up to a task's chat, a repeat, or an add that found the task
 * open already and added nothing. That is part of its work and folds into the work log; only a task
 * it added or started stands after the reply, as a link to it.
 */
export function isTaskBookkeeping(call: Pick<UiTodoToolCall, 'action' | 'status' | 'duplicate'>): boolean {
  if (call.action === 'add' && call.duplicate) return true
  return !((call.action === 'add' || call.action === 'start') && call.status !== 'failed')
}

/** What each kind of task call did, as its step says: done, still running, and failed. */
const TASK_STEP_WORDS: Record<string, { done: string; running: string; failed: string }> = {
  list: { done: 'Looked at your tasks', running: 'Looking at your tasks', failed: 'Couldn’t look at your tasks' },
  update: { done: 'Updated the task', running: 'Updating the task', failed: 'Couldn’t update the task' },
  complete: { done: 'Finished the task', running: 'Finishing the task', failed: 'Couldn’t finish the task' },
  reopen: { done: 'Reopened the task', running: 'Reopening the task', failed: 'Couldn’t reopen the task' },
  message: { done: 'Sent the task a follow-up', running: 'Sending the task a follow-up', failed: 'Couldn’t send the task a follow-up' },
  repeat: { done: 'Set when the task repeats', running: 'Setting when the task repeats', failed: 'Couldn’t set when the task repeats' },
  delete: { done: 'Deleted a task', running: 'Deleting a task', failed: 'Couldn’t delete a task' },
  add: { done: 'Added a task', running: 'Adding a task', failed: 'Couldn’t add a task' },
  start: { done: 'Started a task', running: 'Starting a task', failed: 'Couldn’t start a task' },
}

/** A task call's step: "Finished the task: Ready for review", "Updated the task", "Couldn't add a task". */
function taskCallLabel(call: UiTodoToolCall): string {
  const words = TASK_STEP_WORDS[call.action] ?? { done: 'Updated your tasks', running: 'Updating your tasks', failed: 'Couldn’t update your tasks' }
  if (call.status === 'inProgress') return words.running
  if (call.status === 'failed') return words.failed
  if (call.action === 'add' && call.duplicate) return 'Found it on your list already'
  // "Finished … for the user to look over"; older servers said "is Ready for review".
  if (call.action === 'complete') return /for the user to look over|Ready for review/u.test(call.resultText) ? 'Marked the task ready for review' : 'Marked the task done'
  return words.done
}

/** A task call folded into the work log as a step, with what the tool answered in its sheet. */
function taskCallStep(message: UiMessage): WorkStep {
  const call = message.todoTool!
  const status: WorkStepStatus = call.status === 'inProgress' ? 'running' : call.status === 'failed' ? 'failed' : 'done'
  const toolCall: ToolCallData = { kind: 'mcp', label: 'Tasks', detail: call.text, status: call.status, progress: '', ...(call.resultText ? { description: call.resultText } : {}) }
  return { id: message.id, category: 'task', label: taskCallLabel(call), code: false, status, message: { ...message, toolCall } }
}

/** A task or card call that failed before a retry worked: a quiet step in the work log, its error in the step's sheet. */
function retriedCallStep(message: UiMessage): WorkStep {
  const todo = message.todoTool
  const error = todo?.resultText ?? message.inboxPost?.resultText ?? ''
  const toolCall: ToolCallData = message.toolCall ?? { kind: 'mcp', label: todo ? 'Task update' : 'Card', detail: 'codexui', status: 'failed', progress: '' }
  return {
    id: message.id,
    category: 'tool',
    label: todo ? 'Retried a task update' : message.inboxPost?.action === 'close' ? 'Retried closing a card' : 'Retried posting a card',
    code: false,
    status: 'failed',
    message: { ...message, toolCall: { ...toolCall, description: toolCall.description || error } },
  }
}

/**
 * A call that is never a step of the work: Claude loading a tool's definition (its ToolSearch,
 * "Load tools", with a machine query such as "select:mcp__codexui__todo_update"), and the retired
 * automation_update, which older chats still call and which does nothing but answer that it is
 * retired.
 */
export function isPlumbingCall(message: UiMessage): boolean {
  if (!message.toolCall) return false
  if (message.toolCall.label.trim().toLowerCase() === 'load tools') return true
  const item = sourceItem(message)
  return isPlumbingToolCall(textOf(item?.server), textOf(item?.tool))
}

/** The step a tool message stands for, or null for messages that are not steps. */
export function workStepFor(message: UiMessage): WorkStep | null {
  if (isPlumbingCall(message)) return null
  if (message.todoTool) return taskCallStep(message)
  if (message.commandExecution) {
    const { label, code } = commandLabel(message)
    return { id: message.id, category: 'command', label, code, status: commandStatus(message), message }
  }
  if (message.toolCall) {
    const category = toolCategory(message)
    const running = message.toolCall.status === 'inProgress'
    const status: WorkStepStatus = running ? 'running' : message.toolCall.status === 'failed' ? 'failed' : 'done'
    return { id: message.id, category, label: toolLabel(message, category, running), code: false, status, message }
  }
  if (message.role === 'system' && message.text.trim()) {
    return { id: message.id, category: 'other', label: firstLine(message.text), code: false, status: 'done', message }
  }
  return null
}

function questionTopic(message: UiMessage): string {
  const asked = message.askedQuestions?.questions ?? []
  if (asked.length > 0) {
    return asked.map((question) => question.header.trim() || firstLine(question.question)).filter(Boolean).join(' · ')
  }
  const titles = (message.asyncQuestions ?? []).map((question) => firstLine(question.title))
  return titles.filter(Boolean).join(' · ') || 'Question'
}

/**
 * Which assistant message of each turn is its answer, shown in full outside the
 * work log: the final answer, or for older and stopped turns the last thing the
 * agent said, when nothing ran after it. A turn that is still working has none
 * until its final answer arrives.
 */
function findAnswerIds(messages: UiMessage[], liveTurnId: string | null): Set<string> {
  const byTurn = new Map<string, UiMessage[]>()
  const lastWorkIndex = new Map<string, number>()
  const indexById = new Map<string, number>()
  const answers = new Set<string>()
  messages.forEach((message, index) => {
    indexById.set(message.id, index)
    const isTalk = message.role === 'assistant' && !message.asyncQuestions?.length
    if (!isTalk) {
      if (message.turnId && message.role === 'system' && message.messageType !== 'worked' && message.messageType !== 'turnDiff') {
        lastWorkIndex.set(message.turnId, index)
      }
      return
    }
    if (!message.text.trim()) return
    if (!message.turnId) {
      answers.add(message.id)
      return
    }
    const list = byTurn.get(message.turnId)
    if (list) list.push(message)
    else byTurn.set(message.turnId, [message])
  })
  for (const [turnId, list] of byTurn) {
    const final = list.filter((message) => message.phase === 'final_answer').at(-1)
    if (final) {
      answers.add(final.id)
      continue
    }
    if (turnId === liveTurnId) continue
    const answer = list.filter((message) => message.phase !== 'commentary').at(-1) ?? list.at(-1)
    if (answer && (indexById.get(answer.id) ?? 0) > (lastWorkIndex.get(turnId) ?? -1)) answers.add(answer.id)
  }
  return answers
}

type Folded =
  | { kind: 'narration'; message: UiMessage }
  | { kind: 'step'; step: WorkStep }
  | { kind: 'helper'; message: UiMessage }
  | { kind: 'pill'; pill: WorkPill }

function groupEntries(items: Folded[]): WorkEntry[] {
  const entries: WorkEntry[] = []
  for (const item of items) {
    if (item.kind === 'narration') entries.push({ kind: 'narration', key: item.message.id, message: item.message })
    else if (item.kind === 'helper') entries.push({ kind: 'helper', key: item.message.id, message: item.message })
    else if (item.kind === 'step') {
      const last = entries.at(-1)
      if (last?.kind === 'steps' && last.category === item.step.category) last.steps.push(item.step)
      else entries.push({ kind: 'steps', key: item.step.id, category: item.step.category, steps: [item.step] })
    }
  }
  return entries
}

/** The browser or the computer, when most of a segment's steps drove it. */
function droveMostly(items: Folded[]): WorkSegment['drove'] {
  const steps = items.flatMap((item) => (item.kind === 'step' ? [item.step.category] : []))
  for (const kind of ['browser', 'computer'] as const) {
    if (steps.filter((category) => category === kind).length * 2 > steps.length) return kind
  }
  return null
}

function toSegment(key: string, items: Folded[], duration: string): WorkSegment {
  return {
    key,
    entries: groupEntries(items),
    steps: items.filter((item) => item.kind === 'step').length,
    replies: items.filter((item) => item.kind === 'narration').length,
    helpers: items.filter((item) => item.kind === 'helper').length,
    duration,
    drove: droveMostly(items),
  }
}

function buildParts(runKey: string, items: Folded[], duration: string): WorkPart[] {
  const parts: WorkPart[] = []
  let pending: Folded[] = []
  let segmentDuration = duration
  const flush = () => {
    if (pending.length === 0 && !segmentDuration) return
    const key = pending[0] ? `${runKey}:${pending[0].kind === 'step' ? pending[0].step.id : pending[0].kind === 'pill' ? pending[0].pill.key : pending[0].message.id}` : `${runKey}:start`
    parts.push({ kind: 'segment', segment: toSegment(key, pending, segmentDuration) })
    pending = []
    segmentDuration = ''
  }
  for (const item of items) {
    if (item.kind === 'pill') {
      flush()
      parts.push({ kind: 'pill', pill: item.pill })
    } else {
      pending.push(item)
    }
  }
  if (pending.length > 0) flush()
  return parts
}

/**
 * How a feed draws (ThreadConversation's `look`): "conversation" for a channel's chat or a task's own
 * chat, as Duet's conversations; "session" for a coding chat.
 */
export type FeedLook = 'conversation' | 'session'

/**
 * Whether a step is CodexUI's own bookkeeping rather than work: looking at the tasks or updating
 * one, checking or reading channels, posting a card, or a task or card call that failed before a
 * retry worked. A conversation's work line leaves these out (segmentSummary).
 */
export function isBookkeepingStep(step: WorkStep): boolean {
  const { todoTool, inboxPost } = step.message
  if (todoTool) return todoTool.action === 'list' || todoTool.action === 'update' || step.status === 'failed'
  if (inboxPost) return true
  const call = mcpCall(step.message)
  if (call?.server !== 'codexui') return false
  return call.tool === 'inbox_post' || (call.tool === 'channels' && call.args.action !== 'message')
}

/**
 * Summary line of a segment: "Worked for 1m 5s · 15 steps · 9 replies". One that mostly drove the
 * browser or the computer says so instead, as Duet's "Used the cloud browser · 4 mins":
 * "Used the browser for 4m 0s · 9 steps". In a conversation, as in Duet, work that only kept
 * CodexUI's books (isBookkeepingStep) has no line (''), and one other step names what it did, in
 * the plain words its row uses: "Searched Gmail · 6s".
 */
export function segmentSummary(segment: WorkSegment, look: FeedLook = 'session'): string {
  if (look === 'conversation' && !segment.drove && segment.replies === 0 && segment.helpers === 0) {
    const work = segment.entries.flatMap((entry) => (entry.kind === 'steps' ? entry.steps : [])).filter((step) => !isBookkeepingStep(step))
    if (work.length === 0) return ''
    if (work.length === 1) {
      const [step] = work
      // A command without Claude's description shows as code in its row, but the line is words.
      return [step!.code ? 'Ran a command' : step!.label, segment.duration.replace(/^Worked for /u, '')].filter(Boolean).join(' · ')
    }
  }
  if (segment.drove) {
    // As short as Duet's line: what it used, for how long, and how many steps.
    const used = `Used the ${segment.drove}`
    const lead = segment.duration.startsWith('Worked for ') ? `${used} for ${segment.duration.slice('Worked for '.length)}` : used
    return [lead, segment.steps ? plural(segment.steps, 'step') : ''].filter(Boolean).join(' · ')
  }
  return [
    segment.duration,
    segment.steps ? plural(segment.steps, 'step') : '',
    segment.replies ? plural(segment.replies, 'reply', 'replies') : '',
    segment.helpers ? plural(segment.helpers, 'helper') : '',
  ].filter(Boolean).join(' · ')
}

/** Whether a work log shows anything in this look: a summary line, a pill, or a working reply's steps. */
export function workLogShows(run: WorkRun, look: FeedLook): boolean {
  return run.live || run.parts.some((part) => part.kind === 'pill' || segmentSummary(part.segment, look) !== '')
}

const GROUP_TITLES: Record<WorkStepCategory, (count: number) => string> = {
  command: (count) => `Ran ${plural(count, 'command')}`,
  read: (count) => `Read ${plural(count, 'file')}`,
  search: (count) => `Searched ${count} times`,
  web: (count) => `Searched the web${count > 1 ? ` ${count} times` : ''}`,
  browser: () => 'Used the browser',
  computer: () => 'Used the computer',
  plan: (count) => `Updated the plan${count > 1 ? ` ${count} times` : ''}`,
  task: (count) => `Updated your tasks ${count} times`,
  tool: (count) => `Used ${plural(count, 'tool')}`,
  edit: (count) => `Changed files ${count} times`,
  other: (count) => plural(count, 'other step'),
}

/**
 * The row for a group of steps: one step shows its own label, several show a count. A run in the
 * browser or on the computer says how long it took when the chat recorded it, as Duet's
 * "Used the cloud browser · 3 mins".
 */
export function stepGroupTitle(category: WorkStepCategory, steps: WorkStep[]): string {
  if (steps.length === 1) return steps[0]!.label
  const title = GROUP_TITLES[category](steps.length)
  if (category !== 'browser' && category !== 'computer') return title
  const span = spanLabel(steps[0]!.message.startedAtMs, steps.at(-1)!.message.completedAtMs)
  return span ? `${title} · ${span}` : title
}

function placeApprovals(runs: WorkRun[], approvals: AnsweredApproval[]): AnsweredApproval[] {
  const unplaced: AnsweredApproval[] = []
  for (const approval of approvals) {
    const pill: WorkPart = { kind: 'pill', pill: { kind: 'approval', key: `approval:${approval.key}`, approval } }
    let placed = false
    for (const run of runs) {
      const index = run.parts.findIndex((part) => part.kind === 'segment'
        ? part.segment.entries.some((entry) => entry.kind === 'steps' && entry.steps.some((step) => step.id === approval.itemId))
        : (part.pill.kind === 'failure' || part.pill.kind === 'declined') && part.pill.step.id === approval.itemId)
      if (index >= 0) {
        run.parts.splice(index, 0, pill)
        placed = true
        break
      }
    }
    if (placed) continue
    const sameTurn = runs.filter((run) => run.turnId && run.turnId === approval.turnId).at(-1)
    if (sameTurn) sameTurn.parts.push(pill)
    else unplaced.push(approval)
  }
  return unplaced
}

export function buildFoldedConversation(input: FoldedConversationInput): FoldedConversation {
  const { messages, shownIds, pendingQuestionMessageIds } = input
  const isShown = (message: UiMessage) => !shownIds || shownIds.has(message.id)
  const lastTurnId = [...messages].reverse().find((message) => message.turnId)?.turnId ?? null
  const liveTurnId = input.isTurnInProgress ? lastTurnId : null
  const answerIds = findAnswerIds(messages, liveTurnId)
  const durationByTurn = new Map<string, string>()

  const rows: UiMessage[] = []
  const runs: WorkRun[] = []
  let current: { turnId: string | null; turnIndex: number | undefined; items: Folded[] } | null = null

  const flush = () => {
    if (!current || current.items.length === 0) {
      current = null
      return
    }
    const first = current.items[0]!
    const firstId = first.kind === 'step' ? first.step.id : first.kind === 'pill' ? first.pill.key : first.message.id
    const key = `work:${firstId}`
    runs.push({ key, turnId: current.turnId, turnIndex: current.turnIndex, parts: [], live: false })
    // Parts are built after durations are known; keep the items on the side.
    pendingItems.set(key, current.items)
    rows.push({ id: key, role: 'system', text: '', messageType: WORK_LOG_MESSAGE_TYPE, turnId: current.turnId ?? undefined, turnIndex: current.turnIndex })
    current = null
  }
  const pendingItems = new Map<string, Folded[]>()
  const fold = (message: UiMessage, item: Folded) => {
    const turnId = message.turnId ?? null
    if (current && current.turnId !== turnId && turnId !== null && current.turnId !== null) flush()
    if (!current) current = { turnId, turnIndex: message.turnIndex, items: [] }
    if (current.turnId === null && turnId !== null) {
      current.turnId = turnId
      current.turnIndex = message.turnIndex
    }
    current.items.push(item)
  }
  const standalone = (message: UiMessage) => {
    flush()
    rows.push(message)
  }

  const toolRows: UiMessage[] = []
  // A failure the chat recovered from by trying again is history, not news: it folds into the log.
  const recovered = recoveredFailureIds(messages)
  for (const message of messages) {
    // A chat's task bookkeeping is part of its work: a step, or a pill when it failed for good.
    if (message.todoTool && isTaskBookkeeping(message.todoTool) && !recovered.has(message.id)) {
      const step = taskCallStep(message)
      fold(message, step.status === 'failed' ? { kind: 'pill', pill: { kind: 'failure', key: `failure:${message.id}`, step } } : { kind: 'step', step })
      continue
    }
    // A task a chat added or started, and a card it posted, show as rows after the reply.
    if (message.todoTool || message.inboxPost) {
      if (recovered.has(message.id)) fold(message, { kind: 'step', step: retriedCallStep(message) })
      else toolRows.push(message)
      continue
    }
    // Plan updates show as the plan pill and in the chat details, not as steps; loading a tool and the retired automation_update are no step at all.
    if (message.planUpdate || (message.toolCall && (toolCategory(message) === 'plan' || isPlumbingCall(message)))) continue
    if (message.messageType === 'worked') {
      if (message.turnId) durationByTurn.set(message.turnId, message.text.trim())
      continue
    }
    if (HIDDEN_TYPES.has(message.messageType ?? '')) continue
    // Where the chat condensed is a quiet line of its own between replies, once however it was marked.
    if (message.messageType === 'contextCompaction') {
      if (!isShown(message)) continue
      flush()
      if (rows.at(-1)?.messageType !== 'contextCompaction') rows.push(message)
      continue
    }
    if (message.role === 'user') {
      if (isShown(message)) standalone(message)
      continue
    }
    if (message.mcpApp || message.messageType === 'turnDiff' || message.reviewChanges) {
      if (isShown(message)) standalone(message)
      continue
    }
    if (message.asyncQuestions?.length) {
      if (pendingQuestionMessageIds.has(message.id)) continue
      fold(message, { kind: 'pill', pill: { kind: 'question', key: `question:${message.id}`, topic: questionTopic(message), message } })
      continue
    }
    if (message.role === 'assistant') {
      // NO_REPLY never shows, as an answer or along the way, nor while the live reply may still become it.
      if (isSilentReply(message.text) || (message.turnId === liveTurnId && mayBeSilentReply(message.text))) continue
      if (answerIds.has(message.id)) {
        if (isShown(message)) standalone(message)
      } else {
        fold(message, { kind: 'narration', message })
      }
      continue
    }
    if (message.askedQuestions) {
      if (message.askedQuestions.status === 'waiting') continue
      fold(message, { kind: 'pill', pill: { kind: 'question', key: `question:${message.id}`, topic: questionTopic(message), message } })
      continue
    }
    if (message.subAgentActivity) {
      fold(message, { kind: 'helper', message })
      continue
    }
    const step = workStepFor(message)
    if (!step) continue
    if (step.status === 'failed' && isShown(message) && message.toolCall?.tone !== 'warning' && !recovered.has(message.id)) {
      fold(message, { kind: 'pill', pill: { kind: 'failure', key: `failure:${message.id}`, step } })
    } else if (step.status === 'declined') {
      fold(message, { kind: 'pill', pill: { kind: 'declined', key: `declined:${message.id}`, step } })
    } else {
      fold(message, { kind: 'step', step })
    }
  }
  flush()

  const firstRunOfTurn = new Set<string>()
  const seenTurns = new Set<string>()
  for (const run of runs) {
    if (run.turnId && !seenTurns.has(run.turnId)) {
      seenTurns.add(run.turnId)
      firstRunOfTurn.add(run.key)
    }
  }
  for (const run of runs) {
    const duration = run.turnId && firstRunOfTurn.has(run.key) ? durationByTurn.get(run.turnId) ?? '' : ''
    run.parts = buildParts(run.key, pendingItems.get(run.key) ?? [], duration)
  }

  const lastRun = runs.at(-1)
  if (lastRun && input.isTurnInProgress) {
    const lastRunRow = rows.findIndex((row) => row.id === lastRun.key)
    const userAfter = rows.slice(lastRunRow + 1).some((row) => row.role === 'user')
    lastRun.live = !userAfter
  }

  const unplacedApprovals = placeApprovals(runs, input.answeredApprovals)
  return { rows: withToolRows(rows, toolRows), runs: new Map(runs.map((run) => [run.key, run])), unplacedApprovals }
}

/**
 * Whether [Task] notes bring the user news that stays in the feed as a card: a task's reply, or
 * the error its chat stopped with. A note that only says a task was marked done or deleted
 * doesn't.
 */
function notesWithNews(text: string): boolean {
  return parseChatMail(text).some((part) => part.kind === 'task'
    && (part.note.event === 'failed' || (part.note.event === 'finished' && part.note.excerpt !== '')))
}

/**
 * The conversation without the replies to [Task] notes that said nothing: a chat answers a note
 * that brings nothing the user needs with only NO_REPLY (silentReplies.ts), which the folded
 * conversation never shows, or now and then with no words at all, and the feed then drops that
 * reply's work. The notes stay as cards when they bring news (notesWithNews), as Duet shows a
 * task's result in its channel; notes that only say a task was marked done or deleted leave with
 * the reply. A reply that wrote anything else, posted a card, added or started a task, changed
 * files or hit a failure, a question or an approval stays, as does the reply still running
 * (`liveTurnId`).
 */
export function withoutSilentNoteReplies(folded: FoldedConversation, liveTurnId: string | null): FoldedConversation {
  const rowsByTurn = new Map<string, UiMessage[]>()
  for (const row of folded.rows) {
    if (row.turnId) rowsByTurn.set(row.turnId, [...rowsByTurn.get(row.turnId) ?? [], row])
  }
  const silent = new Set<string>()
  const cards = new Set<string>()
  for (const [turnId, [first, ...rest]] of rowsByTurn) {
    if (turnId === liveTurnId || first?.role !== 'user' || !isTaskNotesOnly(first.text)) continue
    const quiet = rest.every((row) => row.messageType === WORK_LOG_MESSAGE_TYPE
      && !(folded.runs.get(row.id)?.parts.some((part) => part.kind === 'pill') ?? true))
    if (!quiet) continue
    silent.add(turnId)
    if (notesWithNews(first.text)) cards.add(first.id)
  }
  if (silent.size === 0) return folded
  return { ...folded, rows: folded.rows.filter((row) => !row.turnId || !silent.has(row.turnId) || cards.has(row.id)) }
}

/** A task one reply added that its Undo can take back: added anew, and not queued for a chat to start. */
function undoableAdd(call: UiTodoToolCall | undefined): boolean {
  return call?.action === 'add' && call.status === 'completed' && !call.duplicate && !call.queued
}

/**
 * The tasks each reply added, as one row (its first add's) that carries them all (`added`), so the
 * conversation shows one compact line with one Undo rather than a row per task. Starts, queued
 * tasks and cards keep their own rows.
 */
function withAddsTogether(calls: UiMessage[]): UiMessage[] {
  const byReply = new Map<string, UiMessage[]>()
  const reply = (call: UiMessage) => call.turnId ?? call.id
  for (const call of calls) {
    if (undoableAdd(call.todoTool)) byReply.set(reply(call), [...byReply.get(reply(call)) ?? [], call])
  }
  return calls.flatMap((call): UiMessage[] => {
    const adds = byReply.get(reply(call))
    if (!call.todoTool || !adds || !undoableAdd(call.todoTool)) return [call]
    return adds[0] === call ? [{ ...call, todoTool: { ...call.todoTool, added: adds.flatMap((add) => add.todoTool ? [add.todoTool] : []) } }] : []
  })
}

/** Puts each to-do or inbox tool call after its turn's last row (its reply), before the turn's changes card. */
function withToolRows(rows: UiMessage[], toolCalls: UiMessage[]): UiMessage[] {
  if (toolCalls.length === 0) return rows
  const calls = withAddsTogether(toolCalls)
  const result = [...rows]
  for (const call of calls) {
    let index = -1
    result.forEach((row, rowIndex) => {
      if (row.turnId && row.turnId === call.turnId && row.messageType !== 'turnDiff') index = rowIndex
    })
    if (index < 0) result.push(call)
    else result.splice(index + 1, 0, call)
  }
  return result
}

/** Running steps of the turn in progress, newest first. */
function runningSteps(messages: UiMessage[]): WorkStep[] {
  const steps: WorkStep[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.commandExecution?.status !== 'inProgress' && message.toolCall?.status !== 'inProgress') continue
    const step = workStepFor(message)
    if (step) steps.push(step)
  }
  return steps
}

const OVERLAY_LABELS: Record<string, string> = {
  Thinking: 'Thinking it through',
  'Writing response': 'Writing a reply',
  'Running command': 'Running a command',
}

/** The item a message came from, as the server sent it; null when the message keeps none. */
function sourceItem(message: UiMessage): Record<string, unknown> | null {
  if (!message.rawPayload) return null
  try {
    const item: unknown = JSON.parse(message.rawPayload)
    return item !== null && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * What a running command or tool is doing, as the Chats list says it (liveSteps.ts): Claude's
 * description of a command ("Running the test suite"), or what a tool does ("Searching Gmail",
 * "Posting a card"); never the command's text or the tool's own name.
 */
function plainRunningStep(message: UiMessage): string | null {
  const item = sourceItem(message) ?? (message.commandExecution ? { type: 'commandExecution', description: message.commandExecution.description ?? '' } : null)
  return item ? itemStep(item) : null
}

/**
 * The live activity pill: what the newest running step is doing, in the words the Chats list
 * uses for it, else what the turn reports ("Thinking it through").
 */
export function liveActivityLabel(turnMessages: UiMessage[], overlayLabel: string): string {
  const activeHelpers = turnMessages.filter((message) => message.subAgentActivity?.status === 'active')
  const newestRunning = [...turnMessages].reverse().find((message) =>
    message.commandExecution?.status === 'inProgress'
    || message.toolCall?.status === 'inProgress'
    || message.subAgentActivity?.status === 'active')
  if (newestRunning?.subAgentActivity) return `Waiting for ${plural(activeHelpers.length, 'helper')}`
  const step = runningSteps(turnMessages)[0]
  if (step) {
    if (step.category === 'command') return plainRunningStep(step.message) ?? 'Running a command'
    if (step.category === 'web') return isUrl(step.message.toolCall?.detail ?? '') ? 'Reading a page' : 'Searching the web'
    if (step.category === 'tool') return channelsCallLabel(step.message, true) || plainRunningStep(step.message) || WORKING_STEP
    if (step.category === 'task') return step.label
    // Browser and computer steps say what they are doing: "Opening trip.com", "Checking the pairing screen".
    return step.label
  }
  const trimmed = overlayLabel.trim()
  return OVERLAY_LABELS[trimmed] ?? (trimmed || 'Thinking it through')
}

/**
 * A pill's words: a question's topic, or the step that failed or was declined, as plain words. A
 * command says Claude's description of it; without one, just "a command": its text, spliced into
 * a sentence, read as "Ran for run in 1 2 3". The step's sheet shows the command.
 */
export function workPillLabel(pill: WorkPill): string {
  if (pill.kind === 'question') return `Asked · ${pill.topic}`
  if (pill.kind === 'approval') return ''
  const step = pill.step
  if (step.category !== 'command') return pill.kind === 'declined' ? `Declined · ${step.label}` : step.label
  const description = step.message.commandExecution?.description?.trim() ?? ''
  if (pill.kind === 'declined') return `Declined · ${description || 'a command'}`
  return description || 'Ran a command'
}

/** "Created heat-pump.md", "Created 2 files", "Edited notes.md": what a turn's file changes did, as a step says it. */
export function fileChangesLabel(changes: Pick<ReviewChangesData, 'files' | 'fileCount'>): string {
  const verb = changes.files.length > 0 && changes.files.every((file) => file.kind === 'add') ? 'Created' : 'Edited'
  const [only] = changes.files
  return changes.fileCount === 1 && only ? `${verb} ${baseName(only.path)}` : `${verb} ${plural(changes.fileCount, 'file')}`
}

/** A changes card as a work log step: its label, and its files with their lines in the step's sheet. */
function fileChangesStep(row: UiMessage, changes: ReviewChangesData): WorkStep {
  const what = { add: 'added', delete: 'deleted', update: 'changed' } as const
  const lines = changes.files.map((file) => `${file.path}: ${what[file.kind]}, +${String(file.additions)} −${String(file.deletions)}`)
  return { id: row.id, category: 'edit', label: fileChangesLabel(changes), code: false, status: 'done', message: { ...row, text: lines.join('\n') } }
}

/** A run with `step` added at its end: in its last segment, or a new one after a closing pill. */
function withStepAtEnd(run: WorkRun, step: WorkStep): WorkRun {
  const parts = [...run.parts]
  const last = parts.at(-1)
  if (last?.kind === 'segment') {
    const { segment } = last
    const entries = [...segment.entries]
    const lastEntry = entries.at(-1)
    if (lastEntry?.kind === 'steps' && lastEntry.category === step.category) entries[entries.length - 1] = { ...lastEntry, steps: [...lastEntry.steps, step] }
    else entries.push({ kind: 'steps', key: step.id, category: step.category, steps: [step] })
    parts[parts.length - 1] = { kind: 'segment', segment: { ...segment, entries, steps: segment.steps + 1 } }
  } else {
    parts.push({ kind: 'segment', segment: toSegment(`${run.key}:${step.id}`, [{ kind: 'step', step }], '') })
  }
  return { ...run, parts }
}

/**
 * The conversation with the changes cards `changeIds` folded into their turns' work logs, each as
 * one step ("Created heat-pump.md") at the end of its turn's last log, or in a log of its own before
 * the turn's reply when the turn has none. A task's chat folds the cards whose files all show as
 * Made cards under the same reply (madeFiles.ts changesShownAsMade), which would only repeat them.
 */
export function foldChangesIntoWorkLog(folded: FoldedConversation, changeIds: ReadonlySet<string>): FoldedConversation {
  if (changeIds.size === 0) return folded
  const runs = new Map(folded.runs)
  let rows = [...folded.rows]
  for (const row of folded.rows) {
    if (!changeIds.has(row.id) || row.messageType !== 'turnDiff' || !row.reviewChanges) continue
    const step = fileChangesStep(row, row.reviewChanges)
    rows = rows.filter((entry) => entry.id !== row.id)
    const turnRun = [...runs.values()].filter((run) => run.turnId !== null && run.turnId === row.turnId).at(-1)
    if (turnRun) {
      runs.set(turnRun.key, withStepAtEnd(turnRun, step))
      continue
    }
    const key = `work:${row.id}`
    runs.set(key, { key, turnId: row.turnId ?? null, turnIndex: row.turnIndex, live: false, parts: [{ kind: 'segment', segment: toSegment(`${key}:${step.id}`, [{ kind: 'step', step }], '') }] })
    const answerIndex = rows.findIndex((entry) => entry.turnId === row.turnId && entry.role === 'assistant')
    const at = answerIndex >= 0 ? answerIndex : rows.length
    rows.splice(at, 0, { id: key, role: 'system', text: '', messageType: WORK_LOG_MESSAGE_TYPE, turnId: row.turnId, turnIndex: row.turnIndex })
  }
  return { ...folded, rows, runs }
}
