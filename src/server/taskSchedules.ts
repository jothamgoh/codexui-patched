import { todoPageHref, type TodoComment, type TodoItem } from '../api/chatTasks'
import { commentLines } from '../utils/inboxTasks'
import { SCHEDULE_CHAT_MODES, type Schedule, type ScheduleChatMode, type ScheduleRun, type SchedulesSnapshot, type TaskRepeat } from '../types/schedules'
import { dayTimeWords, repeatPartBody, repeatPartText, ruleWords, type RepeatNote } from '../utils/scheduleParts'
import { taskNoteTitle } from '../utils/taskNotes'
import type { ScheduleOwnerAdapter, Scheduler } from './scheduler'
import { TASK_GRACE_MS } from './scheduleRules'
import { ScheduleRequestError } from './schedules'
import type { TodoStore } from './todoStore'

/**
 * Task repeats: tasks that run again on a schedule (types/schedules.ts). This is the scheduler's
 * owner of task schedules, and what todo_update repeat and list need. Every run reopens its task,
 * once its reply has started: a run that can't start leaves the task as it was. A run in the task's
 * own chat ("same") reaches that chat as a [Repeat] part through the chat mailbox, once the chat is
 * not replying; the first run, before the task has a chat, starts it. A "fresh" run starts a new
 * chat each time, and the run log keeps the earlier ones. The run's chat finishes the task as every
 * task's chat does: a result for the user waits as Ready for review with its line, replacing the
 * last run's, and a run with nothing new for them leaves the task resting with a line saying so. A
 * chat that follows the task hears how it went as [Task] notes; a task nobody follows runs without one.
 * The user's comments reach every run: a run in a new chat has them all in its brief, and a run in
 * the task's own chat gets the ones written since its last run in its [Repeat] part.
 */

export const REPEAT_EVERY = ['day', 'weekday', 'week', 'hour'] as const
const REPEAT_FIELDS = ['every', 'at', 'on', 'rule', 'chat', 'prompt']

/** todo_update's `repeat`, for Codex chats (claudeTodoTool.ts gives Claude chats the same). */
export const REPEAT_INPUT_SCHEMA = {
  anyOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        every: { type: 'string', enum: [...REPEAT_EVERY] },
        at: { type: 'string' },
        on: { type: 'string' },
        rule: { type: 'string' },
        chat: { type: 'string', enum: [...SCHEDULE_CHAT_MODES] },
        prompt: { type: 'string' },
      },
    },
    { type: 'string' },
    { type: 'null' },
  ],
  description: 'For repeat: { every: "day", "weekday", "week" or "hour"; at: the time, such as "08:45" (for hour, the minutes past, such as ":30"); on: the days for week, such as "mon" or "mon, thu"; chat: "same" for the task\'s own chat (the default) or "fresh" for a new chat each run; prompt: what each run should do, when not the task\'s brief }; or an RRULE such as "FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0", also as rule in place of every; or null to stop it. Runs are at least an hour apart; a change keeps what it leaves out.',
} as const

/** A task's repeat as list shows it. */
export type RepeatSummary = {
  /** When it runs, in plain words: "daily at 8:45 AM". */
  when: string
  chat: ScheduleChatMode
  /** The next run, such as "Mon 14 Dec, 8:45 AM"; null when there is none. */
  next: string | null
  /** Switched off. */
  off?: true
  /** Its newest run failed, or couldn't start. */
  failed?: true
}

/**
 * What the task page needs (scheduleRoutes.ts): each task's repeat, set or stopped as todo_update
 * repeat sets it, and run now. Each throws ScheduleRequestError, a missing task with 404.
 */
export type TaskRepeatPage = {
  read: (todoId: string) => Promise<TaskRepeat>
  /** Takes what todo_update's `repeat` takes, null stopping it. */
  set: (todoId: string, value: unknown) => Promise<TaskRepeat>
  /** Runs it now, as the scheduler's Run now does: refused while its last run is still going. */
  runNow: (todoId: string) => Promise<{ run: ScheduleRun; repeat: TaskRepeat }>
}

