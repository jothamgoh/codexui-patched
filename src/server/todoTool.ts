import { TODO_STEP_STATUSES, TODO_TOOL_NAME, todoPageHref, type TodoItem, type TodoMadeDraft, type TodoQueue, type TodoResource, type TodoUpdateDraft } from '../api/chatTasks'
import { EVERYTHING_CHANNEL_ID, type Channel } from '../types/channels'
import { channelOfChat } from '../utils/channelChats'
import { findChannel, isRootChannel, taskHome } from '../utils/channelTree'
import type { ReasoningEffort } from '../types/codex'
import { DEFAULT_HOME_TIME_ZONE } from '../types/schedules'
import { CHAT_MAIL_SEPARATOR } from '../utils/chatMail'
import { agentNameForThreadId } from '../utils/chatProvider'
import { shortenedNote, type Shortening } from '../utils/clipText'
import { CURATE_RULE, linkedChatIds, stepsAreChecklist, todoChatMessage } from '../utils/inboxTasks'
import { formatClock, formatDay, formatDayTime } from '../utils/relativeTime'
import { SILENT_REPLY } from '../utils/silentReplies'
import { todoMarkdownLink } from '../utils/taskLinks'
import { taskMessageText, type TaskMessageSender } from '../utils/taskMessages'
import { taskNoteTitle } from '../utils/taskNotes'
import type { ChatRunsOn, StartedChat } from './proactiveChats'
import { chatStateLegend, chatStateWords, repeatingState, type TaskState } from '../utils/taskStates'
import { plainTaskProgress, type TaskProgress } from './taskFollower'
import { REPEAT_INPUT_SCHEMA, type RepeatSummary, type TaskRepeats } from './taskSchedules'
import { voiceRefusal } from './taskVoice'
import { parseHeadline, parseInstructions, parseMade, parseNewTodo, parseResources, parseTodoPatch, parseUpdates, sameMadeLink, type NewTodo, type TodoChange, type TodoStore, type TodoStorePatch } from './todoStore'

export const TODO_ACTIONS = ['add', 'list', 'complete', 'reopen', 'update', 'delete', 'start', 'message', 'repeat'] as const
export type TodoAction = (typeof TODO_ACTIONS)[number]

/** What every new task takes, from add or start. */
const NEW_TASK_FIELDS = ['text', 'note', 'instructions', 'userDoes', 'dueAtIso', 'cwd', 'steps', 'updates', 'resources', 'follow', 'separate', 'channel'] as const
/** What update writes on a task, and complete with it as it finishes the task. */
const CHANGE_FIELDS = ['text', 'note', 'instructions', 'headline', 'userDoes', 'dueAtIso', 'cwd', 'steps', 'updates', 'resources', 'made', 'follow'] as const
const QUEUE_FIELDS = ['queue', 'queueReason', 'reason'] as const

/**
 * The fields each action takes besides `action`. A call that gives any other is refused before
 * anything is saved (fieldRefusal), so nothing a chat wrote is ever dropped without a word.
 */
export const ACTION_FIELDS: Readonly<Record<TodoAction, readonly string[]>> = {
  list: ['channel'],
  add: [...NEW_TASK_FIELDS, 'headline', 'made', ...QUEUE_FIELDS],
  start: [...NEW_TASK_FIELDS, 'todoId', 'here'],
  update: ['todoId', ...CHANGE_FIELDS, ...QUEUE_FIELDS, 'notYet'],
  complete: ['todoId', ...CHANGE_FIELDS, 'review'],
  reopen: ['todoId'],
  delete: ['todoId'],
  message: ['todoId', 'message'],
  repeat: ['todoId', 'repeat'],
}
/** start with a todoId starts the task as it is: only these go with it. */
const START_BY_ID_FIELDS = ['todoId', 'here', 'instructions', 'follow', 'separate', 'channel'] as const

function isTodoAction(value: string): value is TodoAction {
  return (TODO_ACTIONS as readonly string[]).includes(value)
}

/** "a", "a and b", "a, b and c" (or "a, b or c"). */
function listed(words: readonly string[], last = 'and'): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1) ?? ''}`
}

/**
 * Why a call can't go ahead because it gives fields its action doesn't take, saying which actions
 * take them; '' when the action takes every field the call gives.
 */
export function fieldRefusal(action: TodoAction, args: Record<string, unknown>): string {
  const byId = action === 'start' && typeof args.todoId === 'string' && args.todoId.trim() !== ''
  const taken: readonly string[] = byId ? START_BY_ID_FIELDS : ACTION_FIELDS[action]
  // A field left null is no field: some models send null for every field they don't use.
  const extra = Object.keys(args).filter((key) => key !== 'action' && args[key] !== undefined && args[key] !== null && !taken.includes(key))
  if (extra.length === 0) return ''
  const elsewhere = extra.flatMap((field) => {
    const actions = TODO_ACTIONS.filter((other) => other !== action && ACTION_FIELDS[other].includes(field))
    return actions.length > 0 ? [`${field} goes with ${listed(actions, 'or')}`] : []
  })
  const hint = byId
    ? 'To change the task, update it first, then start it.'
    : elsewhere.length > 0 ? `${elsewhere.join('; ')}.` : ''
  const takes = taken.length > 0 ? `It takes ${listed(taken)}.` : 'It takes no other fields.'
  return [`Nothing was saved: ${action}${byId ? ' with a todoId' : ''} doesn't take ${listed(extra)}.`, takes, hint].filter(Boolean).join(' ')
}

/** How many tasks one reply may start, so a chat cannot start tasks in a loop. */
export const MAX_STARTS_PER_TURN = 3
/** A message to a task's chat is refused past this rather than cut, which could drop an instruction. */
export const MAX_TASK_MESSAGE_LENGTH = 16_000
export const MAX_QUEUE_REASON_LENGTH = 120

const LINK_DESCRIPTION = 'An http(s) URL, an absolute file path, or a chat id.'
export const STEP_RESULT_DESCRIPTION = 'For a done step: what came of it, in a few words.'
export const STEP_DUE_DESCRIPTION = "For an item of the user's own checklist: when it is due, as dueAtIso. An empty string clears it."

/**
 * How a chat fills a task it adds or starts, as Duet's tasks come: a brief its page shows and its
 * chat starts from, unless the user dictated it word for word.
 */
export const BRIEF_RULE = "When you add or start a task the user didn't dictate word for word, fill it as a brief: the note (why now, with the real facts; what you'll do once it starts; what stays theirs or needs their yes), 2 to 5 steps, updates with what you already know, each a dated fact with its source (\"Gmail\", \"Calendar\", a chat's name), so the task's chat doesn't redo the research, and resources for the mail (its Gmail link), files and pages it came from, each with a plain label (\"Booking mail from 30 Jul\"). The user's own quick to-dos and the items they dictate need none of that."

/**
 * One task per piece of work the user asks for, tracked by the chat that does it, with milestones
 * they'd recognise as its steps: the user reads on their list what got built and launched, and the
 * morning brief tells them what landed (checkIns.ts). The work is usually asked for in the chat
 * that does it, which Everything can't see, so every chat reads this in the tool's instructions.
 */
export const MILESTONES_RULE = "When the user asks for a piece of work you'll do in this chat over more than a reply or two, such as a feature, a round of fixes or research, track it as one task: start it with here: true, named for their outcome in plain words. Its steps are milestones they'd recognise, such as built, checked and live, not your working steps: tick each done with a plain result as it lands, add milestones as the work grows, and keep the headline on the latest. A later ask toward the same outcome is a new milestone on that task, reopened first if it was ready or done; a different outcome is its own task, with separate: true. Mark it ready with complete only when there's something to try or sign off. Never add a task per message, step or quick question."

