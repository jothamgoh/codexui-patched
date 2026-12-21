import type { TodoComment, TodoItem, TodoLink, TodoResource, TodoStep } from '../api/chatTasks'
import type { Channel } from '../types/channels'
import type { TaskState } from './taskStates'
import { daysFromNow, formatDay, formatDayTime, formatWhen } from './relativeTime'
import { chatPageHref } from './taskLinks'

/**
 * The rules behind the Tasks list, kept free of Vue so the tests can load them: which chat is a
 * task's own, and how to-dos are dated and ordered.
 */

// --- Due dates -----------------------------------------------------------------

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 24 * 60 * 60 * 1000

/** The local calendar day as a whole number, so two dates compare by day whatever their time. */
function localDay(date: Date): number {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS)
}

/** The date a to-do is due, as the row shows it: "Today", "Tomorrow", "Sun 13 Dec", or "Overdue". */
export type TodoDue = {
  label: string
  overdue: boolean
  /** Days from today: negative when overdue. */
  inDays: number
}

export function todoDue(dueAtIso: string | null | undefined, now: Date): TodoDue | null {
  const time = Date.parse(dueAtIso ?? '')
  if (!Number.isFinite(time)) return null
  const due = new Date(time)
  const inDays = localDay(due) - localDay(now)
  if (inDays < 0) return { label: 'Overdue', overdue: true, inDays }
  if (inDays === 0) return { label: 'Today', overdue: false, inDays }
  if (inDays === 1) return { label: 'Tomorrow', overdue: false, inDays }
  return { label: dueDateLabel(due, now), overdue: false, inDays }
}

/** "Sun 13 Dec", with the year when it is not this year's. */
export function dueDateLabel(due: Date, now: Date): string {
  return formatDay(due, { nowMs: now.getTime() })
}

/**
 * A task's due date as its page says it, under "Noticed": "Due today", "Due tomorrow", "Due Thu 17
 * Dec", or "Was due Mon 14 Dec" once it has passed. Null when none is set, and on a done task, which
 * is past caring.
 */
export function taskDueLine(todo: Pick<TodoItem, 'dueAtIso' | 'completedAtIso'>, now: Date): { text: string; overdue: boolean } | null {
  const due = todo.completedAtIso ? null : todoDue(todo.dueAtIso, now)
  if (!due) return null
  if (due.overdue) return { text: `Was due ${dueDateLabel(new Date(Date.parse(todo.dueAtIso ?? '')), now)}`, overdue: true }
  if (due.inDays <= 1) return { text: `Due ${due.label.toLocaleLowerCase()}`, overdue: false }
  return { text: `Due ${due.label}`, overdue: false }
}

/** The quick dates offered when adding or editing a to-do; "Pick a date" uses the date field. */
export type DueChoice = 'today' | 'tomorrow' | 'weekend' | 'none'

/** A day at local noon, which stays on the same date in any nearby time zone. */
function localNoon(year: number, month: number, day: number): string {
  return new Date(year, month, day, 12, 0, 0, 0).toISOString()
}

/** The Saturday this chip means: this week's, or next week's from Saturday on. */
function weekendDay(now: Date): Date {
  const daysToSaturday = (6 - now.getDay() + 7) % 7
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + (daysToSaturday === 0 ? 7 : daysToSaturday))
}

/** "This weekend" on a weekday; from Saturday on, the chip means the weekend after. */
export function weekendChoiceLabel(now: Date): string {
  return now.getDay() === 6 || now.getDay() === 0 ? 'Next weekend' : 'This weekend'
}

export function dueFromChoice(choice: DueChoice, now: Date): string | null {
  if (choice === 'none') return null
  const day = choice === 'today' ? now
    : choice === 'tomorrow' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      : weekendDay(now)
  return localNoon(day.getFullYear(), day.getMonth(), day.getDate())
}

/** A `<input type="date">` value ("2026-12-13") as a due time, or null when it is not a date. */
export function dueFromDateInput(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value.trim())
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])]
  const date = new Date(year, month, day)
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null
  return localNoon(year, month, day)
}

