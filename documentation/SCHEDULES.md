# Schedules

CodexUI starts some work by itself, on a schedule: a task that repeats, and a
channel's check-in. One scheduler runs both, and keeps a log of every run.

## Tasks that repeat

A task repeats when Jo asks a chat for it (`todo_update repeat`) or sets it
on the task's page under Repeat: every day, every weekday, every week on the
days picked, or every hour, at a time on the home clock. A chat can also give
an RRULE, such as `FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0`.
`repeat: null`, or Stop repeating, ends it.

- **Where a run goes.** `same` sends the run to the task's own chat as a
  `[Repeat]` message, once that chat isn't replying; the first run starts the
  task. `fresh` starts a new chat for every run, on the model new work runs on
  (see [Channels](CHANNELS.md#which-model-runs-new-work)), at the repeat's effort;
  the run log keeps the earlier chats.
- **The task opens again once the run starts.** A run's reply that has started
  reopens a done task, or one whose last result still waits for review, and
  the run's chat finishes it as any task's chat does: a result waits as Ready
  for review with its line, replacing the last run's; a run with nothing new
  completes with `review: false` and a line saying so. A run that can't start
  leaves the task as it was, and its row says why under its line: "Last run
  failed: Claude isn't signed in…".
- **Who hears about it.** The run's reply alerts under "Repeat · <task>" as the
  repeat's notify setting says (always, failure or never). A chat that follows
  the task also gets the usual `[Task]` notes; a task nobody follows, such as
  Jo's own to-do, runs with no follower and no channel chat.
- **In Tasks.** A repeating task's row shows results, not its schedule. A new
  result is Ready for review with a small repeat mark. Between runs the task
  is Repeating and rests quietly in its group, folded below Later, with
  one line: its latest result, with when it came as the row's time ("Three new
  roles match your list", 7h). If its last run failed, the line says so instead
  ("Last run failed · Claude isn't signed in on this computer…") and the task
  is Failed, in Needs input. Before any
  run has finished, it says "Next run tomorrow 8:45 AM". While a run is going,
  the task shows in its state's group with the repeat mark. Its schedule
  ("Repeats daily at 8:45 AM · next tomorrow") is on its page.

Chats offer to repeat work ("Should I send you a list like this every
morning?") only while Settings → "Let chats offer to repeat work" is on. It
ships off.

## Check-ins

A channel's check-in sends its chat a digest of the channel's tasks and cards
at the times set in the channel's sheet, and the chat says in one line what
needs Jo. The digest groups the tasks and cards by the Tasks list's names (Needs
input, Ready for review, Due today or overdue, Back today, what finished since
the last check-in, In progress, Suggested) and ends with the open ones due after
today (Later), soonest first; a task put off until later is left out. Apart from
those groups it lists the milestones each task reached since the last check-in
(the last 24 hours on a first run), whatever the task's state, done since
included: each step its chat ticked done since then (`doneAtIso`), with when it
landed and what came of it, the latest 5 a task; ticks on Jo's own checklist
aren't milestones. A task a coding chat works on has no channel, so it lands in
Everything's. The reply tells them in a line or two as what got built or
launched, never a state, and leads with them when nothing needs Jo, so a
check-in with milestones always says something. A run in a
repeating task's own chat gets the comments written since its last run. It ships
off; Run now works either way. A check-in that finds nothing sends no push.
Jo's own words on what it should cover ("Include my calendar; skip job
radar") are its prompt, and its digest passes them on as his wishes, which
win where they differ from its own steps. When something Jo said he'd do comes due,
the check-in reminds him, with a draft ready when one helps.

A check-in's reply runs at high effort (`CHECK_IN_EFFORT`), or at the chat's
own when that is more, as Duet spends more on its brief and check-ins so they
come out clearer and shorter. A Claude chat keeps the effort a message brings,
so the chat mailbox brings the chat's own effort back with the next message it
sends there, unless Jo picked another effort in between, which stays.

## The morning brief

Everything's check-in is the morning brief, as in Duet. It is set in
Settings → Notifications → Morning brief and in Everything's sheet: on or
off, when quiet hours end or at a set time, every day, weekdays or chosen
days, and what it should cover.

- **Every channel, grouped by channel.** Its digest tells Everything's own
  tasks and cards first, then each channel under it with its name (linked to
  the channel when it has a chat), each grouped by what it needs from Jo with
  the tasks linked. A channel whose own check-in is on gets one line instead
  ("“holiday plans” checks in by itself daily at 9:00 AM"), and the channels
  with nothing open share one more. The reply groups its bullets the same way,
  the most pressing first in each group, and ends with that one line. Each
  bullet that needs a decision says what Claude suggests and why. Still one
  push: channels' own check-ins ship off.
- **Mail and calendar: a first look, then what's new.** The brief has its
  chat read Jo's mail and calendar in every account it can reach. The first
  brief, before any has finished, takes a first look: 6 months of mail for
  anything still ahead (bookings, itineraries, tickets, renewals, bills,
  deadlines, appointments), searched by kind of mail and not only by date;
  4 weeks of mail from people still waiting on his reply; and the next 3
  months of the calendar. Later briefs read only what's new since the last
  one that finished, then remind him of what's coming up from the calendar,
  the tasks due later and his notes. Every look reads the calendar with the
  mail, in the channel instructions' words (`CALENDAR_RULE`): it flags a
  clash ahead of time, such as a meeting during a flight, and for a trip or
  event in the coming weeks checks what's still unbooked or undone. No new store keeps what it learned: its
  record is his tasks, his notes in Everything's folder, and when the last
  brief ran.
- **What every brief does with what it reads.** A failed search is retried
  with a simpler query; if it still fails, the reply's first line says what
  wasn't checked, and it never says "Nothing needs you right now." then.
  What it finds gets judgment, in the words the channel instructions use
  (`FINDINGS_RULE`): what Jo clearly has to do by a date (a deadline, a
  payment, a booking at risk, a reply he owes) becomes his own to-do,
  several for one goal as one to-do with steps; only what's optional or
  uncertain is a suggestion; it asks only for a real choice, or before
  anything that spends, sends or can't be undone. It does the legwork it can
  first, in the same words (`LEGWORK_RULE`): quick legwork, such as a draft,
  at once, and longer legwork suggested as a task whose note says what Claude
  will do once Jo starts it, since a check-in can't start tasks. It adds facts worth
  keeping, such as flight times, to an existing note on the topic, never a
  new one. A reply Jo owes becomes a draft in its thread, with his to-do to
  send it, in the channel instructions' words (`DRAFT_RULE`); the brief never
  sends, archives or deletes anything.

- **On by default, once.** The first start of this version switches it on,
  daily when quiet hours end, unless Everything's check-in was set before.
  The schedules file marks the default as applied (`defaultsApplied`), so
  turning it off later sticks.
- **When quiet hours end.** A check-in with `atQuietHoursEnd` keeps its
  rule's time with quiet hours: at their end, or at 8:00 AM while they are
  off. Changing quiet hours moves it.
- **One push, not two.** Quiet hours hold its push like any other. When it
  comes just as they end, it tells what they held back, and they send no
  summary of their own; the summary waits up to 15 minutes for it, then goes
  out anyway.
- **Its greeting.** Its push is titled with a greeting by the hour it was
  due, "Good morning", with its first line under it; a failed one says
  "Failed · Morning brief". In the chat, every check-in's reply opens with
  that greeting under the channel's drawing; other replies have none.

## Rules every schedule follows

- Runs are at least an hour apart on the wall clock of the home time zone,
  which is the quiet-hours setting's (Singapore until it is set).
- A run may start late by up to 4 hours for a task, 2 hours for a check-in, and
  half the gap for an hourly rule. Later, it is recorded once as missed. A
  server that was off runs a schedule at most once when it comes back.
- A run due while the last one is still going is skipped. A run still waiting
  for a busy chat at its deadline is skipped. A reply with no end after 6 hours
  has failed.
- At most 48 runs start a day; the limit alerts once.
- Only the process holding `codexui-scheduler.lock` runs or changes schedules,
  so a second server on the same CODEX_HOME runs nothing twice.

## Storage and API

Schedules and their run log live in `$CODEX_HOME/codexui-schedules.json` (mode
600, written atomically). A damaged file is reported and never overwritten.

| Request | Answer |
|---|---|
| `GET /codex-api/schedules` | `{ data: snapshot }`, with the home time zone and each schedule's next run |
| `GET`, `PUT /codex-api/schedules/settings` `{ chatOffers }` | `{ data: settings }` |
| `GET`, `PUT /codex-api/todos/<id>/repeat` | `{ data: repeat }`; PUT takes what `todo_update repeat` takes |
| `POST /codex-api/todos/<id>/repeat/run` | `{ data: { run, repeat } }`; 409 while a run is going |
| `GET`, `PUT /codex-api/channels/<id>/check-in` `{ enabled?, rule?, prompt?, atQuietHoursEnd? }` | `{ data: checkIn }`; the first PUT makes it, off unless `enabled` |
| `POST /codex-api/channels/<id>/check-in/run` | `{ data: { run, checkIn } }`; 409 while a run is going |

Every change publishes `codexui/schedules/updated` with `{ snapshot }`. The
types are in `src/types/schedules.ts`; the server side is
`src/server/scheduler.ts`, `schedules.ts`, `scheduleRules.ts`,
`taskSchedules.ts` and `checkIns.ts`. `npm run test:schedules` covers it.

## Moving from Scheduled tasks

Schedules replace the Scheduled tasks screen. The first start of this version
moves its jobs from `$CODEX_HOME/codexui-automations.json`, before the
scheduler starts:

- A job that still runs becomes a task in Everything that repeats with the
  job's rule, prompt, effort and notify setting, a new chat each run, in the
  job's folder, switched on as it was. It counts from the move, so nothing it
  missed runs then. Runs use the default Claude model; a job's own model and
  its worktree option don't move.
- A one-off that ran, or that was paused, becomes a done to-do in Resolved: its
  note says when it last ran and keeps the first 1,000 characters of its
  prompt, and its last run's chat is linked.
- A schedule the scheduler refuses, such as one every 5 minutes, becomes an
  open to-do saying why.
- Proposals waiting for an answer, and the run history, stay in the old file,
  renamed `codexui-automations.migrated.json`.

The server log gets one line naming what moved. A move cut short finishes at
the next start without adding anything twice. To see what the move will do
without writing anything, run
`CODEX_HOME=<folder> codexui migrate-automations --dry-run`. To roll back, rename
the file back to `codexui-automations.json` and run the earlier build.

`/#/scheduled` opens Everything's Tasks. The `automation_update` tool is
retired: new Codex chats don't get it, and older chats that call it are told
to use `todo_update repeat` or `todo_update start`.