export const TODO_DYNAMIC_TOOL_SPEC = {
  name: TODO_TOOL_NAME,
  description:
    "Manage the user's Tasks list in CodexUI. Every task is the user's: work they asked for (one task per piece of work), something only they can do, or an idea they'd want for their own life or work. Never add one for your own steps, fixes, tests, checks or follow-ups: those go in the steps and updates of the task you're working on. "
    + "Write to the user in plain words, with the real numbers and dates: they read text, note and steps as written. text is their outcome as one plain action, with no file names or paths (\"Book the Nagano rental car\", not \"Car booking\" or \"Run the car search\"); the note speaks to them about why it matters now, what you'll do, and what stays theirs (\"Your Madarao stay runs 23 to 30 Jan. Once you start, I'll compare winter cars and pickup points, and leave the booking to you.\"). How the task's chat should do the work, such as files to write or how to finish, goes in instructions, which only that chat reads. "
    + 'add puts an idea on their list for them to start, or with userDoes: true their own to-do (paying a bill, signing in on their phone, a reminder they asked for). start runs work the user asked for in a new chat whose first message is the task\'s brief; with here: true, you work on it in this chat; add with queue: true and a queueReason starts it later. message sends a follow-up to a started task\'s chat once it is not replying. repeat runs a task again on a schedule the user asks for. '
    + `${BRIEF_RULE} `
    + "While you work on a task, keep its headline current: one line on their list about what matters now, such as what you're doing (\"Comparing winter cars for 23 to 30 Jan\"), what you need from them (\"Which car should I book, the JR Fit or the Toyota?\"), or what's ready (\"Your unsubscribe reply to Citibank is ready to send\"). Tick its steps as you go, and add decisions and updates with update. "
    + "Finish with complete and a headline saying what's ready when the work leaves the user something to look at, such as a report, draft, answer, file or list; a chore with nothing for them to see, such as a restart or a clean-up, completes with review: false. Your replies give the result itself, never the bookkeeping: don't describe the Tasks list, task states or clearing a task. "
    + "List what the work made with made when your file edits don't show it, such as renders, screenshots and pages you put online. When you work on a task here, or in a chat that also holds other work, always list its result with made, since its page shows only what you list. Link each task you add or start in your reply with the markdown link the result gives. "
    + `You follow the tasks you suggest or start: this chat gets a [Task] note when the task's chat finishes a reply that changed the task, answered your follow-up or stopped with an error, and when another chat marks it done or deletes it; notes can share a message with [Inbox] answers. On a note, check the outcome. The note already shows in this chat as a card with the task's reply, so never restate it. Act only when it adds something the user needs: record a decision or update with update, post a review card with inbox_post when the user should sign off, or write a line with a next step or question the card doesn't give. Otherwise, such as for a result the card already shows, thanks passed on or a done task, reply with only ${SILENT_REPLY}, which the user never sees. list shows each task's state, line, channel and repeat; follow: false stops the notes.`,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: [...TODO_ACTIONS] },
      todoId: {
        type: 'string',
        description: 'The task to complete, reopen, update, delete, start, message or repeat, as add or list returned it. complete, reopen, update and repeat can leave it out to act on the task this chat was started as; start can leave it out to create the task first.',
      },
      text: { type: 'string', description: 'The user\'s outcome as one short, plain action that names the real thing, as their list shows it: "Book the Nagano rental car", not "Car booking", "Run the car search" or a title with a file name or path.' },
      note: {
        type: 'string',
        description: 'Shown on the task\'s page exactly as written, so write it to the user ("your …"), never about them. Their own to-do: one short line of context, such as "The ICA appointment is Mon 14 Dec at 9:30 AM." An idea or work for you to run: why it matters now, with the real numbers and dates, then what you will do and what stays theirs, in two to four plain sentences, under 1000 characters. How to do the work goes in instructions. An empty string clears it.',
      },
      instructions: {
        type: 'string',
        description: "For add, start or update: guidance for the task's chat only, such as files to write, tools to use or how to finish. It joins the brief that chat starts with, after the user's part, and their task page never shows it. An empty string clears it.",
      },
      headline: {
        type: 'string',
        description: "The task's one line on the user's list now, in their words, under 120 characters. For add: why it matters now, when the note's first sentence doesn't say it. For update and complete: what you're doing, what you need from them, or what's ready for them. An empty string clears it.",
      },
      review: {
        type: 'boolean',
        description: "For complete: false for a chore with nothing for the user to look at, which closes it. Left out, a task you work on waits for them to look over what you made.",
      },
      userDoes: {
        type: 'boolean',
        description: 'For add: true for the user\'s own to-do, something only they can do or a reminder they asked for. It gets a tick box on their list, not an idea\'s lightbulb.',
      },
      separate: {
        type: 'boolean',
        description: "For add or start while this chat works on a task: true when the new one is the user's and not a step of that task: work they asked for separately, their own to-do, or an idea for them.",
      },
      dueAtIso: {
        type: 'string',
        description: 'When it is due: an ISO 8601 date-time with an offset, in Singapore time, for example 2026-12-14T09:00:00+08:00. An empty string clears it.',
      },
      cwd: { type: 'string', description: "The folder its chat should start in. add uses this chat's folder when it is left out." },
      steps: {
        type: 'array',
        items: {
          anyOf: [
            { type: 'string' },
            {
              type: 'object',
              additionalProperties: false,
              required: ['text'],
              properties: {
                text: { type: 'string' },
                status: { type: 'string', enum: [...TODO_STEP_STATUSES] },
                result: { type: 'string', description: STEP_RESULT_DESCRIPTION },
                dueAtIso: { type: 'string', description: STEP_DUE_DESCRIPTION },
              },
            },
          ],
        },
        description: "Steps: 2 to 5 short actions the user would see happen, never tool calls, each under 200 characters (\"Compare winter cars with snow tyres for 23 to 30 Jan\"). While you work on the task, give each step its status as it starts and ends (doing, done or skipped), and a done step a short result (\"The JR Fit is cheapest, S$419\"). Steps it has, given alone, change alone; any other list replaces them. On the user's own to-do (userDoes), steps are their checklist: one item each, as many as the goal needs, each with dueAtIso when it has a date; tick an item they tell you is done with status done.",
      },
      updates: {
        type: 'array',
        description: "Decisions and updates: what you already know behind the task, oldest first, each a dated fact with its source, so its chat builds on it rather than redoing the research. update adds these to its list.",
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: {
            text: { type: 'string', description: 'The fact or decision in plain words, saying who did or decides what, with where and when in brackets: "Stay booked for 23 to 30 Jan, two guests (mail, 2 Dec)", "You chose the JR Fit; booking it is yours (chat, 12 Dec)".' },
            source: { type: 'string', description: 'Where it came from, as the user knows it: "Finance Tracker", "Mac Mini session".' },
            link: { type: 'string', description: LINK_DESCRIPTION },
          },
        },
      },
      resources: {
        type: 'array',
        description: 'The mail (its Gmail link), chats, files and pages the task came from or needs, each with a plain label, such as "Booking mail from 30 Jul". The chat that adds the task is linked on its own. update adds these to its list.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['link'],
          properties: {
            link: { type: 'string', description: LINK_DESCRIPTION },
            label: { type: 'string', description: "Its name, such as the chat's title or the document's." },
            detail: { type: 'string', description: 'A short second line, such as "Claude Code, 11 Dec".' },
          },
        },
      },
      made: {
        type: 'array',
        description: "What the task's work made that your file edits don't show: files a command wrote (renders, screenshots, PDFs) and pages you put online. For a task you work on here, or in a chat that also holds other work, always list its result, since its page shows only what you list. Save files in the task's folder so the user can open them on its page. update adds these to its list, and listing a file or page again replaces its earlier entry.",
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['link'],
          properties: {
            link: { type: 'string', description: 'An absolute file path or an http(s) URL.' },
            label: { type: 'string', description: 'Its name, such as "Nagano car comparison".' },
            detail: { type: 'string', description: 'A short second line, such as "PDF, 3 pages" or "Live on Vercel".' },
          },
        },
      },
      queue: {
        type: 'boolean',
        description: "For add or update: true queues the task for this chat to start itself later, with start, instead of leaving it for the user to start; false takes it off the queue. The user sees it as queued by this chat, not as a suggestion.",
      },
      queueReason: { type: 'string', description: 'With queue: why it waits, as a short phrase: "after the current builders finish".' },
      notYet: {
        type: 'string',
        description: 'For update, only when the user asks to put a task off ("not now", "after Christmas"), never on your own judgment: when it comes back, an ISO 8601 date-time with an offset, in Singapore time. It waits in Later until then and comes back by itself, as it was. An empty string brings it back now.',
      },
      reason: { type: 'string', description: 'Same as queueReason.' },
      here: {
        type: 'boolean',
        description: "For start: true works on the task in this chat, with your own tools or helpers, instead of a new chat. Until you finish it with complete, it shows this chat's state: Working while you reply, Idle between replies.",
      },
      follow: {
        type: 'boolean',
        description: 'Whether this chat follows the task it suggested: true unless set. A followed task sends this chat a [Task] note when its chat finishes a reply that changed it, and when another chat marks it done or deletes it. false stops the notes, as for a plain reminder.',
      },
      message: {
        type: 'string',
        description: "For message: what to tell the task's chat. It arrives headed with this chat's title, or its channel's name.",
      },
      channel: {
        type: 'string',
        description: "A channel's name or id. For add and start from Everything, the user's main channel: the channel the task goes in, whose chat then follows it. For list: show that channel's tasks only.",
      },
      repeat: REPEAT_INPUT_SCHEMA,
    },
  },
} satisfies Record<string, unknown>