/** The date field's value for a due time: its local date as "YYYY-MM-DD", or ''. */
export function dateInputValue(dueAtIso: string | null | undefined): string {
  const time = Date.parse(dueAtIso ?? '')
  if (!Number.isFinite(time)) return ''
  const date = new Date(time)
  const pad = (value: number) => value.toString().padStart(2, '0')
  return `${date.getFullYear().toString()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Which quick date a due time matches, so its chip shows as chosen; 'picked' for any other date. */
export function dueChoiceFor(dueAtIso: string | null | undefined, now: Date): DueChoice | 'picked' {
  if (!dueAtIso) return 'none'
  const time = Date.parse(dueAtIso)
  if (!Number.isFinite(time)) return 'none'
  const day = localDay(new Date(time))
  for (const choice of ['today', 'tomorrow', 'weekend'] as const) {
    if (localDay(new Date(dueFromChoice(choice, now)!)) === day) return choice
  }
  return 'picked'
}

// --- To-dos ----------------------------------------------------------------------

function timeOrZero(iso: string | null | undefined): number {
  const time = Date.parse(iso ?? '')
  return Number.isFinite(time) ? time : 0
}

/**
 * The To do group's order: dated to-dos first, soonest due first (so overdue ones lead), then
 * undated ones; newest first within each. A checklist is due when its next item is
 * (effectiveDueAtIso).
 */
export function sortOpenTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort((left, right) => {
    const leftDue = Date.parse(effectiveDueAtIso(left) ?? '')
    const rightDue = Date.parse(effectiveDueAtIso(right) ?? '')
    const leftDated = Number.isFinite(leftDue)
    const rightDated = Number.isFinite(rightDue)
    if (leftDated !== rightDated) return leftDated ? -1 : 1
    if (leftDated && rightDated && leftDue !== rightDue) return leftDue - rightDue
    return timeOrZero(right.createdAtIso) - timeOrZero(left.createdAtIso)
  })
}

/**
 * A to-do with a brief from the chat that suggested or started it, rather than one Jo jotted down
 * or a chat wrote down as his own (userDoes). Once started, its chat runs it to the end: the chat
 * finishes it when the work is complete, approving a review that chat posts marks it done, and Jo
 * writing into the chat after it is done opens it again. Jo's own to-dos are ticked off by him, or
 * by a chat he asks.
 */
export function isSuggestedTodo(todo: Pick<TodoItem, 'suggestedByThreadId'> & Partial<Pick<TodoItem, 'userDoes'>>): boolean {
  return Boolean(todo.suggestedByThreadId) && !todo.userDoes
}

/**
 * The word before a task page's time, as Duet's "Noticed 8:24 AM": "Started" for work the user
 * asked a chat for and that chat does itself (runHere), "Noticed" for a chat's idea, "Added" for
 * the user's own to-do.
 */
export function taskCreatedWord(todo: Pick<TodoItem, 'suggestedByThreadId'> & Partial<Pick<TodoItem, 'userDoes' | 'runHere'>>): 'Started' | 'Noticed' | 'Added' {
  if (todo.runHere) return 'Started'
  return isSuggestedTodo(todo) ? 'Noticed' : 'Added'
}

// --- Checklists ------------------------------------------------------------------

/**
 * Whether a to-do's steps are Jo's own checklist, which he ticks on its page, rather than what a
 * chat does or would do: a to-do of his (one he wrote down, or a chat wrote down for him) that no
 * chat runs or has queued. Started, the same steps become what its chat is doing.
 */
export function stepsAreChecklist(todo: Pick<TodoItem, 'threadId' | 'suggestedByThreadId'> & Partial<Pick<TodoItem, 'userDoes' | 'queued'>>): boolean {
  return !todo.threadId && !todo.queued && !isSuggestedTodo(todo)
}

/** An item still open on a checklist: not ticked off, nor skipped. */
function isOpenStep(step: Pick<TodoStep, 'status'>): boolean {
  return step.status === 'todo' || step.status === 'doing'
}

/** The item to do next: the open item due soonest, else the first open one; null once none is open. */
export function nextChecklistItem(steps: readonly TodoStep[]): TodoStep | null {
  const open = steps.filter(isOpenStep)
  const dated = open.filter((step) => Number.isFinite(Date.parse(step.dueAtIso ?? '')))
  if (dated.length === 0) return open[0] ?? null
  return dated.reduce((soonest, step) => (Date.parse(step.dueAtIso ?? '') < Date.parse(soonest.dueAtIso ?? '') ? step : soonest))
}

/** How far a checklist has got: its items ticked off (or skipped) of all of them, and the next one. */
export type ChecklistProgress = { done: number; total: number; next: TodoStep | null }

export function checklistProgress(steps: readonly TodoStep[]): ChecklistProgress {
  return { done: steps.filter((step) => !isOpenStep(step)).length, total: steps.length, next: nextChecklistItem(steps) }
}

/**
 * When a to-do is due, as its row, its place on the list and the morning brief take it: for a
 * checklist, the soonest of its own date and its open items' dates, so an item coming due brings it
 * up by itself; for any other to-do, its own date.
 */
export function effectiveDueAtIso(todo: Pick<TodoItem, 'dueAtIso' | 'threadId' | 'suggestedByThreadId'> & Partial<Pick<TodoItem, 'steps' | 'userDoes' | 'queued'>>): string | null {
  if (!todo.steps?.length || !stepsAreChecklist(todo)) return todo.dueAtIso
  const dates = [todo.dueAtIso, ...todo.steps.filter(isOpenStep).map((step) => step.dueAtIso)]
    .filter((iso): iso is string => Number.isFinite(Date.parse(iso ?? '')))
  if (dates.length === 0) return null
  return dates.reduce((soonest, iso) => (Date.parse(iso) < Date.parse(soonest) ? iso : soonest))
}

/**
 * The task whose own chat this is: the chat it was started as, whether it is working, waiting for
 * review or done. A chat that took a task on itself among its other work (runHere) is no task's
 * own chat. Null for every other chat.
 */
export function taskOfChat<T extends Pick<TodoItem, 'threadId' | 'runHere'>>(threadId: string, todos: readonly T[]): T | null {
  return threadId ? todos.find((todo) => todo.threadId === threadId && !todo.runHere) ?? null : null
}

/**
 * The task this chat was the own chat of before the task moved to another model (earlierChats),
 * and so the chat it moved to now; null for every other chat.
 */
export function taskOfEarlierChat<T extends Pick<TodoItem, 'earlierChats'>>(threadId: string, todos: readonly T[]): T | null {
  return threadId ? todos.find((todo) => todo.earlierChats?.some((chat) => chat.threadId === threadId)) ?? null : null
}

/**
 * The task's chat before this one, to read from its "Earlier chat" line: the one it moved from to
 * this chat, or for its current chat, the last one it moved from. Null for its first.
 */
export function chatBeforeInTask(todo: Pick<TodoItem, 'threadId' | 'earlierChats'>, threadId: string): string | null {
  const chats = [...(todo.earlierChats ?? []).map((chat) => chat.threadId), ...(todo.threadId ? [todo.threadId] : [])]
  const index = chats.indexOf(threadId)
  return index > 0 ? chats[index - 1] ?? null : null
}

/**
 * Every task's own chat (taskOfChat), whatever its task's state, and the chats a task ran in before
 * it moved to another model: they live in their task, never in Chats.
 */
export function taskChatIds(todos: readonly Pick<TodoItem, 'threadId' | 'runHere' | 'earlierChats'>[]): Set<string> {
  return new Set(todos.flatMap((todo) => [
    ...(todo.threadId && !todo.runHere ? [todo.threadId] : []),
    ...(todo.earlierChats ?? []).map((chat) => chat.threadId),
  ]))
}

/** A chat's name in a brief: its title, cut short when a chat never got a short one. */
const BRIEF_CHAT_NAME_LENGTH = 60

/** How a link reads in a message: a chat as an in-app link, anything else as itself. */
function linkMarkdown(link: TodoLink, label: string): string {
  const short = label.length > BRIEF_CHAT_NAME_LENGTH ? `${label.slice(0, BRIEF_CHAT_NAME_LENGTH - 1).trimEnd()}…` : label
  const name = short.replace(/([\\[\]])/gu, '\\$1')
  return link.kind === 'chat' ? `[${name || 'chat'}](${chatPageHref(link.target)})` : link.target
}

type TodoBrief = Pick<TodoItem, 'text' | 'note'> & Partial<Pick<TodoItem, 'suggestedByThreadId' | 'steps' | 'updates' | 'resources' | 'instructions' | 'comments'>>

/** The head of a brief's known facts: its decisions and updates, each with its source. */
export const KNOWN_HEAD = "What's known so far:"

/**
 * A task's brief in its two parts. `shown` is what the user reads on the task's page, and may edit
 * before starting it from there, as Duet's tasks carry it: its text and note, what's known so far
 * (its decisions and updates, each with its source), the user's own comments, its steps, and its
 * resources.
 * `told` is for its chat only: the instructions the chat that wrote the task left, then how a chat
 * runs a task to the end. A task started as a chat of its own is work Claude does for the user,
 * whoever wrote it down, so every brief ends with how its chat finishes it.
 */
export type TodoBriefParts = { shown: string; told: string }

/**
 * How a brief is told beyond the task itself. `retitle`: the task's title is the user's own words as
 * they typed them in Tasks' composer, so its chat gives it a short title first.
 */
export type TodoBriefOptions = { retitle?: boolean }

/** The chats a brief links to: the one that suggested it, and those in its updates and resources. */
export function linkedChatIds(todo: Pick<TodoItem, 'suggestedByThreadId' | 'resources' | 'updates'>): string[] {
  const ids = [
    todo.suggestedByThreadId ?? '',
    ...todo.resources.map((resource) => resource.link.kind === 'chat' ? resource.link.target : ''),
    ...todo.updates.map((update) => update.link?.kind === 'chat' ? update.link.target : ''),
  ]
  return [...new Set(ids.filter(Boolean))]
}

/**
 * The first message of a chat started from a to-do: its whole brief, the user's part and then its
 * chat's, so the chat picks up where the suggestion left off. A plain to-do is its text, then its
 * note, then how its chat runs it. `chatTitle` names the chats the brief links to.
 */
export function todoChatMessage(todo: TodoBrief, chatTitle: (threadId: string) => string = () => '', options: TodoBriefOptions = {}): string {
  const { shown, told } = todoBriefParts(todo, chatTitle, options)
  return told ? `${shown}\n\n${told}` : shown
}

/** A task's brief, as the user reads it and as only its chat is told it (TodoBriefParts). */
export function todoBriefParts(todo: TodoBrief, chatTitle: (threadId: string) => string = () => '', options: TodoBriefOptions = {}): TodoBriefParts {
  const text = todo.text.trim()
  const note = (todo.note ?? '').trim()
  const parts = [note && note !== text ? `${text}\n\n${note}` : text]
  const steps = todo.steps ?? []
  const updates = todo.updates ?? []
  const comments = todo.comments ?? []
  const resources = todoResources(todo)
  // What's known first, with where each fact came from, so the chat builds on it rather than redoing it.
  if (updates.length > 0) {
    parts.push([KNOWN_HEAD, ...updates.map((update) => {
      const source = update.source ? ` · ${update.source}` : ''
      const link = update.link ? ` (${linkMarkdown(update.link, update.link.kind === 'chat' ? chatTitle(update.link.target) : '')})` : ''
      return `- ${update.text}${source}${link}`
    })].join('\n'))
  }
  if (comments.length > 0) parts.push(['Comments:', ...commentLines(comments)].join('\n'))
  if (steps.length > 0) parts.push(['Suggested steps:', ...steps.map((step, index) => `${(index + 1).toString()}. ${step.text}${briefStepNote(step)}`)].join('\n'))
  if (resources.length > 0) {
    parts.push(['Resources:', ...resources.map((resource) => {
      const label = resource.label ?? (resource.link.kind === 'chat' ? chatTitle(resource.link.target) : '')
      if (resource.link.kind === 'chat') return `- ${linkMarkdown(resource.link, label)}${resource.detail ? ` (${resource.detail})` : ''}`
      return `- ${label ? `${label}: ` : ''}${resource.link.target}`
    })].join('\n'))
  }
  const instructions = (todo.instructions ?? '').trim()
  const told = [instructions ? `Instructions:\n${instructions}` : '', options.retitle ? TASK_BRIEF_RETITLE : '', TASK_BRIEF_LIFECYCLE].filter(Boolean)
  return { shown: parts.join('\n\n'), told: told.join('\n\n') }
}

/**
 * The user's comments as a brief lists them, one line each with when it was written: "- Only
 * Madarao, I'm not going to Nozawa (Mon 14 Dec, 9:14 AM)". A repeat's run lists those since the
 * last run the same way.
 */
export function commentLines(comments: readonly Pick<TodoComment, 'text' | 'atIso'>[]): string[] {
  return comments.map((comment) => {
    const when = formatDayTime(comment.atIso)
    return `- ${comment.text.replace(/\s+/gu, ' ').trim()}${when ? ` (${when})` : ''}`
  })
}

/**
 * What a brief adds after a step's words: the date a checklist item is due by, and that it is done
 * or skipped already, as when the user ticked part of their checklist before starting it: " (done)",
 * " (due Sun 20 Dec)". '' for a step still to do with no date.
 */
function briefStepNote(step: Pick<TodoStep, 'status' | 'dueAtIso'>): string {
  const notes = [
    step.status === 'done' || step.status === 'skipped' ? step.status : '',
    step.dueAtIso ? `due ${formatDay(step.dueAtIso)}` : '',
  ].filter(Boolean)
  return notes.length > 0 ? ` (${notes.join(', ')})` : ''
}

/**
 * For a task typed in Tasks' composer, whose title is the user's words as they typed them: its chat
 * gives it a short title in its first reply, as Duet titles what you type, with a note and steps,
 * so its page reads like Duet's within that reply. Their words stay in the brief, which the chat keeps.
 */
export const TASK_BRIEF_RETITLE = 'The title above is the user\'s own words, as they typed them. In your first reply, give the task a short title with todo_update update text: their outcome as one plain action, such as "Make a beach day packing list"; in the same call, give it a note (why it matters and your plan, written to them) and 2 to 5 steps, so its page reads as a brief. Their words stay here in the brief.'

/**
 * How a channel's chat or a task's names a file in its replies: by its name, since each file it
 * makes shows on the phone as a card under the reply; a folder path only crowds the reply. One
 * sentence, in both the channel instructions and the task brief.
 */
export const FILE_NAMES_RULE = 'In replies, name a file by its name alone, such as "heat-pump.md", and leave out its folder unless the user asks where it is: the files you make show as cards they can open.'

/**
 * How a chat adds to the user's list and says so, as Duet does: on its own judgment, curated, then
 * told in one line, and asking only when it must; dictated items as one checklist, and things weeks
 * away in a checklist with their dates. No number caps what it adds. In both the to-do tool's
 * instructions and the channel instructions, word for word.
 */
export const CURATE_RULE = "Act on your judgment, then tell: add what the user clearly needs, and ask first only for a real choice between options, for anything that spends, sends or can't be undone, or when you're unsure they want it at all. Lead your reply with what matters now and say in one line what you added, such as \"I added the 3 things due this week and a Japan checklist for the rest\"; never add what's already on their list. When the user lists items, add them, as one checklist if they serve one goal, and confirm in one line. Things weeks away go in a checklist with their dates, which brings each one up as it comes due."

/**
 * How a chat started as a task runs it to the end: the brief's last lines. Its replies give the
 * result itself: models echo what they are told about the list, so this says how to finish, not
 * what the user's list then shows.
 */
export const TASK_BRIEF_LIFECYCLE = [
  "This task is the user's, and you run it. Each time where it stands changes, set its headline with todo_update update: one line in their words on what you're doing, what you need from them, or what's ready.",
  "Comments are the user's own words from the task's page; where they differ from the note or steps, follow the comments.",
  "Build on what's known so far rather than redoing it; check a fact again only when it may have changed.",
  'Tick its steps with update as each starts and ends, a done one with a short result, and add decisions and updates as you go; your own steps, checks and follow-ups go there, not in new tasks.',
  "When the work is done, finish with todo_update complete (your own task needs no todoId) and a headline saying what's ready; a chore with nothing for them to see completes with review: false.",
  "If they must sign off on something that can't be undone, such as a draft to send or a purchase, also post a review card with inbox_post: approving it marks the task done.",
  "Reply with the result itself, as you would to someone reading on a phone: lead with it, give the real numbers and dates, and say what you didn't do and any step left for them, such as sending a draft.",
  FILE_NAMES_RULE,
  'Never describe the Tasks list, the task\'s state (Working, Ready for review, Done) or clearing it.',
].join(' ')

/** What a task page lists under Resources: the chat that suggested it first, then its own, each link once. */
export function todoResources(todo: Partial<Pick<TodoItem, 'suggestedByThreadId' | 'resources'>>): TodoResource[] {
  const own = todo.resources ?? []
  const suggestedBy = todo.suggestedByThreadId
  if (!suggestedBy || own.some((resource) => resource.link.kind === 'chat' && resource.link.target === suggestedBy)) return own
  return [{ label: null, detail: null, link: { kind: 'chat', target: suggestedBy } }, ...own]
}

/**
 * When something on a task page happened, as a phrase that follows "Noticed" or "Added":
 * "8:24 AM" today, "yesterday 8:24 AM", "Tue 8:24 AM" within the week, else its day, "Tue 8 Dec"
 * (with the year when it is not this year's). '' for no time.
 */
export function taskTimeLabel(iso: string | null | undefined, now: Date): string {
  const days = daysFromNow(iso ?? '', now.getTime())
  if (days === null) return ''
  return Math.abs(days) < 7 ? formatWhen(iso ?? '', now.getTime()) : formatDay(iso ?? '', { nowMs: now.getTime() })
}

/** Whether a task's Resources list this chat (todoResources), so its page names the chat there alone. */
export function resourcesListChat(todo: Partial<Pick<TodoItem, 'suggestedByThreadId' | 'resources'>>, threadId: string): boolean {
  return todoResources(todo).some((resource) => resource.link.kind === 'chat' && resource.link.target === threadId)
}

/** A chat as a task's Resources show it: its name, its second line, and for a channel's chat that channel's tile. */
export type ChatResourceView = { title: string; detail: string; channel: Pick<Channel, 'icon' | 'color'> | null }

/**
 * A chat in a task's Resources. A channel's chat is that channel, as the channels drawer names it:
 * the channel's name over "Channel", on its icon's tile, whatever its chat is called and whatever
 * second line the chat that wrote the task gave it. Any other chat: its title over "Claude Code, 11
 * Dec" (chatResourceDetail). A name the chat that wrote the task gave (`label`) comes first.
 */
export function chatResourceView(
  resource: Pick<TodoResource, 'label' | 'detail'>,
  chat: { threadId: string; title: string; createdAtIso: string | null | undefined; channel: Pick<Channel, 'name' | 'icon' | 'color'> | null },
  now: Date,
): ChatResourceView {
  const { channel } = chat
  if (channel) return { title: resource.label ?? channel.name, detail: 'Channel', channel: { icon: channel.icon, color: channel.color } }
  return { title: resource.label ?? (chat.title || 'A chat'), detail: resource.detail ?? chatResourceDetail(chat.threadId, chat.createdAtIso, now), channel: null }
}

/** A chat as Resources names it under its title: "Claude Code, 11 Dec", "Codex, 11 Dec" or "OpenCode, 11 Dec". */
export function chatResourceDetail(threadId: string, createdAtIso: string | null | undefined, now: Date): string {
  const agent = threadId.startsWith('claude-') ? 'Claude Code' : threadId.startsWith('opencode-') ? 'OpenCode' : 'Codex'
  const time = Date.parse(createdAtIso ?? '')
  if (!Number.isFinite(time)) return agent
  const date = new Date(time)
  const day = `${date.getDate().toString()} ${MONTH_NAMES[date.getMonth()]}`
  return `${agent}, ${date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear().toString()}`}`
}