/** What todo_update repeat and list need (todoTool.ts). */
export type TaskRepeats = {
  /** Sets the task's repeat from todo_update's `repeat`, or stops it with null. Answers what to tell the chat; throws ScheduleRequestError. */
  set: (todo: TodoItem, value: unknown) => Promise<string>
  /** Each task's repeat, by task id. */
  list: () => Promise<Map<string, RepeatSummary>>
  /** Whether chats may offer to repeat work: the schedules' chatOffers setting, off until the user turns it on. */
  offersOn: () => Promise<boolean>
}

type TaskSchedulesOptions = {
  scheduler: Pick<Scheduler, 'read' | 'create' | 'update' | 'delete' | 'runNow'>
  todos: Pick<TodoStore, 'list' | 'update'>
  /** Tells open pages the to-dos changed, when a run reopens a task. */
  publishTodos: (todos: TodoItem[]) => void
  /** The home time zone, whose clock rules are read on. */
  timeZone: () => string
  now?: () => number
}

/** What a run in the task's own chat asks when its schedule has no prompt of its own. */
const AGAIN = "It's time to do this task again, as its brief describes."

/**
 * How every run finishes, closing its [Repeat] part: its line and its reply give this run's result,
 * never the list's bookkeeping or the schedule, which models echo when told about them.
 */
export const REPEAT_RUN_FINISH = [
  "When it's done, finish with todo_update complete and a headline saying what's new for them, such as \"6 new roles today; 2 are worth applying to\".",
  'If nothing is new for them, complete with review: false and a headline saying so, such as "No new roles today".',
  "Reply with this run's result itself in plain words; never describe the Tasks list, the task's state, clearing it or when it runs next.",
].join(' ')

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function todoIdOf(schedule: Schedule): string {
  if (schedule.owner.kind !== 'task') throw new Error(`Schedule ${schedule.id} is not a task's.`)
  return schedule.owner.todoId
}

// ── todo_update repeat ──────────────────────────────────────────────────

const DAY_CODES: Record<string, string> = {
  mo: 'MO', mon: 'MO', monday: 'MO',
  tu: 'TU', tue: 'TU', tues: 'TU', tuesday: 'TU',
  we: 'WE', wed: 'WE', wednesday: 'WE',
  th: 'TH', thu: 'TH', thur: 'TH', thurs: 'TH', thursday: 'TH',
  fr: 'FR', fri: 'FR', friday: 'FR',
  sa: 'SA', sat: 'SA', saturday: 'SA',
  su: 'SU', sun: 'SU', sunday: 'SU',
}
const WEEK = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

/** A time of day from `at`: "08:45", "8:45 AM", "9 pm"; ":30" names only the minutes, for every hour. */
function readClock(value: unknown): { hour: number | null; minute: number } {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const minutesOnly = /^:(\d{2})$/u.exec(text)
  const twelve = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/u.exec(text)
  const twentyFour = /^(\d{1,2}):(\d{2})$/u.exec(text)
  const minute = Number((minutesOnly?.[1] ?? twelve?.[2] ?? twentyFour?.[2]) ?? 0)
  let hour: number | null = null
  if (twelve) {
    const clock = Number(twelve[1])
    hour = clock >= 1 && clock <= 12 ? (clock % 12) + (twelve[3] === 'p' ? 12 : 0) : -1
  } else if (twentyFour) {
    hour = Number(twentyFour[1])
  }
  if ((!minutesOnly && !twelve && !twentyFour) || minute > 59 || (hour !== null && (hour < 0 || hour > 23))) {
    throw new ScheduleRequestError(`at is a time such as "08:45" or "8:45 AM"${text ? `, not "${text}"` : ''}.`)
  }
  return { hour, minute }
}

/** Days from `on`: "mon", "mon, thu", ["monday", "thursday"]; Monday first, each once. */
function readDays(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/u) : []
  const codes = new Set<string>()
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry.trim().toLowerCase().replace(/\.$/u, '') : ''
    if (!name) continue
    const code = DAY_CODES[name] ?? DAY_CODES[name.replace(/s$/u, '')]
    if (!code) throw new ScheduleRequestError(`on is a day such as "mon", or days such as "mon, thu"; not "${String(entry)}".`)
    codes.add(code)
  }
  if (codes.size === 0) throw new ScheduleRequestError('on is a day such as "mon", or days such as "mon, thu".')
  return WEEK.filter((code) => codes.has(code))
}