/**
 * What the tool's answer adds for a suggestion, or a task a chat starts, that came with no steps and
 * nothing known: a nudge, never a refusal, to fill in its brief with update.
 */
function briefNudge(todo: Pick<TodoItem, 'steps' | 'updates'>, started: boolean): string {
  if (todo.steps.length > 0 || todo.updates.length > 0) return ''
  return started
    ? ' It started with no steps and nothing known: add 2 to 5 steps and what you already know, each a dated fact with its source, with update, so its page reads as a brief, and send its chat what it needs with message.'
    : ' It has no steps and nothing known yet: add 2 to 5 steps and what you already know, each a dated fact with its source, with update, so its page reads as a brief and its chat builds on it.'
}

/**
 * Joins the tool's description while the user lets chats offer to repeat work (the schedules'
 * chatOffers setting, off until they turn it on). A repeat the user asks for needs no offer.
 */
export const REPEAT_OFFER = "When the user asks for work they'll likely want again, such as a daily list, you may end your reply by offering once to repeat it, with times to pick: \"Should I send you a list like this every morning? If yes, pick 8 AM or 9 AM.\" Set the repeat only after they say yes."

/** The tool's description, with the repeat offer while chats may offer one. */
export function todoToolDescription(chatOffers: boolean): string {
  return chatOffers ? `${TODO_DYNAMIC_TOOL_SPEC.description} ${REPEAT_OFFER}` : TODO_DYNAMIC_TOOL_SPEC.description
}

export const TODO_TOOL_INSTRUCTIONS =
  "You can manage the user's tasks with todo_update. Tasks are the user's, not yours: add one only for work they asked for that's worth tracking, something only they can do, or an idea they'd want. While this chat works on a task, its steps, checks and follow-ups go in that task's steps and updates; todo_update refuses a new task then unless you pass separate: true for something of the user's beyond it. "
  + "Run work the user asked for yourself, don't suggest it: start it in a chat of its own (at most 3 in one reply), work on it here with start and here: true, or queue it with add, queue: true and a queueReason, and start it once it can go. When something needs the user's explicit permission (spending money, sending messages for them, anything that can't be undone), suggest it and say why in its note, or post a decision card. Before add or start, list the tasks: when an open task already covers the work, update it or message its chat instead of adding a near-duplicate. Send a follow-up that belongs to a started task to its chat with message. "
  + `${MILESTONES_RULE} `
  + `${CURATE_RULE} `
  + "When this chat was started as a task, or works on one here, finish it yourself with complete, which needs no todoId for your own task: give a headline saying what's ready, or review: false for a chore with nothing to see. If the user writes to you after it is ready or done, it opens again: complete it again once that is handled. A message headed [From task “…”] is the user's comment on the page of a task you work on here: act on it as their ask about that task. Reply with the result itself in plain words, never with the task's state on their list or how to clear it. "
  + 'Dates are Singapore time (Asia/Singapore, GMT+8); when a date was ambiguous, pick one and tell the user which date you chose.'

/**
 * How a finished task's result ends, as the chat writes its reply next: models echo what a result
 * says, so it says nothing of the user's list, a task's state or clearing it.
 */
const REPLY_WITH_RESULT = 'Now reply with the result itself in plain words.'

const LIST_LIMIT = 50
/** Replies whose starts are counted; the oldest are forgotten past this. */
const REMEMBERED_TURNS = 500

/** What start and message need from the server around the tool. */
export type TaskChats = {
  /** Throws, saying why, unless a task's chat can start now, on what `like` runs on when given. */
  ready: (like?: ChatRunsOn) => Promise<void>
  /** What a chat runs on now; null when its agent names no model. */
  runsOn: (threadId: string) => Promise<ChatRunsOn | null>
  /** Checks the folder a task's chat would start in and answers the path to use, or throws why it can't. */
  checkFolder: (cwd: string) => Promise<string>
  /**
   * Starts a task's chat (`task`): always a new chat in `cwd`, on `model` when one was picked for
   * it, else on what `like` runs on, else on the model tasks start on, with the backups after
   * either (proactiveChats.ts), at `effort` when given, named `name`, sent `message` first. Resolves its id and the reply that
   * message started.
   */
  start: (input: { cwd: string; name: string; message: string; effort?: ReasoningEffort; model?: string; like?: ChatRunsOn; task: true }) => Promise<StartedChat>
  /** Queues a message for a task's chat; the chat mailbox sends it once that chat is not replying. */
  send: (message: { threadId: string; todoId: string; fromThreadId: string; text: string }) => Promise<void>
  /** A chat's title; '' when it has none. */
  chatTitle: (threadId: string) => Promise<string>
}

type TodoToolOptions = {
  store: TodoStore
  /** Tells open pages the list changed. */
  publish: (todos: TodoItem[]) => void
  /** The folder of the chat calling the tool. */
  readThreadCwd: (threadId: string) => Promise<string | null>
  /** How each to-do is going, for list; without it list tells only done, started or not. */
  readProgress?: (todos: TodoItem[]) => Promise<Map<string, TaskProgress>>
  /** The channels, so a channel's chat tags the tasks it adds and list names each task's channel. */
  readChannels?: () => Promise<Channel[]>
  /**
   * A channel's chat, made if it has none yet (ChannelService.ensureChat): the chat that follows a
   * task Everything hands to that channel. Without it, Everything can't hand tasks down.
   */
  channelChat?: (channelId: string) => Promise<string>
  /** What start and message need; without it they fail. */
  taskChats?: TaskChats
  maxStartsPerTurn?: number
  /** Whether a check-in reply is running in the chat now: start refuses during one. Without it, none ever is. */
  isCheckInTurn?: (threadId: string) => boolean
}

/** A task to start now in a new chat of its own, for a chat's todo_update start or for the scheduler. */
export type StartTaskInput = ({ todoId: string } | { create: NewTodo }) & {
  /**
   * The chat that starts it, which follows it from then on. Null for a scheduled run, which no chat
   * starts: the task keeps the chat that suggested it, if any, and whether that chat follows it.
   */
  threadId: string | null
  /**
   * For a todo_update call: the reply making it, which may start at most maxStartsPerTurn tasks.
   * Scheduled runs aren't tool calls and leave it out.
   */
  toolCall?: { turnId: string }
  /**
   * Starts a new chat even when the task has one, and makes it the task's chat in place of the
   * old one, which is kept. Without it, a task with a chat is not started again.
   */
  fresh?: boolean
  /**
   * Starts a done task too, and opens it again in the same save that gives it its new chat, so a
   * chat that can't start leaves the task as it was. Without it, a done task is refused.
   */
  reopen?: boolean
  /** The new chat's reasoning effort, in place of the default. */
  effort?: ReasoningEffort
  /**
   * The model Jo picked for this task as he started it, in place of the one tasks start on. It is
   * never switched for a backup: the caller checked it can run.
   */
  model?: string
  /** The new chat's first message as Jo edited it on the Start sheet, in place of the task's brief. */
  message?: string
  /** What the new chat's first message opens with, before the brief: a scheduled run's [Repeat] part. */
  lead?: string
  /** Instructions for the new chat that replace the task's own (null clears them), kept on the task as it starts. */
  instructions?: string | null
  /** Whether the chat that starts it follows it: true unless set, or as the task to create says. */
  follow?: boolean
  /** The task's title is the user's words as they typed them: its chat gives it a short title first (TASK_BRIEF_RETITLE). */
  retitle?: boolean
  /**
   * Where the task goes and who follows it, as todo_update worked it out (placementFor). Left out,
   * a task created goes in the starting chat's channel, else the one it names, and the chat that
   * starts it follows it.
   */
  placement?: Placement
  /**
   * Where the task's chat runs when the task names no folder: its channel's, for a task the user
   * starts from Tasks, which no chat starts.
   */
  cwd?: string
}