/**
 * The small glyph a link to a to-do carries in a reply: open; once started, its live state as its
 * Tasks row shows it (working, needs you, ready for review, idle, failed); done. `started` is a
 * started task whose live state isn't known here, as outside the app.
 */
export type TodoLinkState = 'open' | 'started' | 'working' | 'needs' | 'ready' | 'idle' | 'failed' | 'done' | 'missing'

/** A started task's live state (its Tasks row's, from useTaskStates) as its link's glyph; a chat at rest, paused or put off reads as idle. */
const LIVE_LINK_STATES: Readonly<Record<TaskState, TodoLinkState>> = {
  todo: 'open',
  suggested: 'open',
  queued: 'open',
  working: 'working',
  paused: 'idle',
  needs_input: 'needs',
  failed: 'failed',
  ready: 'ready',
  idle: 'idle',
  not_yet: 'idle',
  repeating: 'idle',
  done: 'done',
  note: 'idle',
}

export function todoLinkState(todo: Pick<TodoItem, 'threadId' | 'completedAtIso'> | null | undefined, live?: TaskState | null): TodoLinkState {
  if (!todo) return 'missing'
  if (todo.completedAtIso) return 'done'
  if (!todo.threadId) return 'open'
  return live ? LIVE_LINK_STATES[live] : 'started'
}

/** The ids that are new in `next`: to-dos a chat or another device added while the list was showing. */
export function arrivedTodoIds(previous: TodoItem[], next: TodoItem[]): string[] {
  const known = new Set(previous.map((todo) => todo.id))
  return next.filter((todo) => !known.has(todo.id)).map((todo) => todo.id)
}

// --- Search ----------------------------------------------------------------------

/** Lower case, without accents, single spaces: so "Café  Plan" finds "cafe plan". */
export function searchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase().replace(/\s+/gu, ' ').trim()
}

/** Every word of the query appears somewhere in the fields. An empty query matches everything. */
export function matchesSearch(query: string, fields: Array<string | null | undefined>): boolean {
  const words = searchText(query).split(' ').filter(Boolean)
  if (words.length === 0) return true
  const haystack = searchText(fields.filter(Boolean).join(' \n '))
  return words.every((word) => haystack.includes(word))
}