/** A field of an RRULE, such as BYDAY; '' when it has none. */
function ruleField(schedule: Schedule | null, name: string): string {
  if (schedule?.rule.kind !== 'repeat') return ''
  const field = schedule.rule.rrule.split(';').find((entry) => entry.startsWith(`${name}=`))
  return field?.slice(name.length + 1) ?? ''
}

/** A whole number a rule field holds alone, such as BYHOUR=8; null for none, or for a list. */
function ruleNumber(schedule: Schedule | null, name: string): number | null {
  const value = ruleField(schedule, name)
  return /^\d{1,2}$/u.test(value) ? Number(value) : null
}

/** The weekday it is now on the home clock, as an RRULE names it: "MO". */
function todayCode(now: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(now).toLowerCase()
  return DAY_CODES[day] ?? 'MO'
}

/**
 * The RRULE `{ every, at?, on? }` asks for. What it leaves out stays as the task's repeat has it,
 * else at is 9:00 AM (on the hour, for every hour), and on is today.
 */
function everyRule(record: Record<string, unknown>, current: Schedule | null, timeZone: string, now: Date): string {
  const { every } = record
  if (!isOneOf(REPEAT_EVERY, every)) throw new ScheduleRequestError('every is "day", "weekday", "week" or "hour".')
  if (record.on !== undefined && every !== 'week') throw new ScheduleRequestError('on is for every: "week". Use every: "weekday" for Monday to Friday.')
  const given = record.at === undefined ? null : readClock(record.at)
  const minute = given ? given.minute : ruleNumber(current, 'BYMINUTE') ?? 0
  if (every === 'hour') return `FREQ=HOURLY;BYMINUTE=${minute.toString()}`
  if (given && given.hour === null) throw new ScheduleRequestError(`at needs an hour for every: "${every}", such as "08:45".`)
  const hour = given?.hour ?? ruleNumber(current, 'BYHOUR') ?? 9
  const at = `BYHOUR=${hour.toString()};BYMINUTE=${minute.toString()}`
  if (every === 'day') return `FREQ=DAILY;${at}`
  if (every === 'weekday') return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;${at}`
  const kept = ruleField(current, 'BYDAY')
  const days = record.on !== undefined ? readDays(record.on) : WEEK.includes(kept) ? [kept] : [todayCode(now, timeZone)]
  return `FREQ=WEEKLY;BYDAY=${days.join(',')};${at}`
}

/**
 * The schedule changes todo_update's `repeat` asks for: a rule from every (everyRule), from rule or
 * from a bare RRULE, and chat and prompt as given, which the scheduler checks. Fields left out
 * aren't changed. Throws ScheduleRequestError.
 */
function readRepeat(value: unknown, current: Schedule | null, timeZone: string, now: Date): Record<string, unknown> {
  if (typeof value === 'string') return { rule: { kind: 'repeat', rrule: value } }
  const record = asRecord(value)
  if (!record) throw new ScheduleRequestError('repeat is { every, at, on, chat, prompt }, an RRULE, or null to stop it.')
  const unknown = Object.keys(record).filter((key) => !REPEAT_FIELDS.includes(key))
  if (unknown.length > 0) throw new ScheduleRequestError(`repeat takes every, at, on, rule, chat and prompt, not ${unknown.join(', ')}.`)
  if (record.every !== undefined && record.rule !== undefined) throw new ScheduleRequestError('Give every or rule, not both.')
  if (record.every === undefined && (record.at !== undefined || record.on !== undefined)) {
    throw new ScheduleRequestError('Give every with at and on, such as { every: "week", on: "mon", at: "09:00" }.')
  }
  if (record.rule !== undefined && typeof record.rule !== 'string') throw new ScheduleRequestError('rule is an RRULE, such as "FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0".')
  const changes: Record<string, unknown> = {}
  if (typeof record.rule === 'string') changes.rule = { kind: 'repeat', rrule: record.rule }
  if (record.every !== undefined) changes.rule = { kind: 'repeat', rrule: everyRule(record, current, timeZone, now) }
  if (!changes.rule && !current) throw new ScheduleRequestError('Say when it repeats: { every: "day", at: "08:45" }, or an RRULE.')
  if (record.chat !== undefined) changes.chat = record.chat
  // A chat that exists keeps its own effort: a fresh run's goes when runs move to the task's chat.
  if (record.chat === 'same') changes.effort = null
  if (record.prompt !== undefined) changes.prompt = record.prompt
  return changes
}

function chatWords(chat: ScheduleChatMode): string {
  return chat === 'fresh' ? 'in a new chat each time' : 'in its own chat'
}

/** A task's schedule, if it has one. */
function scheduleOf(snapshot: Pick<SchedulesSnapshot, 'schedules'>, todoId: string): Schedule | null {
  return snapshot.schedules.find((schedule) => schedule.owner.kind === 'task' && schedule.owner.todoId === todoId) ?? null
}

/** A task's repeat as the task page reads it, from a snapshot of the schedules. */
function repeatIn(snapshot: SchedulesSnapshot, todoId: string): TaskRepeat {
  const schedule = scheduleOf(snapshot, todoId)
  return {
    todoId,
    schedule,
    when: schedule ? ruleWords(schedule.rule, snapshot.timeZone) : '',
    nextIso: schedule ? snapshot.nextRuns[schedule.id] ?? null : null,
  }
}

// ── The owner ───────────────────────────────────────────────────────────

/** The scheduler's owner of task schedules (Scheduler.addOwner), what todo_update needs (TodoTool.useRepeats), and what the task page needs. */
export function createTaskSchedules(options: TaskSchedulesOptions): { owner: ScheduleOwnerAdapter; repeats: TaskRepeats; page: TaskRepeatPage } {
  const { scheduler, todos, publishTodos, timeZone } = options
  const now = options.now ?? Date.now

  const findTodo = async (todoId: string): Promise<TodoItem | null> => (await todos.list()).find((todo) => todo.id === todoId) ?? null

  const requireTodo = async (todoId: string): Promise<TodoItem> => {
    const todo = await findTodo(todoId)
    if (!todo) throw new ScheduleRequestError('This task no longer exists.', 404)
    return todo
  }

  /** A run's [Repeat] part, numbered as the run log numbers it. */
  const noteFor = (schedule: Schedule, run: ScheduleRun, todo: TodoItem, text: string): RepeatNote => (
    { todoId: todo.id, title: taskNoteTitle(todo.text), when: ruleWords(schedule.rule, timeZone()), run: run.number, text }
  )

  /**
   * The user's comments written since the schedule's last run that reached its chat, for a run in
   * the task's own chat, which has the earlier ones already; all of them when no earlier run is known.
   */
  const commentsSinceLastRun = async (schedule: Schedule, run: ScheduleRun, todo: TodoItem): Promise<TodoComment[]> => {
    const comments = todo.comments ?? []
    if (comments.length === 0) return []
    const reached = new Set(['started', 'finished', 'failed', 'interrupted'])
    const earlier = (await scheduler.read()).runs
      .filter((entry) => entry.scheduleId === schedule.id && entry.id !== run.id && reached.has(entry.status) && entry.createdAtIso < run.createdAtIso)
      .map((entry) => entry.startedAtIso ?? entry.createdAtIso)
      .sort()
    const since = earlier.at(-1)
    return since ? comments.filter((comment) => comment.atIso > since) : comments
  }

  const owner: ScheduleOwnerAdapter = {
    kind: 'task',
    graceMs: TASK_GRACE_MS,
    describe: async (schedule) => {
      const todoId = todoIdOf(schedule)
      const todo = await findTodo(todoId)
      return { title: todo ? `Repeat · ${taskNoteTitle(todo.text)}` : 'Repeat', url: `/${todoPageHref(todoId)}` }
    },
    target: async (schedule, run) => {
      const todoId = todoIdOf(schedule)
      const todo = await findTodo(todoId)
      if (!todo) throw new Error(`No to-do has the id ${todoId}.`)
      if (schedule.chat === 'same' && todo.threadId) return { kind: 'chat', threadId: todo.threadId }
      // No chat starts it: the chat that suggested the task, if any, keeps following it as the user
      // left it. Every run's [Repeat] part says how the run finishes, whoever added the task.
      return {
        kind: 'newChat',
        start: {
          todoId,
          threadId: null,
          reopen: true,
          ...(schedule.chat === 'fresh' ? { fresh: true } : {}),
          ...(schedule.effort ? { effort: schedule.effort } : {}),
          lead: repeatPartText(noteFor(schedule, run, todo, [schedule.prompt ?? '', REPEAT_RUN_FINISH].filter(Boolean).join('\n\n'))),
        },
      }
    },
    message: async (schedule, run) => {
      const todo = await findTodo(todoIdOf(schedule))
      // A deleted task's schedule goes with it.
      if (!todo) return null
      const comments = await commentsSinceLastRun(schedule, run, todo)
      const said = comments.length > 0 ? `\n\n${["The user's comments since the last run, which win over the brief where they differ:", ...commentLines(comments)].join('\n')}` : ''
      return repeatPartBody(noteFor(schedule, run, todo, `${schedule.prompt ?? AGAIN}${said}\n\n${REPEAT_RUN_FINISH}`))
    },
    // A run in the task's chat opens the task again once that chat took its message, and its last
    // result gives way to this run's; a run in a new chat did so as the chat started
    // (StartTaskInput.reopen). Done or ready since the run began, it stays so.
    started: async (schedule, run) => {
      const todo = await findTodo(todoIdOf(schedule))
      const settledAt = todo?.completedAtIso ?? todo?.readyAtIso
      if (!todo || !settledAt || settledAt > run.createdAtIso) return
      const change = await todos.update(todo.id, { completed: false, ready: false, headline: null })
      if (change) publishTodos(change.todos)
    },
  }

  /**
   * Sets a task's repeat from todo_update's `repeat`, or stops it with null: what the tool and the
   * task page both do. Answers whether it repeated before, and the schedules after.
   */
  const change = async (todo: TodoItem, value: unknown): Promise<{ before: Schedule | null; snapshot: SchedulesSnapshot }> => {
    const before = scheduleOf(await scheduler.read(), todo.id)
    if (value === null) return { before, snapshot: before ? await scheduler.delete(before.id) : await scheduler.read() }
    const changes = readRepeat(value, before, timeZone(), new Date(now()))
    const { snapshot } = before
      ? await scheduler.update(before.id, { ...changes, enabled: true })
      : await scheduler.create({ owner: { kind: 'task', todoId: todo.id }, ...changes })
    return { before, snapshot }
  }

  const repeats: TaskRepeats = {
    set: async (todo, value) => {
      const { before, snapshot } = await change(todo, value)
      if (value === null) return before ? `"${todo.text}" no longer repeats.` : `"${todo.text}" doesn't repeat.`
      const { schedule, when, nextIso } = repeatIn(snapshot, todo.id)
      return `"${todo.text}" repeats ${when}, ${chatWords(schedule?.chat ?? 'same')}.${nextIso ? ` Next run: ${dayTimeWords(nextIso, snapshot.timeZone)}.` : ''}`
    },
    list: async () => {
      const snapshot = await scheduler.read()
      const summaries = new Map<string, RepeatSummary>()
      for (const schedule of snapshot.schedules) {
        if (schedule.owner.kind !== 'task') continue
        const next = snapshot.nextRuns[schedule.id]
        const latest = snapshot.runs.filter((run) => run.scheduleId === schedule.id).sort((left, right) => left.createdAtIso.localeCompare(right.createdAtIso)).at(-1)
        summaries.set(schedule.owner.todoId, {
          when: ruleWords(schedule.rule, snapshot.timeZone),
          chat: schedule.chat,
          next: next ? dayTimeWords(next, snapshot.timeZone) : null,
          ...(schedule.enabled ? {} : { off: true as const }),
          ...(latest?.status === 'failed' ? { failed: true as const } : {}),
        })
      }
      return summaries
    },
    offersOn: async () => (await scheduler.read()).settings.chatOffers,
  }

  const page: TaskRepeatPage = {
    read: async (todoId) => {
      await requireTodo(todoId)
      return repeatIn(await scheduler.read(), todoId)
    },
    set: async (todoId, value) => repeatIn((await change(await requireTodo(todoId), value)).snapshot, todoId),
    runNow: async (todoId) => {
      await requireTodo(todoId)
      const schedule = scheduleOf(await scheduler.read(), todoId)
      if (!schedule) throw new ScheduleRequestError("This task doesn't repeat, so it has no run to start.", 404)
      const run = await scheduler.runNow(schedule.id)
      return { run, repeat: repeatIn(await scheduler.read(), todoId) }
    },
  }

  return { owner, repeats, page }
}