/**
 * A started task, its new chat, and the reply its brief started there ('' when its agent named none).
 * `duplicate`: the task to create was open already, with the same text in the same channel, and
 * that one was started instead.
 */
export type StartedTask = { todo: TodoItem; threadId: string; turnId: string; duplicate: boolean }

export type TodoTool = ReturnType<typeof createTodoTool>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Times the chat reads, as it should write them back to the user (documentation/WRITING.md), in Singapore time. */
const HOME_CLOCK = { timeZone: DEFAULT_HOME_TIME_ZONE }

/** "Mon 14 Dec", or "Mon 14 Dec, 9:00 AM" when it isn't due at midnight. */
function dueLabel(dueAtIso: string): string {
  return formatClock(dueAtIso, DEFAULT_HOME_TIME_ZONE) === '12:00 AM' ? formatDay(dueAtIso, HOME_CLOCK) : formatDayTime(dueAtIso, HOME_CLOCK)
}

function dueSuffix(todo: TodoItem): string {
  return todo.dueAtIso ? ` (due ${dueLabel(todo.dueAtIso)})` : ''
}

/** One item of the user's checklist as list gives it: its words, whether it's done, and its date. */
function checklistEntry(step: TodoItem['steps'][number]): Record<string, unknown> {
  return { text: step.text, done: step.status === 'done' || step.status === 'skipped', ...(step.dueAtIso ? { due: dueLabel(step.dueAtIso) } : {}) }
}

/** ", with a checklist of 8 items" for the user's own to-do with steps; '' for any other. */
function checklistSuffix(todo: TodoItem): string {
  if (todo.steps.length === 0 || !stepsAreChecklist(todo)) return ''
  return `, with a checklist of ${String(todo.steps.length)} ${todo.steps.length === 1 ? 'item' : 'items'}`
}

/** The to-dos list shows: open ones first. */
function listedTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos.filter((todo) => !todo.completedAtIso), ...todos.filter((todo) => todo.completedAtIso)].slice(0, LIST_LIMIT)
}

/** The channel this chat coordinates, when it is a channel's chat, on duty or one it had before. */
function channelOf(channels: Channel[], threadId: string): Channel | null {
  return channelOfChat(channels, threadId)?.channel ?? null
}

/** The channel a task gets from the chat that adds or starts it: null for Everything and every other chat. */
function taskChannelId(channel: Channel | null): string | null {
  return channel && channel.id !== EVERYTHING_CHANNEL_ID ? channel.id : null
}

/**
 * Where a task a chat adds or starts goes. `channelId`: its channel, null for Everything.
 * `handedTo`: the sub-channel Everything hands it to, whose chat follows it in place of Everything's
 * (work stays where it belongs, and its [Task] notes go there alone); null when the calling chat
 * keeps it.
 */
export type Placement = { channelId: string | null; handedTo: Channel | null }

/** A chat link for a task's resources, unless the list has it already. */
function withChatLink(resources: readonly TodoResource[], threadId: string): TodoResource[] {
  return resources.some((resource) => resource.link.kind === 'chat' && resource.link.target === threadId)
    ? [...resources]
    : [...resources, { label: null, detail: null, link: { kind: 'chat', target: threadId } }]
}

/** A task's channel by name; a task without one, or whose channel is gone, is in Everything. */
function channelName(channels: Channel[], channelId: string | null | undefined): string {
  const named = (id: string) => channels.find((channel) => channel.id === id)?.name
  return (channelId && named(channelId)) || named(EVERYTHING_CHANNEL_ID) || 'Everything'
}

/**
 * Each listed to-do with how it is going, in the words the app's rows use (taskStates.ts), and its
 * repeat, for the chat `threadId`; what the state words listed mean, once.
 */
function describeTodos(todos: TodoItem[], progress: Map<string, TaskProgress>, threadId: string, channels: Channel[] | null, repeats: Map<string, RepeatSummary>): string {
  if (todos.length === 0) return 'The user has no tasks.'
  const done = todos.filter((todo) => todo.completedAtIso).length
  const states: TaskState[] = []
  const listed = listedTodos(todos).map((todo) => {
      const { state: live, atIso, outcome } = progress.get(todo.id) ?? plainTaskProgress(todo)
      const repeat = repeats.get(todo.id)
      const state = repeatingState(live, repeat && !repeat.off && repeat.next ? { failed: repeat.failed === true } : null)
      states.push(state)
      return {
        id: todo.id,
        text: todo.text,
        note: todo.note,
        ...(todo.instructions ? { instructions: todo.instructions } : {}),
        state: chatStateWords(state, { snoozedUntilIso: todo.snoozedUntilIso, timeZone: DEFAULT_HOME_TIME_ZONE }),
        ...(todo.headline ? { line: todo.headline.text } : {}),
        ...(todo.userDoes ? { userDoes: true } : {}),
        ...(atIso ? { when: formatDayTime(atIso, HOME_CLOCK) } : {}),
        ...(outcome ? { outcome } : {}),
        ...(todo.queued ? { queuedBy: todo.queued.byThreadId, ...(todo.queued.reason ? { waitsFor: todo.queued.reason } : {}) } : {}),
        chatId: todo.threadId,
        link: todoPageHref(todo.id),
        youFollow: Boolean(threadId) && todo.follow && todo.suggestedByThreadId === threadId,
        ...(channels ? { channel: channelName(channels, todo.channelId) } : {}),
        due: todo.dueAtIso ? dueLabel(todo.dueAtIso) : null,
        ...(repeats.has(todo.id) ? { repeat: repeats.get(todo.id) } : {}),
        cwd: todo.cwd,
        steps: todo.steps.length,
        ...(todo.steps.some((step) => step.status === 'done') ? { stepsDone: todo.steps.filter((step) => step.status === 'done').length } : {}),
        // The user's own checklist, item by item, so a chat ticks the right one by its words.
        ...(todo.steps.length > 0 && stepsAreChecklist(todo) ? { checklist: todo.steps.map(checklistEntry) } : {}),
        updates: todo.updates.length,
        // The user's own words on its page, newest 3: they win over the note and steps where they differ.
        ...(todo.comments?.length ? { comments: todo.comments.slice(-3).map((comment) => ({ text: comment.text, when: formatDayTime(comment.atIso, HOME_CLOCK) })) } : {}),
        ...(todo.made ? { made: todo.made.length } : {}),
      }
    })
  return JSON.stringify({ open: todos.length - done, done, states: chatStateLegend(states), todos: listed })
}

/**
 * The open tasks the chat `threadId` works on: those it was started as, or took on here. A chat
 * working on a task keeps that work's steps in it rather than adding tasks (newTaskGuard).
 */
function tasksWorkedOnBy(todos: readonly TodoItem[], threadId: string): TodoItem[] {
  return threadId ? todos.filter((todo) => todo.threadId === threadId && !todo.completedAtIso) : []
}

/**
 * Why a chat that works on a task may not add or start another without separate: true; '' when
 * it may. A task is the user's (work they asked for, their own to-do, an idea for them), so the
 * steps, fixes, checks and follow-ups of the work a chat is on belong to that task.
 */
export function newTaskGuard(workingOn: readonly TodoItem[], args: Record<string, unknown>): string {
  if (args.separate !== undefined && typeof args.separate !== 'boolean') return 'separate must be true or false.'
  const [task] = workingOn
  if (!task || args.separate === true) return ''
  return `No task was added or started: this chat is working on "${task.text}" (to-do id ${task.id}), and tasks are the user's. `
    + "Put this work's steps, fixes, checks and follow-ups in that task: todo_update update with steps (which replace its list) or updates (which add to it), and keep its headline current. "
    + 'If the user must do something for it, ask them in your reply or post a decision card: the task shows as needing them. '
    + "Add or start a task only for something of the user's beyond this one, such as work they asked for separately, their own to-do or an idea for them, and pass separate: true."
}

function readTodoId(args: Record<string, unknown>): string {
  return typeof args.todoId === 'string' ? args.todoId.trim() : ''
}

/** Throws why the title, note or steps a chat gave can't be shown to the user as written (voiceRefusal). */
function checkVoice(args: Record<string, unknown>): void {
  const refusal = voiceRefusal({ text: args.text, note: args.note, steps: args.steps })
  if (refusal) throw new Error(refusal)
}

/** A new task's fields as a chat's add or start gives them: written to the user, with instructions for its chat. */
function newTodoFrom(args: Record<string, unknown>, shortened: Shortening[] = []): NewTodo {
  checkVoice(args)
  const fields = parseNewTodo(args, shortened)
  return args.instructions === undefined ? fields : { ...fields, instructions: parseInstructions(args.instructions) }
}

/** A queue for the chat `threadId`, from add's or update's queue and queueReason; undefined when neither is given. */
function readQueue(args: Record<string, unknown>, threadId: string): TodoQueue | null | undefined {
  if (args.queue === undefined && args.queueReason === undefined) return undefined
  if (args.queue !== undefined && typeof args.queue !== 'boolean') throw new Error('queue must be true or false.')
  if (args.queue === false) return null
  if (!threadId) throw new Error('queue could not tell which chat called it.')
  // Models often name it plain `reason`; take that too rather than drop it without a word.
  const given = args.queueReason !== undefined ? args.queueReason : args.reason
  if (given !== undefined && typeof given !== 'string') throw new Error('queueReason must be a short phrase.')
  const reason = typeof given === 'string' ? given.replace(/\s+/gu, ' ').trim() : ''
  if (reason.length > MAX_QUEUE_REASON_LENGTH) throw new Error(`queueReason is longer than ${String(MAX_QUEUE_REASON_LENGTH)} characters.`)
  return { byThreadId: threadId, reason: reason || null }
}

function readFlag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${name} must be true or false.`)
  return value
}

function readUserDoes(value: unknown): boolean {
  return readFlag(value, 'userDoes')
}

/**
 * What update writes on a task, and complete with it: the fields it sets, and what adds to its
 * lists (updates, resources, made), read from a call before anything is saved.
 */
type TaskChanges = {
  patch: TodoStorePatch
  updates: TodoUpdateDraft[]
  resources: TodoResource[]
  made: TodoMadeDraft[]
  /** A queue for the calling chat, null to take it off the queue, undefined to leave it. */
  queued: TodoQueue | null | undefined
}

/**
 * When a task the user asked to put off comes back (notYet): a time to come, or '' to bring it back
 * now; null for a call that gives none.
 */
function readNotYet(value: unknown, now: number): { snoozedUntilIso: string | null } | null {
  if (value === undefined) return null
  if (value === '') return { snoozedUntilIso: null }
  const { snoozedUntilIso } = parseTodoPatch({ snoozedUntilIso: value })
  if (!snoozedUntilIso || Date.parse(snoozedUntilIso) <= now) throw new Error('notYet must be a time to come, such as 2026-12-21T09:00:00+08:00, or an empty string to bring the task back now.')
  return { snoozedUntilIso }
}

/** Reads what a call writes on a task (TaskChanges); throws why its words or values can't be saved. */
function readChanges(args: Record<string, unknown>, threadId: string, shortened: Shortening[], now = Date.now()): TaskChanges {
  checkVoice(args)
  return {
    patch: {
      ...parseTodoPatch({ text: args.text, note: args.note, dueAtIso: args.dueAtIso, cwd: args.cwd, steps: args.steps, follow: args.follow }, shortened),
      ...readNotYet(args.notYet, now),
      ...(args.headline === undefined ? {} : { headline: parseHeadline(args.headline, shortened) }),
      ...(args.userDoes === undefined ? {} : { userDoes: readUserDoes(args.userDoes) }),
      ...(args.instructions === undefined ? {} : { instructions: parseInstructions(args.instructions) }),
    },
    updates: args.updates === undefined ? [] : parseUpdates(args.updates, shortened),
    resources: args.resources === undefined ? [] : parseResources(args.resources, shortened),
    made: args.made === undefined ? [] : parseMade(args.made, threadId || null, shortened),
    queued: readQueue(args, threadId),
  }
}

function hasChanges(changes: TaskChanges): boolean {
  return Object.keys(changes.patch).length > 0 || changes.updates.length > 0 || changes.resources.length > 0 || changes.made.length > 0 || changes.queued !== undefined
}

/**
 * The changes as a patch on the task as the store has it then, so additions never race: updates
 * add to its list, a resource or made item listed again replaces the one before, as made anew.
 */
function applyChanges(changes: TaskChanges, current: TodoItem): TodoStorePatch {
  const { patch, updates, resources, made, queued } = changes
  return {
    ...patch,
    ...(queued === undefined ? {} : { queued }),
    ...(updates.length > 0 ? { updates: [...current.updates, ...updates] } : {}),
    ...(resources.length > 0 ? { resources: [...current.resources, ...resources.filter((resource) => !current.resources.some((known) => known.link.kind === resource.link.kind && known.link.target === resource.link.target))] } : {}),
    ...(made.length > 0 ? { made: [...(current.made ?? []).filter((known) => !made.some((entry) => sameMadeLink(known, entry))), ...made] } : {}),
  }
}

function readMessage(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('message is required: what to tell the task\'s chat.')
  const text = value.trim()
  if (text.length > MAX_TASK_MESSAGE_LENGTH) throw new Error(`message is longer than ${String(MAX_TASK_MESSAGE_LENGTH)} characters.`)
  return text
}

/** The todo_update tool, for Codex chats as a dynamic tool and for Claude chats through claudeTodoTool.ts. */
export function createTodoTool(options: TodoToolOptions) {
  const { store, publish, readThreadCwd, readProgress, readChannels, taskChats } = options
  const maxStartsPerTurn = options.maxStartsPerTurn ?? MAX_STARTS_PER_TURN
  const isCheckInTurn = options.isCheckInTurn ?? (() => false)
  /** Tasks each reply started, by chat and reply. */
  const startsByTurn = new Map<string, number>()
  /** Task repeats, once useRepeats hands them over: the scheduler is made after this tool, whose startTask it calls. */
  let repeats: TaskRepeats | null = null

  const settle = (change: TodoChange | null, todoId: string): TodoItem => {
    if (!change) throw new Error(`No to-do has the id ${todoId}.`)
    publish(change.todos)
    return change.todo
  }

  /** Channels can't be read: every chat acts as an ordinary one, every task as Everything's. */
  const channelsNow = async (): Promise<Channel[]> => {
    if (!readChannels) return []
    try {
      return await readChannels()
    } catch (error) {
      console.warn('[todos] Could not read the channels:', errorMessage(error))
      return []
    }
  }

  const findTodo = async (todoId: string): Promise<TodoItem> => {
    const todo = (await store.list()).find((entry) => entry.id === todoId)
    if (!todo) throw new Error(`No to-do has the id ${todoId}.`)
    return todo
  }

  /** The channel a call names by name or id (`channel`); throws, naming the channels, when none matches. */
  const namedChannel = (channels: Channel[], given: unknown): Channel => {
    if (typeof given !== 'string' || !given.trim()) throw new Error("channel must be a channel's name or id.")
    if (channels.length === 0) throw new Error("The channels can't be read right now, so channel can't be used. Leave it out, or try again.")
    const found = findChannel(channels, given)
    if (!found) throw new Error(`No channel is called "${given.trim()}". The channels are ${listed(channels.map((channel) => `"${channel.name}"`))}.`)
    return found
  }

  /**
   * Where a task the chat `threadId` adds or starts goes (Placement), from the channel the call
   * names, by name or id, and the task it starts by id. Only Everything's chat hands tasks to other
   * channels; any other chat may name only the channel its tasks go in anyway. Everything starting a
   * task that lives in a sub-channel hands it to that channel too, unless it works on it here
   * (`implicit: false`).
   */
  const placementFor = async (threadId: string, given: unknown, existing: TodoItem | null, implicit = true): Promise<Placement> => {
    const channels = await channelsNow()
    const caller = channelOf(channels, threadId)
    const fromEverything = caller !== null && isRootChannel(caller)
    const home = existing ? channels.find((channel) => channel.id === taskHome(existing, channels)) ?? null : null
    if (given === undefined) {
      const handedTo = implicit && fromEverything && home && !isRootChannel(home) ? home : null
      return { channelId: existing ? existing.channelId ?? taskChannelId(caller) : taskChannelId(caller), handedTo }
    }
    const target = namedChannel(channels, given)
    const own = caller && !isRootChannel(caller) ? caller : channels.find(isRootChannel) ?? target
    if (!fromEverything && target.id !== own.id) {
      throw new Error(`Nothing was saved: only Everything, the user's main channel, puts tasks in other channels. Tasks this chat adds go in "${own.name}", so leave channel out.`)
    }
    if (existing && home && !isRootChannel(home) && home.id !== target.id) {
      throw new Error(`Nothing was saved: "${existing.text}" is in "${home.name}" already, so channel can only name that one.`)
    }
    return isRootChannel(target) ? { channelId: null, handedTo: null } : { channelId: target.id, handedTo: fromEverything ? target : null }
  }

  /** The chat of the channel a task is handed to, made if it has none yet: it follows the task. */
  const chatOfChannel = async (channel: Channel): Promise<string> => {
    if (!options.channelChat) throw new Error('Handing tasks to other channels is not available here.')
    try {
      return await options.channelChat(channel.id)
    } catch (error) {
      throw new Error(`Nothing was saved: the chat of "${channel.name}" couldn't open: ${errorMessage(error)}`)
    }
  }

  /** Throws why the chat `threadId` may not add or start a task now (newTaskGuard); check-ins may always suggest. */
  const checkNewTask = async (threadId: string, args: Record<string, unknown>): Promise<void> => {
    if (!threadId || isCheckInTurn(threadId)) return
    const refusal = newTaskGuard(tasksWorkedOnBy(await store.list(), threadId), args)
    if (refusal) throw new Error(refusal)
  }

  /** Counts a start against the reply's allowance before it happens; the returned call gives it back. */
  const reserveStart = (threadId: string, turnId: string): (() => void) => {
    const key = `${threadId}\n${turnId}`
    const used = startsByTurn.get(key) ?? 0
    if (used >= maxStartsPerTurn) {
      throw new Error(`This reply already started ${String(maxStartsPerTurn)} tasks, the most one reply may start. Suggest any further work with add, or start it in a later reply if the user asks.`)
    }
    startsByTurn.delete(key)
    startsByTurn.set(key, used + 1)
    const oldest = startsByTurn.keys().next().value
    if (startsByTurn.size > REMEMBERED_TURNS && oldest !== undefined) startsByTurn.delete(oldest)
    return () => {
      const now = startsByTurn.get(key) ?? 0
      if (now > 0) startsByTurn.set(key, now - 1)
    }
  }

  /** What the starting chat runs on; null when it can't be read, so the task still starts, on the model in Settings. */
  const runsOn = async (threadId: string): Promise<ChatRunsOn | null> => {
    try {
      return await taskChats?.runsOn(threadId) ?? null
    } catch (error) {
      console.warn(`[todo-tool] Could not read what chat ${threadId} runs on; its task starts on the model in Settings:`, errorMessage(error))
      return null
    }
  }

  /**
   * Runs a to-do now as a new chat with its brief, created first from `create`. The chat
   * that starts a task follows it; one that suggested it before stays linked on its page.
   */
  const startTask = async (input: StartTaskInput): Promise<StartedTask> => {
    if (!taskChats) throw new Error('Starting tasks is not available here.')
    const { threadId } = input
    const existing = 'todoId' in input ? await findTodo(input.todoId) : null
    if (existing?.completedAtIso && !input.reopen) throw new Error(`"${existing.text}" is done. Reopen it with reopen before starting it again.`)
    if (existing?.threadId && !input.fresh) throw new Error(`"${existing.text}" already has a chat, ${existing.threadId}. Send it what to do with message instead.`)
    const fields = 'create' in input ? input.create : null
    const giveBack = input.toolCall && threadId ? reserveStart(threadId, input.toolCall.turnId) : () => undefined
    try {
      const channel = threadId ? channelOf(await channelsNow(), threadId) : null
      // A channel's chat puts the task in its channel; one the user starts from a channel's Tasks is in that channel.
      const place: Placement = input.placement ?? { channelId: taskChannelId(channel) ?? fields?.channelId ?? existing?.channelId ?? null, handedTo: null }
      // A task handed to a sub-channel is followed by that channel's chat, made first if need be.
      const follower = place.handedTo ? await chatOfChannel(place.handedTo) : threadId
      const folder = existing?.cwd ?? fields?.cwd ?? input.cwd ?? place.handedTo?.cwd ?? channel?.cwd ?? (threadId ? await readThreadCwd(threadId).catch(() => null) : null)
      if (!folder) throw new Error('Give the task a folder to run in with cwd.')
      const cwd = await taskChats.checkFolder(folder).catch((error: unknown) => {
        throw new Error(`The task's folder, ${folder}, can't be used: ${errorMessage(error)} Give it another with cwd.`)
      })
      // A channel's tasks, and those the user starts, run on the model in Settings; any other chat's run on its own.
      const like = threadId && !channel && !input.model ? await runsOn(threadId) : null
      // A model picked for this task was checked by the caller; the start says why should it fail.
      if (!input.model) await taskChats.ready(like ?? undefined)
      let todo = existing
      let duplicate = false
      if (!todo && fields) {
        const created = await store.createUnlessDuplicate({ ...fields, cwd, suggestedByThreadId: follower, channelId: place.channelId }, threadId)
        if (created.duplicate && created.todo.threadId) {
          throw new Error(`"${created.todo.text}" is a task already (to-do id ${created.todo.id}), with a chat of its own, ${created.todo.threadId}. Send it what to do with message instead of starting it again.`)
        }
        if (!created.duplicate) publish(created.todos)
        todo = created.todo
        duplicate = created.duplicate
      }
      if (!todo) throw new Error('Give todoId, or text to create the task.')
      const before = todo.suggestedByThreadId
      // A chat that starts the task follows it in place of the one that suggested it, which stays
      // linked, as Everything does when it hands the task to a sub-channel's chat.
      const linked = [before, place.handedTo ? threadId : null].filter((id): id is string => Boolean(id) && Boolean(follower) && id !== follower)
      const resources: TodoResource[] = linked.reduce<TodoResource[]>((list, id) => withChatLink(list, id), todo.resources)
      const { instructions: _kept, ...rest } = todo
      const instructions = input.instructions === undefined ? todo.instructions : input.instructions ?? undefined
      const brief: TodoItem = { ...rest, ...(instructions ? { instructions } : {}), suggestedByThreadId: follower ?? before, resources }
      const titles = new Map(await Promise.all(linkedChatIds(brief).map(async (id) => [id, await taskChats.chatTitle(id).catch(() => '')] as const)))
      let chat: StartedChat
      try {
        const message = input.message?.trim() || todoChatMessage(brief, (id) => titles.get(id) ?? '', { retitle: input.retitle === true })
        chat = await taskChats.start({
          cwd,
          name: taskNoteTitle(todo.text),
          message: input.lead ? `${input.lead}${CHAT_MAIL_SEPARATOR}${message}` : message,
          task: true,
          ...(input.effort ? { effort: input.effort } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(like ? { like } : {}),
        })
      } catch (error) {
        const added = existing || duplicate ? '' : `"${todo.text}" is saved as a suggested task (to-do id ${todo.id}), but `
        throw new Error(`${added}its chat could not start: ${errorMessage(error)}`)
      }
      const change = await store.update(todo.id, (current) => ({
        threadId: chat.threadId,
        cwd,
        ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
        ...(follower ? { suggestedByThreadId: follower, follow: input.follow ?? fields?.follow ?? true } : {}),
        ...(input.reopen ? { completed: false } : {}),
        resources,
        ...(current.channelId || !place.channelId ? {} : { channelId: place.channelId }),
      }), threadId)
      return { todo: settle(change, todo.id), threadId: chat.threadId, turnId: chat.turnId, duplicate }
    } catch (error) {
      giveBack()
      throw error
    }
  }

  /**
   * start with here: the calling chat takes the task on itself, with its own tools, instead of a
   * new chat: the task's chat becomes the caller, whose live state it takes until it marks the
   * task done. It makes no chat, so it takes nothing from the reply's allowance, and sends no
   * [Task] notes.
   */
  const workHere = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    const todoId = readTodoId(args)
    let todo = todoId ? await findTodo(todoId) : null
    if (todo?.completedAtIso) throw new Error(`"${todo.text}" is done. Reopen it with reopen before starting it again.`)
    if (todo?.runHere && todo.threadId === threadId) return `You work on "${todo.text}" here already. Mark it done with complete once it is finished.`
    if (todo?.threadId) throw new Error(`"${todo.text}" already has a chat, ${todo.threadId}. Send it what to do with message instead.`)
    // A task taken on by id keeps the instructions and follow a call gives with it; a new one takes them with its fields.
    const given: TodoStorePatch = todo ? {
      ...(args.instructions === undefined ? {} : { instructions: parseInstructions(args.instructions) }),
      ...(args.follow === undefined ? {} : { follow: readFlag(args.follow, 'follow') }),
    } : {}
    const place = await placementFor(threadId, args.channel, todo, false)
    if (place.handedTo) {
      throw new Error(`Nothing was saved: here works on the task in this chat, so it can't go in "${place.handedTo.name}". To hand it to that channel, start it without here.`)
    }
    const { channelId } = place
    let duplicate = false
    if (!todo) {
      await checkNewTask(threadId, args)
      const created = await store.createUnlessDuplicate({ ...newTodoFrom(args), suggestedByThreadId: threadId, channelId }, threadId)
      if (created.duplicate && created.todo.threadId) {
        throw new Error(`"${created.todo.text}" is a task already (to-do id ${created.todo.id}), with a chat of its own, ${created.todo.threadId}. Send it what to do with message instead of starting it again.`)
      }
      if (!created.duplicate) publish(created.todos)
      todo = created.todo
      duplicate = created.duplicate
    }
    const before = todo.suggestedByThreadId
    const change = await store.update(todo.id, (current) => ({
      ...given,
      threadId,
      runHere: true,
      suggestedByThreadId: threadId,
      ...(before && before !== threadId && !current.resources.some((resource) => resource.link.kind === 'chat' && resource.link.target === before)
        ? { resources: [...current.resources, { label: null, detail: null, link: { kind: 'chat' as const, target: before } }] }
        : {}),
      ...(current.channelId || !channelId ? {} : { channelId }),
    }), threadId)
    const started = settle(change, todo.id)
    return (duplicate ? `"${started.text}" was open already (to-do id ${started.id}), so no new task was added. ` : '')
      + `You work on "${started.text}" here now (to-do id ${started.id}). Keep its headline current, add decisions and updates with update as you go, and finish it with complete. `
      + `Its task page is ${todoPageHref(started.id)}; link it in your reply as ${todoMarkdownLink(started.text, started.id)}`
  }

  /** todo_update start: the calling chat starts a task, within its reply's allowance and never in a check-in. */
  const start = async (threadId: string, turnId: string, args: Record<string, unknown>): Promise<string> => {
    if (!threadId) throw new Error('start could not tell which chat called it.')
    if (isCheckInTurn(threadId)) throw new Error("A check-in doesn't start tasks: suggest the work with add instead, for the user to start.")
    if (args.here !== undefined && typeof args.here !== 'boolean') throw new Error('here must be true or false.')
    if (args.here === true) return workHere(threadId, args)
    const todoId = readTodoId(args)
    const shortened: Shortening[] = []
    if (!todoId) await checkNewTask(threadId, args)
    const placement = await placementFor(threadId, args.channel, todoId ? await findTodo(todoId) : null)
    // A task started by id may get its chat's instructions as it starts; a new one takes them with its fields.
    const given = {
      ...(todoId && args.instructions !== undefined ? { instructions: parseInstructions(args.instructions) } : {}),
      ...(todoId && args.follow !== undefined ? { follow: readFlag(args.follow, 'follow') } : {}),
    }
    const { todo, threadId: chatId, duplicate } = await startTask({ threadId, ...(todoId ? { todoId } : { create: newTodoFrom(args, shortened) }), toolCall: { turnId }, ...given, placement })
    const follows = todo.follow && todo.suggestedByThreadId === threadId
    const handed = placement.handedTo ? `It's in "${placement.handedTo.name}", whose chat follows it, not this one: its [Task] notes go there. ` : ''
    return (duplicate ? `"${todo.text}" was open already (to-do id ${todo.id}), so no new task was added: that one started. ` : '')
      + `Started "${todo.text}" in a new ${agentNameForThreadId(chatId)} chat, ${chatId}, with its brief as the first message.${briefNudge(todo, true)}${shortenedNote(shortened)} `
      + (handed || (follows ? 'You follow it: a [Task] note comes each time its chat finishes a reply that changes it. ' : "You don't follow it, so no [Task] notes come here. "))
      + 'Send it follow-ups with message. '
      + `Its task page is ${todoPageHref(todo.id)}; link it in your reply as ${todoMarkdownLink(todo.text, todo.id)}`
  }

  /**
   * Queues text for a started task's chat, headed with the sender's name. A done task is reopened
   * first, so its chat's answer is followed and it marks the task done again. A task nobody follows
   * is followed from then on by the chat that messaged it, which hears the answer.
   */
  const message = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    if (!taskChats) throw new Error('Messaging tasks is not available here.')
    if (!threadId) throw new Error('message could not tell which chat called it.')
    const todoId = readTodoId(args)
    if (!todoId) throw new Error('todoId is required to message a task.')
    const text = readMessage(args.message)
    const todo = await findTodo(todoId)
    if (!todo.threadId) throw new Error(`"${todo.text}" has not started, so it has no chat to message. Start it with start, or add what you meant to say to the task with update.`)
    if (todo.threadId === threadId) throw new Error("This is the task's own chat: carry on here instead.")
    const chatId = todo.threadId
    const reopened = Boolean(todo.completedAtIso)
    if (reopened) settle(await store.update(todo.id, { completed: false }, threadId), todo.id)
    const channel = channelOf(await channelsNow(), threadId)
    const from: TaskMessageSender = channel
      ? { kind: 'channel', name: channel.name }
      : { kind: 'chat', name: (await taskChats.chatTitle(threadId).catch(() => '')) || 'Untitled chat' }
    await taskChats.send({ threadId: chatId, todoId: todo.id, fromThreadId: threadId, text: taskMessageText({ from, text }) })
    let follows = todo.follow && todo.suggestedByThreadId === threadId
    if (!todo.suggestedByThreadId) {
      settle(await store.update(todo.id, { suggestedByThreadId: threadId, follow: true }, threadId), todo.id)
      follows = true
    }
    return (reopened ? `"${todo.text}" was done, so it is open again. ` : '')
      + `Sent to the chat of "${todo.text}" (${chatId}); it goes out once that chat is not replying. `
      + (follows ? 'Its answer comes back here as a [Task] note.' : "You don't follow this task, so its answer won't come back here.")
  }

  /** todo_update repeat: sets, changes or stops a task's repeat, whatever the chat offers setting says. */
  const repeat = async (threadId: string, args: Record<string, unknown>): Promise<string> => {
    if (!repeats) throw new Error('Repeating tasks is not available here.')
    if (args.repeat === undefined) throw new Error('Give repeat: { every: "day", at: "08:45" }, an RRULE, or null to stop it.')
    const todoId = readTodoId(args) || await ownTaskId(threadId, 'repeat')
    if (!todoId) throw new Error('todoId is required to repeat a task that this chat was not started from.')
    return repeats.set(await findTodo(todoId), args.repeat)
  }

  /** Each task's repeat for list; none when they can't be read, which leaves the list as it is. */
  const repeatsNow = async (): Promise<Map<string, RepeatSummary>> => {
    try {
      return await repeats?.list() ?? new Map()
    } catch (error) {
      console.warn('[todos] Could not read the task repeats:', errorMessage(error))
      return new Map()
    }
  }

  /** Carries out one call from the chat `threadId`, in its reply `turnId`, and answers with what to tell the model. */
  const run = async (threadId: string, args: Record<string, unknown>, turnId = ''): Promise<string> => {
    const action = typeof args.action === 'string' ? args.action : ''
    if (!isTodoAction(action)) throw new Error(`Unsupported to-do action: ${action || '(missing)'}. Use one of ${TODO_ACTIONS.join(', ')}.`)
    const refusal = fieldRefusal(action, args)
    if (refusal) throw new Error(refusal)
    if (action === 'list') {
      const all = await store.list()
      const channels = readChannels ? await channelsNow() : null
      const only = args.channel === undefined ? null : namedChannel(channels ?? [], args.channel)
      const todos = only ? all.filter((todo) => taskHome(todo, channels ?? []) === only.id) : all
      if (only && todos.length === 0) return `"${only.name}" has no tasks.`
      return describeTodos(todos, await readProgress?.(listedTodos(todos)) ?? new Map(), threadId, channels, await repeatsNow())
    }
    if (action === 'add') {
      const shortened: Shortening[] = []
      const input = newTodoFrom(args, shortened)
      const headline = args.headline === undefined ? null : parseHeadline(args.headline, shortened)
      await checkNewTask(threadId, args)
      const made = args.made === undefined ? [] : parseMade(args.made, threadId || null, shortened)
      const queued = readQueue(args, threadId) ?? undefined
      const { channelId, handedTo } = await placementFor(threadId, args.channel, null)
      // Handed to a sub-channel, it runs in that channel's folder and its chat follows it; Everything's chat stays linked.
      const follower = handedTo ? await chatOfChannel(handedTo) : threadId || null
      const cwd = input.cwd ?? handedTo?.cwd ?? (threadId ? await readThreadCwd(threadId).catch(() => null) : null)
      const resources = handedTo && threadId ? withChatLink(input.resources ?? [], threadId) : input.resources
      const { todo, todos, duplicate } = await store.createUnlessDuplicate({ ...input, ...(resources ? { resources } : {}), cwd, suggestedByThreadId: follower, channelId, made, ...(queued ? { queued } : {}), ...(headline ? { headline } : {}) }, threadId || null)
      const link = `Its task page is ${todoPageHref(todo.id)}; link it in your reply as ${todoMarkdownLink(todo.text, todo.id)}`
      if (duplicate) {
        if (todo.dismissed) return `The user dismissed "${todo.text}" on ${formatDay(todo.completedAtIso ?? todo.updatedAtIso, HOME_CLOCK)} (to-do id ${todo.id}), so nothing was added. Don't suggest it again unless they ask.`
        return `"${todo.text}" is open already (to-do id ${todo.id}), so nothing was added: change that one with update instead of adding another. ${link}`
      }
      publish(todos)
      const handed = handedTo ? ` It's in "${handedTo.name}", whose chat follows it, not this one.` : ''
      if (queued) {
        return `Queued "${todo.text}" for you to start yourself (to-do id ${todo.id}). Start it with start, or start and here: true to work on it here, once it can go.${handed}${briefNudge(todo, false)}${shortenedNote(shortened)} ${link}`
      }
      const kind = todo.userDoes ? "the user's own to-do" : 'an idea for the user to start'
      const nudge = todo.userDoes ? '' : briefNudge(todo, false)
      return `Added "${todo.text}"${dueSuffix(todo)} as ${kind}${checklistSuffix(todo)}. To-do id: ${todo.id}.${handed}${nudge}${shortenedNote(shortened)} ${link}`
    }
    if (action === 'start') return start(threadId, turnId, args)
    if (action === 'message') return message(threadId, args)
    if (action === 'repeat') return repeat(threadId, args)
    const todoId = readTodoId(args) || (action === 'delete' ? '' : await ownTaskId(threadId, action))
    if (!todoId) throw new Error(`todoId is required to ${action} a to-do${action === 'delete' ? '' : ' that this chat was not started from'}.`)
    if (action === 'delete') return `Deleted: "${settle(await store.delete(todoId, threadId || null), todoId).text}".`
    if (action === 'complete') return complete(threadId, todoId, args)
    if (action === 'reopen') return reopen(threadId, todoId)
    const shortened: Shortening[] = []
    const changes = readChanges(args, threadId, shortened)
    if (!hasChanges(changes)) {
      throw new Error('Give text, note, instructions, headline, dueAtIso, cwd, steps, updates, resources, made, follow, queue or notYet to update.')
    }
    if (changes.queued) {
      const current = await findTodo(todoId)
      if (current.completedAtIso) throw new Error(`"${current.text}" is done, so it can't be queued. Reopen it first.`)
      if (current.threadId) throw new Error(`"${current.text}" has started already, so it can't be queued.`)
    }
    const todo = settle(await store.update(todoId, (current) => applyChanges(changes, current), threadId || null), todoId)
    const putOff = typeof changes.patch.snoozedUntilIso === 'string' ? ` It waits in Later until ${formatDayTime(changes.patch.snoozedUntilIso, HOME_CLOCK)} and comes back by itself then.` : changes.patch.snoozedUntilIso === null ? ' It is back on their list now.' : ''
    return `Updated: "${todo.text}"${dueSuffix(todo)}.${putOff}${shortenedNote(shortened)}`
  }

  /**
   * The task this chat was started as, for a complete, reopen, update or repeat that names none: its
   * open task, else the one it finished last. '' when it runs none; several open ones need a todoId.
   */
  const ownTaskId = async (threadId: string, action: string): Promise<string> => {
    if (!threadId) return ''
    const own = (await store.list()).filter((todo) => todo.threadId === threadId)
    const open = own.filter((todo) => !todo.completedAtIso)
    if (open.length > 1) {
      throw new Error(`This chat runs ${String(open.length)} open tasks: give the todoId of the one to ${action}: ${open.map((todo) => `${todo.id} ("${todo.text}")`).join(', ')}.`)
    }
    const finishedLast = own.sort((left, right) => (Date.parse(right.completedAtIso ?? '') || 0) - (Date.parse(left.completedAtIso ?? '') || 0))[0]
    return (open[0] ?? finishedLast)?.id ?? ''
  }

  /**
   * complete: the work on a task is over. A task this chat works on (its own, or one it took on
   * here) waits as Ready for review with its headline, as any task does that complete asks to with
   * review: true, until the user clears it; review: false, or a task this chat doesn't work on, is
   * done at once. Whatever else it gives that update takes (its steps ticked off, updates, what it
   * made) is saved in the same change. Repeating it changes only what it gives.
   */
  const complete = async (threadId: string, todoId: string, args: Record<string, unknown>): Promise<string> => {
    if (args.review !== undefined && typeof args.review !== 'boolean') throw new Error('review must be true or false.')
    const shortened: Shortening[] = []
    const changes = readChanges(args, threadId, shortened)
    const was = { done: false, review: false }
    const todo = settle(await store.update(todoId, (current) => {
      was.done = Boolean(current.completedAtIso)
      was.review = args.review === true || (args.review === undefined && Boolean(threadId) && current.threadId === threadId)
      const written = applyChanges(changes, current)
      if (was.done) return written
      return was.review ? { ...written, ready: true } : { ...written, completed: true }
    }, threadId || null), todoId)
    const said = shortenedNote(shortened)
    if (was.done) return `"${todo.text}" was finished already.${hasChanges(changes) ? ' What you gave is saved on it.' : ''}${said}`
    if (!was.review) return `Finished "${todo.text}".${said} ${REPLY_WITH_RESULT}`
    const lead = todo.headline ? '' : " Lead your reply with what's ready: its first plain sentence becomes the task's line."
    // A task worked on here stays as it is when the user writes: this chat's replies are about more than it.
    const reopens = todo.threadId === threadId && !todo.runHere ? " If the user writes to you about it, finish it again once that's handled." : ''
    return `Finished "${todo.text}" for the user to look over.${lead}${reopens}${said} ${REPLY_WITH_RESULT}`
  }

  /** reopen: a done or ready task is open again, back at work; opening an open one changes nothing. */
  const reopen = async (threadId: string, todoId: string): Promise<string> => {
    const was = { open: false }
    const todo = settle(await store.update(todoId, (current) => {
      was.open = !current.completedAtIso && !current.readyAtIso
      return was.open ? {} : { completed: false, ready: false, headline: null }
    }, threadId || null), todoId)
    return was.open ? `"${todo.text}" is open already.` : `Reopened: "${todo.text}".`
  }

  /** The item/tool/call handler: { threadId, turnId, arguments } in, a dynamic tool result out. */
  const handleDynamicToolCall = async (params: unknown) => {
    const record = asRecord(params)
    const text = await run(
      typeof record?.threadId === 'string' ? record.threadId : '',
      asRecord(record?.arguments) ?? {},
      typeof record?.turnId === 'string' ? record.turnId : '',
    )
    return { contentItems: [{ type: 'inputText' as const, text }], success: true }
  }

  /** Lets repeat and list reach the task repeats (taskSchedules.ts). */
  const useRepeats = (taskRepeats: TaskRepeats): void => {
    repeats = taskRepeats
  }

  /** The description as chats get it now: with the repeat offer only while chat offers are on. */
  const description = async (): Promise<string> => todoToolDescription(await repeats?.offersOn() ?? false)

  return { run, handleDynamicToolCall, startTask, useRepeats, description }
}
